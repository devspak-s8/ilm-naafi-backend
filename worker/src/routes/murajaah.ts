import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { intEnv } from "../lib/env";
import { AppError, newAppError } from "../lib/errors";
import { getExplicitContentFilter, moderateText } from "../lib/moderation";
import { assessMurajaah, normalizeArabic, type HeardToken, type ReferenceAyah } from "../lib/murajaah";
import { error, handleError, ok } from "../lib/response";
import { authRequired } from "../middleware/auth";
import { rateLimit } from "../middleware/rate-limit";

/**
 * Ghost Muraja'ah prototype — private/internal review endpoint.
 *
 * POST /murajaah/check
 *   multipart/form-data: audio (file), surah (1-114), optional ayah_from, ayah_to
 *   or application/json: { audio_base64, surah, ayah_from?, ayah_to? }
 *
 * The audio is transcribed by Workers AI Whisper, aligned against the local
 * Hafs ayah text in quran_ayahs (falling back to quranenc_arabic_text), and
 * returned as candidate issues for teacher review. Audio is held in memory
 * only and is never stored by this route. This is not a tajweed grade.
 */
export const murajaahRoutes = new Hono<AppEnv>();

const DEFAULT_ASR_MODEL = "@cf/openai/whisper-large-v3-turbo";
const DEFAULT_MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const HARD_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_AYAHS = 286;
const MIN_AUDIO_BYTES = 12;

async function secureTokenEqual(provided: string, expected: string): Promise<boolean> {
	const enc = new TextEncoder();
	const [a, b] = await Promise.all([
		crypto.subtle.digest("SHA-256", enc.encode(provided)),
		crypto.subtle.digest("SHA-256", enc.encode(expected)),
	]);
	const ua = new Uint8Array(a);
	const ub = new Uint8Array(b);
	let diff = 0;
	for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
	return diff === 0;
}

murajaahRoutes.use("*", async (c, next) => {
	// Private internal-demo path: a configured token can grant access to the
	// prototype without a user account. Otherwise normal Bearer auth applies.
	const expected = c.env.MURAJAAH_INTERNAL_TOKEN?.trim();
	const provided = c.req.header("X-Murajaah-Token")?.trim();
	if (expected && provided && (await secureTokenEqual(provided, expected))) {
		c.set("userId", "murajaah-internal");
		c.set("sessionId", "murajaah-internal");
		await next();
		return;
	}
	return authRequired(c, next);
});

