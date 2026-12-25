/**
 * Local checks for the private Ghost Muraja'ah prototype.
 * No network or Cloudflare account: bundled Worker + node:sqlite, with a
 * mocked Workers AI binding (Whisper ASR + Llama Guard moderation).
 *
 *   node scripts/check_murajaah_local.mjs
 */
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = path.join(process.env.TEMP || process.env.TMP || ".", "ilm-murajaah-local-out.mjs");
const TOKEN = "test-murajaah-internal-token";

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

function asrResponse(words, opts = {}) {
	const gapAfter = opts.gapAfter;
	let t = 0;
	const timed = words.map((word, index) => {
		const start = t;
		const end = t + 0.8;
		t = end + (gapAfter && gapAfter.index === index ? gapAfter.seconds : 0.1);
		return { word: " " + word, start, end };
	});
	return {
		text: words.join(" "),
		word_count: words.length,
		transcription_info: {
			language: "ar",
			language_probability: opts.languageProbability ?? 0.98,
			duration: Math.max(1, t),
		},
		segments: [
			{
				start: 0,
				end: Math.max(1, t),
				text: words.join(" "),
				avg_logprob: opts.avgLogprob ?? -0.15,
				no_speech_prob: 0,
				words: timed,
			},
		],
	};
}

const audioBytes = new Uint8Array([
	0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
	0x00, 0x00, 0x00, 0x00,
]);

