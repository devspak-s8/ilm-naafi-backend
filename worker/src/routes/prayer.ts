import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { newAppError } from "../lib/errors";
import { nowISO } from "../lib/security";
import { authRequired } from "../middleware/auth";
import { error, handleError, ok } from "../lib/response";
import {
	type AsrSchool,
	type HighLatitudeRule,
	type PrayerMethod,
	PRAYER_METHODS,
	computePrayerTimes,
	isValidTimezone,
	localDate,
	localTime,
	nextPrayer,
} from "../lib/prayer";

export const prayerRoutes = new Hono<AppEnv>();
export const khatmRoutes = new Hono<AppEnv>();

const TOTAL_QURAN_PAGES = 604;

export interface PrayerSettings {
	latitude: number;
	longitude: number;
	method?: PrayerMethod;
	asr?: AsrSchool;
	highLatitude?: HighLatitudeRule;
	elevation?: number;
	imsakOffset?: number;
	alerts?: { enabled?: boolean; beforeMinutes?: number };
}

const ASR_SCHOOLS: AsrSchool[] = ["standard", "hanafi"];
const HIGH_LATITUDE: HighLatitudeRule[] = [
	"none",
	"middle_of_night",
	"angle_based",
	"one_seventh",
];

function num(value: unknown): number | null {
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) ? n : null;
}

/** Validate and normalise a prayer settings object. */
export function parsePrayerSettings(raw: unknown): PrayerSettings | string {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return "prayer settings must be an object";
	}
	const input = raw as Record<string, unknown>;
	const latitude = num(input.latitude);
	const longitude = num(input.longitude);
	if (latitude === null || latitude < -90 || latitude > 90) return "latitude must be between -90 and 90";
	if (longitude === null || longitude < -180 || longitude > 180) {
		return "longitude must be between -180 and 180";
	}

	const method = (input.method ?? "MWL") as PrayerMethod;
	if (!PRAYER_METHODS.includes(method)) {
		return `method must be one of ${PRAYER_METHODS.join(", ")}`;
	}
	const asr = (input.asr ?? "standard") as AsrSchool;
	if (!ASR_SCHOOLS.includes(asr)) return "asr must be standard or hanafi";
	const highLatitude = (input.highLatitude ?? "middle_of_night") as HighLatitudeRule;
	if (!HIGH_LATITUDE.includes(highLatitude)) {
		return `highLatitude must be one of ${HIGH_LATITUDE.join(", ")}`;
	}

	const elevation = num(input.elevation) ?? 0;
	const imsakOffset = num(input.imsakOffset) ?? 0;
	if (elevation < -500 || elevation > 9000) return "elevation must be between -500 and 9000 metres";
	if (imsakOffset < 0 || imsakOffset > 60) return "imsakOffset must be between 0 and 60 minutes";

	let alerts: PrayerSettings["alerts"];
	if (input.alerts !== undefined) {
		if (typeof input.alerts !== "object" || input.alerts === null) {
			return "alerts must be an object";
		}
		const a = input.alerts as Record<string, unknown>;
		const beforeMinutes = num(a.beforeMinutes) ?? 30;
		if (beforeMinutes < 0 || beforeMinutes > 120) {
			return "alerts.beforeMinutes must be between 0 and 120";
		}
		alerts = { enabled: a.enabled === true, beforeMinutes };
	}

	return { latitude, longitude, method, asr, highLatitude, elevation, imsakOffset, alerts };
}

async function readUserSettings(env: AppEnv["Bindings"], userId: string): Promise<Record<string, unknown>> {
	const row = (await env.DB.prepare("SELECT settings FROM user_settings WHERE user_id = ?")
		.bind(userId)
		.first()) as { settings: string } | null;
	if (!row) return {};
	try {
		return JSON.parse(row.settings) as Record<string, unknown>;
	} catch {
		return {};
	}
}

function timezoneOf(settings: Record<string, unknown>): string {
	const tz = settings.timezone;
	return typeof tz === "string" && tz ? tz : "UTC";
}

