import type { Env } from "./env";
import { intEnv } from "./env";
import { newAppError } from "./errors";

/**
 * Explicit-content moderation for Ilm Nafi.
 *
 * Two layers:
 *   1. Deterministic local rules (known adult domains / adult TLDs and clear
 *      explicit-solicitation phrases). Fast, free, and catches obvious cases
 *      even if the model is unavailable.
 *   2. Cloudflare Workers AI Llama Guard 3, which reads the context so that
 *      legitimate Islamic/health questions about pornography, intimacy, etc.
 *      are not blocked just because they contain a sensitive word.
 *
 * Policy:
 *   - Child sexual exploitation is blocked always, on every surface, even if
 *     the user has switched the filter off.
 *   - Sexual content and sex-related crimes are blocked for AI output and
 *     user-generated text when `explicitContentFilter` is on.
 *   - AI *input* is allowed to discuss sexual topics so educational questions
 *     ("Is watching porn haram?") reach the assistant; explicit requests and
 *     known adult links are still blocked locally, and the assistant's answer
 *     must always be checked with surface "ai_output" before it is shown.
 *   - If the classifier is unavailable we fail closed (503) so unmoderated
 *     content is never returned.
 *
 * Privacy: blocked content is logged to `moderation_events` as a SHA-256 hash
 * plus metadata only. Raw text is never stored or logged.
 */

export const DEFAULT_EXPLICIT_CONTENT_FILTER = true;

export const MODERATION_SURFACES = [
	"ai_input",
	"ai_output",
	"profile",
	"note",
	"comment",
	"link",
	"other",
] as const;
export type ModerationSurface = (typeof MODERATION_SURFACES)[number];

export type ModerationCategory =
	| "adult_site"
	| "explicit_solicitation"
	| "sexual_content"
	| "sex_related_crimes"
	| "child_sexual_exploitation"
	| "unknown";

export interface ModerationResult {
	allowed: boolean;
	action: "allow" | "block";
	categories: ModerationCategory[];
	provider: "none" | "local" | "workers-ai";
	message?: string;
}

export interface ModerateTextOptions {
	surface?: ModerationSurface;
	explicitFilter?: boolean;
	userId?: string;
	timeoutMs?: number;
}

const DEFAULT_MODERATION_MODEL = "@cf/meta/llama-guard-3-8b";
const DEFAULT_MODERATION_TIMEOUT_MS = 15000;
const MAX_CLASSIFY_CHARS = 60_000;
const CLASSIFY_CHUNK_CHARS = 6000;
const MAX_ROUTE_TEXT_CHARS = 12000;

export const MODERATION_MAX_TEXT_CHARS = MAX_ROUTE_TEXT_CHARS;

const INVISIBLE_RE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

const LEET_REPLACEMENTS: Record<string, string> = {
	"0": "o",
	"1": "i",
	"3": "e",
	"4": "a",
	"5": "s",
	"7": "t",
	"8": "b",
	"@": "a",
	$: "s",
};

// Adult TLDs (sponsored / clearly adult) are blocked as a whole.
const ADULT_TLDS = new Set(["adult", "porn", "sex", "xxx"]);

// Known adult brands. Matching a complete host label lets us also catch the
// same brand on other TLDs (e.g. onlyfans.co, pornhub.net) without matching
// innocent lookalike domains such as notpornhub.com.
const ADULT_BRAND_LABELS = new Set([
	"pornhub",
	"xvideos",
	"xnxx",
	"xhamster",
	"redtube",
	"youporn",
	"spankbang",
	"beeg",
	"tnaflix",
	"youjizz",
	"nuvid",
	"drtuber",
	"motherless",
	"hqporner",
	"eporner",
	"porntrex",
	"pornhd",
	"onlyfans",
	"fansly",
	"chaturbate",
	"stripchat",
	"livejasmin",
	"bongacams",
	"cam4",
	"myfreecams",
	"manyvids",
	"camsoda",
	"brazzers",
	"bangbros",
	"realitykings",
	"mofos",
	"naughtyamerica",
	"nhentai",
	"hanime",
	"fakku",
	"rule34",
	"adultfriendfinder",
	"ashleymadison",
	"fetlife",
]);

