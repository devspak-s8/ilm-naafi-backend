import type { Env } from "./env";

/**
 * Firebase Cloud Messaging HTTP v1 sender for the native Flutter app.
 *
 * Android receives FCM notifications directly; FCM forwards the APNs payload
 * to iOS. Web Push/VAPID stays in lib/webpush.ts for browsers.
 *
 * Credentials come from either:
 *   - FCM_SERVICE_ACCOUNT_JSON: the full Google service-account JSON, or
 *   - FCM_PROJECT_ID + FCM_CLIENT_EMAIL + FCM_PRIVATE_KEY (PKCS#8 PEM).
 * The Worker signs an RS256 JWT with WebCrypto and exchanges it for a
 * short-lived Google OAuth2 access token.
 */

export interface PushNotificationPayload {
	type: string;
	title: string;
	body: string;
	data?: Record<string, unknown>;
	/** iOS bundle sound filename, e.g. salah_before.caf or default. */
	sound?: string;
	/** Android raw resource name for pre-Android-8 devices. */
	androidSound?: string;
	/** Android notification channel id. */
	channel?: string;
	/** App route to open when the notification is tapped. */
	route?: string;
}

interface FcmCredentials {
	projectId: string;
	clientEmail: string;
	privateKey: string;
}

interface FcmSendResult {
	ok: boolean;
	status: number;
	invalidToken: boolean;
	error?: string;
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let tokenCache: { accessToken: string; expiresAt: number } | null = null;

export function fcmConfigured(env: Env): boolean {
	return getCredentials(env) !== null;
}

function getCredentials(env: Env): FcmCredentials | null {
	const json = env.FCM_SERVICE_ACCOUNT_JSON;
	if (json) {
		try {
			const parsed = JSON.parse(json) as {
				project_id?: string;
				client_email?: string;
				private_key?: string;
			};
			if (parsed.project_id && parsed.client_email && parsed.private_key) {
				return {
					projectId: parsed.project_id,
					clientEmail: parsed.client_email,
					privateKey: normalisePrivateKey(parsed.private_key),
				};
			}
		} catch (e) {
			console.error("FCM_SERVICE_ACCOUNT_JSON is not valid JSON", e);
		}
	}
	const projectId = env.FCM_PROJECT_ID;
	const clientEmail = env.FCM_CLIENT_EMAIL;
	const privateKey = env.FCM_PRIVATE_KEY;
	if (projectId && clientEmail && privateKey) {
		return {
			projectId,
			clientEmail,
			privateKey: normalisePrivateKey(privateKey),
		};
	}
	return null;
}

function normalisePrivateKey(value: string): string {
	return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}

function b64UrlFromBytes(bytes: Uint8Array): string {
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64UrlFromString(value: string): string {
	return b64UrlFromBytes(encoder.encode(value));
}

function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
	const body = pem
		.replace(/-----BEGIN (?:RSA )?PRIVATE KEY-----/g, "")
		.replace(/-----END (?:RSA )?PRIVATE KEY-----/g, "")
		.replace(/\s+/g, "");
	const bin = atob(body);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function signedJwt(creds: FcmCredentials, nowSec: number): Promise<string> {
	const header = { alg: "RS256", typ: "JWT" };
	const claims = {
		iss: creds.clientEmail,
		scope: FCM_SCOPE,
		aud: GOOGLE_TOKEN_URL,
		iat: nowSec,
		exp: nowSec + 3600,
	};
	const signingInput = `${b64UrlFromString(JSON.stringify(header))}.${b64UrlFromString(JSON.stringify(claims))}`;
	const key = await crypto.subtle.importKey(
		"pkcs8",
		pemToPkcs8(creds.privateKey) as BufferSource,
		{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(signingInput));
	return `${signingInput}.${b64UrlFromBytes(new Uint8Array(signature))}`;
}

async function getAccessToken(env: Env, creds: FcmCredentials): Promise<string> {
	const nowMs = Date.now();
	if (tokenCache && tokenCache.expiresAt > nowMs + 60_000) {
		return tokenCache.accessToken;
	}
	const assertion = await signedJwt(creds, Math.floor(nowMs / 1000));
	const body = new URLSearchParams({
		grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
		assertion,
	});
	const res = await fetch(GOOGLE_TOKEN_URL, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: body.toString(),
	});
	const text = await res.text();
	if (!res.ok) {
		throw new Error(`FCM OAuth token exchange failed (${res.status}): ${text.slice(0, 300)}`);
	}
	const parsed = JSON.parse(text) as { access_token?: string; expires_in?: number };
	if (!parsed.access_token) throw new Error("FCM OAuth token response had no access_token");
	const expiresIn = Number(parsed.expires_in) || 3600;
	tokenCache = { accessToken: parsed.access_token, expiresAt: nowMs + expiresIn * 1000 };
	return parsed.access_token;
}

function stringifyData(value: unknown): string {
	if (typeof value === "string") return value;
	if (value === null || value === undefined) return "";
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	try {
		return JSON.stringify(value);
	} catch {
		return "";
	}
}

function buildFcmData(payload: PushNotificationPayload): Record<string, string> {
	const data: Record<string, string> = {};
	for (const [key, value] of Object.entries(payload.data ?? {})) {
		data[key] = stringifyData(value);
	}
	data.type = payload.type;
	data.title = payload.title;
	data.body = payload.body;
	data.sound = payload.sound ?? "default";
	data.channel = payload.channel ?? "general";
	if (payload.route) data.route = payload.route;
	return data;
}

function buildMessage(token: string, payload: PushNotificationPayload): Record<string, unknown> {
	const channel = payload.channel ?? "general";
	const iosSound = payload.sound ?? "default";
	const androidSound = payload.androidSound ?? (iosSound.replace(/\.(caf|wav|aiff|mp3)$/i, "") || "default");
	const data = buildFcmData(payload);
	return {
		message: {
			token,
			notification: { title: payload.title, body: payload.body },
			data,
			android: {
				priority: "high",
				ttl: "3600s",
				notification: {
					channel_id: channel,
					sound: androidSound,
					click_action: payload.route ?? "",
				},
			},
			apns: {
				headers: {
					"apns-priority": "10",
					"apns-push-type": "alert",
				},
				payload: {
					aps: {
						alert: { title: payload.title, body: payload.body },
						sound: iosSound,
						"mutable-content": 1,
					},
				},
			},
		},
	};
}

function isInvalidTokenError(status: number, text: string): boolean {
	const lower = text.toLowerCase();
	if (status === 404) return true;
	if (lower.includes("unregistered")) return true;
	if (lower.includes("registration token") && (lower.includes("not a valid") || lower.includes("invalid") || lower.includes("not found"))) {
		return true;
	}
	if (lower.includes("invalid_argument") && lower.includes("token")) return true;
	return false;
}

export async function sendFcmMessage(
	env: Env,
	token: string,
	payload: PushNotificationPayload,
): Promise<FcmSendResult> {
	const creds = getCredentials(env);
	if (!creds) return { ok: false, status: 0, invalidToken: false, error: "FCM_NOT_CONFIGURED" };

	let accessToken = await getAccessToken(env, creds);
	const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/messages:send`;
	const body = JSON.stringify(buildMessage(token, payload));

	let res = await fetch(url, {
		method: "POST",
		headers: {
			authorization: `Bearer ${accessToken}`,
			"content-type": "application/json",
		},
		body,
	});
	if (res.status === 401) {
		// Cached token may have been revoked/expired early; refresh once.
		tokenCache = null;
		accessToken = await getAccessToken(env, creds);
		res = await fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${accessToken}`,
				"content-type": "application/json",
			},
			body,
		});
	}
	const text = await res.text().catch(() => "");
	if (res.ok) return { ok: true, status: res.status, invalidToken: false };
	return {
		ok: false,
		status: res.status,
		invalidToken: isInvalidTokenError(res.status, text),
		error: text.slice(0, 300),
	};
}

/** Send a notification to every native device registered for a user. Never throws. */
export async function sendFcmToUser(
	env: Env,
	userId: string,
	payload: PushNotificationPayload,
): Promise<void> {
	if (!fcmConfigured(env)) return;
	let devices: { token: string }[];
	try {
		const res = (await env.DB.prepare(
			"SELECT token FROM push_devices WHERE user_id = ?",
		)
			.bind(userId)
			.all()) as unknown as { results: { token: string }[] };
		devices = res.results ?? [];
	} catch (e) {
		console.error("FCM device lookup failed", e);
		return;
	}
	for (const device of devices) {
		try {
			const result = await sendFcmMessage(env, device.token, payload);
			if (!result.ok) {
				if (result.invalidToken) {
					await env.DB.prepare("DELETE FROM push_devices WHERE token = ?").bind(device.token).run();
				} else {
					console.error("FCM send failed", result.status, result.error ?? "");
				}
			}
		} catch (e) {
			console.error("FCM send error", e);
		}
	}
}
