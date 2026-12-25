import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { error, handleError, ok } from "../lib/response";
import {
	QURAN_AYAH_AUDIO_BASE,
	QURAN_CHAPTER_AUDIO_BASE,
	QURAN_PROVIDER,
	quranProviderGet,
	resolveQuranAyahAudioUrl,
	resolveQuranChapterAudioUrl,
} from "../lib/quran-provider";

/**
 * Public Quran recitation and audio routes.
 *
 * Local quran_reciters / quran_audio rows are used when present. Otherwise the
 * Worker fetches metadata from Quran Foundation and returns the same shapes the
 * Flutter app already expects from /quran, with absolute playable audio URLs.
 * The app never calls Quran Foundation directly.
 */
export const quranAudioRoutes = new Hono<AppEnv>();

const RECITER_COLS = "id, name, arabic_name, identifier, description, audio_base_url, is_active, created_at, updated_at";
const AUDIO_COLS = "id, reciter_id, surah_id, ayah_id, audio_url, duration_ms, start_ms, end_ms, format, created_at";
const MP3QURAN_COLS =
	"id, source_reciter_id, source_moshaf_id, name, arabic_name, style, qirat, audio_base_url, surah_total, surah_list, source_url, is_active, verified_at";
const MP3QURAN_PROVIDER = "mp3quran";

type Row = Record<string, unknown>;

function parseID(value: string): number | null {
	const n = parseInt(value, 10);
	return Number.isFinite(n) ? n : null;
}

function asRow(value: unknown): Row {
	return value !== null && typeof value === "object" ? (value as Row) : {};
}

function asRows(value: unknown): Row[] {
	return Array.isArray(value) ? value.map(asRow) : [];
}