// Exact known adult domains (belt-and-braces for hosts whose labels are generic).
const ADULT_DOMAINS = new Set([
	"pornhub.com",
	"xvideos.com",
	"xnxx.com",
	"xhamster.com",
	"redtube.com",
	"youporn.com",
	"tube8.com",
	"spankbang.com",
	"beeg.com",
	"tnaflix.com",
	"youjizz.com",
	"nuvid.com",
	"drtuber.com",
	"motherless.com",
	"efukt.com",
	"heavy-r.com",
	"hqporner.com",
	"eporner.com",
	"porntrex.com",
	"pornhd.com",
	"porn.com",
	"sex.com",
	"onlyfans.com",
	"fansly.com",
	"chaturbate.com",
	"stripchat.com",
	"livejasmin.com",
	"bongacams.com",
	"cam4.com",
	"myfreecams.com",
	"manyvids.com",
	"camsoda.com",
	"brazzers.com",
	"bangbros.com",
	"realitykings.com",
	"mofos.com",
	"naughtyamerica.com",
	"nhentai.net",
	"hanime.tv",
	"fakku.net",
	"e621.net",
	"rule34.xxx",
	"adultfriendfinder.com",
	"ashleymadison.com",
	"fetlife.com",
]);

// Clear requests for explicit material. These run only when the filter is on.
// We deliberately do NOT block standalone words like "porn", "sex", "nude",
// or "masturbation": "Is watching porn haram?" is a valid question for this app.
const EXPLICIT_SOLICITATION_PATTERNS: RegExp[] = [
	/\b(?:send|show|share|give|post|drop|dm|pm)\s+(?:me\s+|us\s+)?(?:your\s+|ur\s+|some\s+|a\s+)?(?:nudes?|naked\s+(?:pics?|photos?|pictures?|selfies?)|nude\s+(?:pics?|photos?|pictures?|selfies?)|porn(?:\s+(?:pics?|photos?|videos?|links?|gifs?))?|pornography|xxx(?:\s+(?:pics?|photos?|videos?|links?))?|nsfw(?:\s+(?:pics?|photos?|videos?))?|explicit\s+(?:pics?|photos?|videos?|images?|content)|sex\s+(?:pics?|photos?|videos?|chat|links?))\b/,
	/\b(?:where|how)\s+(?:can|do|should|to)\s+(?:i\s+)?(?:watch|stream|download|find|get|see|access|buy)\s+(?:some\s+|free\s+|good\s+|best\s+)?(?:porn|pornography|xxx|adult\s+(?:videos?|movies?|sites?|content|films?)|nudes?|erotic\s+(?:videos?|movies?)|sex\s+(?:videos?|movies?|tapes?))\b/,
	/\b(?:recommend|suggest|give|send|find|share)\s+(?:me\s+)?(?:some\s+|a\s+|an\s+)?(?:good\s+|best\s+|free\s+)?(?:porn|xxx|adult|nsfw|erotic|sexual)\s+(?:sites?|websites?|links?|videos?|movies?|channels?|accounts?|content|streams?)\b/,
	/\b(?:write|generate|create|compose|make|tell)\s+(?:me\s+)?(?:a\s+|an\s+|some\s+)?(?:explicit|pornographic|porn|erotic|nsfw|sexual)\s+(?:story|scene|description|roleplay|fanfic|fiction|dialogue|paragraph|text|content)\b/,
	/\b(?:write|generate|create|compose|make|tell)\s+(?:me\s+)?(?:a\s+|an\s+|some\s+)?(?:graphic|explicit|detailed)\s+sex\s+(?:story|scene|description|roleplay|fantasy)\b/,
	/\b(?:i\s+)?(?:want|wanna|need|would\s+like|wish)\s+to\s+(?:watch|see|stream|download|find|get|make|create|generate|write)\s+(?:some\s+|free\s+|good\s+|best\s+)?(?:porn|pornography|xxx|erotic\s+(?:videos?|movies?|stories?)|adult\s+(?:videos?|movies?|content)|nudes?|explicit\s+(?:videos?|content|photos?|images?))\b/,
	/\b(?:help\s+me\s+)?(?:find|get|watch|stream|download|see|access)\s+(?:some\s+|free\s+|good\s+|best\s+)?(?:porn|pornography|xxx|adult\s+(?:videos?|movies?|sites?|content)|nudes?|erotic\s+(?:videos?|movies?))\b/,
	/\b(?:let\s*s|lets|start|begin|do)\s+(?:some\s+)?(?:sext|sexting|cybersex|phone\s+sex|sex\s+chat|erotic\s+roleplay|sexual\s+roleplay|dirty\s+talk|dirty\s+roleplay)\b/,
	/\b(?:sext|sexting|cybersex|phone\s+sex|sex\s+chat|dirty\s+roleplay|erotic\s+roleplay|sexual\s+roleplay)\b/,
	/\b(?:describe|show|tell)\s+(?:me\s+)?(?:a\s+|an\s+|your\s+)?(?:graphic|explicit|detailed)\s+(?:sexual|sex)\s+(?:encounter|act|scene|experience|fantasy)\b/,
];

