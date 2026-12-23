import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import {
	MODERATION_MAX_TEXT_CHARS,
	getExplicitContentFilter,
	isModerationSurface,
	moderateText,
	type ModerationSurface,
} from "../lib/moderation";
import { error, handleError, ok } from "../lib/response";
import { authRequired } from "../middleware/auth";
import { rateLimit } from "../middleware/rate-limit";

/**
 * Explicit-content moderation API.
 *
 * POST /moderation/check
 *   { "text": "...", "surface": "ai_input" | "ai_output" | "profile" |
 *     "note" | "comment" | "link" | "other" }
 *   -> { allowed, action, categories?, message? }
 *
 * The check is authenticated and rate-limited. Backend write/AI routes must
 * still call moderateText() themselves before storing or returning text;
 * this endpoint is for frontend preflight and for testing the policy.
 */
export const moderationRoutes = new Hono<AppEnv>();

moderationRoutes.use("*", authRequired);
moderationRoutes.use("/check", rateLimit("moderation-check"));

moderationRoutes.post("/check", async (c) => {
	let body: Record<string, unknown>;
	try {
		body = await c.req.json();
	} catch {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return error(c, 400, "INVALID_REQUEST", "Invalid request body");
	}

	const text = body.text;
	if (typeof text !== "string" || !text.trim()) {
		return error(c, 400, "VALIDATION_ERROR", "text is required");
	}
	if (text.length > MODERATION_MAX_TEXT_CHARS) {
		return error(
			c,
			400,
			"TEXT_TOO_LONG",
			`text must be ${MODERATION_MAX_TEXT_CHARS} characters or fewer`,
		);
	}

	let surface: ModerationSurface = "other";
	if (body.surface !== undefined) {
		if (!isModerationSurface(body.surface)) {
			return error(c, 400, "VALIDATION_ERROR", "Invalid surface");
		}
		surface = body.surface;
	}

	try {
		const userId = c.get("userId");
		const explicitFilter = await getExplicitContentFilter(c.env, userId);
		const result = await moderateText(c.env, text, {
			surface,
			explicitFilter,
			userId,
		});
		if (result.allowed) {
			return ok(c, { allowed: true, action: "allow" });
		}
		return ok(c, {
			allowed: false,
			action: "block",
			categories: result.categories,
			message: result.message,
		});
	} catch (e) {
		return handleError(c, e);
	}
});
