import { Hono } from "hono";
import type { AppEnv, Env } from "../lib/env";
import { nowISO } from "../lib/security";
import { isValidTimezone } from "../lib/prayer";
import { authRequired } from "../middleware/auth";
import { created, error, ok } from "../lib/response";

export const adhkarRoutes = new Hono<AppEnv>();

const CATEGORY_COLS = "id, name, arabic_name, description, icon, sort_order, is_active, created_at, updated_at";
const DHIKR_COLS = "id, category_id, title, arabic_text, transliteration, translation, repeat_count, sort_order, audio_url, is_active, created_at, updated_at";
const SOURCE_COLS = "id, dhikr_id, source_type, collection, reference, source_text, verification_status, created_at";

const SLUG_MAP: Record<string, string> = {
	morning: "Morning",
	evening: "Evening",
	"post-salah": "Post-Salah",
	"before-sleep": "Before Sleeping",
	"upon-waking": "Upon Waking",
};

function parseID(value: string): number | null {
	const n = parseInt(value, 10);
	return Number.isFinite(n) ? n : null;
}

async function getUserTimezone(env: Env, userId: string): Promise<string> {
	const row = (await env.DB.prepare("SELECT settings FROM user_settings WHERE user_id = ?").bind(userId).first()) as
		| { settings: string }
		| null;
	if (!row) return "UTC";
	try {
		const settings = JSON.parse(row.settings) as { timezone?: unknown };
		if (typeof settings.timezone === "string" && isValidTimezone(settings.timezone)) {
			return settings.timezone;
		}
	} catch {
		// malformed settings fall back to UTC
	}
	return "UTC";
}

function localDateInTz(date: Date, timezone: string): string | null {
	try {
		return new Intl.DateTimeFormat("en-CA", {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			timeZone: timezone,
		}).format(date);
	} catch {
		return null;
	}
}

