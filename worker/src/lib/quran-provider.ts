import type { Env } from "./env";
import { intEnv } from "./env";
import { newAppError } from "./errors";

/**
 * Shared client for the Quran Foundation Content API.
 *
 * The app must never call Quran Foundation directly; every provider request
 * goes through the Worker using OAuth2 client credentials stored as secrets.
 */
export const QURAN_PROVIDER = "quran_foundation";
export const QURAN_AYAH_AUDIO_BASE = "https://verses.quran.foundation/";
export const QURAN_CHAPTER_AUDIO_BASE = "https://download.quranicaudio.com/";

interface ProviderConfig {
	apiBaseURL: string;
	oauthBaseURL: string;
	clientID: string;
	clientSecret: string;
	timeoutSeconds: number;
}

let tokenCache: { token: string; expiresAt: number } | null = null;

function providerConfig(env: Env): ProviderConfig {
	const production = env.QURAN_FOUNDATION_ENV === "production";
	return {
		apiBaseURL: (env.QURAN_FOUNDATION_API_BASE_URL || (production ? "https://apis.quran.foundation" : "https://apis-prelive.quran.foundation")).replace(/\/+$/, ""),
		oauthBaseURL: (env.QURAN_FOUNDATION_OAUTH_BASE_URL || (production ? "https://oauth2.quran.foundation" : "https://prelive-oauth2.quran.foundation")).replace(/\/+$/, ""),
		clientID: env.QURAN_FOUNDATION_CLIENT_ID ?? "",
		clientSecret: env.QURAN_FOUNDATION_CLIENT_SECRET ?? "",
		timeoutSeconds: Math.max(1, intEnv(env.QURAN_PROVIDER_TIMEOUT, 15)),
	};
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutSeconds: number): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
	try {
		return await fetch(url, { ...init, signal: controller.signal });
	} finally {
		clearTimeout(timer);
	}
}

async function oauthToken(cfg: ProviderConfig): Promise<string> {
	if (tokenCache && tokenCache.expiresAt > Date.now()) return tokenCache.token;
	if (!cfg.clientID || !cfg.clientSecret) {
		throw newAppError(503, "QURAN_PROVIDER_UNAVAILABLE", "Quran Foundation credentials are not configured");
	}
	// "content search" requires QF approval for search; fall back to content-only.
	for (const scope of ["content search", "content"]) {
		const body = new URLSearchParams({ grant_type: "client_credentials", scope });
		const res = await fetchWithTimeout(
			`${cfg.oauthBaseURL}/oauth2/token`,
			{
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					authorization: `Basic ${btoa(`${cfg.clientID}:${cfg.clientSecret}`)}`,
				},
				body: body.toString(),
			},
			cfg.timeoutSeconds,
		);
		if (res.status === 400 || res.status === 401) {
			console.error(`Quran OAuth rejected scope "${scope}": ${res.status} ${await res.text().catch(() => "").then((t) => t.slice(0, 300))}`);
			continue;
		}
		if (!res.ok) throw providerStatusError(res.status);
		const data = (await res.json()) as { access_token?: string; expires_in?: number };
		if (!data.access_token) throw newAppError(502, "QURAN_PROVIDER_INVALID_RESPONSE", "token response did not contain access_token");
		const expires = data.expires_in && data.expires_in > 0 ? data.expires_in : 3600;
		tokenCache = { token: data.access_token, expiresAt: Date.now() + (expires - 60) * 1000 };
		return data.access_token;
	}
	throw newAppError(502, "QURAN_PROVIDER_UNAUTHORIZED", "OAuth token request rejected for all scopes");
}

function providerStatusError(status: number) {
	switch (status) {
		case 400:
		case 422:
			return newAppError(400, "QURAN_INVALID_REQUEST", "QURAN_INVALID_REQUEST");
		case 401:
			return newAppError(502, "QURAN_PROVIDER_UNAUTHORIZED", "QURAN_PROVIDER_UNAUTHORIZED");
		case 403:
			return newAppError(502, "QURAN_PROVIDER_FORBIDDEN", "QURAN_PROVIDER_FORBIDDEN");
		case 404:
			return newAppError(404, "QURAN_RESOURCE_NOT_FOUND", "Quran resource not found");
		case 429:
			return newAppError(429, "QURAN_PROVIDER_RATE_LIMITED", "QURAN_PROVIDER_RATE_LIMITED");
		default:
			return newAppError(503, "QURAN_PROVIDER_UNAVAILABLE", "Quran provider is unavailable");
	}
}

export async function quranProviderGet(env: Env, endpoint: string, params: Record<string, string>, authRetry = true): Promise<unknown> {
	if (env.QURAN_PROVIDER !== QURAN_PROVIDER) {
		throw newAppError(503, "QURAN_PROVIDER_UNAVAILABLE", `unsupported Quran provider "${env.QURAN_PROVIDER}"`);
	}
	const cfg = providerConfig(env);
	const token = await oauthToken(cfg);
	const qs = new URLSearchParams(params).toString();
	const url = `${cfg.apiBaseURL}${endpoint}${qs ? `?${qs}` : ""}`;
	let res = await fetchWithTimeout(
		url,
		{
			headers: {
				"x-auth-token": token,
				"x-client-id": cfg.clientID,
				accept: "application/json",
			},
		},
		cfg.timeoutSeconds,
	);
	if (res.status === 401 && authRetry) {
		tokenCache = null;
		return quranProviderGet(env, endpoint, params, false);
	}
	if (res.status === 429 || res.status >= 500) {
		await new Promise((r) => setTimeout(r, 1000));
		res = await fetchWithTimeout(
			url,
			{
				headers: {
					"x-auth-token": token,
					"x-client-id": cfg.clientID,
					accept: "application/json",
				},
			},
			cfg.timeoutSeconds,
		);
	}
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		console.error(`Quran provider ${res.status} for ${url}: ${body.slice(0, 500)}`);
		throw providerStatusError(res.status);
	}
	return res.json();
}

/**
 * Resolve Quran Foundation audio paths using the provider's documented rules:
 * absolute URLs stay as-is, protocol-relative URLs get https:, and relative
 * paths are resolved against the relevant CDN base. Never append them to
 * /content/api/v4.
 */
export function resolveQuranAudioUrl(value: string, base: string): string {
	const raw = value.trim();
	if (!raw) return raw;
	if (/^https?:\/\//i.test(raw)) return raw;
	if (raw.startsWith("//")) return `https:${raw}`;
	return new URL(raw.replace(/^\/+/, ""), base.endsWith("/") ? base : `${base}/`).toString();
}

export function resolveQuranAyahAudioUrl(value: string): string {
	return resolveQuranAudioUrl(value, QURAN_AYAH_AUDIO_BASE);
}

export function resolveQuranChapterAudioUrl(value: string): string {
	return resolveQuranAudioUrl(value, QURAN_CHAPTER_AUDIO_BASE);
}