murajaahRoutes.post("/check", rateLimit("murajaah-check", 20), async (c) => {
	try {
		const maxAudioBytes = Math.min(
			Math.max(intEnv(c.env.MURAJAAH_MAX_AUDIO_BYTES, DEFAULT_MAX_AUDIO_BYTES), 1024),
			HARD_MAX_AUDIO_BYTES,
		);
		const maxAyahs = Math.min(
			Math.max(intEnv(c.env.MURAJAAH_MAX_AYAHS, DEFAULT_MAX_AYAHS), 1),
			286,
		);

		const declaredLength = Number(c.req.header("Content-Length") ?? "");
		if (
			Number.isFinite(declaredLength) &&
			declaredLength > maxAudioBytes * 2 + 2 * 1024 * 1024
		) {
			throw audioTooLarge(maxAudioBytes);
		}

		const parsed = await parseCheckRequest(c, maxAudioBytes);
		const requested = parseRangeFields(parsed.fields);

		const surahRow = (await c.env.DB.prepare(
			`SELECT id, number, name, arabic_name, english_name, revelation_type, ayah_count
			 FROM quran_surahs WHERE number = ?`,
		)
			.bind(requested.surah)
			.first()) as
			| {
					id: number;
					number: number;
					name: string;
					arabic_name: string;
					english_name: string;
					revelation_type: string;
					ayah_count: number;
			  }
			| null;
		if (!surahRow) {
			throw newAppError(
				503,
				"QURAN_REFERENCE_UNAVAILABLE",
				"The Qur'an reference text is not available right now",
			);
		}

		const ayahCount = Number(surahRow.ayah_count);
		let ayahFrom: number;
		let ayahTo: number;
		if (requested.ayahFrom === undefined && requested.ayahTo === undefined) {
			ayahFrom = 1;
			ayahTo = ayahCount;
		} else if (requested.ayahFrom === undefined) {
			ayahFrom = 1;
			ayahTo = requested.ayahTo!;
		} else if (requested.ayahTo === undefined) {
			ayahFrom = requested.ayahFrom;
			ayahTo = requested.ayahFrom;
		} else {
			ayahFrom = requested.ayahFrom;
			ayahTo = requested.ayahTo;
		}
		if (ayahFrom < 1 || ayahTo > ayahCount || ayahFrom > ayahTo) {
			throw newAppError(
				400,
				"INVALID_AYAH_RANGE",
				`ayah range must be within 1-${ayahCount} for surah ${requested.surah}, with ayah_from <= ayah_to`,
			);
		}
		if (ayahTo - ayahFrom + 1 > maxAyahs) {
			throw newAppError(
				400,
				"AYAH_RANGE_TOO_LARGE",
				`At most ${maxAyahs} ayahs can be checked per request; split longer passages into smaller ranges.`,
			);
		}

		const ayahs = await loadReferenceAyahs(c.env, surahRow.id, requested.surah, ayahFrom, ayahTo);
		if (ayahs.length !== ayahTo - ayahFrom + 1) {
			throw newAppError(
				503,
				"QURAN_REFERENCE_UNAVAILABLE",
				"The Qur'an reference text for this range is not available right now",
			);
		}

		const ai = c.env.AI;
		if (!ai) {
			throw newAppError(503, "MURAJAAH_UNAVAILABLE", "Speech recognition is not available right now");
		}
		const model = c.env.MURAJAAH_ASR_MODEL?.trim() || DEFAULT_ASR_MODEL;
		const timeoutMs = Math.min(
			Math.max(intEnv(c.env.MURAJAAH_ASR_TIMEOUT_MS, 60_000), 5_000),
			120_000,
		);
		const initialPrompt = ayahs
			.slice(0, 3)
			.map((a) => a.text)
			.join(" ")
			.slice(0, 900);

		const runner = (ai as unknown as {
			run(model: string, input: Record<string, unknown>): Promise<unknown>;
		}).run.bind(ai);

		let raw: unknown;
		try {
			raw = await withTimeout(
				runner(model, {
					audio: bytesToBase64(parsed.audio),
					task: "transcribe",
					language: "ar",
					vad_filter: true,
					condition_on_previous_text: false,
					initial_prompt: initialPrompt,
				}),
				timeoutMs,
			);
		} catch (e) {
			if (e instanceof AppError) throw e;
			console.error("murajaah ASR failed:", e instanceof Error ? e.message : "unknown error");
			throw newAppError(503, "MURAJAAH_UNAVAILABLE", "Speech recognition is not available right now");
		}

		const asr = parseAsrResult(raw);

		// The transcript is AI-produced text; check it as ai_output before returning.
		// Llama Guard failures propagate as 503 MODERATION_UNAVAILABLE (fail closed).
		const userId = c.get("userId");
		const explicitFilter = await getExplicitContentFilter(c.env, userId);
		const moderation = await moderateText(c.env, asr.transcript, {
			surface: "ai_output",
			explicitFilter,
			userId,
		});
		if (!moderation.allowed) {
			return error(
				c,
				422,
				"CONTENT_BLOCKED",
				moderation.message ?? "This content can't be processed.",
			);
		}

		const result = assessMurajaah({
			surah: {
				number: surahRow.number,
				name: surahRow.name,
				arabic_name: surahRow.arabic_name,
				english_name: surahRow.english_name,
				ayah_count: ayahCount,
			},
			ayahFrom,
			ayahTo,
			ayahs,
			heard: asr.heard,
			transcript: asr.transcript,
			asr: {
				model,
				language: asr.language,
				languageProbability: asr.languageProbability,
				durationSeconds: asr.durationSeconds,
				confidence: asr.confidence,
			},
		});
		return ok(c, result);
	} catch (e) {
		return handleError(c, e);
	}
});

