/**
 * Local checks for the grouped adhkar navigation and hadith topic hierarchy.
 * No network or Cloudflare account: bundled Worker + node:sqlite.
 *
 *   node scripts/check_library_navigation_local.mjs
 */
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = path.join(process.env.TEMP || process.env.TMP || ".", "ilm-library-navigation-local-out.mjs");

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
	if (cond) {
		passed++;
		console.log(`PASS  ${name}${detail ? "  " + detail : ""}`);
	} else {
		failed++;
		console.log(`FAIL  ${name}${detail ? "  " + detail : ""}`);
	}
}

function d1Adapter(db) {
	return {
		prepare(sql) {
			let args = [];
			const stmt = {
				bind(...values) {
					args = values.map((v) => (v === undefined ? null : v));
					return stmt;
				},
				async first() {
					return db.prepare(sql).get(...args) ?? null;
				},
				async all() {
					return { success: true, results: db.prepare(sql).all(...args) };
				},
				async run() {
					const r = db.prepare(sql).run(...args);
					return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
				},
			};
			return stmt;
		},
	};
}

try {
	await build({
		entryPoints: [path.join(root, "src/index.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile: tmp,
		logLevel: "silent",
	});
	const worker = (await import(pathToFileURL(tmp).href)).default;

	const db = new DatabaseSync(":memory:");
	db.exec("PRAGMA foreign_keys = ON;");
	for (const file of fs.readdirSync(path.join(root, "migrations")).filter((f) => f.endsWith(".sql")).sort()) {
		db.exec(fs.readFileSync(path.join(root, "migrations", file), "utf8"));
	}

	const now = "2026-12-25T00:00:00.000Z";
	db.prepare(
		`INSERT INTO dhikr_categories (id, name, arabic_name, description, icon, sort_order, is_active, created_at, updated_at)
		 VALUES (27, 'Words of remembrance for morning and evening', 'أذكار الصباح والمساء', NULL, NULL, 27, 1, ?, ?),
		        (28, 'What to say before sleeping', 'أذكار النوم', NULL, NULL, 28, 1, ?, ?)`,
	).run(now, now, now, now);
	db.prepare(
		`INSERT INTO adhkar (id, category_id, title, arabic_text, transliteration, translation, repeat_count, sort_order, audio_url, is_active, created_at, updated_at)
		 VALUES (1, 27, 'Morning dhikr', 'سبحان الله', 'Subhan Allah', 'Glory be to Allah', 1, 1, NULL, 1, ?, ?),
		        (2, 27, 'Evening dhikr', 'الحمد لله', 'Alhamdulillah', 'All praise is for Allah', 1, 2, NULL, 1, ?, ?),
		        (3, 28, 'Before sleep', 'باسمك اللهم', 'Bismika Allahumma', 'In Your name O Allah', 1, 1, NULL, 1, ?, ?)`,
	).run(now, now, now, now, now, now);
	db.prepare(
		`INSERT INTO adhkar_groups (id, slug, name, arabic_name, description, icon, sort_order, is_active, created_at, updated_at)
		 VALUES (1, 'morning-evening', 'Morning & Evening', 'أذكار الصباح والمساء', 'Test group', 'wb_sunny', 1, 1, ?, ?),
		        (2, 'sleep', 'Sleep & Waking', 'النوم والاستيقاظ', 'Test group', 'bedtime', 2, 1, ?, ?)`,
	).run(now, now, now, now);
	db.prepare(
		`INSERT INTO adhkar_group_categories (group_id, category_id, sort_order) VALUES (1, 27, 27), (2, 28, 28)`,
	).run();

	db.prepare(
		`INSERT INTO hadith_collections (name, title_en, title_ar, intro_en, total_hadith, imported_at)
		 VALUES ('muslim', 'Sahih Muslim', 'صحيح مسلم', 'Test intro', 3, ?)`,
	).run(now);
	db.prepare(
		`INSERT INTO hadith_books (collection, book_number, name_en, name_ar, hadith_start, hadith_end, hadith_count, imported_at)
		 VALUES ('muslim', '1', 'The Book of Faith', 'كتاب الإيمان', 1, 3, 2, ?),
		        ('muslim', '2', 'The Book of Purification', 'كتاب الطهارة', 4, 4, 1, ?)`,
	).run(now, now);
	db.prepare(
		`INSERT INTO hadiths (id, collection, book_number, hadith_number, arabic, english, grades, chapter_number, chapter_title_en, reference, imported_at)
		 VALUES ('muslim:1:1', 'muslim', '1', '1', 'عربي', 'English 1', '[]', '1', 'Chapter One', 'Sahih Muslim 1', ?),
		        ('muslim:1:2', 'muslim', '1', '2', 'عربي', 'English 2', '[]', '1', 'Chapter One', 'Sahih Muslim 2', ?),
		        ('muslim:1:3', 'muslim', '1', '3', 'عربي', 'English 3', '[]', '2', 'Chapter Two', 'Sahih Muslim 3', ?),
		        ('muslim:2:4', 'muslim', '2', '4', 'عربي', 'English 4', '[]', '1', 'Purification Chapter', 'Sahih Muslim 4', ?)`,
	).run(now, now, now, now);

	const env = {
		DB: d1Adapter(db),
		JWT_ACCESS_SECRET: "test-access-secret-must-be-at-least-32-characters-long",
		JWT_ISSUER: "ilm-nafi-test",
		ACCESS_TOKEN_EXPIRATION: "900",
		REFRESH_TOKEN_EXPIRATION: "604800",
		APP_URL: "https://api.ilm-naafi.com",
		FRONTEND_URL: "https://ilm-naafi.com",
		EMAIL_FROM: "noreply@ilm-naafi.com",
		EMAIL_FROM_NAME: "Ilm Nafi",
		CORS_ALLOWED_ORIGINS: "https://ilm-naafi.com",
		RATE_LIMIT_REQUESTS: "1000",
		RATE_LIMIT_WINDOW: "60",
		PBKDF2_ITERATIONS: "1000",
		QURAN_PROVIDER: "quran_foundation",
		QURAN_FOUNDATION_ENV: "production",
		QURAN_FOUNDATION_CLIENT_ID: "test-client",
		QURAN_FOUNDATION_CLIENT_SECRET: "test-secret",
		QURAN_PROVIDER_TIMEOUT: "15",
		PASSKEY_RP_ID: "ilm-naafi.com",
		PASSKEY_RP_NAME: "Ilm Nafi",
		PASSKEY_ORIGIN: "https://ilm-naafi.com",
	};
	const ctx = { waitUntil() {}, passThroughOnException() {} };
	async function get(pathname) {
		const res = await worker.fetch(new Request(`https://api.ilm-naafi.com${pathname}`), env, ctx);
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: res.status, json, text };
	}

	const groups = await get("/adhkar/groups");
	const groupRows = groups.json?.data ?? [];
	check(
		"GET /adhkar/groups",
		groups.status === 200 &&
			groupRows.length === 2 &&
			groupRows[0].slug === "morning-evening" &&
			groupRows[0].category_count === 1 &&
			groupRows[0].adhkar_count === 2 &&
			groupRows[1].adhkar_count === 1,
	);

	const group = await get("/adhkar/groups/morning-evening");
	check(
		"GET /adhkar/groups/:slug",
		group.status === 200 &&
			group.json?.data?.name === "Morning & Evening" &&
			group.json?.data?.categories?.length === 1 &&
			group.json.data.categories[0].adhkar_count === 2,
	);

	const nested = await get("/adhkar/groups/morning-evening/adhkar");
	check(
		"GET /adhkar/groups/:slug/adhkar is nested by category",
		nested.status === 200 &&
			nested.json?.data?.adhkar_count === 2 &&
			nested.json?.data?.category_count === 1 &&
			nested.json.data.categories[0].adhkar.length === 2 &&
			nested.json.data.categories[0].adhkar[1].title === "Evening dhikr",
	);

	const missingGroup = await get("/adhkar/groups/unknown");
	check("unknown adhkar group 404", missingGroup.status === 404 && missingGroup.json?.error?.message === "ADHKAR_GROUP_NOT_FOUND");

	const collections = await get("/hadith/collections");
	check(
		"GET /hadith/collections includes bookCount",
		collections.status === 200 && collections.json?.data?.[0]?.bookCount === 2,
	);

	const topics = await get("/hadith/collections/muslim/topics");
	check(
		"GET /hadith/collections/:name/topics",
		topics.status === 200 &&
			topics.json?.data?.total === 2 &&
			topics.json.data.topics[0].topicNumber === "1" &&
			topics.json.data.topics[0].nameEn === "The Book of Faith",
	);

	const chapters = await get("/hadith/collections/muslim/books/1/topics");
	check(
		"GET /hadith/.../books/:book/topics",
		chapters.status === 200 &&
			chapters.json?.data?.total === 2 &&
			chapters.json.data.topics[0].chapterTitle === "Chapter One" &&
			chapters.json.data.topics[0].hadithCount === 2,
	);

	const filtered = await get("/hadith/collections/muslim/books/1/hadiths?chapter=1");
	check(
		"hadiths can be filtered by chapter topic",
		filtered.status === 200 &&
			filtered.json?.data?.total === 2 &&
			filtered.json.data.data.length === 2 &&
			filtered.json.data.data.every((h) => h.chapterNumber === "1"),
	);

	console.log(`\n${passed}/${passed + failed} passed`);
	if (failed > 0) process.exit(1);
} catch (e) {
	console.error("check_library_navigation_local failed:", e);
	process.exit(1);
}
