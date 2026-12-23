import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { newAppError } from "../lib/errors";
import { error, handleError, ok } from "../lib/response";

/**
 * HadeethEnc.com explained hadiths (translated matn + explanation + benefits)
 * served from the local D1 cache.
 *
 * Their terms: preserve the text verbatim, credit HadeethEnc.com clearly with
 * each hadith, keep translations free, retain version metadata and sync with
 * the latest export. Every response carries the attribution and version
 * fields. Built by scripts/import_hadeethenc.py; refreshed before each release.
 */
export const hadeethEncRoutes = new Hono<AppEnv>();

const SOURCE_COLS =
	"source_key, provider, kind, language_code, title, version, attribution, source_url, license_note, item_count, last_checked_at, imported_at";
const CATEGORY_COLS = "category_id, title, num, parent_id";
const LIST_COLS = "id, title, grade, attribution, tarteeb";
const DETAIL_COLS =
	"id, title, hadeeth, explanation, hints, hadeeth_ar, grade, attribution, tarteeb, reference, words_meanings, ar_version";

type Row = Record<string, unknown>;

function languageParam(c: { req: { query: (k: string) => string | undefined } }): string {
	return (c.req.query("language") ?? "en").trim().toLowerCase();
}

function validLanguage(language: string): boolean {
	return /^[a-z]{2,3}$/.test(language);
}

function intParam(value: string | undefined, fallback: number, min: number, max: number): number {
	const n = Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(Math.max(n, min), max);
}

function notImported() {
	return newAppError(
		503,
		"HADEETHENC_NOT_IMPORTED",
		"HadeethEnc content is not imported yet — run scripts/import_hadeethenc.py and apply the SQL",
	);
}

async function getSource(env: AppEnv["Bindings"], language: string): Promise<Row | null> {
	const source = (await env.DB.prepare(
		`SELECT ${SOURCE_COLS} FROM content_sources WHERE source_key = ?`,
	)
		.bind(`hadeethenc:${language}`)
		.first()) as Row | null;
	if (source) return source;
	const any = (await env.DB.prepare(
		"SELECT COUNT(*) AS n FROM content_sources WHERE provider = 'HadeethEnc.com'",
	).first()) as { n: number } | null;
	if (!any?.n) throw notImported();
	return null;
}

function meta(source: Row) {
	return {
		provider: source.provider,
		language: source.language_code,
		attribution: source.attribution,
		sourceUrl: source.source_url,
		title: source.title,
		version: source.version,
		itemCount: source.item_count,
		lastCheckedAt: source.last_checked_at,
	};
}

/** hints are published as a JSON array string; never drop or alter them. */
function shapeHints(value: unknown): string[] | string | null {
	if (typeof value !== "string" || value.trim() === "") return null;
	try {
		const parsed: unknown = JSON.parse(value);
		if (Array.isArray(parsed)) return parsed.map((v) => String(v));
	} catch {
		// fall through: return the raw published value
	}
	return value;
}

function pageLanguageMeta(source: Row, id: number) {
	const lang = String(source.language_code ?? "en");
	return `https://hadeethenc.com/${lang}/browse/hadith/${id}`;
}