function shapeTimes(times: ReturnType<typeof computePrayerTimes>, timezone: string, now: Date) {
	const names = ["imsak", "fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"] as const;
	const out: Record<string, { utc: string; local: string }> = {};
	for (const name of names) {
		const at = times[name];
		if (Number.isNaN(at.getTime())) {
			out[name] = { utc: "", local: "" };
			continue;
		}
		out[name] = { utc: at.toISOString(), local: localTime(at, timezone) };
	}
	const next = nextPrayer(times, now);
	return {
		times: out,
		next: next
			? {
					name: next.name,
					at: next.at.toISOString(),
					local: localTime(next.at, timezone),
					inSeconds: Math.max(0, Math.round((next.at.getTime() - now.getTime()) / 1000)),
				}
			: null,
	};
}

// GET /prayer/times?lat=&lon=&date=&method=&asr=&highLat=&elevation=&imsakOffset=&tz=
// Public: the client supplies coordinates (from browser geolocation) and a timezone.
prayerRoutes.get("/times", (c) => {
	try {
		const latitude = num(c.req.query("lat"));
		const longitude = num(c.req.query("lon"));
		if (latitude === null || longitude === null) {
			return error(c, 400, "PRAYER_LOCATION_REQUIRED", "lat and lon query parameters are required");
		}
		const timezone = c.req.query("tz") || "UTC";
		const now = new Date();
		let date: string;
		try {
			date = c.req.query("date") || localDate(now, timezone);
		} catch {
			return error(c, 400, "INVALID_TIMEZONE", "Unrecognised timezone");
		}

		const settings = parsePrayerSettings({
			latitude,
			longitude,
			method: c.req.query("method"),
			asr: c.req.query("asr"),
			highLatitude: c.req.query("highLat"),
			elevation: c.req.query("elevation"),
			imsakOffset: c.req.query("imsakOffset"),
		});
		if (typeof settings === "string") {
			return error(c, 400, "INVALID_PRAYER_SETTINGS", settings);
		}

		const times = computePrayerTimes({
			latitude: settings.latitude,
			longitude: settings.longitude,
			date,
			method: settings.method,
			asr: settings.asr,
			highLatitude: settings.highLatitude,
			elevation: settings.elevation,
			imsakOffset: settings.imsakOffset,
		});
		return ok(c, {
			date,
			timezone,
			method: settings.method,
			asr: settings.asr,
			highLatitude: settings.highLatitude,
			...shapeTimes(times, timezone, now),
		});
	} catch (e) {
		if (e instanceof Error && /date must|latitude|longitude/.test(e.message)) {
			return error(c, 400, "INVALID_PRAYER_INPUT", e.message);
		}
		return handleError(c, e);
	}
});