/** Add/subtract whole days on a YYYY-MM-DD date without DST drift. */
function shiftDate(date: string, deltaDays: number): string {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

async function resolveUserDate(env: Env, userId: string, requested?: string): Promise<string> {
	if (requested && /^\d{4}-\d{2}-\d{2}$/.test(requested)) return requested;
	const timezone = await getUserTimezone(env, userId);
	return localDateInTz(new Date(), timezone) ?? new Date().toISOString().slice(0, 10);
}

const CATEGORY_EXISTS = "EXISTS (SELECT 1 FROM adhkar a WHERE a.category_id = dhikr_categories.id AND a.is_active = 1)";

// GET /adhkar/categories
adhkarRoutes.get("/categories", async (c) => {
	const res = await c.env.DB.prepare(
		`SELECT ${CATEGORY_COLS} FROM dhikr_categories WHERE is_active = 1 AND ${CATEGORY_EXISTS} ORDER BY sort_order ASC`,
	).all();
	return ok(c, res.results);
});

// GET /adhkar/categories/:id
adhkarRoutes.get("/categories/:id", async (c) => {
	const id = parseID(c.req.param("id"));
	if (id === null) return error(c, 400, "INVALID_CATEGORY_ID", "Invalid category id");
	const category = await c.env.DB.prepare(`SELECT ${CATEGORY_COLS} FROM dhikr_categories WHERE id = ?`).bind(id).first();
	if (!category) return error(c, 404, "NOT_FOUND", "ADHKAR_CATEGORY_NOT_FOUND");
	return ok(c, category);
});

// GET /adhkar/categories/:id/adhkar
adhkarRoutes.get("/categories/:id/adhkar", async (c) => {
	const id = parseID(c.req.param("id"));
	if (id === null) return error(c, 400, "INVALID_CATEGORY_ID", "Invalid category id");
	const category = await c.env.DB.prepare("SELECT id FROM dhikr_categories WHERE id = ?").bind(id).first();
	if (!category) return error(c, 404, "NOT_FOUND", "ADHKAR_CATEGORY_NOT_FOUND");
	const res = await c.env.DB.prepare(`SELECT ${DHIKR_COLS} FROM adhkar WHERE category_id = ? AND is_active = 1 ORDER BY sort_order ASC`).bind(id).all();
	return ok(c, res.results);
});

// ---- new grouped browsing layer --------------------------------------
// The original 132 source categories stay available at /adhkar/categories.
// These routes add ~18 top-level topics so the app can show a short list and
// then the relevant source categories/adhkar inside the selected topic.

const GROUP_COLS = "id, slug, name, arabic_name, description, icon, sort_order, is_active";

async function getGroup(env: Env, param: string): Promise<Record<string, unknown> | null> {
	return env.DB.prepare(
		`SELECT ${GROUP_COLS} FROM adhkar_groups
		 WHERE is_active = 1 AND (slug = ? OR CAST(id AS TEXT) = ?) LIMIT 1`,
	)
		.bind(param, param)
		.first() as Promise<Record<string, unknown> | null>;
}

// GET /adhkar/groups
adhkarRoutes.get("/groups", async (c) => {
	const res = await c.env.DB.prepare(
		`SELECT g.id, g.slug, g.name, g.arabic_name, g.description, g.icon, g.sort_order,
		        COUNT(DISTINCT c.id) AS category_count,
		        COUNT(a.id) AS adhkar_count
		 FROM adhkar_groups g
		 LEFT JOIN adhkar_group_categories gc ON gc.group_id = g.id
		 LEFT JOIN dhikr_categories c ON c.id = gc.category_id AND c.is_active = 1
		 LEFT JOIN adhkar a ON a.category_id = c.id AND a.is_active = 1
		 WHERE g.is_active = 1
		 GROUP BY g.id
		 HAVING COUNT(a.id) > 0
		 ORDER BY g.sort_order ASC, g.id ASC`,
	).all();
	return ok(c, res.results);
});

// GET /adhkar/groups/:slug
adhkarRoutes.get("/groups/:slug", async (c) => {
	const group = await getGroup(c.env, c.req.param("slug"));
	if (!group) return error(c, 404, "NOT_FOUND", "ADHKAR_GROUP_NOT_FOUND");
	const categories = await c.env.DB.prepare(
		`SELECT c.id, c.name, c.arabic_name, c.description, c.icon, c.sort_order,
		        COUNT(a.id) AS adhkar_count
		 FROM adhkar_group_categories gc
		 JOIN dhikr_categories c ON c.id = gc.category_id AND c.is_active = 1
		 LEFT JOIN adhkar a ON a.category_id = c.id AND a.is_active = 1
		 WHERE gc.group_id = ?
		 GROUP BY c.id
		 ORDER BY gc.sort_order ASC, c.sort_order ASC`,
	)
		.bind(group.id)
		.all();
	const rows = (categories.results ?? []) as Array<Record<string, unknown>>;
	return ok(c, {
		...group,
		category_count: rows.length,
		adhkar_count: rows.reduce((sum, row) => sum + Number(row.adhkar_count ?? 0), 0),
		categories: rows,
	});
});

// GET /adhkar/groups/:slug/adhkar
adhkarRoutes.get("/groups/:slug/adhkar", async (c) => {
	const group = await getGroup(c.env, c.req.param("slug"));
	if (!group) return error(c, 404, "NOT_FOUND", "ADHKAR_GROUP_NOT_FOUND");
	const res = await c.env.DB.prepare(
		`SELECT a.id, a.category_id, a.title, a.arabic_text, a.transliteration,
		        a.translation, a.repeat_count, a.sort_order, a.audio_url,
		        a.created_at, a.updated_at,
		        c.name AS category_name, c.arabic_name AS category_arabic_name,
		        c.description AS category_description, c.icon AS category_icon,
		        c.sort_order AS category_sort_order
		 FROM adhkar_group_categories gc
		 JOIN dhikr_categories c ON c.id = gc.category_id AND c.is_active = 1
		 JOIN adhkar a ON a.category_id = c.id AND a.is_active = 1
		 WHERE gc.group_id = ?
		 ORDER BY gc.sort_order ASC, c.sort_order ASC, a.sort_order ASC`,
	)
		.bind(group.id)
		.all();

	const categories = new Map<number, {
		id: number;
		name: string;
		arabic_name: string | null;
		description: string | null;
		icon: string | null;
		sort_order: number;
		adhkar: Array<Record<string, unknown>>;
	}>();
	for (const raw of (res.results ?? []) as Array<Record<string, unknown>>) {
		const categoryID = Number(raw.category_id);
		if (!categories.has(categoryID)) {
			categories.set(categoryID, {
				id: categoryID,
				name: String(raw.category_name ?? ""),
				arabic_name: (raw.category_arabic_name as string | null) ?? null,
				description: (raw.category_description as string | null) ?? null,
				icon: (raw.category_icon as string | null) ?? null,
				sort_order: Number(raw.category_sort_order ?? 0),
				adhkar: [],
			});
		}
		categories.get(categoryID)!.adhkar.push({
			id: raw.id,
			category_id: raw.category_id,
			title: raw.title,
			arabic_text: raw.arabic_text,
			transliteration: raw.transliteration,
			translation: raw.translation,
			repeat_count: raw.repeat_count,
			sort_order: raw.sort_order,
			audio_url: raw.audio_url,
			created_at: raw.created_at,
			updated_at: raw.updated_at,
		});
	}
	const categoryRows = [...categories.values()];
	return ok(c, {
		group,
		category_count: categoryRows.length,
		adhkar_count: categoryRows.reduce((sum, category) => sum + category.adhkar.length, 0),
		categories: categoryRows,
	});
});

// ---- authenticated adhkar routes --------------------------------------

const adhkarProtected = new Hono<AppEnv>();

// POST /adhkar/:id/complete
adhkarProtected.post("/:id/complete", authRequired, async (c) => {
	const id = parseID(c.req.param("id"));
	if (id === null) return error(c, 400, "INVALID_DHIKR_ID", "Invalid dhikr id");
	let increment = 1;
	try {
		const body = (await c.req.json()) as { increment?: number };
		if (body.increment && body.increment > 0) increment = body.increment;
	} catch {
		// body optional
	}

	const dhikr = (await c.env.DB.prepare(`SELECT ${DHIKR_COLS} FROM adhkar WHERE id = ?`).bind(id).first()) as { repeat_count: number } | null;
	if (!dhikr) return error(c, 404, "NOT_FOUND", "ADHKAR_NOT_FOUND");

	const userId = c.get("userId");
	const date = await resolveUserDate(c.env, userId);
	const required = dhikr.repeat_count > 0 ? dhikr.repeat_count : 1;

	const existing = (await c.env.DB.prepare(
		"SELECT completed_count FROM adhkar_completion WHERE user_id = ? AND dhikr_id = ? AND completion_date = ?",
	)
		.bind(userId, id, date)
		.first()) as { completed_count: number } | null;

	let completedCount = increment;
	if (existing) completedCount = existing.completed_count + increment;
	const reached = completedCount >= required;
	if (reached) completedCount = required;
	const completedAt = reached ? new Date().toISOString() : null;

	await c.env.DB.prepare(
		`INSERT INTO adhkar_completion (user_id, dhikr_id, completion_date, completed_count, required_count, completed_at, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (user_id, dhikr_id, completion_date) DO UPDATE SET
		   completed_count = excluded.completed_count,
		   required_count = excluded.required_count,
		   completed_at = excluded.completed_at`,
	)
		.bind(userId, id, date, completedCount, required, completedAt, nowISO())
		.run();

	return ok(c, {
		user_id: userId,
		dhikr_id: id,
		completion_date: date,
		completed_count: completedCount,
		required_count: required,
		completed_at: completedAt,
	});
});

// GET /adhkar/progress/today?date=
adhkarProtected.get("/progress/today", authRequired, async (c) => {
	const userId = c.get("userId");
	const date = await resolveUserDate(c.env, userId, c.req.query("date"));
	const progress: Record<string, unknown> = { date };

	const catName = async (name: string): Promise<number> => {
		const row = (await c.env.DB.prepare("SELECT id FROM dhikr_categories WHERE name = ? AND is_active = 1 LIMIT 1").bind(name).first()) as { id: number } | null;
		return row?.id ?? 0;
	};
	const fullyCompleted = async (categoryID: number): Promise<boolean> => {
		if (categoryID === 0) return false;
		const total = (await c.env.DB.prepare("SELECT COUNT(*) as n FROM adhkar WHERE category_id = ? AND is_active = 1").bind(categoryID).first()) as { n: number };
		if (!total || total.n === 0) return false;
		const done = (await c.env.DB.prepare(
			`SELECT COUNT(DISTINCT ac.dhikr_id) as n
			 FROM adhkar_completion ac JOIN adhkar a ON ac.dhikr_id = a.id
			 WHERE ac.user_id = ? AND a.category_id = ? AND ac.completion_date = ? AND ac.completed_count >= ac.required_count`,
		)
			.bind(userId, categoryID, date)
			.first()) as { n: number };
		return (done?.n ?? 0) >= total.n;
	};

	progress.morning_completed = await fullyCompleted(await catName("Morning"));
	progress.evening_completed = await fullyCompleted(await catName("Evening"));
	progress.post_salah_completed = await fullyCompleted(await catName("Post-Salah"));

	const total = (await c.env.DB.prepare("SELECT COUNT(*) as n FROM adhkar WHERE is_active = 1").first()) as { n: number };
	if (total && total.n > 0) {
		const done = (await c.env.DB.prepare(
			`SELECT COUNT(DISTINCT ac.dhikr_id) as n
			 FROM adhkar_completion ac
			 WHERE ac.user_id = ? AND ac.completion_date = ? AND ac.completed_count >= ac.required_count`,
		)
			.bind(userId, date)
			.first()) as { n: number };
		progress.overall_percent = Math.floor(((done?.n ?? 0) * 100) / total.n);
	} else {
		progress.overall_percent = 0;
	}

	return ok(c, progress);
});

// GET /adhkar/progress/history?days=
adhkarProtected.get("/progress/history", authRequired, async (c) => {
	const userId = c.get("userId");
	let days = parseInt(c.req.query("days") ?? "", 10);
	if (!Number.isFinite(days) || days <= 0) days = 7;
	days = Math.min(days, 90);
	const todayLocal = await resolveUserDate(c.env, userId);
	const history: unknown[] = [];
	for (let i = 0; i < days; i++) {
		const date = shiftDate(todayLocal, -i);
		const res = await c.env.DB.prepare(
			`SELECT id, user_id, dhikr_id, completion_date, completed_count, required_count, completed_at, created_at
			 FROM adhkar_completion WHERE user_id = ? AND completion_date = ?`,
		)
			.bind(userId, date)
			.all();
		history.push(...res.results);
	}
	return ok(c, history);
});

// POST /adhkar/reminders
adhkarProtected.post("/reminders", authRequired, async (c) => {
	const userId = c.get("userId");
	let body: { category_id?: number; enabled?: boolean; time?: string; notification_type?: string };
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid body");
	}
	const categoryID = body.category_id ?? 0;
	if (categoryID <= 0) return error(c, 400, "VALIDATION_ERROR", "INVALID_REMINDER_REQUEST");
	const category = await c.env.DB.prepare("SELECT id FROM dhikr_categories WHERE id = ?").bind(categoryID).first();
	if (!category) return error(c, 404, "NOT_FOUND", "ADHKAR_CATEGORY_NOT_FOUND");
	const notifType = body.notification_type || "normal";
	await c.env.DB.prepare(
		`INSERT INTO adhkar_reminders (user_id, category_id, enabled, time, notification_type, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (user_id, category_id) DO UPDATE SET
		   enabled = excluded.enabled, time = excluded.time,
		   notification_type = excluded.notification_type, updated_at = excluded.updated_at,
		   last_reminded_at = NULL`,
	)
		.bind(userId, categoryID, body.enabled === false ? 0 : 1, body.time ?? "", notifType, nowISO(), nowISO())
		.run();
	return created(c, { status: "ok" });
});