function audioTooLarge(maxBytes: number): AppError {
	return newAppError(
		413,
		"AUDIO_TOO_LARGE",
		`audio must be ${Math.floor(maxBytes / (1024 * 1024)) || 1} MB or smaller`,
	);
}

function invalidRequest(message: string): AppError {
	return newAppError(400, "INVALID_REQUEST", message);
}

interface RangeFields {
	surah?: unknown;
	ayah_from?: unknown;
	ayah_to?: unknown;
}

interface ParsedCheckRequest {
	audio: Uint8Array;
	fields: RangeFields;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickFormValue(form: FormData, name: string): unknown {
	if (!form.has(name)) return undefined;
	const value = form.get(name);
	return typeof value === "string" ? value : value ?? null;
}

function parseStrictInt(value: unknown): number | null {
	if (typeof value === "number") {
		return Number.isSafeInteger(value) ? value : null;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!/^\d{1,6}$/.test(trimmed)) return null;
		const n = Number(trimmed);
		return Number.isSafeInteger(n) ? n : null;
	}
	return null;
}

function parseRangeFields(fields: RangeFields): {
	surah: number;
	ayahFrom?: number;
	ayahTo?: number;
} {
	const surah = parseStrictInt(fields.surah);
	if (surah === null || surah < 1 || surah > 114) {
		throw newAppError(400, "INVALID_SURAH", "surah must be an integer from 1 to 114");
	}
	const optionalAyah = (value: unknown, name: string): number | undefined => {
		if (value === undefined || value === null || value === "") return undefined;
		const n = parseStrictInt(value);
		if (n === null || n < 1) {
			throw newAppError(400, "INVALID_AYAH_RANGE", `${name} must be a positive integer`);
		}
		return n;
	};
	return {
		surah,
		ayahFrom: optionalAyah(fields.ayah_from, "ayah_from"),
		ayahTo: optionalAyah(fields.ayah_to, "ayah_to"),
	};
}

async function parseCheckRequest(
	c: {
		req: {
			header(name: string): string | undefined;
			formData(): Promise<FormData>;
			json(): Promise<unknown>;
		};
	},
	maxAudioBytes: number,
): Promise<ParsedCheckRequest> {
	const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();

	if (contentType.startsWith("multipart/form-data")) {
		let form: FormData;
		try {
			form = await c.req.formData();
		} catch {
			throw invalidRequest("Invalid multipart form data");
		}
		const audioValue = form.get("audio");
		if (
			audioValue === null ||
			typeof audioValue === "string" ||
			typeof (audioValue as Blob).arrayBuffer !== "function"
		) {
			throw newAppError(400, "VALIDATION_ERROR", "audio file is required");
		}
		const file = audioValue as File;
		if (file.size === 0) {
			throw newAppError(400, "VALIDATION_ERROR", "audio file is empty");
		}
		if (file.size > maxAudioBytes) throw audioTooLarge(maxAudioBytes);
		const audio = new Uint8Array(await file.arrayBuffer());
		validateAudio(audio);
		return {
			audio,
			fields: {
				surah: pickFormValue(form, "surah") ?? pickFormValue(form, "surah_id"),
				ayah_from: pickFormValue(form, "ayah_from"),
				ayah_to: pickFormValue(form, "ayah_to"),
			},
		};
	}

	if (contentType.includes("application/json")) {
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			throw invalidRequest("Invalid JSON body");
		}
		if (!isPlainObject(body)) throw invalidRequest("Invalid JSON body");
		const audioBase64 = body.audio_base64;
		if (typeof audioBase64 !== "string" || !audioBase64.trim()) {
			throw newAppError(400, "VALIDATION_ERROR", "audio_base64 is required");
		}
		const audio = decodeBase64Audio(audioBase64, maxAudioBytes);
		validateAudio(audio);
		return {
			audio,
			fields: {
				surah: body.surah ?? body.surah_id,
				ayah_from: body.ayah_from,
				ayah_to: body.ayah_to,
			},
		};
	}

	throw newAppError(
		400,
		"UNSUPPORTED_CONTENT_TYPE",
		"Use multipart/form-data with an audio file or application/json with audio_base64",
	);
}

