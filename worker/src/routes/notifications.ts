import { Hono } from "hono";
import type { AppEnv, Env } from "../lib/env";
import { nowISO } from "../lib/security";
import { authRequired } from "../middleware/auth";
import { error, ok } from "../lib/response";
import { pushToUser } from "../lib/push";
import type { PushNotificationPayload } from "../lib/fcm";

export const notificationRoutes = new Hono<AppEnv>();

/** System helper: create a notification and push it to the user's devices. */
export async function createNotification(
	env: Env,
	userId: string,
	type: string,
	title: string,
	body: string,
	data?: unknown,
	pushOptions?: Partial<Pick<PushNotificationPayload, "sound" | "androidSound" | "channel" | "route">>,
): Promise<void> {
	await env.DB.prepare(
		"INSERT INTO notifications (user_id, type, title, body, data, created_at) VALUES (?, ?, ?, ?, ?, ?)",
	)
		.bind(userId, type, title, body, data ? JSON.stringify(data) : null, nowISO())
		.run();

	await pushToUser(env, userId, {
		type,
		title,
		body,
		data: (data && typeof data === "object" ? (data as Record<string, unknown>) : undefined),
		channel: pushOptions?.channel ?? "general",
		sound: pushOptions?.sound ?? "default",
		androidSound: pushOptions?.androidSound,
		route: pushOptions?.route,
	});
}

notificationRoutes.use("*", authRequired);

// GET /notifications?limit=
notificationRoutes.get("/", async (c) => {
	const limitParam = parseInt(c.req.query("limit") ?? "", 10);
	const limit = Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 100 ? limitParam : 50;
	const res = await c.env.DB.prepare(
		"SELECT id, type, title, body, data, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
	)
		.bind(c.get("userId"), limit)
		.all();
	const items = (res.results as Record<string, unknown>[]).map((n) => ({
		...n,
		read: n.read_at !== null,
		data: n.data ? JSON.parse(String(n.data)) : undefined,
	}));
	const unread = (await c.env.DB.prepare(
		"SELECT COUNT(*) as n FROM notifications WHERE user_id = ? AND read_at IS NULL",
	)
		.bind(c.get("userId"))
		.first()) as { n: number } | null;
	return ok(c, { notifications: items, unread_count: unread?.n ?? 0 });
});

// POST /notifications/:id/read
notificationRoutes.post("/:id/read", async (c) => {
	const id = parseInt(c.req.param("id"), 10);
	if (!Number.isFinite(id) || id <= 0) return error(c, 400, "VALIDATION_ERROR", "Invalid notification id");
	await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?")
		.bind(nowISO(), id, c.get("userId"))
		.run();
	return ok(c, { status: "ok" });
});

// POST /notifications/read-all
notificationRoutes.post("/read-all", async (c) => {
	await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL")
		.bind(nowISO(), c.get("userId"))
		.run();
	return ok(c, { status: "ok" });
});

// ---- native mobile push devices (FCM) -------------------------------------

// POST /notifications/devices
notificationRoutes.post("/devices", async (c) => {
	let body: {
		token?: string;
		platform?: string;
		device_id?: string;
		app_version?: string;
	};
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	const token = (body.token ?? "").trim();
	const platform = (body.platform ?? "").trim().toLowerCase();
	if (token.length < 20 || token.length > 4096) {
		return error(c, 400, "VALIDATION_ERROR", "A valid FCM device token is required");
	}
	if (platform !== "android" && platform !== "ios") {
		return error(c, 400, "VALIDATION_ERROR", "platform must be android or ios");
	}
	const deviceID = typeof body.device_id === "string" ? body.device_id.slice(0, 200) : null;
	const appVersion = typeof body.app_version === "string" ? body.app_version.slice(0, 50) : null;
	const now = nowISO();
	await c.env.DB.prepare(
		`INSERT INTO push_devices (user_id, token, platform, device_id, app_version, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (token) DO UPDATE SET
		   user_id = excluded.user_id,
		   platform = excluded.platform,
		   device_id = excluded.device_id,
		   app_version = excluded.app_version,
		   updated_at = excluded.updated_at`,
	)
		.bind(c.get("userId"), token, platform, deviceID, appVersion, now, now)
		.run();
	return ok(c, { status: "ok" });
});

// DELETE /notifications/devices  body: { token }
notificationRoutes.delete("/devices", async (c) => {
	let body: { token?: string };
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	const token = (body.token ?? "").trim();
	if (!token) return error(c, 400, "INVALID_REQUEST", "token is required");
	await c.env.DB.prepare("DELETE FROM push_devices WHERE user_id = ? AND token = ?")
		.bind(c.get("userId"), token)
		.run();
	return ok(c, { status: "deleted" });
});

// GET /notifications/devices
notificationRoutes.get("/devices", async (c) => {
	const res = await c.env.DB.prepare(
		"SELECT id, platform, device_id, app_version, created_at, updated_at FROM push_devices WHERE user_id = ? ORDER BY updated_at DESC",
	)
		.bind(c.get("userId"))
		.all();
	return ok(c, res.results);
});

// ---- web push subscriptions ------------------------------------------------

// POST /notifications/push/subscribe
notificationRoutes.post("/push/subscribe", async (c) => {
	let body: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	const endpoint = body.endpoint ?? "";
	const p256dh = body.keys?.p256dh ?? "";
	const auth = body.keys?.auth ?? "";
	if (!endpoint.startsWith("https://") || !p256dh || !auth) {
		return error(c, 400, "INVALID_REQUEST", "Valid endpoint and keys are required");
	}
	await c.env.DB.prepare(
		`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT (endpoint) DO UPDATE SET
		   user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, last_used_at = excluded.created_at`,
	)
		.bind(c.get("userId"), endpoint, p256dh, auth, nowISO())
		.run();
	return ok(c, { status: "ok" });
});

// POST /notifications/push/unsubscribe
notificationRoutes.post("/push/unsubscribe", async (c) => {
	let body: { endpoint?: string };
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	if (!body.endpoint) return error(c, 400, "INVALID_REQUEST", "endpoint is required");
	await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?")
		.bind(c.get("userId"), body.endpoint)
		.run();
	return ok(c, { status: "deleted" });
});

// GET /notifications/push/subscriptions
notificationRoutes.get("/push/subscriptions", async (c) => {
	const res = await c.env.DB.prepare(
		"SELECT id, endpoint, created_at, last_used_at FROM push_subscriptions WHERE user_id = ?",
	)
		.bind(c.get("userId"))
		.all();
	return ok(c, res.results);
});