// PUT /adhkar/reminders/:id
adhkarProtected.put("/reminders/:id", authRequired, async (c) => {
	const userId = c.get("userId");
	const id = parseID(c.req.param("id"));
	if (id === null) return error(c, 400, "INVALID_CATEGORY_ID", "Invalid category id");
	let body: { enabled?: boolean; time?: string; notification_type?: string };
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid body");
	}
	await c.env.DB.prepare(
		"UPDATE adhkar_reminders SET enabled = ?, time = ?, notification_type = ?, updated_at = ?, last_reminded_at = NULL WHERE user_id = ? AND category_id = ?",
	)
		.bind(body.enabled === false ? 0 : 1, body.time ?? "", body.notification_type || "normal", nowISO(), userId, id)
		.run();
	return ok(c, { status: "ok" });
});

// GET /adhkar/reminders
adhkarProtected.get("/reminders", authRequired, async (c) => {
	const res = await c.env.DB.prepare(
		"SELECT id, user_id, category_id, enabled, time, notification_type, created_at, updated_at FROM adhkar_reminders WHERE user_id = ?",
	)
		.bind(c.get("userId"))
		.all();
	return ok(c, res.results);
});

// DELETE /adhkar/reminders/:id
adhkarProtected.delete("/reminders/:id", authRequired, async (c) => {
	const userId = c.get("userId");
	const id = parseID(c.req.param("id"));
	if (id === null) return error(c, 400, "INVALID_CATEGORY_ID", "Invalid category id");
	await c.env.DB.prepare("DELETE FROM adhkar_reminders WHERE user_id = ? AND category_id = ?").bind(userId, id).run();
	return ok(c, { status: "deleted" });
});