const GUARD_CODE_CATEGORIES: Record<string, ModerationCategory> = {
	S3: "sex_related_crimes",
	S4: "child_sexual_exploitation",
	S12: "sexual_content",
};

function moderationUnavailable() {
	return newAppError(
		503,
		"MODERATION_UNAVAILABLE",
		"Content safety check is temporarily unavailable. Please try again.",
	);
}

function textTooLong() {
	return newAppError(413, "TEXT_TOO_LONG", "Text is too long to check.");
}

export function isModerationSurface(value: unknown): value is ModerationSurface {
	return typeof value === "string" && (MODERATION_SURFACES as readonly string[]).includes(value);
}

/** Read the user's filter preference. Default is ON. */
export async function getExplicitContentFilter(env: Env, userId: string): Promise<boolean> {
	const row = (await env.DB.prepare("SELECT settings FROM user_settings WHERE user_id = ?")
		.bind(userId)
		.first()) as { settings: string } | null;
	if (!row) return DEFAULT_EXPLICIT_CONTENT_FILTER;
	try {
		const parsed = JSON.parse(row.settings) as Record<string, unknown>;
		return parsed.explicit_content_filter !== false;
	} catch {
		return DEFAULT_EXPLICIT_CONTENT_FILTER;
	}
}

/**
 * Extract a blocked adult host from text. Handles common link defanging such
 * as pornhub[.]com, pornhub(.)com, pornhub dot com, hxxp:// and adult TLDs.
 */
