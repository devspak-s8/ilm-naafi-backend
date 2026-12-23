import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { newAppError } from "../lib/errors";
import { error, handleError, ok } from "../lib/response";

/**
 * QuranEnc.com translations and tafsirs served from the local D1 cache.
 *
 * Their terms: text shown verbatim and in full, with "Source: QuranEnc.com"
 * (or the credited publisher for Al-Mukhtasar / Al-Muyassar) plus the
 * publication name and version number. Every response carries that
 * attribution string. Nothing here calls QuranEnc at request time; the cache
 * is built by scripts/import_quranenc.py and refreshed before each release.
 */
export const quranEncRoutes = new Hono<AppEnv>();

const SOURCE_COLS =
	"source_key, provider, kind, language_code, title, version, attribution, source_url, license_note, item_count, last_checked_at, imported_at";

type Row = Record<string, unknown>;

function shapeSource(row: Row) {
	return {
		key: String(row.source_key ?? "").replace(/^quranenc:/, ""),
		kind: row.kind,
		language: row.language_code,
		title: row.title,
		version: row.version,
		attribution: row.attribution,
		sourceUrl: row.source_url,
		itemCount: row.item_count,
		lastCheckedAt: row.last_checked_at,
		importedAt: row.imported_at,
	};
}

function notImported() {
	return newAppError(
		503,
		"QURANENC_NOT_IMPORTED",
		"QuranEnc content is not imported yet — run scripts/import_quranenc.py and apply the SQL",
	);
}

async function ensureAnyImported(env: AppEnv["Bindings"]): Promise<void> {
	const row = (await env.DB.prepare(
		"SELECT COUNT(*) AS n FROM content_sources WHERE provider = 'QuranEnc.com'",
	).first()) as { n: number } | null;
	if (!row?.n) throw notImported();
}

function intParam(value: string | undefined, min: number, max: number): number | null {
	const n = Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(n) || n < min || n > max) return null;
	return n;
}

// GET /quran/translations?language=&kind=translation|tafsir
quranEncRoutes.get("/", async (c) => {
	try {
		const language = (c.req.query("language") ?? "").trim().toLowerCase();
		const kind = (c.req.query("kind") ?? "").trim().toLowerCase();
		if (language && !/^[a-z]{2,3}$/.test(language)) {
			return error(c, 400, "INVALID_LANGUAGE", "Invalid language code");
		}
		if (kind && kind !== "translation" && kind !== "tafsir") {
			return error(c, 400, "INVALID_KIND", "kind must be translation or tafsir");
		}
		const where: string[] = ["provider = 'QuranEnc.com'"];
		const binds: string[] = [];
		if (language) {
			where.push("language_code = ?");
			binds.push(language);
		}
		if (kind) {
			where.push("kind = ?");
			binds.push(kind);
		}
		const res = await c.env.DB.prepare(
			`SELECT ${SOURCE_COLS} FROM content_sources WHERE ${where.join(" AND ")}
			 ORDER BY language_code ASC, kind ASC, title ASC`,
		)
			.bind(...binds)
			.all();
		const sources = (res.results ?? []).map((r) => shapeSource(r as Row));
		if (sources.length === 0) await ensureAnyImported(c.env);
		return ok(c, { sources });
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/translations/:key/surahs/:surah[?withArabic=0]
quranEncRoutes.get("/:key/surahs/:surah", async (c) => {
	const key = c.req.param("key");
	if (!/^[a-z0-9_]{2,60}$/.test(key)) {
		return error(c, 400, "INVALID_TRANSLATION_KEY", "Invalid translation key");
	}
	const surah = intParam(c.req.param("surah"), 1, 114);
	if (surah === null) return error(c, 400, "INVALID_SURAH_NUMBER", "Surah must be 1-114");
	const includeArabic = c.req.query("withArabic") !== "0";
	try {
		const source = (await c.env.DB.prepare(
			`SELECT ${SOURCE_COLS} FROM content_sources WHERE source_key = ?`,
		)
			.bind(`quranenc:${key}`)
			.first()) as Row | null;
		if (!source) {
			await ensureAnyImported(c.env);
			return error(c, 404, "TRANSLATION_NOT_FOUND", "Translation not imported");
		}
		const res = await c.env.DB.prepare(
			`SELECT t.surah, t.ayah, t.text, t.footnotes, t.source_version, ar.text AS arabic
			 FROM quran_ayah_translations t
			 LEFT JOIN quranenc_arabic_text ar ON ar.surah = t.surah AND ar.ayah = t.ayah
			 WHERE t.translation_key = ? AND t.surah = ?
			 ORDER BY t.ayah ASC`,
		)
			.bind(key, surah)
			.all();
		const rows = res.results ?? [];
		if (rows.length === 0) return error(c, 404, "NOT_FOUND", "SURAH_NOT_FOUND");
		return ok(c, {
			key,
			surah,
			source: shapeSource(source),
			ayahs: rows.map((r) => {
				const row = r as Row;
				return {
					surah: row.surah,
					ayah: row.ayah,
					text: row.text,
					footnotes: row.footnotes ?? null,
					...(includeArabic ? { arabic: row.arabic ?? null } : {}),
				};
			}),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /quran/translations/:key/surahs/:surah/ayahs/:ayah
quranEncRoutes.get("/:key/surahs/:surah/ayahs/:ayah", async (c) => {
	const key = c.req.param("key");
	if (!/^[a-z0-9_]{2,60}$/.test(key)) {
		return error(c, 400, "INVALID_TRANSLATION_KEY", "Invalid translation key");
	}
	const surah = intParam(c.req.param("surah"), 1, 114);
	const ayah = intParam(c.req.param("ayah"), 1, 286);
	if (surah === null || ayah === null) {
		return error(c, 400, "VALIDATION_ERROR", "Invalid surah or ayah number");
	}
	try {
		const source = (await c.env.DB.prepare(
			`SELECT ${SOURCE_COLS} FROM content_sources WHERE source_key = ?`,
		)
			.bind(`quranenc:${key}`)
			.first()) as Row | null;
		if (!source) {
			await ensureAnyImported(c.env);
			return error(c, 404, "TRANSLATION_NOT_FOUND", "Translation not imported");
		}
		const row = (await c.env.DB.prepare(
			`SELECT t.surah, t.ayah, t.text, t.footnotes, ar.text AS arabic
			 FROM quran_ayah_translations t
			 LEFT JOIN quranenc_arabic_text ar ON ar.surah = t.surah AND ar.ayah = t.ayah
			 WHERE t.translation_key = ? AND t.surah = ? AND t.ayah = ?`,
		)
			.bind(key, surah, ayah)
			.first()) as Row | null;
		if (!row) return error(c, 404, "NOT_FOUND", "AYAH_NOT_FOUND");
		return ok(c, {
			key,
			surah,
			ayah,
			text: row.text,
			footnotes: row.footnotes ?? null,
			arabic: row.arabic ?? null,
			source: shapeSource(source),
		});
	} catch (e) {
		return handleError(c, e);
	}
});
