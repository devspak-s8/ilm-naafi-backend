/**
 * Local end-to-end checks for the 24 Dec 2026 fixes. No network or Cloudflare
 * account: the Worker is bundled for Node, D1 runs on node:sqlite (Node 22.5+),
 * and email sending is mocked. Covers:
 *   - verification link GET page + one-time token
 *   - reset link GET form + form POST + JSON POST fallback
 *   - native device register/list/upsert/delete + validation
 *   - adhkar completion/today/history using the user's timezone, not UTC
 *
 *   node scripts/check_fixes_local.mjs
 */
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = path.join(process.env.TEMP || process.env.TMP || ".", "ilm-fixes-local-out.mjs");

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
		"INSERT INTO dhikr_categories (id, name, arabic_name, sort_order, is_active, created_at, updated_at) VALUES (1, 'Test Category', 'اختبار', 1, 1, datetime('now'), datetime('now'))",
	).run();
	db.prepare(
		"INSERT INTO adhkar (id, category_id, title, arabic_text, translation, repeat_count, sort_order, is_active, created_at, updated_at) VALUES (1, 1, 'Test Dhikr', 'سبحان الله', 'Glory be to Allah', 1, 1, 1, datetime('now'), datetime('now'))",
	).run();

	const sentEmails = [];
	const pending = [];
	const kv = new Map();
	const env = {
		DB: d1Adapter(db),
		RATE_LIMIT: {
			async get(k) {
				return kv.get(k) ?? null;
			},
			async put(k, v) {
				kv.set(k, v);
			},
		},
		SEND_EMAIL: {
			async send(msg) {
				sentEmails.push(msg);
			},
		},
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
	};
	const ctx = {
		waitUntil(p) {
			pending.push(p);
		},
		passThroughOnException() {},
	};
	async function flush() {
		while (pending.length) await Promise.allSettled(pending.splice(0));
	}
	async function req(method, pathname, body, token, headers = {}) {
		const init = { method, headers: { ...headers } };
		if (body !== undefined) {
			if (typeof body === "string") {
				init.body = body;
			} else {
				init.body = JSON.stringify(body);
				init.headers["content-type"] = "application/json";
			}
		}
		if (token) init.headers.authorization = `Bearer ${token}`;
		const res = await worker.fetch(new Request(`https://api.ilm-naafi.com${pathname}`, init), env, ctx);
		await flush();
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: res.status, text, json, headers: res.headers };
	}
	function tokenFromEmail(subjectPart, linkPath) {
		const mail = [...sentEmails].reverse().find((m) => String(m.subject).includes(subjectPart));
		if (!mail) return null;
		const match = String(mail.html).match(new RegExp(`https://api\\.ilm-naafi\\.com${linkPath}\\?token=([^"'&<\\s]+)`));
		return match ? decodeURIComponent(match[1]) : null;
	}

	// 1. Register + verification email link works from a browser (GET HTML)
	const reg = await req("POST", "/auth/register", {
		name: "Test User",
		email: "test-local@example.com",
		password: "StrongPass1!",
	});
	check("register 201", reg.status === 201 && reg.json?.success === true, `status=${reg.status}`);
	const accessToken = reg.json?.data?.tokens?.access_token;
	check("register returns access token", typeof accessToken === "string" && accessToken.length > 20);
	const verifyToken = tokenFromEmail("Verify", "/auth/verify-email");
	check("verification email contains API link", !!verifyToken);
	const verifyGet = await req("GET", `/auth/verify-email?token=${encodeURIComponent(verifyToken)}`);
	check(
		"verification link renders HTML success",
		verifyGet.status === 200 &&
			verifyGet.headers.get("content-type")?.includes("text/html") &&
			verifyGet.text.includes("Email verified"),
	);
	const userAfterVerify = db.prepare("SELECT email_verified FROM users WHERE email = ?").get("test-local@example.com");
	check("user marked verified", Number(userAfterVerify.email_verified) === 1);
	const verifyAgain = await req("GET", `/auth/verify-email?token=${encodeURIComponent(verifyToken)}`);
	check("used verification token rejected as HTML", verifyAgain.status === 400 && verifyAgain.text.includes("expired"));

	// 2. Forgot password -> email GET form -> form POST -> login with new password
	const forgot = await req("POST", "/auth/forgot-password", { email: "test-local@example.com" });
	check("forgot-password 200", forgot.status === 200 && forgot.json?.success === true);
	const resetToken = tokenFromEmail("Reset", "/auth/reset-password");
	check("reset email contains API link", !!resetToken);
	const resetPage = await req("GET", `/auth/reset-password?token=${encodeURIComponent(resetToken)}`);
	check(
		"reset link renders HTML form",
		resetPage.status === 200 &&
			resetPage.text.includes('action="/auth/reset-password"') &&
			resetPage.text.includes('method="post"') &&
			resetPage.text.includes("name=\"token\""),
	);
	const formBody = new URLSearchParams({ token: resetToken, password: "NewStrong2!" }).toString();
	const resetSubmit = await req("POST", "/auth/reset-password", formBody, null, {
		"content-type": "application/x-www-form-urlencoded",
	});
	check(
		"reset form POST succeeds with HTML",
		resetSubmit.status === 200 &&
			resetSubmit.headers.get("content-type")?.includes("text/html") &&
			resetSubmit.text.includes("Password reset") &&
			resetSubmit.text.includes("signed out"),
	);
	const oldLogin = await req("POST", "/auth/login", { email: "test-local@example.com", password: "StrongPass1!" });
	check("old password rejected", oldLogin.status === 401);
	const newLogin = await req("POST", "/auth/login", { email: "test-local@example.com", password: "NewStrong2!" });
	check("new password logs in", newLogin.status === 200 && newLogin.json?.success === true);
	const token = newLogin.json?.data?.tokens?.access_token;

	// JSON reset endpoint still works for app clients
	const forgot2 = await req("POST", "/auth/forgot-password", { email: "test-local@example.com" });
	check("second forgot-password 200", forgot2.status === 200);
	const resetToken2 = tokenFromEmail("Reset", "/auth/reset-password");
	const resetJson = await req("POST", "/auth/reset-password", { token: resetToken2, password: "JsonStrong3!" });
	check("JSON reset POST still returns JSON", resetJson.status === 200 && resetJson.json?.success === true);
	const loginJson = await req("POST", "/auth/login", { email: "test-local@example.com", password: "JsonStrong3!" });
	check("login after JSON reset", loginJson.status === 200);
	const access = loginJson.json?.data?.tokens?.access_token ?? token;

	// 3. Native device registration endpoints
	const fcmToken = "fcm-token-test-1234567890-abcdefghijklmnop";
	const devUnauth = await req("POST", "/notifications/devices", { token: fcmToken, platform: "android" });
	check("device register requires auth", devUnauth.status === 401);
	const devAdd = await req("POST", "/notifications/devices", {
		token: fcmToken,
		platform: "android",
		device_id: "device-1",
		app_version: "1.0.0",
	}, access);
	check("device register 200", devAdd.status === 200 && devAdd.json?.data?.status === "ok");
	const devList = await req("GET", "/notifications/devices", undefined, access);
	check(
		"device list returns registered device",
		devList.status === 200 &&
			devList.json?.data?.length === 1 &&
			devList.json.data[0].platform === "android" &&
			devList.json.data[0].device_id === "device-1" &&
			!("token" in devList.json.data[0]),
	);
	const devUpsert = await req("POST", "/notifications/devices", { token: fcmToken, platform: "ios" }, access);
	check("device upsert 200", devUpsert.status === 200);
	const devList2 = await req("GET", "/notifications/devices", undefined, access);
	check(
		"device upsert updates platform without duplicating",
		devList2.json?.data?.length === 1 && devList2.json.data[0].platform === "ios",
	);
	const devBad = await req("POST", "/notifications/devices", { token: fcmToken, platform: "windows" }, access);
	check("device invalid platform rejected", devBad.status === 400);
	const devShort = await req("POST", "/notifications/devices", { token: "short", platform: "android" }, access);
	check("device short token rejected", devShort.status === 400);
	const devDel = await req("DELETE", "/notifications/devices", { token: fcmToken }, access);
	check("device delete 200", devDel.status === 200 && devDel.json?.data?.status === "deleted");
	const devList3 = await req("GET", "/notifications/devices", undefined, access);
	check("device removed", devList3.json?.data?.length === 0);

	// 4. Adhkar completion uses user's local date (not UTC)
	const setTz = await req("PUT", "/user/settings", { timezone: "Pacific/Honolulu" }, access);
	check("timezone setting saved", setTz.status === 200 && setTz.json?.data?.timezone === "Pacific/Honolulu");
	const localDate = new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		timeZone: "Pacific/Honolulu",
	}).format(new Date());
	const utcDate = new Date().toISOString().slice(0, 10);
	const today = await req("GET", "/adhkar/progress/today", undefined, access);
	check(
		"progress/today uses local date",
		today.status === 200 && today.json?.data?.date === localDate,
		`local=${localDate} utc=${utcDate}`,
	);
	const complete = await req("POST", "/adhkar/1/complete", { increment: 1 }, access);
	check(
		"completion stored under local date",
		complete.status === 200 && complete.json?.data?.completion_date === localDate,
		`got=${complete.json?.data?.completion_date}`,
	);
	const dbComp = db.prepare("SELECT completion_date FROM adhkar_completion WHERE dhikr_id = 1").get();
	check("DB completion_date is local date", dbComp?.completion_date === localDate, `db=${dbComp?.completion_date}`);
	const history = await req("GET", "/adhkar/progress/history?days=2", undefined, access);
	const histDates = (history.json?.data ?? []).map((x) => x.completion_date);
	check("history starts from local date", history.status === 200 && histDates.includes(localDate), histDates.join(","));
	check(
		"local-date differs from UTC during test (proves fix)",
		localDate !== utcDate,
		`local=${localDate} utc=${utcDate}`,
	);
} catch (e) {
	failed++;
	console.error("FAIL  unexpected error", e);
} finally {
	try {
		fs.rmSync(tmp, { force: true });
	} catch {}
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