function decodeBase64Audio(value: string, maxBytes: number): Uint8Array {
	let b64 = value.trim();
	if (b64.startsWith("data:")) {
		const comma = b64.indexOf(",");
		if (comma < 0 || !b64.slice(0, comma).toLowerCase().includes(";base64")) {
			throw newAppError(400, "VALIDATION_ERROR", "audio_base64 must be valid base64");
		}
		b64 = b64.slice(comma + 1);
	}
	b64 = b64.replace(/\s+/g, "");
	if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 === 1) {
		throw newAppError(400, "VALIDATION_ERROR", "audio_base64 must be valid base64");
	}
	const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
	const estimatedBytes = Math.floor((b64.length * 3) / 4) - padding;
	if (estimatedBytes > maxBytes) throw audioTooLarge(maxBytes);
	const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
	let binary: string;
	try {
		binary = atob(padded);
	} catch {
		throw newAppError(400, "VALIDATION_ERROR", "audio_base64 must be valid base64");
	}
	if (binary.length > maxBytes) throw audioTooLarge(maxBytes);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

function bytesToBase64(bytes: Uint8Array): string {
	const chunk = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += chunk) {
		const end = Math.min(i + chunk, bytes.length);
		let part = "";
		for (let j = i; j < end; j++) part += String.fromCharCode(bytes[j]);
		binary += part;
	}
	return btoa(binary);
}