// GET /hadeeth-enc/languages
hadeethEncRoutes.get("/languages", async (c) => {
	try {
		const res = await c.env.DB.prepare(
			`SELECT ${SOURCE_COLS} FROM content_sources WHERE provider = 'HadeethEnc.com'
			 ORDER BY language_code ASC`,
		).all();
		const rows = res.results ?? [];
		if (rows.length === 0) throw notImported();
		return ok(c, {
			languages: rows.map((r) => {
				const row = r as Row;
				return {
					language: row.language_code,
					title: row.title,
					attribution: row.attribution,
					sourceUrl: row.source_url,
					itemCount: row.item_count,
					version: row.version,
					lastCheckedAt: row.last_checked_at,
				};
			}),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadeeth-enc/categories?language=en
hadeethEncRoutes.get("/categories", async (c) => {
	const language = languageParam(c);
	if (!validLanguage(language)) return error(c, 400, "INVALID_LANGUAGE", "Invalid language code");
	try {
		const source = await getSource(c.env, language);
		if (!source) return error(c, 404, "LANGUAGE_NOT_AVAILABLE", "Language not imported");
		const res = await c.env.DB.prepare(
			`SELECT ${CATEGORY_COLS} FROM hadeethenc_categories WHERE language = ?
			 ORDER BY parent_id ASC, category_id ASC`,
		)
			.bind(language)
			.all();
		return ok(c, {
			language,
			source: meta(source),
			categories: (res.results ?? []).map((r) => {
				const row = r as Row;
				return {
					id: row.category_id,
					title: row.title,
					num: row.num,
					parentId: row.parent_id,
				};
			}),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadeeth-enc/hadeeths?language=en&category_id=&page=&per_page=
hadeethEncRoutes.get("/hadeeths", async (c) => {
	const language = languageParam(c);
	if (!validLanguage(language)) return error(c, 400, "INVALID_LANGUAGE", "Invalid language code");
	const page = intParam(c.req.query("page"), 1, 1, 1000);
	const perPage = intParam(c.req.query("per_page") ?? c.req.query("limit"), 20, 1, 50);
	const categoryRaw = (c.req.query("category_id") ?? "").trim();
	let categoryId: number | null = null;
	if (categoryRaw) {
		categoryId = Number.parseInt(categoryRaw, 10);
		if (!Number.isFinite(categoryId) || categoryId <= 0) {
			return error(c, 400, "INVALID_CATEGORY_ID", "Invalid category id");
		}
	}
	try {
		const source = await getSource(c.env, language);
		if (!source) return error(c, 404, "LANGUAGE_NOT_AVAILABLE", "Language not imported");

		let total: number;
		let rows: unknown[];
		const subCte = `WITH RECURSIVE sub(id) AS (
			SELECT category_id FROM hadeethenc_categories WHERE language = ? AND category_id = ?
			UNION
			SELECT c.category_id FROM hadeethenc_categories c
			JOIN sub ON c.parent_id = sub.id
			WHERE c.language = ?
		)`;
		if (categoryId !== null) {
			const countRow = (await c.env.DB.prepare(
				`${subCte}
				 SELECT COUNT(DISTINCT ch.hadeeth_id) AS n
				 FROM hadeethenc_category_hadeeth ch
				 JOIN sub ON sub.id = ch.category_id
				 WHERE ch.language = ?`,
			)
				.bind(language, categoryId, language, language)
				.first()) as { n: number } | null;
			total = countRow?.n ?? 0;
			const res = await c.env.DB.prepare(
				`${subCte}
				 SELECT DISTINCT ${LIST_COLS.split(", ").map((col) => `h.${col}`).join(", ")}
				 FROM hadeethenc_hadeeths h
				 JOIN hadeethenc_category_hadeeth ch
				   ON ch.language = h.language AND ch.hadeeth_id = h.id
				 JOIN sub ON sub.id = ch.category_id
				 WHERE h.language = ?
				 ORDER BY h.tarteeb ASC, h.id ASC LIMIT ? OFFSET ?`,
			)
				.bind(language, categoryId, language, language, perPage, (page - 1) * perPage)
				.all();
			rows = res.results ?? [];
		} else {
			const countRow = (await c.env.DB.prepare(
				"SELECT COUNT(*) AS n FROM hadeethenc_hadeeths WHERE language = ?",
			)
				.bind(language)
				.first()) as { n: number } | null;
			total = countRow?.n ?? 0;
			const res = await c.env.DB.prepare(
				`SELECT ${LIST_COLS} FROM hadeethenc_hadeeths WHERE language = ?
				 ORDER BY tarteeb ASC, id ASC LIMIT ? OFFSET ?`,
			)
				.bind(language, perPage, (page - 1) * perPage)
				.all();
			rows = res.results ?? [];
		}

		return ok(c, {
			language,
			categoryId,
			page,
			perPage,
			total,
			source: meta(source),
			data: rows.map((r) => {
				const row = r as Row;
				return {
					id: row.id,
					title: row.title,
					grade: row.grade,
					attribution: row.attribution,
					tarteeb: row.tarteeb,
				};
			}),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadeeth-enc/search?language=en&q=&limit=
hadeethEncRoutes.get("/search", async (c) => {
	const language = languageParam(c);
	if (!validLanguage(language)) return error(c, 400, "INVALID_LANGUAGE", "Invalid language code");
	const q = (c.req.query("q") ?? "").trim();
	if (q.length < 3) return error(c, 400, "HADEETH_QUERY_TOO_SHORT", "Search needs at least 3 characters");
	const limit = intParam(c.req.query("limit"), 20, 1, 50);
	const like = `%${q.replace(/[%_]/g, " ")}%`;
	try {
		const source = await getSource(c.env, language);
		if (!source) return error(c, 404, "LANGUAGE_NOT_AVAILABLE", "Language not imported");
		const res = await c.env.DB.prepare(
			`SELECT ${LIST_COLS} FROM hadeethenc_hadeeths
			 WHERE language = ? AND (title LIKE ? OR hadeeth LIKE ? OR explanation LIKE ?)
			 ORDER BY tarteeb ASC, id ASC LIMIT ?`,
		)
			.bind(language, like, like, like, limit)
			.all();
		return ok(c, {
			language,
			query: q,
			count: (res.results ?? []).length,
			source: meta(source),
			data: (res.results ?? []).map((r) => {
				const row = r as Row;
				return {
					id: row.id,
					title: row.title,
					grade: row.grade,
					attribution: row.attribution,
					tarteeb: row.tarteeb,
				};
			}),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadeeth-enc/hadeeths/:id?language=en
hadeethEncRoutes.get("/hadeeths/:id", async (c) => {
	const language = languageParam(c);
	if (!validLanguage(language)) return error(c, 400, "INVALID_LANGUAGE", "Invalid language code");
	const id = Number.parseInt(c.req.param("id"), 10);
	if (!Number.isFinite(id) || id <= 0) return error(c, 400, "INVALID_HADEETH_ID", "Invalid hadith id");
	try {
		const source = await getSource(c.env, language);
		if (!source) return error(c, 404, "LANGUAGE_NOT_AVAILABLE", "Language not imported");
		const row = (await c.env.DB.prepare(
			`SELECT ${DETAIL_COLS} FROM hadeethenc_hadeeths WHERE language = ? AND id = ?`,
		)
			.bind(language, id)
			.first()) as Row | null;
		if (!row) return error(c, 404, "HADEETH_NOT_FOUND", "Hadith not found in this language");
		const cats = await c.env.DB.prepare(
			`SELECT c.category_id, c.title FROM hadeethenc_categories c
			 JOIN hadeethenc_category_hadeeth ch
			   ON ch.language = c.language AND ch.category_id = c.category_id
			 WHERE ch.language = ? AND ch.hadeeth_id = ? ORDER BY c.category_id ASC`,
		)
			.bind(language, id)
			.all();
		return ok(c, {
			id: row.id,
			language,
			title: row.title,
			hadeeth: row.hadeeth,
			explanation: row.explanation,
			hints: shapeHints(row.hints),
			hadeethAr: row.hadeeth_ar,
			grade: row.grade,
			attribution: row.attribution,
			tarteeb: row.tarteeb,
			reference: row.reference ?? null,
			wordsMeanings: row.words_meanings ?? null,
			arVersion: row.ar_version,
			categories: (cats.results ?? []).map((r) => {
				const cat = r as Row;
				return { id: cat.category_id, title: cat.title };
			}),
			sourceUrl: pageLanguageMeta(source, id),
			source: meta(source),
		});
	} catch (e) {
		return handleError(c, e);
	}
});