function str(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function named(value: unknown): string | null {
	if (typeof value === "string") return value.trim() || null;
	const row = asRow(value);
	return str(row.name);
}

function positiveQuery(value: string | undefined): number | null {
	if (!value) return null;
	const n = parseInt(value, 10);
	return Number.isFinite(n) && n > 0 ? n : null;
}

function reciterName(row: Row): string {
	return str(row.reciter_name) ?? named(row.translated_name) ?? `Reciter ${String(row.id ?? "")}`.trim();
}

function normalizeAyahReciter(row: Row) {
	const id = Number(row.id);
	if (!Number.isFinite(id) || id <= 0) return null;
	const name = reciterName(row);
	const style = named(row.style);
	return {
		id,
		name,
		arabic_name: str(row.arabic_name),
		identifier: `qf_recitation_${id}`,
		description: style ? `${style} recitation` : "Quran recitation",
		audio_base_url: QURAN_AYAH_AUDIO_BASE,
		is_active: 1,
		reciter_id: Number.isFinite(Number(row.reciter_id)) ? Number(row.reciter_id) : id,
		reciter_name: name,
		style,
		translated_name: row.translated_name ?? null,
		audio_type: "ayah",
		provider: QURAN_PROVIDER,
	};
}

function normalizeChapterReciter(row: Row) {
	const id = Number(row.id);
	if (!Number.isFinite(id) || id <= 0) return null;
	const name = str(row.name) ?? named(row.translated_name) ?? `Reciter ${id}`;
	const style = named(row.style);
	const qirat = named(row.qirat);
	return {
		id,
		reciter_id: Number.isFinite(Number(row.reciter_id)) ? Number(row.reciter_id) : id,
		name,
		arabic_name: str(row.arabic_name),
		identifier: `qf_chapter_reciter_${id}`,
		description: [style, qirat].filter(Boolean).join(" · ") || "Quran recitation",
		audio_base_url: QURAN_CHAPTER_AUDIO_BASE,
		is_active: 1,
		beta: row.beta === true,
		style,
		qirat,
		translated_name: row.translated_name ?? null,
		audio_type: "chapter",
		source: "quran_foundation",
		provider: QURAN_PROVIDER,
	};
}

async function providerRecitations(env: AppEnv["Bindings"], language: string): Promise<Row[]> {
	const data = asRow(await quranProviderGet(env, "/content/api/v4/resources/recitations", { language }));
	return asRows(data.recitations ?? data.resources);
}

async function providerChapterReciters(env: AppEnv["Bindings"], language: string): Promise<Row[]> {
	const data = asRow(await quranProviderGet(env, "/content/api/v4/resources/chapter_reciters", { language }));
	return asRows(data.reciters ?? data.resources);
}

async function providerQaris(env: AppEnv["Bindings"]): Promise<Row[]> {
	const data = await quranProviderGet(env, "/content/api/v4/audio/qaris", {});
	return Array.isArray(data) ? data.map(asRow) : asRows(asRow(data).qaris ?? asRow(data).reciters);
}

function normalizeQari(row: Row) {
	const id = Number(row.id);
	if (!Number.isFinite(id) || id <= 0) return null;
	return {
		id,
		reciter_id: id,
		name: str(row.name) ?? `Qari ${id}`,
		arabic_name: str(row.arabic_name),
		identifier: `qf_qari_${id}`,
		description: str(row.description) ?? "QuranicAudio recitation",
		audio_base_url: QURAN_CHAPTER_AUDIO_BASE,
		is_active: row.home === false ? 0 : 1,
		home: row.home === true,
		format: str(row.format) ?? "mp3",
		section_id: Number.isFinite(Number(row.section_id)) ? Number(row.section_id) : null,
		audio_type: "chapter",
		provider: QURAN_PROVIDER,
	};
}

async function getMp3QuranReciter(env: AppEnv["Bindings"], id: number): Promise<Row | null> {
	const row = await env.DB.prepare(`SELECT ${MP3QURAN_COLS} FROM quran_mp3quran_reciters WHERE id = ? AND is_active = 1`)
		.bind(id)
		.first();
	return row ? asRow(row) : null;
}

async function localMp3QuranReciters(env: AppEnv["Bindings"]): Promise<Row[]> {
	const res = await env.DB.prepare(`SELECT ${MP3QURAN_COLS} FROM quran_mp3quran_reciters WHERE is_active = 1 ORDER BY name ASC`).all();
	return (res.results ?? []).map(asRow);
}

function shapeMp3QuranReciter(row: Row) {
	const id = Number(row.id);
	if (!Number.isFinite(id) || id <= 0) return null;
	const sourceReciterID = Number(row.source_reciter_id);
	const sourceMoshafID = Number(row.source_moshaf_id);
	const style = str(row.style);
	return {
		id,
		reciter_id: id,
		name: str(row.name) ?? `Qari ${id}`,
		arabic_name: str(row.arabic_name),
		identifier: `mp3quran_${sourceReciterID}_${sourceMoshafID}`,
		description: style ?? "Quran recitation",
		audio_base_url: str(row.audio_base_url),
		is_active: 1,
		beta: false,
		style,
		qirat: str(row.qirat),
		translated_name: null,
		audio_type: "chapter",
		provider: MP3QURAN_PROVIDER,
		source: MP3QURAN_PROVIDER,
		source_reciter_id: sourceReciterID,
		source_moshaf_id: sourceMoshafID,
		surah_total: Number(row.surah_total),
		source_url: str(row.source_url),
		verified_at: str(row.verified_at),
	};
}

function surahListHas(list: unknown, surahNumber: number): boolean {
	return String(list ?? "")
		.split(",")
		.map((part) => Number(part.trim()))
		.includes(surahNumber);
}

function mp3QuranChapterPayload(surah: { id: number; number: number }, reciterID: number, row: Row) {
	const base = str(row.audio_base_url);
	if (!base) return null;
	const audioURL = `${base.endsWith("/") ? base : `${base}/`}${String(surah.number).padStart(3, "0")}.mp3`;
	return {
		id: reciterID,
		surah_id: surah.id,
		surah_number: surah.number,
		reciter_id: reciterID,
		chapter_id: surah.number,
		audio_url: audioURL,
		duration_ms: null,
		file_size: null,
		format: "mp3",
		timestamps: [],
		provider: MP3QURAN_PROVIDER,
		source: MP3QURAN_PROVIDER,
		style: str(row.style),
		qirat: str(row.qirat),
		source_url: str(row.source_url),
	};
}

async function providerChapterAudio(
	env: AppEnv["Bindings"],
	reciterID: number,
	surahNumber: number,
	wantSegments: boolean,
): Promise<Row | null> {
	const params: Record<string, string> = wantSegments ? { segments: "true" } : {};
	const data = asRow(await quranProviderGet(env, `/content/api/v4/chapter_recitations/${reciterID}/${surahNumber}`, params));
	const file = asRow(data.audio_file);
	return str(file.audio_url) ? file : null;
}

function chapterAudioPayload(surah: { id: number; number: number }, reciterID: number, file: Row) {
	const url = str(file.audio_url);
	if (!url) return null;
	return {
		id: file.id ?? null,
		surah_id: surah.id,
		surah_number: surah.number,
		reciter_id: reciterID,
		chapter_id: Number(file.chapter_id ?? surah.number),
		audio_url: resolveQuranChapterAudioUrl(url),
		duration_ms: Number.isFinite(Number(file.duration)) ? Number(file.duration) : null,
		file_size: Number.isFinite(Number(file.file_size)) ? Number(file.file_size) : null,
		format: str(file.format) ?? "mp3",
		timestamps: asRows(file.timestamps),
		provider: QURAN_PROVIDER,
	};
}

async function getSurah(env: AppEnv["Bindings"], surahID: number): Promise<{ id: number; number: number; name: string } | null> {
	const row = await env.DB.prepare("SELECT id, number, name FROM quran_surahs WHERE id = ?").bind(surahID).first();
	if (!row) return null;
	const record = asRow(row);
	const id = Number(record.id);
	const number = Number(record.number);
	if (!Number.isFinite(id) || !Number.isFinite(number)) return null;
	return { id, number, name: String(record.name ?? `Surah ${number}`) };
}

async function fetchChapterRecitationFiles(
	env: AppEnv["Bindings"],
	recitationID: number,
	surahNumber: number,
): Promise<Row[]> {
	// Preferred single-call endpoint with a chapter filter.
	const data = asRow(
		await quranProviderGet(env, `/content/api/v4/quran/recitations/${recitationID}`, {
			chapter_number: String(surahNumber),
			fields: "duration",
		}),
	);
	let files = asRows(data.audio_files);
	if (files.length > 0) return files;

	// Fallback: the paginated by-chapter list (max 50 per page).
	files = [];
	for (let page = 1; page <= 10; page += 1) {
		const pageData = asRow(
			await quranProviderGet(env, `/content/api/v4/recitations/${recitationID}/by_chapter/${surahNumber}`, {
				page: String(page),
				per_page: "50",
				fields: "duration",
			}),
		);
		const batch = asRows(pageData.audio_files);
		files.push(...batch);
		const pagination = asRow(pageData.pagination);
		const totalPages = Number(pagination.total_pages ?? 0);
		const nextPage = Number(pagination.next_page ?? 0);
		if (batch.length === 0 || !Number.isFinite(nextPage) || nextPage <= page || (Number.isFinite(totalPages) && page >= totalPages)) {
			break;
		}
	}
	return files;
}

function audioDurationMs(file: Row): number {
	const seconds = Number(file.duration);
	return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;
}

// GET /quran/reciters?language=en
quranAudioRoutes.get("/reciters", async (c) => {
	try {
		const local = await c.env.DB.prepare(`SELECT ${RECITER_COLS} FROM quran_reciters WHERE is_active = 1 ORDER BY name ASC`).all();
		if ((local.results ?? []).length > 0) return ok(c, local.results);
		const language = (c.req.query("language") ?? "en").trim() || "en";
		const reciters = (await providerRecitations(c.env, language))
			.map(normalizeAyahReciter)
			.filter((item): item is NonNullable<typeof item> => item !== null);
		return ok(c, reciters);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/reciters/:id?language=en
quranAudioRoutes.get("/reciters/:id", async (c) => {
	const id = parseID(c.req.param("id"));
	if (id === null || id <= 0) return error(c, 400, "INVALID_RECITER_ID", "Invalid reciter id");
	try {
		const local = await c.env.DB.prepare(`SELECT ${RECITER_COLS} FROM quran_reciters WHERE id = ? AND is_active = 1`).bind(id).first();
		if (local) return ok(c, local);
		const language = (c.req.query("language") ?? "en").trim() || "en";
		const row = (await providerRecitations(c.env, language)).find((r) => Number(r.id) === id);
		const reciter = row ? normalizeAyahReciter(row) : null;
		if (!reciter) return error(c, 404, "NOT_FOUND", "RECITER_NOT_FOUND");
		return ok(c, reciter);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/surah/:surahID?reciter=<ayah recitation id>
quranAudioRoutes.get("/audio/surah/:surahID", async (c) => {
	const surahID = parseID(c.req.param("surahID"));
	const reciterID = positiveQuery(c.req.query("reciter"));
	if (surahID === null || surahID <= 0) return error(c, 400, "INVALID_SURAH_ID", "Invalid surah id");
	if (reciterID === null) return error(c, 400, "INVALID_RECITER_ID", "Invalid reciter id");
	try {
		const surah = await getSurah(c.env, surahID);
		if (!surah) return error(c, 404, "NOT_FOUND", "SURAH_NOT_FOUND");
		const local = await c.env.DB.prepare(`SELECT ${AUDIO_COLS} FROM quran_audio WHERE surah_id = ? AND reciter_id = ? ORDER BY ayah_id ASC`)
			.bind(surah.id, reciterID)
			.all();
		if ((local.results ?? []).length > 0) return ok(c, local.results);

		const files = await fetchChapterRecitationFiles(c.env, reciterID, surah.number);
		const ayahRows = await c.env.DB.prepare("SELECT id, ayah_number FROM quran_ayahs WHERE surah_id = ?").bind(surah.id).all();
		const byAyahNumber = new Map<number, number>();
		for (const raw of ayahRows.results ?? []) {
			const row = asRow(raw);
			const ayahNumber = Number(row.ayah_number);
			const ayahID = Number(row.id);
			if (Number.isFinite(ayahNumber) && Number.isFinite(ayahID)) byAyahNumber.set(ayahNumber, ayahID);
		}

		const audioRows = [];
		for (const file of files) {
			const verseKey = str(file.verse_key);
			const url = str(file.url);
			if (!verseKey || !url) continue;
			const parts = verseKey.split(":");
			if (parts.length !== 2 || Number(parts[0]) !== surah.number) continue;
			const ayahNumber = parseInt(parts[1], 10);
			const ayahID = byAyahNumber.get(ayahNumber);
			if (!Number.isFinite(ayahNumber) || !ayahID) continue;
			const durationMs = audioDurationMs(file);
			audioRows.push({
				id: ayahID,
				reciter_id: reciterID,
				surah_id: surah.id,
				ayah_id: ayahID,
				ayah_number: ayahNumber,
				verse_key: verseKey,
				audio_url: resolveQuranAyahAudioUrl(url),
				duration_ms: durationMs,
				start_ms: 0,
				end_ms: durationMs,
				format: "mp3",
				provider: QURAN_PROVIDER,
			});
		}
		return ok(c, audioRows);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/ayah/:ayahID?reciter=<ayah recitation id>
quranAudioRoutes.get("/audio/ayah/:ayahID", async (c) => {
	const ayahID = parseID(c.req.param("ayahID"));
	const reciterID = positiveQuery(c.req.query("reciter"));
	if (ayahID === null || ayahID <= 0) return error(c, 400, "INVALID_AYAH_ID", "Invalid ayah id");
	if (reciterID === null) return error(c, 400, "INVALID_RECITER_ID", "Invalid reciter id");
	try {
		const rawAyah = await c.env.DB.prepare(
			`SELECT qa.id, qa.surah_id, qa.ayah_number, qs.number AS surah_number
			 FROM quran_ayahs qa JOIN quran_surahs qs ON qs.id = qa.surah_id
			 WHERE qa.id = ?`,
		)
			.bind(ayahID)
			.first();
		if (!rawAyah) return error(c, 404, "NOT_FOUND", "AYAH_NOT_FOUND");
		const ayah = asRow(rawAyah);
		const local = await c.env.DB.prepare(`SELECT ${AUDIO_COLS} FROM quran_audio WHERE ayah_id = ? AND reciter_id = ?`)
			.bind(ayahID, reciterID)
			.first();
		if (local) return ok(c, local);

		const surahNumber = Number(ayah.surah_number);
		const ayahNumber = Number(ayah.ayah_number);
		const data = asRow(
			await quranProviderGet(c.env, `/content/api/v4/recitations/${reciterID}/by_ayah/${surahNumber}:${ayahNumber}`, {
				fields: "duration",
			}),
		);
		const file = asRows(data.audio_files)[0];
		const url = file ? str(file.url) : null;
		if (!file || !url) return error(c, 404, "NOT_FOUND", "AUDIO_NOT_FOUND");
		const durationMs = audioDurationMs(file);
		return ok(c, {
			id: ayahID,
			reciter_id: reciterID,
			surah_id: Number(ayah.surah_id),
			ayah_id: ayahID,
			ayah_number: ayahNumber,
			verse_key: str(file.verse_key) ?? `${surahNumber}:${ayahNumber}`,
			audio_url: resolveQuranAyahAudioUrl(url),
			duration_ms: durationMs,
			start_ms: 0,
			end_ms: durationMs,
			format: "mp3",
			provider: QURAN_PROVIDER,
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/chapter-reciters?language=en&source=all|quran_foundation|mp3quran
quranAudioRoutes.get("/audio/chapter-reciters", async (c) => {
	const source = (c.req.query("source") ?? "all").trim().toLowerCase();
	if (!["all", "quran_foundation", "mp3quran"].includes(source)) {
		return error(c, 400, "INVALID_SOURCE", "source must be all, quran_foundation or mp3quran");
	}
	try {
		const reciters: Array<ReturnType<typeof normalizeChapterReciter> | ReturnType<typeof shapeMp3QuranReciter>> = [];
		if (source === "all" || source === "quran_foundation") {
			const language = (c.req.query("language") ?? "en").trim() || "en";
			for (const row of await providerChapterReciters(c.env, language)) {
				const item = normalizeChapterReciter(row);
				if (item) reciters.push(item);
			}
		}
		if (source === "all" || source === "mp3quran") {
			for (const row of await localMp3QuranReciters(c.env)) {
				const item = shapeMp3QuranReciter(row);
				if (item) reciters.push(item);
			}
		}
		return ok(c, reciters);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/chapter/:surahID?reciter=<chapter reciter id>&segments=1
quranAudioRoutes.get("/audio/chapter/:surahID", async (c) => {
	const surahID = parseID(c.req.param("surahID"));
	const reciterID = positiveQuery(c.req.query("reciter"));
	if (surahID === null || surahID <= 0) return error(c, 400, "INVALID_SURAH_ID", "Invalid surah id");
	if (reciterID === null) return error(c, 400, "INVALID_RECITER_ID", "Invalid reciter id");
	try {
		const surah = await getSurah(c.env, surahID);
		if (!surah) return error(c, 404, "NOT_FOUND", "SURAH_NOT_FOUND");
		if (reciterID >= 100000) {
			const row = await getMp3QuranReciter(c.env, reciterID);
			if (!row) return error(c, 404, "NOT_FOUND", "RECITER_NOT_FOUND");
			if (!surahListHas(row.surah_list, surah.number)) return error(c, 404, "NOT_FOUND", "AUDIO_NOT_FOUND");
			const payload = mp3QuranChapterPayload(surah, reciterID, row);
			if (!payload) return error(c, 404, "NOT_FOUND", "AUDIO_NOT_FOUND");
			return ok(c, payload);
		}
		const wantSegments = c.req.query("segments") === "1" || c.req.query("segments") === "true";
		const file = await providerChapterAudio(c.env, reciterID, surah.number, wantSegments);
		const payload = file ? chapterAudioPayload(surah, reciterID, file) : null;
		if (!payload) return error(c, 404, "NOT_FOUND", "AUDIO_NOT_FOUND");
		return ok(c, payload);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/qaris?home=1&section_id=&q=
// Larger QuranicAudio qari catalogue (same ID space as chapter reciters).
quranAudioRoutes.get("/audio/qaris", async (c) => {
	try {
		let qaris = (await providerQaris(c.env))
			.map(normalizeQari)
			.filter((item): item is NonNullable<typeof item> => item !== null);

		const home = c.req.query("home");
		if (home === "1" || home === "true") qaris = qaris.filter((q) => q.home === true);

		const sectionID = positiveQuery(c.req.query("section_id"));
		if (sectionID !== null) qaris = qaris.filter((q) => q.section_id === sectionID);

		const q = (c.req.query("q") ?? "").trim().toLowerCase();
		if (q) {
			qaris = qaris.filter((item) => `${item.name} ${item.arabic_name ?? ""}`.toLowerCase().includes(q));
		}
		return ok(c, qaris);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/qaris/:id
quranAudioRoutes.get("/audio/qaris/:id", async (c) => {
	const id = parseID(c.req.param("id"));
	if (id === null || id <= 0) return error(c, 400, "INVALID_RECITER_ID", "Invalid reciter id");
	try {
		const row = (await providerQaris(c.env)).find((r) => Number(r.id) === id);
		const qari = row ? normalizeQari(row) : null;
		if (!qari) return error(c, 404, "NOT_FOUND", "RECITER_NOT_FOUND");
		return ok(c, qari);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/audio/qaris/:id/chapter/:surahID?segments=1
quranAudioRoutes.get("/audio/qaris/:id/chapter/:surahID", async (c) => {
	const reciterID = parseID(c.req.param("id"));
	const surahID = parseID(c.req.param("surahID"));
	if (reciterID === null || reciterID <= 0) return error(c, 400, "INVALID_RECITER_ID", "Invalid reciter id");
	if (surahID === null || surahID <= 0) return error(c, 400, "INVALID_SURAH_ID", "Invalid surah id");
	try {
		const surah = await getSurah(c.env, surahID);
		if (!surah) return error(c, 404, "NOT_FOUND", "SURAH_NOT_FOUND");
		const wantSegments = c.req.query("segments") === "1" || c.req.query("segments") === "true";
		const file = await providerChapterAudio(c.env, reciterID, surah.number, wantSegments);
		const payload = file ? chapterAudioPayload(surah, reciterID, file) : null;
		if (!payload) return error(c, 404, "NOT_FOUND", "AUDIO_NOT_FOUND");
		return ok(c, payload);
	} catch (e) {
		return handleError(c, e);
	}
});