const expectedFatihahWords = [
	"بسم", "الله", "الرحمن", "الرحيم",
	"الحمد", "لله", "رب", "العالمين",
	"الرحمن", "الرحيم",
	"مالك", "يوم", "الدين",
	"إياك", "نعبد", "وإياك", "نستعين",
	"اهدنا", "الصراط", "المستقيم",
	"صراط", "الذين", "أنعمت", "عليهم", "غير", "المغضوب", "عليهم", "ولا", "الضالين",
];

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
		`INSERT INTO quran_surahs (id, number, name, arabic_name, english_name, revelation_type, ayah_count, page_number, created_at, updated_at)
		 VALUES (1, 1, 'Al-Fatihah', 'الفاتحة', 'The Opening', 'Meccan', 7, 1, ?, ?),
		        (2, 2, 'Al-Baqarah', 'البقرة', 'The Cow', 'Medinan', 286, 2, ?, ?),
		        (112, 112, 'Al-Ikhlas', 'الإخلاص', 'Sincerity', 'Meccan', 4, 604, ?, ?)`,
	).run(now, now, now, now, now, now);

	const fatihah = [
		"بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ",
		"ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ",
		"ٱلرَّحْمَٰنِ ٱلرَّحِيمِ",
		"مَٰلِكِ يَوْمِ ٱلدِّينِ",
		"إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ",
		"ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ",
		"صِرَٰطَ ٱلَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ ٱلْمَغْضُوبِ عَلَيْهِمْ وَلَا ٱلضَّآلِّينَ",
	];
	const insertAyah = db.prepare(
		`INSERT INTO quran_ayahs (surah_id, ayah_number, text, page_number, juz_number, hizb_number, rub_el_hizb, sajdah, created_at)
		 VALUES (1, ?, ?, 1, 1, 1, 1, 0, ?)`,
	);
	for (let i = 0; i < fatihah.length; i++) insertAyah.run(i + 1, fatihah[i], now);

	const ikhlas = [
		"قُلْ هُوَ ٱللَّهُ أَحَدٌ",
		"ٱللَّهُ ٱلصَّمَدُ",
		"لَمْ يَلِدْ وَلَمْ يُولَدْ",
		"وَلَمْ يَكُن لَّهُۥ كُفُوًا أَحَدٌ",
	];
	for (let i = 0; i < ikhlas.length; i++) {
		db.prepare(
			`INSERT INTO quran_ayahs (surah_id, ayah_number, text, page_number, juz_number, hizb_number, rub_el_hizb, sajdah, created_at)
			 VALUES (112, ?, ?, 604, 30, 60, 1, 0, ?)`,
		).run(i + 1, ikhlas[i], now);
	}

	// Fallback reference source test: surah 2 has no quran_ayahs rows here, only
	// quranenc_arabic_text.
	db.prepare(
		`INSERT INTO quranenc_arabic_text (surah, ayah, text, imported_at) VALUES (2, 1, 'الم', ?)`,
	).run(now);

	const aiState = {
		asr: asrResponse(expectedFatihahWords),
		asrThrow: false,
		moderation: "safe",
	};
	const ai = {
		async run(model) {
			if (typeof model === "string" && model.includes("llama-guard")) {
				if (aiState.moderation === "throw") throw new Error("moderation down");
				if (aiState.moderation === "unsafe") return { response: "unsafe\nS12" };
				return { response: "safe" };
			}
			if (typeof model === "string" && model.includes("whisper")) {
				if (aiState.asrThrow) throw new Error("ASR down");
				return aiState.asr;
			}
			throw new Error(`unexpected model: ${model}`);
		},
	};

	const baseEnv = {
		DB: d1Adapter(db),
		AI: ai,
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
		QURAN_PROVIDER_TIMEOUT: "15",
		PASSKEY_RP_ID: "ilm-naafi.com",
		PASSKEY_RP_NAME: "Ilm Nafi",
		PASSKEY_ORIGIN: "https://ilm-naafi.com",
		MODERATION_MODEL: "@cf/meta/llama-guard-3-8b",
		MODERATION_TIMEOUT_MS: "5000",
		MURAJAAH_INTERNAL_TOKEN: TOKEN,
		MURAJAAH_ASR_MODEL: "@cf/openai/whisper-large-v3-turbo",
		MURAJAAH_ASR_TIMEOUT_MS: "5000",
	};
	const ctx = { waitUntil() {}, passThroughOnException() {} };

	async function callForm(fields = {}, opts = {}) {
		const fd = new FormData();
		fd.append("audio", new File([audioBytes], opts.filename ?? "clip.mp3", { type: "audio/mpeg" }));
		for (const [key, value] of Object.entries({ surah: "1", ...fields })) {
			if (value !== undefined) fd.append(key, String(value));
		}
		const headers = {};
		if (opts.auth !== "none") headers["X-Murajaah-Token"] = opts.auth ?? TOKEN;
		const req = new Request("https://api.ilm-naafi.com/murajaah/check", {
			method: "POST",
			body: fd,
			headers,
		});
		const res = await worker.fetch(req, { ...baseEnv, ...(opts.env ?? {}) }, ctx);
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: res.status, json, text };
	}

	async function callJson(body, opts = {}) {
		const headers = { "Content-Type": "application/json" };
		if (opts.auth !== "none") headers["X-Murajaah-Token"] = opts.auth ?? TOKEN;
		const req = new Request("https://api.ilm-naafi.com/murajaah/check", {
			method: "POST",
			body: JSON.stringify({ surah: 1, ...body }),
			headers,
		});
		const res = await worker.fetch(req, { ...baseEnv, ...(opts.env ?? {}) }, ctx);
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: res.status, json, text };
	}

	// ---- auth and request validation -------------------------------------
	{
		const r = await callForm({}, { auth: "none" });
		check("missing auth token returns 401", r.status === 401 && r.json?.error?.code === "MISSING_TOKEN");
	}
	{
		const r = await callForm({}, { auth: "wrong-token" });
		check("wrong internal token returns 401", r.status === 401);
	}
	{
		const r = await callForm({ surah: 0 });
		check("surah must be 1-114", r.status === 400 && r.json?.error?.code === "INVALID_SURAH");
	}
	{
		const r = await callForm({ surah: 1, ayah_from: 8, ayah_to: 8 });
		check(
			"ayah range outside surah returns 400",
			r.status === 400 && r.json?.error?.code === "INVALID_AYAH_RANGE",
		);
	}
	{
		const r = await callForm({ surah: 1, ayah_from: 5, ayah_to: 2 });
		check(
			"reversed ayah range returns 400",
			r.status === 400 && r.json?.error?.code === "INVALID_AYAH_RANGE",
		);
	}
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 3 }, { env: { MURAJAAH_MAX_AYAHS: "2" } });
		check(
			"ayah range over configured limit returns 400",
			r.status === 400 && r.json?.error?.code === "AYAH_RANGE_TOO_LARGE",
		);
	}
	{
		const bad = new Uint8Array(20).fill(0);
		const fd = new FormData();
		fd.append("audio", new File([bad], "noise.mp3", { type: "audio/mpeg" }));
		fd.append("surah", "1");
		const req = new Request("https://api.ilm-naafi.com/murajaah/check", {
			method: "POST",
			body: fd,
			headers: { "X-Murajaah-Token": TOKEN },
		});
		const res = await worker.fetch(req, baseEnv, ctx);
		const json = await res.json();
		check(
			"unsupported audio magic is rejected",
			res.status === 400 && json?.error?.code === "UNSUPPORTED_AUDIO_FORMAT",
		);
	}
	{
		const fd = new FormData();
		fd.append("surah", "1");
		const req = new Request("https://api.ilm-naafi.com/murajaah/check", {
			method: "POST",
			body: fd,
			headers: { "X-Murajaah-Token": TOKEN },
		});
		const res = await worker.fetch(req, baseEnv, ctx);
		const json = await res.json();
		check("missing audio file returns 400", res.status === 400 && json?.error?.code === "VALIDATION_ERROR");
	}

	// ---- correct recitation across the whole surah ------------------------
	aiState.asr = asrResponse(expectedFatihahWords);
	{
		const r = await callForm({ surah: 1 });
		const data = r.json?.data;
		check(
			"full correct Al-Fatihah returns no_obvious_issue (full surah default)",
			r.status === 200 &&
				data?.status === "no_obvious_issue" &&
				data?.ayah_from === 1 &&
				data?.ayah_to === 7 &&
				data?.issues?.length === 0 &&
				data?.needs_teacher_review === false,
			`status=${data?.status} match_ratio=${data?.metrics?.match_ratio}`,
		);
		check(
			"all 29 expected words align and return passage + attribution",
			data?.metrics?.expected_words === 29 &&
				data?.metrics?.matched_words === 29 &&
				data?.passage?.length === 7 &&
				typeof data?.reference_attribution === "string" &&
				data?.asr?.confidence > 0.8,
			`expected=${data?.metrics?.expected_words} matched=${data?.metrics?.matched_words}`,
		);
	}

	// ---- clear consonant difference must not be hidden by fuzzy matching --
	aiState.asr = asrResponse([
		...expectedFatihahWords.slice(0, 7),
		"الظالمين",
		...expectedFatihahWords.slice(8),
	]);
	{
		const r = await callForm({ surah: 1 });
		const data = r.json?.data;
		const issue = data?.issues?.find((i) => i.type === "possible_word_difference");
		check(
			"wrong word العالمين -> الظالمين is reported as possible_word_difference",
			r.status === 200 &&
				data?.status === "possible_issue" &&
				data?.needs_teacher_review === true &&
				issue?.ayah === 2 &&
				issue?.word_index === 4 &&
				issue?.expected === "ٱلْعَٰلَمِينَ" &&
				issue?.heard === "الظالمين" &&
				typeof issue?.confidence === "number" &&
				issue.confidence > 0 &&
				issue.confidence <= 1,
			JSON.stringify(issue) +
				` cp_expected=${Array.from(String(issue?.expected ?? ""), (c) => c.codePointAt(0).toString(16)).join(",")}` +
				` cp_heard=${Array.from(String(issue?.heard ?? ""), (c) => c.codePointAt(0).toString(16)).join(",")}`,
		);
	}

	// ---- short words differing by a long vowel are not fuzzy-matched ------
	aiState.asr = asrResponse(["قال", "هو", "الله", "أحد"]);
	{
		const r = await callForm({ surah: 112, ayah_from: 1, ayah_to: 1 });
		const data = r.json?.data;
		const issue = data?.issues?.find((i) => i.type === "possible_word_difference");
		check(
			"short word قل -> قال is reported (not hidden as a weak-letter variant)",
			r.status === 200 &&
				data?.status === "possible_issue" &&
				issue?.ayah === 1 &&
				issue?.word_index === 1 &&
				issue?.expected === "قُلْ" &&
				issue?.heard === "قال",
			JSON.stringify(issue),
		);
	}

	// ---- missing word ------------------------------------------------------
	aiState.asr = asrResponse(expectedFatihahWords.slice(0, 8).filter((w, i) => i !== 6)); // omit رب
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 });
		const data = r.json?.data;
		const issue = data?.issues?.find((i) => i.type === "missing_word");
		check(
			"omitted word is reported as missing_word in ayah 2",
			r.status === 200 &&
				data?.status === "possible_issue" &&
				issue?.ayah === 2 &&
				issue?.word_index === 3 &&
				issue?.expected === "رَبِّ",
			JSON.stringify(issue),
		);
	}

	// ---- skipped ayah ------------------------------------------------------
	aiState.asr = asrResponse([
		...expectedFatihahWords.slice(0, 10), // ayahs 1-3
		...expectedFatihahWords.slice(13, 17), // ayah 5
	]); // ayah 4 omitted
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 5 });
		const data = r.json?.data;
		const skipped = data?.issues?.filter((i) => i.type === "skipped_ayah") ?? [];
		const missing = data?.issues?.filter((i) => i.type === "missing_word") ?? [];
		check(
			"whole skipped ayah is reported once as skipped_ayah",
			r.status === 200 &&
				data?.status === "possible_issue" &&
				skipped.length === 1 &&
				skipped[0].ayah === 4 &&
				typeof skipped[0].expected === "string" &&
				missing.length === 0,
			JSON.stringify(skipped),
		);
	}

	// ---- extra word / restart fragment ------------------------------------
	aiState.asr = asrResponse([
		...expectedFatihahWords.slice(0, 4),
		"يقول",
		...expectedFatihahWords.slice(4, 8),
	]);
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 });
		const data = r.json?.data;
		const issue = data?.issues?.find((i) => i.type === "extra_word");
		check(
			"extra heard word is reported as extra_word",
			r.status === 200 &&
				data?.status === "possible_issue" &&
				issue?.heard === "يقول" &&
				issue?.ayah === 1,
			JSON.stringify(issue),
		);
	}

	// ---- long pause within an ayah ----------------------------------------
	aiState.asr = asrResponse(expectedFatihahWords.slice(0, 8), { gapAfter: { index: 5, seconds: 5 } });
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 });
		const data = r.json?.data;
		const issue = data?.issues?.find((i) => i.type === "possible_hesitation");
		check(
			"long pause between adjacent words is a candidate hesitation",
			r.status === 200 &&
				issue?.ayah === 2 &&
				issue?.pause_ms >= 4000 &&
				issue?.confidence <= 0.5,
			JSON.stringify(issue),
		);
	}

	// ---- low match / wrong passage -> unclear -----------------------------
	aiState.asr = asrResponse(
		["هذا", "كلام", "مختلف", "تماما", "عن", "السورة", "المطلوبة", "هنا"].map((w, i) =>
			i === 4 ? "عن" : w,
		),
	);
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 7 });
		const data = r.json?.data;
		check(
			"unrelated audio returns unclear with no noisy issues",
			r.status === 200 &&
				data?.status === "unclear" &&
				data?.issues?.length === 0 &&
				data?.needs_teacher_review === true &&
				data?.metrics?.match_ratio < 0.25,
			`status=${data?.status} ratio=${data?.metrics?.match_ratio}`,
		);
	}

	// ---- no speech -> unclear ---------------------------------------------
	aiState.asr = { text: "", transcription_info: { language: "ar" }, segments: [] };
	{
		const r = await callForm({ surah: 1 });
		const data = r.json?.data;
		check(
			"empty transcript returns unclear",
			r.status === 200 &&
				data?.status === "unclear" &&
				data?.needs_teacher_review === true &&
				data?.issues?.length === 0,
			JSON.stringify(data?.status),
		);
	}

	// ---- JSON base64 input -------------------------------------------------
	aiState.asr = asrResponse(expectedFatihahWords.slice(0, 4));
	{
		const r = await callJson({
			surah: 1,
			ayah_from: 1,
			ayah_to: 1,
			audio_base64: Buffer.from(audioBytes).toString("base64"),
		});
		const data = r.json?.data;
		check(
			"JSON audio_base64 input works",
			r.status === 200 && data?.status === "no_obvious_issue" && data?.ayah_to === 1,
			`status=${r.status} code=${r.json?.error?.code}`,
		);
	}
	{
		const r = await callJson({ surah: 1, audio_base64: "not base64!!" });
		check(
			"invalid base64 returns 400",
			r.status === 400 && r.json?.error?.code === "VALIDATION_ERROR",
		);
	}

	// ---- fallback reference text ------------------------------------------
	aiState.asr = asrResponse(["الم"]);
	{
		const r = await callForm({ surah: 2, ayah_from: 1, ayah_to: 1 });
		const data = r.json?.data;
		check(
			"falls back to quranenc_arabic_text when quran_ayahs is missing",
			r.status === 200 &&
				data?.status === "no_obvious_issue" &&
				data?.passage?.[0]?.text === "الم" &&
				data?.surah?.number === 2,
			`status=${r.status} code=${r.json?.error?.code}`,
		);
	}

	// ---- moderation and AI failures fail closed ---------------------------
	aiState.asr = asrResponse(expectedFatihahWords.slice(0, 8));
	aiState.moderation = "unsafe";
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 });
		check(
			"moderated transcript blocked as CONTENT_BLOCKED",
			r.status === 422 && r.json?.error?.code === "CONTENT_BLOCKED",
			`status=${r.status} code=${r.json?.error?.code}`,
		);
	}
	aiState.moderation = "throw";
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 });
		check(
			"moderation failure returns 503 MODERATION_UNAVAILABLE (fail closed)",
			r.status === 503 && r.json?.error?.code === "MODERATION_UNAVAILABLE",
			`status=${r.status} code=${r.json?.error?.code}`,
		);
	}
	aiState.moderation = "safe";
	aiState.asrThrow = true;
	{
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 });
		check(
			"ASR failure returns 503 MURAJAAH_UNAVAILABLE",
			r.status === 503 && r.json?.error?.code === "MURAJAAH_UNAVAILABLE",
			`status=${r.status} code=${r.json?.error?.code}`,
		);
	}
	aiState.asrThrow = false;
	{
		const env = { ...baseEnv, AI: undefined };
		const r = await callForm({ surah: 1, ayah_from: 1, ayah_to: 2 }, { env });
		check(
			"missing AI binding returns 503 MURAJAAH_UNAVAILABLE",
			r.status === 503 && r.json?.error?.code === "MURAJAAH_UNAVAILABLE",
		);
	}

	// ---- audio size limit --------------------------------------------------
	{
		const big = new Uint8Array(2048);
		big.set(audioBytes, 0);
		const fd = new FormData();
		fd.append("audio", new File([big], "big.mp3", { type: "audio/mpeg" }));
		fd.append("surah", "1");
		const req = new Request("https://api.ilm-naafi.com/murajaah/check", {
			method: "POST",
			body: fd,
			headers: { "X-Murajaah-Token": TOKEN },
		});
		const res = await worker.fetch(req, { ...baseEnv, MURAJAAH_MAX_AUDIO_BYTES: "1024" }, ctx);
		const json = await res.json();
		check(
			"audio over configured max returns 413",
			res.status === 413 && json?.error?.code === "AUDIO_TOO_LARGE",
			`status=${res.status} code=${json?.error?.code}`,
		);
	}

	console.log(`\n${passed}/${passed + failed} passed`);
	if (failed > 0) process.exit(1);
} catch (e) {
	console.error("check_murajaah_local failed:", e);
	process.exit(1);
}
