/**
 * Local checks for the provider-backed Quran recitation/audio routes.
 * No network or Cloudflare account: the Worker is bundled for Node, D1 runs on
 * node:sqlite, and Quran Foundation plus OAuth responses are mocked.
 *
 *   node scripts/check_quran_audio_local.mjs
 */
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = path.join(process.env.TEMP || process.env.TMP || ".", "ilm-quran-audio-local-out.mjs");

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
					return {
						success: true,
						meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
					};
				},
			};
			return stmt;
		},
	};
}

function jsonResponse(data, status = 200) {
	return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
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
	db.prepare(
		`INSERT INTO quran_surahs (id, number, name, arabic_name, english_name, revelation_type, ayah_count, page_number, created_at, updated_at)
		 VALUES (1, 1, 'Al-Fatihah', 'الفاتحة', 'The Opening', 'Meccan', 2, 1, datetime('now'), datetime('now')),
		        (2, 2, 'Al-Baqarah', 'البقرة', 'The Cow', 'Medinan', 1, 2, datetime('now'), datetime('now'))`,
	).run();
	db.prepare(
		`INSERT INTO quran_ayahs (id, surah_id, ayah_number, text, page_number, juz_number, hizb_number, rub_el_hizb, sajdah, created_at)
		 VALUES (1, 1, 1, 'بسم الله', 1, 1, 1, 1, 0, datetime('now')),
		        (2, 1, 2, 'الحمد لله', 1, 1, 1, 1, 0, datetime('now')),
		        (3, 2, 1, 'الم', 2, 1, 1, 1, 0, datetime('now'))`,
	).run();
	db.prepare(
		`INSERT INTO quran_mp3quran_reciters
		 (id, source_reciter_id, source_moshaf_id, name, arabic_name, style, qirat, audio_base_url, surah_total, surah_list, source_url, is_active, verified_at)
		 VALUES (100001, 1, 1, 'Ibrahim Al-Akdar', NULL, 'Rewayat Hafs A''n Assem - Murattal', 'Hafs',
		         'https://cdn.mp3quran.net/audio/ibrahim-akhdar/r1/', 1, '1', 'https://mp3quran.net/eng/', 1, '2026-12-25')`,
	).run();

	const requests = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = new URL(typeof input === "string" ? input : input.url);
		requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
		if (url.hostname === "oauth2.quran.foundation" && url.pathname === "/oauth2/token") {
			check("OAuth requests content scope", String(init?.body ?? "").includes("scope=content"));
			return jsonResponse({ access_token: "test-token", expires_in: 3600 });
		}
		if (url.hostname !== "apis.quran.foundation") return jsonResponse({ message: "unexpected host" }, 500);
		if (url.pathname === "/content/api/v4/resources/recitations") {
			return jsonResponse({
				recitations: [
					{ id: 7, reciter_name: "Mishari Rashid al-Afasy", style: "Murattal", translated_name: { name: "Mishari Rashid al-Afasy", language_name: "english" } },
					{ id: 1, reciter_name: "AbdulBaset AbdulSamad", style: "Mujawwad", translated_name: { name: "AbdulBaset AbdulSamad", language_name: "english" } },
				],
			});
		}
		if (url.pathname === "/content/api/v4/resources/chapter_reciters") {
			return jsonResponse({
				reciters: [
					{
						id: 4,
						reciter_id: 3,
						name: "Abu Bakr al-Shatri",
						beta: false,
						style: { name: "Murattal", language_name: "english" },
						qirat: { name: "Hafs", language_name: "english" },
						translated_name: { name: "Abu Bakr al-Shatri", language_name: "english" },
					},
				],
			});
		}
		if (url.pathname === "/content/api/v4/audio/qaris") {
			return jsonResponse([
				{
					id: 7,
					name: "Mishari Rashid al-Afasy",
					arabic_name: "مشاري راشد العفاسي",
					format: "mp3",
					section_id: 1,
					description: "QuranicAudio recitation",
					home: true,
				},
				{
					id: 176,
					name: "Ahmed Abdelhamid Tahoun",
					arabic_name: "أحمد عبد الحميد طاحون",
					format: "mp3",
					section_id: 2,
					description: "QuranicAudio recitation",
					home: false,
				},
			]);
		}
		if (url.pathname === "/content/api/v4/quran/recitations/7") {
			check("chapter filter passed to provider", url.searchParams.get("chapter_number") === "1" && url.searchParams.get("fields") === "duration");
			return jsonResponse({
				audio_files: [
					{ verse_key: "1:1", url: "Alafasy/mp3/001001.mp3", duration: 5 },
					{ verse_key: "1:2", url: "//mirrors.quranicaudio.com/Alafasy/mp3/001002.mp3", duration: 7 },
				],
			});
		}
		if (url.pathname === "/content/api/v4/recitations/7/by_ayah/1:2") {
			return jsonResponse({
				audio_files: [{ verse_key: "1:2", url: "Alafasy/mp3/001002.mp3", duration: 7 }],
			});
		}
		if (url.pathname === "/content/api/v4/chapter_recitations/4/1") {
			return jsonResponse({
				audio_file: {
					id: 457,
					chapter_id: 1,
					file_size: 710784,
					format: "mp3",
					audio_url: "https://download.quranicaudio.com/qdc/abu_bakr_shatri/murattal/1.mp3",
					duration: 53000,
					timestamps: [{ verse_key: "1:1", timestamp_from: 0, timestamp_to: 5000, duration: -5000 }],
				},
			});
		}
		if (url.pathname === "/content/api/v4/chapter_recitations/7/1") {
			return jsonResponse({
				audio_file: {
					id: 999,
					chapter_id: 1,
					file_size: 123456,
					format: "mp3",
					audio_url: "https://download.quranicaudio.com/qdc/mishari_alafasy/1.mp3",
					duration: 60000,
					timestamps: [],
				},
			});
		}
		return jsonResponse({ message: "not found" }, 404);
	};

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

	// Ayah-by-ayah reciters (existing Flutter contract)
	const reciters = await get("/quran/reciters");
	check("GET /quran/reciters 200", reciters.status === 200 && reciters.json?.success === true);
	const reciterRows = reciters.json?.data ?? [];
	check("reciters from provider (2)", reciterRows.length === 2, `n=${reciterRows.length}`);
	check(
		"reciter shape keeps existing fields + provider metadata",
		reciterRows.some((r) => r.id === 7 && r.name === "Mishari Rashid al-Afasy" && r.audio_base_url === "https://verses.quran.foundation/" && r.audio_type === "ayah" && r.provider === "quran_foundation" && r.is_active === 1),
	);
	const reciter = await get("/quran/reciters/7");
	check("GET /quran/reciters/7", reciter.status === 200 && reciter.json?.data?.style === "Murattal");
	const missingReciter = await get("/quran/reciters/999");
	check("unknown reciter 404", missingReciter.status === 404 && missingReciter.json?.error?.message === "RECITER_NOT_FOUND");
	const badReciter = await get("/quran/reciters/nope");
	check("invalid reciter id 400", badReciter.status === 400);

	// Existing per-surah ayah audio contract
	const surah = await get("/quran/audio/surah/1?reciter=7");
	const surahRows = surah.json?.data ?? [];
	check("GET /quran/audio/surah/1?reciter=7 200", surah.status === 200 && Array.isArray(surahRows));
	check("surah audio has 2 aligned ayah rows", surahRows.length === 2 && surahRows[0].ayah_id === 1 && surahRows[1].ayah_id === 2, `n=${surahRows.length}`);
	check(
		"relative ayah audio resolved to absolute https URL",
		surahRows[0]?.audio_url === "https://verses.quran.foundation/Alafasy/mp3/001001.mp3",
		surahRows[0]?.audio_url,
	);
	check(
		"protocol-relative ayah audio gets https",
		surahRows[1]?.audio_url === "https://mirrors.quranicaudio.com/Alafasy/mp3/001002.mp3",
		surahRows[1]?.audio_url,
	);
	check(
		"audio row keeps existing fields + duration",
		surahRows[0]?.duration_ms === 5000 && surahRows[0]?.start_ms === 0 && surahRows[0]?.end_ms === 5000 && surahRows[0]?.format === "mp3" && surahRows[0]?.reciter_id === 7,
	);
	const badSurah = await get("/quran/audio/surah/999?reciter=7");
	check("unknown surah 404", badSurah.status === 404);
	const missingReciterQuery = await get("/quran/audio/surah/1");
	check("missing reciter query 400", missingReciterQuery.status === 400);

	// Existing single-ayah contract (uses internal DB id, resolves surah/ayah)
	const ayah = await get("/quran/audio/ayah/2?reciter=7");
	check(
		"GET /quran/audio/ayah/2?reciter=7",
		ayah.status === 200 &&
			ayah.json?.data?.verse_key === "1:2" &&
			ayah.json?.data?.ayah_id === 2 &&
			ayah.json?.data?.audio_url === "https://verses.quran.foundation/Alafasy/mp3/001002.mp3" &&
			ayah.json?.data?.duration_ms === 7000,
	);
	const missingAyah = await get("/quran/audio/ayah/99999?reciter=7");
	check("unknown ayah 404", missingAyah.status === 404);

	// Chapter reciters + full-surah audio
	const chapterReciters = await get("/quran/audio/chapter-reciters");
	const chRows = chapterReciters.json?.data ?? [];
	check(
		"GET /quran/audio/chapter-reciters merges QF + MP3Quran",
		chapterReciters.status === 200 &&
			chRows.length === 2 &&
			chRows[0].id === 4 &&
			chRows[0].audio_type === "chapter" &&
			chRows[0].source === "quran_foundation" &&
			chRows[0].style === "Murattal" &&
			chRows[0].qirat === "Hafs" &&
			chRows[1].id === 100001 &&
			chRows[1].source === "mp3quran" &&
			chRows[1].name === "Ibrahim Al-Akdar",
	);
	const mp3Reciters = await get("/quran/audio/chapter-reciters?source=mp3quran");
	check(
		"chapter-reciters source filter",
		mp3Reciters.status === 200 && (mp3Reciters.json?.data ?? []).length === 1 && mp3Reciters.json.data[0].id === 100001,
	);
	const chapterAudio = await get("/quran/audio/chapter/1?reciter=4&segments=1");
	const ch = chapterAudio.json?.data;
	check(
		"GET /quran/audio/chapter/1",
		chapterAudio.status === 200 &&
			ch?.audio_url === "https://download.quranicaudio.com/qdc/abu_bakr_shatri/murattal/1.mp3" &&
			ch?.duration_ms === 53000 &&
			ch?.timestamps?.length === 1 &&
			ch?.reciter_id === 4,
	);
	const requestCountBeforeDefault = requests.length;
	const chapterNoSegments = await get("/quran/audio/chapter/1?reciter=4");
	const defaultChapterRequest = requests.slice(requestCountBeforeDefault).find((r) => r.includes("chapter_recitations/4/1"));
	check(
		"chapter audio defaults to no segments request",
		chapterNoSegments.status === 200 && defaultChapterRequest === "GET /content/api/v4/chapter_recitations/4/1",
		defaultChapterRequest,
	);

	const mp3Chapter = await get("/quran/audio/chapter/1?reciter=100001");
	check(
		"MP3Quran chapter audio constructs CDN URL",
		mp3Chapter.status === 200 &&
			mp3Chapter.json?.data?.audio_url === "https://cdn.mp3quran.net/audio/ibrahim-akhdar/r1/001.mp3" &&
			mp3Chapter.json?.data?.provider === "mp3quran" &&
			mp3Chapter.json?.data?.reciter_id === 100001,
	);
	const mp3Unavailable = await get("/quran/audio/chapter/2?reciter=100001");
	check(
		"MP3Quran unavailable surah returns 404",
		mp3Unavailable.status === 404 && mp3Unavailable.json?.error?.message === "AUDIO_NOT_FOUND",
	);

	// Larger QuranicAudio qari catalogue
	const qaris = await get("/quran/audio/qaris");
	const qariRows = qaris.json?.data ?? [];
	check(
		"GET /quran/audio/qaris returns larger catalogue",
		qaris.status === 200 &&
			qariRows.length === 2 &&
			qariRows[0].id === 7 &&
			qariRows[0].audio_type === "chapter" &&
			qariRows[0].home === true &&
			qariRows[0].provider === "quran_foundation",
	);
	const qarisHome = await get("/quran/audio/qaris?home=1");
	check(
		"qari home filter keeps only home qaris",
		qarisHome.status === 200 && (qarisHome.json?.data ?? []).length === 1 && qarisHome.json.data[0].id === 7,
	);
	const qari = await get("/quran/audio/qaris/176");
	check("GET /quran/audio/qaris/:id", qari.status === 200 && qari.json?.data?.id === 176);
	const qariAudio = await get("/quran/audio/qaris/7/chapter/1");
	check(
		"qari full-surah audio uses chapter_recitations URL",
		qariAudio.status === 200 &&
			qariAudio.json?.data?.audio_url === "https://download.quranicaudio.com/qdc/mishari_alafasy/1.mp3" &&
			qariAudio.json?.data?.reciter_id === 7,
	);

	// Raw resource endpoints now expose provider lists (previously returned [])
	const resRecitations = await get("/api/v1/quran/resources/recitations");
	check(
		"GET /api/v1/quran/resources/recitations returns list",
		resRecitations.status === 200 && resRecitations.json?.data?.length === 2 && resRecitations.json.data[0].provider === "quran_foundation" && resRecitations.json.data[0].resource_type === "recitations",
	);
	const resChapter = await get("/api/v1/quran/resources/chapter_reciters");
	check(
		"GET /api/v1/quran/resources/chapter_reciters returns list",
		resChapter.status === 200 && resChapter.json?.data?.length === 1 && resChapter.json.data[0].resource_type === "chapter_reciters",
	);
	const badResource = await get("/api/v1/quran/resources/bogus");
	check("invalid resource type 400", badResource.status === 400);

	globalThis.fetch = originalFetch;
	console.log(`\n${passed}/${passed + failed} passed`);
	if (failed > 0) process.exit(1);
} catch (e) {
	console.error("check_quran_audio_local failed:", e);
	process.exit(1);
}