// GET /prayer/today — uses the authenticated user's stored coordinates + timezone.
prayerRoutes.get("/today", authRequired, async (c) => {
	try {
		const settings = await readUserSettings(c.env, c.get("userId"));
		const parsed = parsePrayerSettings(settings.prayer);
		if (typeof parsed === "string") {
			return error(
				c,
				400,
				"PRAYER_SETTINGS_REQUIRED",
				typeof settings.prayer === "undefined"
					? "Set your location first: PUT /prayer/settings { latitude, longitude, timezone }"
					: parsed,
			);
		}
		// Refuse rather than silently serve UTC times: alerts computed from a UTC
		// fallback fire at the wrong local hour, which is worse than an error.
		const timezone = settings.timezone;
		if (typeof timezone !== "string" || !isValidTimezone(timezone)) {
			return error(
				c,
				400,
				"PRAYER_TIMEZONE_REQUIRED",
				"Set your timezone (IANA, e.g. Africa/Lagos) via PUT /prayer/settings",
			);
		}
		const now = new Date();
		const date = localDate(now, timezone);
		const times = computePrayerTimes({
			latitude: parsed.latitude,
			longitude: parsed.longitude,
			date,
			method: parsed.method,
			asr: parsed.asr,
			highLatitude: parsed.highLatitude,
			elevation: parsed.elevation,
			imsakOffset: parsed.imsakOffset,
		});
		return ok(c, {
			date,
			timezone,
			method: parsed.method,
			asr: parsed.asr,
			highLatitude: parsed.highLatitude,
			...shapeTimes(times, timezone, now),
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// PUT /prayer/settings — validated, merges into user settings under "prayer".
prayerRoutes.put("/settings", authRequired, async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	const parsed = parsePrayerSettings(body);
	if (typeof parsed === "string") {
		return error(c, 400, "INVALID_PRAYER_SETTINGS", parsed);
	}

	// The timezone is stored alongside (settings.timezone) because alerts are
	// meaningless without it; the frontend can pass Intl...resolvedOptions().timeZone.
	const timezone = typeof body.timezone === "string" ? body.timezone.trim() : "";
	if (timezone && !isValidTimezone(timezone)) {
		return error(c, 400, "INVALID_TIMEZONE", "timezone must be an IANA name, e.g. Africa/Lagos");
	}

	const userId = c.get("userId");
	const existing = await readUserSettings(c.env, userId);
	if (!timezone && (typeof existing.timezone !== "string" || !isValidTimezone(existing.timezone))) {
		return error(
			c,
			400,
			"PRAYER_TIMEZONE_REQUIRED",
			"timezone is required, e.g. Intl.DateTimeFormat().resolvedOptions().timeZone",
		);
	}

	const merged = {
		...existing,
		prayer: parsed,
		...(timezone ? { timezone } : {}),
	};
	await c.env.DB.prepare(
		`INSERT INTO user_settings (user_id, settings, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
	)
		.bind(userId, JSON.stringify(merged), nowISO())
		.run();
	return ok(c, { prayer: parsed, timezone: (merged as { timezone?: string }).timezone ?? "UTC" });
});

// GET /prayer/ramadan?lat=&lon=&tz=&date= — suhoor/iftar for a location and date.
prayerRoutes.get("/ramadan", (c) => {
	try {
		const parsed = parsePrayerSettings({
			latitude: num(c.req.query("lat")),
			longitude: num(c.req.query("lon")),
			method: c.req.query("method"),
			asr: c.req.query("asr"),
			highLatitude: c.req.query("highLat"),
			imsakOffset: c.req.query("imsakOffset"),
		});
		if (typeof parsed === "string") {
			return error(c, 400, "PRAYER_LOCATION_REQUIRED", "lat and lon query parameters are required");
		}
		const timezone = c.req.query("tz") || "UTC";
		const now = new Date();
		let date: string;
		try {
			date = c.req.query("date") || localDate(now, timezone);
		} catch {
			return error(c, 400, "INVALID_TIMEZONE", "Unrecognised timezone");
		}

		const times = computePrayerTimes({
			latitude: parsed.latitude,
			longitude: parsed.longitude,
			date,
			method: parsed.method,
			asr: parsed.asr,
			highLatitude: parsed.highLatitude,
			elevation: parsed.elevation,
			imsakOffset: parsed.imsakOffset,
		});
		const fastingMinutes = Math.round((times.maghrib.getTime() - times.imsak.getTime()) / 60000);
		return ok(c, {
			date,
			timezone,
			suhoor: { utc: times.imsak.toISOString(), local: localTime(times.imsak, timezone) },
			iftar: { utc: times.maghrib.toISOString(), local: localTime(times.maghrib, timezone) },
			fastingMinutes,
		});
	} catch (e) {
		return handleError(c, e);
	}
});

// --- Quran khatm (completion) plan -------------------------------------------

khatmRoutes.use("*", authRequired);

interface KhatmRow {
	user_id: string;
	target_days: number;
	start_date: string;
	completed_pages: number;
	created_at: string;
	updated_at: string;
}

function daysBetween(from: string, to: string): number {
	const a = Date.parse(`${from}T00:00:00Z`);
	const b = Date.parse(`${to}T00:00:00Z`);
	if (Number.isNaN(a) || Number.isNaN(b)) return 0;
	return Math.round((b - a) / 86_400_000);
}

function isDate(value: unknown): value is string {
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function shapePlan(row: KhatmRow, today: string) {
	const pagesPerDay = TOTAL_QURAN_PAGES / row.target_days;
	const dayIndex = daysBetween(row.start_date, today) + 1;
	const expected = Math.min(TOTAL_QURAN_PAGES, Math.round(dayIndex * pagesPerDay));
	const from = Math.min(TOTAL_QURAN_PAGES, Math.floor((dayIndex - 1) * pagesPerDay) + 1);
	const to = Math.min(TOTAL_QURAN_PAGES, Math.ceil(dayIndex * pagesPerDay));
	const finished = dayIndex > row.target_days;
	return {
		targetDays: row.target_days,
		startDate: row.start_date,
		pagesPerDay: Math.round(pagesPerDay * 10) / 10,
		completedPages: row.completed_pages,
		totalPages: TOTAL_QURAN_PAGES,
		percent: Math.round((row.completed_pages / TOTAL_QURAN_PAGES) * 1000) / 10,
		dayIndex: Math.min(dayIndex, row.target_days),
		todayPortion: finished ? null : { fromPage: from, toPage: to, pages: to - from + 1 },
		expectedPages: expected,
		status: finished
			? "finished"
			: row.completed_pages >= expected
				? "on_track"
				: "behind",
		remainingPages: Math.max(0, TOTAL_QURAN_PAGES - row.completed_pages),
	};
}

// GET /quran/khatm
khatmRoutes.get("/", async (c) => {
	try {
		const settings = await readUserSettings(c.env, c.get("userId"));
		const timezone = timezoneOf(settings);
		const today = localDate(new Date(), timezone);
		const row = (await c.env.DB.prepare("SELECT * FROM quran_khatm_plans WHERE user_id = ?")
			.bind(c.get("userId"))
			.first()) as KhatmRow | null;
		if (!row) return ok(c, { plan: null, today });
		return ok(c, { plan: shapePlan(row, today), today });
	} catch (e) {
		return handleError(c, e);
	}
});

// PUT /quran/khatm { targetDays, startDate? } — create or replace the plan.
khatmRoutes.put("/", async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	const targetDays = num(body.targetDays);
	if (targetDays === null || targetDays < 1 || targetDays > 365) {
		return error(c, 400, "INVALID_TARGET", "targetDays must be between 1 and 365");
	}
	const settings = await readUserSettings(c.env, c.get("userId"));
	const timezone = timezoneOf(settings);
	const today = localDate(new Date(), timezone);
	const startDate = isDate(body.startDate) ? body.startDate : today;
	if (daysBetween(startDate, today) > 0) {
		return error(c, 400, "INVALID_START_DATE", "startDate cannot be in the past");
	}

	const userId = c.get("userId");
	const now = nowISO();
	await c.env.DB.prepare(
		`INSERT INTO quran_khatm_plans (user_id, target_days, start_date, completed_pages, created_at, updated_at)
		 VALUES (?, ?, ?, 0, ?, ?)
		 ON CONFLICT (user_id) DO UPDATE SET
		   target_days = excluded.target_days,
		   start_date = excluded.start_date,
		   completed_pages = 0,
		   updated_at = excluded.updated_at`,
	)
		.bind(userId, Math.round(targetDays), startDate, now, now)
		.run();

	const row = (await c.env.DB.prepare("SELECT * FROM quran_khatm_plans WHERE user_id = ?")
		.bind(userId)
		.first()) as KhatmRow;
	return ok(c, { plan: shapePlan(row, today), today });
});

// POST /quran/khatm/progress { completedPages }
khatmRoutes.post("/progress", async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	const pages = num(body.completedPages);
	if (pages === null || pages < 0 || pages > TOTAL_QURAN_PAGES) {
		return error(c, 400, "INVALID_PROGRESS", `completedPages must be between 0 and ${TOTAL_QURAN_PAGES}`);
	}
	const userId = c.get("userId");
	const existing = (await c.env.DB.prepare(
		"SELECT * FROM quran_khatm_plans WHERE user_id = ?",
	)
		.bind(userId)
		.first()) as KhatmRow | null;
	if (!existing) {
		return error(c, 404, "KHATM_PLAN_NOT_FOUND", "Create a plan first: PUT /quran/khatm");
	}

	await c.env.DB.prepare("UPDATE quran_khatm_plans SET completed_pages = ?, updated_at = ? WHERE user_id = ?")
		.bind(Math.round(pages), nowISO(), userId)
		.run();

	const settings = await readUserSettings(c.env, userId);
	const today = localDate(new Date(), timezoneOf(settings));
	const row = (await c.env.DB.prepare("SELECT * FROM quran_khatm_plans WHERE user_id = ?")
		.bind(userId)
		.first()) as KhatmRow;
	return ok(c, { plan: shapePlan(row, today), today });
});

// DELETE /quran/khatm
khatmRoutes.delete("/", async (c) => {
	await c.env.DB.prepare("DELETE FROM quran_khatm_plans WHERE user_id = ?").bind(c.get("userId")).run();
	return ok(c, { deleted: true });
});
