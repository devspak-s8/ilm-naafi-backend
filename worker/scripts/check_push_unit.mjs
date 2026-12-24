/**
 * Unit checks for the native FCM push sender. No network or Cloudflare account:
 * OAuth/FCM HTTP calls are mocked and an ephemeral RSA key is used.
 *
 *   node scripts/check_push_unit.mjs
 */
import { build } from "esbuild";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const workerRoot = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "ilm-push-unit-"));
const outfile = join(tmp, "fcm.mjs");

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
	if (cond) {
		passed += 1;
		console.log(`PASS  ${name}${detail ? "  " + detail : ""}`);
	} else {
		failed += 1;
		console.log(`FAIL  ${name}${detail ? "  " + detail : ""}`);
	}
}

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

function mockFetch(responses) {
	const calls = [];
	globalThis.fetch = async (url, init = {}) => {
		calls.push({ url: String(url), init });
		const item = responses.shift();
		if (!item) throw new Error("unexpected fetch " + url);
		if (item.throws) throw item.throws;
		return {
			ok: item.ok ?? true,
			status: item.status ?? 200,
			text: async () => item.text ?? "",
		};
	};
	return calls;
}

try {
	await build({
		entryPoints: [join(workerRoot, "src/lib/fcm.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile,
		logLevel: "silent",
	});
	const fcm = await import(pathToFileURL(outfile).href);
	const env = {
		FCM_PROJECT_ID: "ilm-naafi-test",
		FCM_CLIENT_EMAIL: "firebase-adminsdk@ilm-naafi-test.iam.gserviceaccount.com",
		FCM_PRIVATE_KEY: privatePem,
	};
	const payload = {
		type: "prayer_alert",
		title: "Asr in 30 minutes",
		body: "Asr is at 15:45.",
		data: { prayer: "asr", kind: "before", date: "2026-12-23", timezone: "Africa/Lagos", numeric: 30 },
		channel: "prayer_before",
		sound: "salah_before.caf",
		androidSound: "salah_before",
		route: "/prayer",
	};

	check("fcmConfigured false without credentials", fcm.fcmConfigured({}) === false);
	check("fcmConfigured true with separate secrets", fcm.fcmConfigured(env) === true);
	check(
		"fcmConfigured true with full service-account JSON",
		fcm.fcmConfigured({
			FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
				project_id: "p",
				client_email: "e@example.com",
				private_key: privatePem,
			}),
		}) === true,
	);

	const calls = mockFetch([
		{ text: JSON.stringify({ access_token: "oauth-token-1", expires_in: 3600 }) },
		{ text: JSON.stringify({ name: "projects/ilm-naafi-test/messages/1" }) },
	]);
	const first = await fcm.sendFcmMessage(env, "device-token-1", payload);
	check("send succeeds", first.ok === true && first.invalidToken === false);
	check("two calls: oauth then fcm", calls.length === 2);
	check("oauth URL", calls[0].url === "https://oauth2.googleapis.com/token");
	const oauthBody = String(calls[0].init.body);
	check("oauth jwt-bearer grant", oauthBody.includes("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer") && oauthBody.includes("assertion="));
	const jwt = decodeURIComponent(oauthBody.split("assertion=")[1] || "");
	const [h, p] = jwt.split(".");
	const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
	const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
	check("jwt RS256", header.alg === "RS256" && header.typ === "JWT");
	check("jwt claims", claims.iss === env.FCM_CLIENT_EMAIL && claims.scope.includes("firebase.messaging") && claims.aud === "https://oauth2.googleapis.com/token");
	check(
		"fcm URL and auth",
		calls[1].url === "https://fcm.googleapis.com/v1/projects/ilm-naafi-test/messages:send" &&
			calls[1].init.headers.authorization === "Bearer oauth-token-1",
	);
	const msg = JSON.parse(calls[1].init.body).message;
	check("notification title/body", msg.notification.title === payload.title && msg.notification.body === payload.body);
	check("data values are strings", msg.data.prayer === "asr" && msg.data.kind === "before" && msg.data.numeric === "30" && msg.data.type === "prayer_alert");
	check("android channel/sound", msg.android.notification.channel_id === "prayer_before" && msg.android.notification.sound === "salah_before");
	check("apns custom sound", msg.apns.payload.aps.sound === "salah_before.caf");
	check("route carried", msg.data.route === "/prayer");

	const calls2 = mockFetch([{ text: JSON.stringify({ name: "projects/x/messages/2" }) }]);
	const second = await fcm.sendFcmMessage(env, "device-token-2", payload);
	check("second send reuses cached oauth token", second.ok && calls2.length === 1 && calls2[0].url.includes("messages:send"));

	const calls3 = mockFetch([
		{ status: 404, ok: false, text: JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }) },
	]);
	const invalid = await fcm.sendFcmMessage(env, "device-token-bad", payload);
	check("invalid token flagged", invalid.ok === false && invalid.invalidToken === true && calls3.length === 1);

	// sendFcmToUser prunes invalid tokens
	const dbCalls = [];
	const mockEnv = {
		...env,
		DB: {
			prepare(sql) {
				const entry = { sql, binds: [] };
				const stmt = {
					bind(...args) {
						entry.binds = args;
						return stmt;
					},
					async all() {
						dbCalls.push(entry);
						return { results: [{ token: "device-token-bad" }] };
					},
					async run() {
						dbCalls.push(entry);
						return { success: true };
					},
				};
				return stmt;
			},
		},
	};
	mockFetch([
		{ status: 404, ok: false, text: JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }) },
	]);
	await fcm.sendFcmToUser(mockEnv, "user-1", payload);
	const deleteCall = dbCalls.find((x) => x.sql.startsWith("DELETE FROM push_devices"));
	check("invalid device token pruned", !!deleteCall && deleteCall.binds[0] === "device-token-bad");
} catch (e) {
	failed += 1;
	console.error("FAIL  unexpected error", e);
} finally {
	rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