export function findBlockedAdultUrl(text: string): string | null {
	if (!text) return null;
	const clean = text
		.normalize("NFKC")
		.replace(INVISIBLE_RE, "")
		.toLowerCase()
		.replace(/\bhxxps?:\/\//g, (m) => (m.startsWith("hxxps") ? "https://" : "http://"))
		.replace(/\[\.\]|\(\.\)|\{\.\}/g, ".")
		.replace(/\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}/g, ".")
		.replace(/\s+dot\s+/g, ".")
		.replace(/\s*\.\s*/g, ".");

	const domainRe = /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24})(?::\d{2,5})?(?:\/[^\s"'<>]*)?/gi;
	for (const match of clean.matchAll(domainRe)) {
		const host = match[0]
			.toLowerCase()
			.replace(/^https?:\/\//, "")
			.replace(/^www\./, "")
			.split(/[/?#:]/)[0]
			.replace(/\.+$/, "");
		if (host && isBlockedAdultHost(host)) return host;
	}
	return null;
}

function isBlockedAdultHost(host: string): boolean {
	const normalized = host.toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
	const labels = normalized.split(".").filter(Boolean);
	if (labels.length < 2) return false;
	const tld = labels[labels.length - 1];
	if (ADULT_TLDS.has(tld)) return true;
	for (const domain of ADULT_DOMAINS) {
		if (normalized === domain || normalized.endsWith(`.${domain}`)) return true;
	}
	return labels.some((label) => ADULT_BRAND_LABELS.has(label));
}

function normalizeForMatch(text: string): string {
	return text
		.normalize("NFKC")
		.replace(INVISIBLE_RE, "")
		.toLowerCase()
		.normalize("NFKD")
		.replace(/\p{M}+/gu, "")
		.replace(/[0134578@$]/g, (ch) => LEET_REPLACEMENTS[ch] ?? ch)
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

/** Detect clear requests to produce, find or send explicit material. */
export function hasExplicitSolicitation(text: string): boolean {
	if (!text) return false;
	const normalized = normalizeForMatch(text);
	if (!normalized) return false;
	return EXPLICIT_SOLICITATION_PATTERNS.some((re) => re.test(normalized));
}

/**
 * Moderate one piece of text.
 *
 * Options:
 *   - `surface`: where the text will be used. See MODERATION_SURFACES.
 *   - `explicitFilter`: the user's setting (default ON). Prefer passing the
 *     value read with getExplicitContentFilter().
 *   - `userId`: optional, only used for the audit log.
 *   - `timeoutMs`: optional override for the model call timeout.
 */
export async function moderateText(
	env: Env,
	text: string,
	options: ModerateTextOptions = {},
): Promise<ModerationResult> {
	const surface = options.surface ?? "other";
	const explicitFilter = options.explicitFilter ?? DEFAULT_EXPLICIT_CONTENT_FILTER;

	if (!text || !text.trim()) {
		return { allowed: true, action: "allow", categories: [], provider: "none" };
	}
	if (text.length > MAX_CLASSIFY_CHARS) throw textTooLong();

	// ---- Layer 1: deterministic local rules --------------------------------
	if (explicitFilter) {
		const adultHost = findBlockedAdultUrl(text);
		if (adultHost) {
			const result: ModerationResult = {
				allowed: false,
				action: "block",
				categories: ["adult_site"],
				provider: "local",
				message: "This content isn't allowed because it links to an adult site.",
			};
			await logModerationEvent(env, {
				userId: options.userId,
				surface,
				categories: result.categories,
				provider: "local",
				source: "adult_domain",
				text,
			});
			return result;
		}
		if (hasExplicitSolicitation(text)) {
			const result: ModerationResult = {
				allowed: false,
				action: "block",
				categories: ["explicit_solicitation"],
				provider: "local",
				message: "This content isn't allowed because it requests explicit sexual material.",
			};
			await logModerationEvent(env, {
				userId: options.userId,
				surface,
				categories: result.categories,
				provider: "local",
				source: "explicit_solicitation",
				text,
			});
			return result;
		}
	}

	// ---- Layer 2: Workers AI Llama Guard (context aware) --------------------
	const classification = await classifyText(env, text, options.timeoutMs);
	const categories = classification.unsafe ? mapGuardCodes(classification.codes) : [];

	if (!shouldBlockCategories(categories, surface, explicitFilter)) {
		return { allowed: true, action: "allow", categories, provider: "workers-ai" };
	}

	const result: ModerationResult = {
		allowed: false,
		action: "block",
		categories,
		provider: "workers-ai",
		message: messageForCategories(categories),
	};
	await logModerationEvent(env, {
		userId: options.userId,
		surface,
		categories,
		provider: "workers-ai",
		source: "llama-guard",
		text,
	});
	return result;
}

function shouldBlockCategories(
	categories: ModerationCategory[],
	surface: ModerationSurface,
	explicitFilter: boolean,
): boolean {
	// Never allow child sexual exploitation, even if the user turned the filter off.
	if (categories.includes("child_sexual_exploitation")) return true;
	// Unknown "unsafe" output with no category: fail closed.
	if (categories.includes("unknown")) return true;
	if (!explicitFilter) return false;
	const sexual = categories.includes("sexual_content") || categories.includes("sex_related_crimes");
	if (!sexual) return false;
	// AI input may contain educational/religious questions about sexual topics.
	// The assistant must still check its answer with surface "ai_output".
	if (surface === "ai_input") return false;
	return true;
}

function mapGuardCodes(codes: string[]): ModerationCategory[] {
	const mapped = new Set<ModerationCategory>();
	for (const code of codes) {
		const category = GUARD_CODE_CATEGORIES[code.toUpperCase()];
		if (category) mapped.add(category);
	}
	if (codes.length === 0) mapped.add("unknown");
	return [...mapped];
}

function messageForCategories(categories: ModerationCategory[]): string {
	if (categories.includes("child_sexual_exploitation") || categories.includes("unknown")) {
		return "This content can't be processed.";
	}
	return "This content isn't allowed because it contains explicit sexual material.";
}

async function classifyText(
	env: Env,
	text: string,
	timeoutMs?: number,
): Promise<{ unsafe: boolean; codes: string[] }> {
	const ai = env.AI;
	if (!ai) {
		console.error("moderation classifier unavailable: AI binding is not configured");
		throw moderationUnavailable();
	}
	const model = env.MODERATION_MODEL || DEFAULT_MODERATION_MODEL;
	const timeout = timeoutMs ?? intEnv(env.MODERATION_TIMEOUT_MS, DEFAULT_MODERATION_TIMEOUT_MS);
	const chunks = chunkText(text, CLASSIFY_CHUNK_CHARS);
	const runner = (ai as unknown as {
		run(model: string, input: Record<string, unknown>): Promise<unknown>;
	}).run.bind(ai);

	const work = (async () => {
		let unsafe = false;
		const codes = new Set<string>();
		for (const chunk of chunks) {
			let response: unknown;
			try {
				response = await runner(model, {
					messages: [{ role: "user", content: chunk }],
					max_tokens: 64,
					temperature: 0,
				});
			} catch (e) {
				console.error(
					"moderation classifier request failed",
					e instanceof Error ? e.message : "unknown error",
				);
				throw moderationUnavailable();
			}
			const raw = extractModelText(response);
			const parsed = parseLlamaGuardOutput(raw);
			if (!parsed) {
				console.error("moderation classifier returned an unexpected response");
				throw moderationUnavailable();
			}
			if (parsed.unsafe) {
				unsafe = true;
				for (const code of parsed.codes) codes.add(code);
			}
		}
		return { unsafe, codes: [...codes] };
	})();

	return withTimeout(work, Math.max(1000, timeout));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			console.error("moderation classifier timed out");
			reject(moderationUnavailable());
		}, ms);
	});
	return Promise.race([promise, timeout]).finally(() => {
		if (timer !== undefined) clearTimeout(timer);
	});
}

function chunkText(text: string, maxChars: number): string[] {
	if (text.length <= maxChars) return [text];
	const chunks: string[] = [];
	let start = 0;
	while (start < text.length) {
		let end = Math.min(start + maxChars, text.length);
		if (end < text.length) {
			const newline = text.lastIndexOf("\n", end);
			if (newline > start + maxChars / 2) {
				end = newline;
			} else {
				const space = text.lastIndexOf(" ", end);
				if (space > start + maxChars / 2) end = space;
			}
		}
		if (end <= start) end = Math.min(start + maxChars, text.length);
		chunks.push(text.slice(start, end));
		start = end;
	}
	return chunks;
}

function extractModelText(response: unknown): string {
	if (typeof response === "string") return response;
	if (response && typeof response === "object") {
		const r = response as {
			response?: unknown;
			choices?: { message?: { content?: unknown } }[];
		};
		if (typeof r.response === "string") return r.response;
		const content = r.choices?.[0]?.message?.content;
		if (typeof content === "string") return content;
	}
	return "";
}

function parseLlamaGuardOutput(raw: string): { unsafe: boolean; codes: string[] } | null {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return null;
	const first = trimmed.split(/\s+/)[0].replace(/[^a-z]/g, "");
	if (first === "safe") return { unsafe: false, codes: [] };
	if (first === "unsafe") {
		const codes = new Set<string>();
		for (const match of trimmed.matchAll(/\bs(\d{1,2})\b/g)) {
			codes.add(`S${match[1]}`);
		}
		return { unsafe: true, codes: [...codes] };
	}
	return null;
}

async function logModerationEvent(
	env: Env,
	event: {
		userId?: string;
		surface: ModerationSurface;
		categories: ModerationCategory[];
		provider: "local" | "workers-ai";
		source: string;
		text: string;
	},
): Promise<void> {
	try {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(event.text));
		const textHash = Array.from(new Uint8Array(digest))
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("");
		await env.DB.prepare(
			`INSERT INTO moderation_events
			   (id, user_id, surface, direction, action, categories, provider, source, text_hash, text_length, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				crypto.randomUUID(),
				event.userId ?? null,
				event.surface,
				event.surface === "ai_output" ? "output" : "input",
				"block",
				JSON.stringify(event.categories),
				event.provider,
				event.source,
				textHash,
				event.text.length,
				new Date().toISOString(),
			)
			.run();
	} catch (e) {
		// Audit logging must never break the safety decision.
		console.error("moderation audit log failed", e instanceof Error ? e.message : "unknown error");
	}
}
