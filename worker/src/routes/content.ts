import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../lib/env";
import { QURAN_PROVIDER, quranProviderGet } from "../lib/quran-provider";
import { error, handleError, ok } from "../lib/response";

// ---- provider types -----------------------------------------------------

export interface VerseQuery {
	language: string;
	words: boolean;
	translations: string;
	tafsirs: string;
	audio: number;
	page: number;
	perPage: number;
}

export interface SearchQuery {
	query: string;
	page: number;
	size: number;
	translationIds: string;
}

const PROVIDER = QURAN_PROVIDER;

// ---- routes --------------------------------------------------------------

export const contentRoutes = new Hono<AppEnv>();

function parseVerseQuery(c: Context<AppEnv>): VerseQuery {
	const page = parseInt(c.req.query("page") ?? "", 10);
	const perPage = parseInt(c.req.query("per_page") ?? "", 10);
	const audio = parseInt(c.req.query("audio") ?? "", 10);
	return {
		language: c.req.query("language") ?? "",
		words: (c.req.query("words") ?? "") === "true",
		translations: c.req.query("translations") ?? "",
		tafsirs: c.req.query("tafsirs") ?? "",
		audio: Number.isFinite(audio) ? audio : 0,
		page: Number.isFinite(page) ? page : 0,
		perPage: Number.isFinite(perPage) ? perPage : 0,
	};
}

function normalizeVerseQuery(q: VerseQuery): VerseQuery {
	return {
		...q,
		language: q.language || "en",
		page: q.page > 0 ? q.page : 1,
		perPage: Math.min(Math.max(q.perPage > 0 ? q.perPage : 20, 1), 50),
	};
}

function verseParams(q: VerseQuery): Record<string, string> {
	const params: Record<string, string> = {
		language: q.language || "en",
		words: String(q.words),
		fields: "text_uthmani,text_imlaei",
	};
	if (q.translations) params.translations = q.translations;
	if (q.tafsirs) params.tafsirs = q.tafsirs;
	if (q.audio > 0) params.audio = String(q.audio);
	if (q.page > 0) params.page = String(q.page);
	if (q.perPage > 0) params.per_page = String(q.perPage);
	return params;
}

function positiveParam(value: string): number | null {
	const n = parseInt(value, 10);
	return Number.isFinite(n) && n > 0 ? n : null;
}

// GET /api/v1/quran/chapters
contentRoutes.get("/chapters", async (c) => {
	try {
		const data = await quranProviderGet(c.env, "/content/api/v4/chapters", { language: c.req.query("language") || "en" });
		const chapters = (data as { chapters: unknown[] }).chapters ?? [];
		return ok(c, chapters.map((ch) => ({ ...(ch as object), provider: PROVIDER })));
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/chapters/:chapter
contentRoutes.get("/chapters/:chapter", async (c) => {
	const id = positiveParam(c.req.param("chapter"));
	if (id === null || id > 114) return error(c, 400, "INVALID_CHAPTER", "Invalid chapter");
	try {
		const data = await quranProviderGet(c.env, `/content/api/v4/chapters/${id}`, { language: c.req.query("language") || "en" });
		const chapter = (data as { chapter: object }).chapter;
		return ok(c, { ...chapter, provider: PROVIDER });
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/chapters/:chapter/verses
contentRoutes.get("/chapters/:chapter/verses", async (c) => {
	const id = positiveParam(c.req.param("chapter"));
	if (id === null || id > 114) return error(c, 400, "INVALID_CHAPTER", "Invalid chapter");
	try {
		const q = normalizeVerseQuery(parseVerseQuery(c));
		const data = await quranProviderGet(c.env, `/content/api/v4/verses/by_chapter/${id}`, verseParams(q));
		return ok(c, data);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/verses/:verseKey
contentRoutes.get("/verses/:verseKey", async (c) => {
	const key = c.req.param("verseKey").trim();
	if (!/^[1-9][0-9]*:[1-9][0-9]*$/.test(key)) return error(c, 400, "INVALID_VERSE_KEY", "Invalid verse key");
	try {
		const q = normalizeVerseQuery(parseVerseQuery(c));
		const data = await quranProviderGet(c.env, `/content/api/v4/verses/by_key/${encodeURIComponent(key)}`, verseParams(q));
		return ok(c, (data as { verse: object }).verse);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/juz/:juz
contentRoutes.get("/juz/:juz", async (c) => {
	const id = positiveParam(c.req.param("juz"));
	if (id === null || id > 30) return error(c, 400, "INVALID_JUZ", "Invalid juz");
	const mushaf = parseInt(c.req.query("mushaf_id") ?? "", 10);
	try {
		const params: Record<string, string> = {};
		if (Number.isFinite(mushaf) && mushaf > 0) params.mushaf = String(mushaf);
		const data = await quranProviderGet(c.env, `/content/api/v4/juzs/${id}`, params);
		return ok(c, { ...((data as { juz: object }).juz ?? {}), provider: PROVIDER });
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/pages/:page
contentRoutes.get("/pages/:page", async (c) => {
	const id = positiveParam(c.req.param("page"));
	if (id === null || id > 1000) return error(c, 400, "INVALID_PAGE", "Invalid page");
	try {
		const q = normalizeVerseQuery(parseVerseQuery(c));
		const data = await quranProviderGet(c.env, `/content/api/v4/verses/by_page/${id}`, verseParams(q));
		return ok(c, data);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/search
contentRoutes.get("/search", async (c) => {
	const query = (c.req.query("q") ?? "").trim();
	if (!query) return error(c, 400, "VALIDATION_ERROR", "INVALID_QUERY");
	let page = parseInt(c.req.query("page") ?? "", 10);
	if (!Number.isFinite(page) || page <= 0) page = 1;
	let size = parseInt(c.req.query("size") ?? "", 10);
	if (!Number.isFinite(size) || size <= 0) size = 20;
	if (size > 50) return error(c, 400, "VALIDATION_ERROR", "SEARCH_LIMIT_TOO_LARGE");
	const params: Record<string, string> = {
		mode: "advanced",
		query,
		page: String(page),
		size: String(size),
		highlight: "0",
	};
	const translationIds = c.req.query("translation_ids") ?? "";
	if (translationIds) params.translation_ids = translationIds;
	try {
		const data = (await quranProviderGet(c.env, "/api/v1/search", params)) as { result?: object; pagination?: object };
		return ok(c, { ...(data.result ?? {}), pagination: data.pagination ?? (data.result as { pagination?: object } | undefined)?.pagination });
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /api/v1/quran/resources/:resource
contentRoutes.get("/resources/:resource", async (c) => {
	const resourceType = c.req.param("resource").toLowerCase();
	if (!["translations", "tafsirs", "recitations", "chapter_reciters"].includes(resourceType)) {
		return error(c, 400, "VALIDATION_ERROR", "INVALID_RESOURCE_TYPE");
	}
	const params: Record<string, string> = {};
	const language = (c.req.query("language") ?? "").trim();
	if (language) params.language = language;
	try {
		const data = (await quranProviderGet(c.env, `/content/api/v4/resources/${encodeURIComponent(resourceType)}`, params)) as Record<string, unknown>;
		// Quran Foundation resource collections use different list keys per type:
		// recitations, reciters (chapter reciters), translations, tafsirs.
		const listKey = resourceType === "chapter_reciters" ? "reciters" : resourceType;
		const resources = (data[listKey] ?? data.resources ?? []) as object[];
		return ok(c, resources.map((r) => ({ ...r, resource_type: resourceType, provider: PROVIDER })));
	} catch (e) {
		return handleError(c, e);
	}
});