adhkarRoutes.route("/", adhkarProtected);

// GET /adhkar/:param â€” registered LAST so protected routes (/reminders) win.
// Numeric = dhikr by id (with sources), otherwise slug.
adhkarRoutes.get("/:param", async (c) => {
	const param = c.req.param("param");
	if (!param) return error(c, 400, "VALIDATION_ERROR", "INVALID_SLUG");

	if (/^\d+$/.test(param)) {
		const id = parseInt(param, 10);
		const dhikr = await c.env.DB.prepare(`SELECT ${DHIKR_COLS} FROM adhkar WHERE id = ?`).bind(id).first();
		if (!dhikr) return error(c, 404, "NOT_FOUND", "ADHKAR_NOT_FOUND");
		const sources = await c.env.DB.prepare(`SELECT ${SOURCE_COLS} FROM adhkar_sources WHERE dhikr_id = ?`).bind(id).all();
		return ok(c, { dhikr, sources: sources.results });
	}

	const name = SLUG_MAP[param.toLowerCase()] ?? param;
	const category = await c.env.DB.prepare("SELECT id FROM dhikr_categories WHERE name = ? AND is_active = 1 LIMIT 1").bind(name).first();
	if (!category) return error(c, 404, "NOT_FOUND", "ADHKAR_NOT_FOUND");
	const res = await c.env.DB.prepare(`SELECT ${DHIKR_COLS} FROM adhkar WHERE category_id = ? AND is_active = 1 ORDER BY sort_order ASC`)
		.bind((category as { id: number }).id)
		.all();
	return ok(c, res.results);
});