function validateAudio(bytes: Uint8Array): void {
	if (bytes.length < MIN_AUDIO_BYTES) {
		throw newAppError(400, "VALIDATION_ERROR", "audio file is empty or too small");
	}
	if (!detectAudioFormat(bytes)) {
		throw newAppError(
			400,
			"UNSUPPORTED_AUDIO_FORMAT",
			"Unsupported audio format; send MP3, WAV, M4A/MP4, OGG, WebM, FLAC or AAC",
		);
	}
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
	if (bytes.length < offset + text.length) return false;
	for (let i = 0; i < text.length; i++) {
		if (bytes[offset + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

function detectAudioFormat(bytes: Uint8Array): string | null {
	if (asciiAt(bytes, 0, "ID3")) return "mp3";
	if (asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WAVE")) return "wav";
	if (bytes.length >= 12 && asciiAt(bytes, 4, "ftyp")) return "m4a";
	if (asciiAt(bytes, 0, "OggS")) return "ogg";
	if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
		return "webm";
	}
	if (asciiAt(bytes, 0, "fLaC")) return "flac";
	// MPEG audio frame sync (MP3) or ADTS AAC frame sync.
	if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "mpeg-audio";
	return null;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

interface ParsedAsr {
	transcript: string;
	heard: HeardToken[];
	language?: string;
	languageProbability?: number;
	durationSeconds?: number;
	confidence: number;
}

function parseAsrResult(raw: unknown): ParsedAsr {
	const r = isPlainObject(raw) ? raw : {};
	let transcript = typeof r.text === "string" ? r.text.trim() : "";
	const segments = Array.isArray(r.segments) ? r.segments : [];
	const heard: HeardToken[] = [];
	let weightedLogprob = 0;
	let weight = 0;
	let segmentLogprob = 0;
	let segmentCount = 0;

	if (!transcript) {
		const parts: string[] = [];
		for (const seg of segments) {
			if (isPlainObject(seg) && typeof seg.text === "string") parts.push(seg.text);
		}
		transcript = parts.join(" ").trim();
	}

	for (const seg of segments) {
		if (!isPlainObject(seg)) continue;
		const segLogprob = finiteNumber(seg.avg_logprob);
		if (segLogprob !== undefined) {
			segmentLogprob += segLogprob;
			segmentCount += 1;
		}
		const words = Array.isArray(seg.words) ? seg.words : [];
		for (const w of words) {
			if (!isPlainObject(w) || typeof w.word !== "string") continue;
			const normalized = normalizeArabic(w.word);
			if (!normalized) continue;
			const start = finiteNumber(w.start);
			const end = finiteNumber(w.end);
			const token: HeardToken = {
				word: w.word.trim(),
				normalized,
			};
			if (start !== undefined) token.start = start;
			if (end !== undefined) token.end = end;
			if (segLogprob !== undefined) token.avgLogprob = segLogprob;
			heard.push(token);
			if (segLogprob !== undefined) {
				weightedLogprob += segLogprob;
				weight += 1;
			}
		}
	}

	if (heard.length === 0 && transcript) {
		for (const rawWord of transcript.split(/\s+/)) {
			const normalized = normalizeArabic(rawWord);
			if (!normalized) continue;
			heard.push({ word: rawWord.trim(), normalized });
		}
	}

	const info = isPlainObject(r.transcription_info) ? r.transcription_info : {};
	const language = typeof info.language === "string" ? info.language : undefined;
	const languageProbability = finiteNumber(info.language_probability);
	const durationSeconds = finiteNumber(info.duration);

	const avgLogprob =
		weight > 0 ? weightedLogprob / weight : segmentCount > 0 ? segmentLogprob / segmentCount : undefined;
	let confidence = 0.5;
	if (avgLogprob !== undefined) {
		confidence = Math.exp(avgLogprob);
		if (!Number.isFinite(confidence)) confidence = 0.5;
		confidence = Math.min(1, Math.max(0, confidence));
	}

	return {
		transcript,
		heard,
		language,
		languageProbability,
		durationSeconds,
		confidence,
	};
}

async function loadReferenceAyahs(
	env: AppEnv["Bindings"],
	surahID: number,
	surahNumber: number,
	ayahFrom: number,
	ayahTo: number,
): Promise<ReferenceAyah[]> {
	const local = await env.DB.prepare(
		`SELECT ayah_number, text FROM quran_ayahs
		 WHERE surah_id = ? AND ayah_number BETWEEN ? AND ?
		 ORDER BY ayah_number ASC`,
	)
		.bind(surahID, ayahFrom, ayahTo)
		.all();
	const localRows = (local.results ?? [])
		.map((r) => ({
			ayah: Number((r as Record<string, unknown>).ayah_number),
			text: String((r as Record<string, unknown>).text ?? ""),
		}))
		.filter((a) => Number.isFinite(a.ayah) && a.text.trim().length > 0);
	if (localRows.length === ayahTo - ayahFrom + 1) return localRows;

	const fallback = await env.DB.prepare(
		`SELECT ayah, text FROM quranenc_arabic_text
		 WHERE surah = ? AND ayah BETWEEN ? AND ?
		 ORDER BY ayah ASC`,
	)
		.bind(surahNumber, ayahFrom, ayahTo)
		.all();
	return (fallback.results ?? [])
		.map((r) => ({
			ayah: Number((r as Record<string, unknown>).ayah),
			text: String((r as Record<string, unknown>).text ?? ""),
		}))
		.filter((a) => Number.isFinite(a.ayah) && a.text.trim().length > 0);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(
					() =>
						reject(
							newAppError(503, "MURAJAAH_UNAVAILABLE", "Speech recognition is not available right now"),
						),
					timeoutMs,
				);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}
