import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { newAppError } from "../lib/errors";
import { error, handleError, ok } from "../lib/response";

/**
 * Hadith content served from the local D1 cache.
 *
 * Sunnah.com's API terms ask integrators not to proxy their API from a production
 * app and to build their own cache instead. The cache is built offline by
 * worker/scripts/import_hadith.py (which holds the SUNNAH_API_KEY) and refreshed
 * monthly; nothing here calls their API at request time.
 */
export const hadithRoutes = new Hono<AppEnv>();

const COLLECTION_COLS =
	"name, title_en, title_ar, intro_en, total_hadith, imported_at";
const HADITH_COLS =
	"id, collection, book_number, hadith_number, arabic, english, grades, chapter_number, chapter_title_en, reference";

type Row = Record<string, unknown>;

function notImported() {
	return newAppError(
		503,
		"HADITH_NOT_IMPORTED",
		"Hadith cache is empty — run: python scripts/import_hadith.py --all, then apply the SQL",
	);
}

/** Query param parser with bounds. */
function intParam(value: string | undefined, fallback: number, min: number, max: number): number {
	const parsed = parseInt(value ?? "", 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(Math.max(parsed, min), max);
}

function shape(row: Row) {
	return {
		id: row.id,
		collection: row.collection,
		bookNumber: row.book_number,
		hadithNumber: row.hadith_number,
		reference: row.reference,
		chapterNumber: row.chapter_number,
		chapterTitle: row.chapter_title_en,
		arabic: row.arabic,
		english: row.english,
		grades: row.grades ? JSON.parse(row.grades as string) : [],
	};
}

async function countCollections(c: { env: AppEnv["Bindings"] }): Promise<number> {
	const row = (await c.env.DB.prepare(
		"SELECT COUNT(*) AS n FROM hadith_collections",
	).first()) as { n: number } | null;
	return row?.n ?? 0;
}

// GET /hadith/collections
hadithRoutes.get("/collections", async (c) => {
	try {
		if ((await countCollections(c)) === 0) throw notImported();
		const res = await c.env.DB.prepare(
			`SELECT ${COLLECTION_COLS} FROM hadith_collections ORDER BY total_hadith DESC`,
		).all();
		return ok(
			c,
			(res.results ?? []).map((r) => ({
				name: r.name,
				titleEn: r.title_en,
				titleAr: r.title_ar,
				intro: r.intro_en,
				totalHadith: r.total_hadith,
				importedAt: r.imported_at,
			})),
		);
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadith/collections/:collectionName/books?page=&limit=
hadithRoutes.get("/collections/:collectionName/books", async (c) => {
	const name = c.req.param("collectionName");
	if (!name) return error(c, 400, "INVALID_COLLECTION", "Invalid collection");
	const page = intParam(c.req.query("page"), 1, 1, 1000);
	const limit = intParam(c.req.query("limit"), 50, 1, 200);
	try {
		const total = (await c.env.DB.prepare(
			"SELECT COUNT(*) AS n FROM hadith_books WHERE collection = ?",
		)
			.bind(name)
			.first()) as { n: number } | null;
		if (!total?.n) {
			const known = (await c.env.DB.prepare(
				"SELECT COUNT(*) AS n FROM hadith_collections",
			).first()) as { n: number } | null;
			if (!known?.n) throw notImported();
			return error(c, 404, "HADITH_COLLECTION_NOT_FOUND", "Collection not imported");
		}
		const res = await c.env.DB.prepare(
			`SELECT book_number, name_en, name_ar, hadith_start, hadith_end, hadith_count
			 FROM hadith_books WHERE collection = ?
			 ORDER BY CAST(book_number AS INTEGER) ASC LIMIT ? OFFSET ?`,
		)
			.bind(name, limit, (page - 1) * limit)
			.all();
		return ok(c, {
			collection: name,
			total: total.n,
			page,
			limit,
			data: (res.results ?? []).map((r) => ({
				bookNumber: r.book_number,
				nameEn: r.name_en,
				nameAr: r.name_ar,
				hadithStart: r.hadith_start,
				hadithEnd: r.hadith_end,
				hadithCount: r.hadith_count,
			})),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadith/collections/:collectionName/books/:bookNumber/hadiths?page=&limit=
hadithRoutes.get("/collections/:collectionName/books/:bookNumber/hadiths", async (c) => {
	const name = c.req.param("collectionName");
	const book = c.req.param("bookNumber");
	if (!name || !book) return error(c, 400, "INVALID_COLLECTION", "Invalid collection or book");
	const page = intParam(c.req.query("page"), 1, 1, 500);
	const limit = intParam(c.req.query("limit"), 20, 1, 50);
	try {
		const total = (await c.env.DB.prepare(
			"SELECT COUNT(*) AS n FROM hadiths WHERE collection = ? AND book_number = ?",
		)
			.bind(name, book)
			.first()) as { n: number } | null;
		if (!total?.n) {
			const anyRow = (await c.env.DB.prepare(
				"SELECT COUNT(*) AS n FROM hadith_collections",
			).first()) as { n: number } | null;
			if (!anyRow?.n) throw notImported();
			return error(c, 404, "HADITH_BOOK_NOT_FOUND", "Book not found in the local cache");
		}
		const res = await c.env.DB.prepare(
			`SELECT ${HADITH_COLS} FROM hadiths
			 WHERE collection = ? AND book_number = ?
			 ORDER BY CAST(hadith_number AS INTEGER) ASC LIMIT ? OFFSET ?`,
		)
			.bind(name, book, limit, (page - 1) * limit)
			.all();
		return ok(c, {
			collection: name,
			bookNumber: book,
			total: total.n,
			page,
			limit,
			data: (res.results ?? []).map(shape),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadith/search?q=&collection=&page=&limit=
hadithRoutes.get("/search", async (c) => {
	const q = (c.req.query("q") ?? "").trim();
	if (q.length < 3) {
		return error(c, 400, "HADITH_QUERY_TOO_SHORT", "Search needs at least 3 characters");
	}
	const collection = (c.req.query("collection") ?? "").trim();
	const limit = intParam(c.req.query("limit"), 20, 1, 50);
	const like = `%${q.replace(/[%_]/g, " ")}%`;
	try {
		const statement = collection
			? c.env.DB.prepare(
					`SELECT ${HADITH_COLS} FROM hadiths
					 WHERE collection = ? AND (english LIKE ? OR arabic LIKE ?)
					 ORDER BY CAST(hadith_number AS INTEGER) ASC LIMIT ?`,
				).bind(collection, like, like, limit)
			: c.env.DB.prepare(
					`SELECT ${HADITH_COLS} FROM hadiths
					 WHERE english LIKE ? OR arabic LIKE ?
					 ORDER BY collection ASC, CAST(hadith_number AS INTEGER) ASC LIMIT ?`,
				).bind(like, like, limit);
		const res = await statement.all();
		return ok(c, { query: q, collection: collection || null, data: (res.results ?? []).map(shape) });
	} catch (e) {
		return handleError(c, e);
	}
});

// GET /hadith/:collectionName/:hadithNumber
hadithRoutes.get("/:collectionName/:hadithNumber", async (c) => {
	const name = c.req.param("collectionName");
	const number = c.req.param("hadithNumber");
	if (!name || !number) return error(c, 400, "INVALID_HADITH_REFERENCE", "Invalid hadith reference");
	try {
		const row = await c.env.DB.prepare(
			`SELECT ${HADITH_COLS} FROM hadiths
			 WHERE collection = ? AND hadith_number = ? LIMIT 1`,
		)
			.bind(name, number)
			.first();
		if (!row) return error(c, 404, "HADITH_NOT_FOUND", "Hadith not found");
		return ok(c, shape(row as Row));
	} catch (e) {
		return handleError(c, e);
	}
});
