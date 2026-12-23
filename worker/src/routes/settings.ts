import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { nowISO } from "../lib/security";
import { DEFAULT_EXPLICIT_CONTENT_FILTER } from "../lib/moderation";
import { authRequired } from "../middleware/auth";
import { error, ok } from "../lib/response";

export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.use("*", authRequired);

function withModerationDefault(settings: Record<string, unknown>): Record<string, unknown> {
	const out = { ...settings };
	if (typeof out.explicit_content_filter !== "boolean") {
		out.explicit_content_filter = DEFAULT_EXPLICIT_CONTENT_FILTER;
	}
	return out;
}

// GET /user/settings
settingsRoutes.get("/settings", async (c) => {
	const row = (await c.env.DB.prepare("SELECT settings FROM user_settings WHERE user_id = ?")
		.bind(c.get("userId"))
		.first()) as { settings: string } | null;
	if (!row) return ok(c, withModerationDefault({}));
	try {
		const parsed = JSON.parse(row.settings);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return ok(c, withModerationDefault(parsed as Record<string, unknown>));
		}
	} catch {
		/* fall through to defaults */
	}
	return ok(c, withModerationDefault({}));
});

// PUT /user/settings — merge into stored settings
settingsRoutes.put("/settings", async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return error(c, 400, "INVALID_REQUEST", "Invalid settings object");
	}
	if (
		"explicit_content_filter" in body &&
		typeof body.explicit_content_filter !== "boolean"
	) {
		return error(
			c,
			400,
			"INVALID_SETTING",
			"explicit_content_filter must be true or false",
		);
	}

	const userId = c.get("userId");
	const existingRow = (await c.env.DB.prepare("SELECT settings FROM user_settings WHERE user_id = ?")
		.bind(userId)
		.first()) as { settings: string } | null;
	let merged: Record<string, unknown> = {};
	if (existingRow) {
		try {
			const parsed = JSON.parse(existingRow.settings);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				merged = parsed as Record<string, unknown>;
			}
		} catch {
			merged = {};
		}
	}
	merged = withModerationDefault({ ...merged, ...body });

	const settings = JSON.stringify(merged);
	await c.env.DB.prepare(
		`INSERT INTO user_settings (user_id, settings, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
	)
		.bind(userId, settings, nowISO())
		.run();
	return ok(c, merged);
});
