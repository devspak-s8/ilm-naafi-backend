import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { AppEnv, Env } from "./lib/env";
import { error, handleError } from "./lib/response";
import { clientIP } from "./lib/request";
import { runAdhkarReminders, runPrayerAlerts } from "./scheduled";
import { authRoutes } from "./routes/auth";
import { userRoutes } from "./routes/user";
import { quranRoutes } from "./routes/quran";
import { quranAudioRoutes } from "./routes/quran-audio";
import { contentRoutes } from "./routes/content";
import { adhkarRoutes } from "./routes/adhkar";
import { duaRoutes } from "./routes/dua";
import { hadithRoutes } from "./routes/hadith";
import { moderationRoutes } from "./routes/moderation";
import { hadeethEncRoutes } from "./routes/hadeethenc";
import { quranEncRoutes } from "./routes/quranenc";
import { scholarshipRoutes } from "./routes/scholarships";
import { khatmRoutes, prayerRoutes } from "./routes/prayer";
import { adhanRoutes } from "./routes/adhan";
import { healthRoutes } from "./routes/health";
import { notificationRoutes } from "./routes/notifications";
import { passkeyRoutes } from "./routes/passkeys";
import { settingsRoutes } from "./routes/settings";
import { murajaahRoutes } from "./routes/murajaah";

const app = new Hono<AppEnv>();

// ---- global middleware -------------------------------------------------

const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
	await next();
	c.header("X-Content-Type-Options", "nosniff");
	c.header("X-Frame-Options", "DENY");
	c.header("X-XSS-Protection", "1; mode=block");
	c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
	if (!c.res.headers.get("Content-Security-Policy")) {
		c.header("Content-Security-Policy", "default-src 'self'");
	}
};

const logger: MiddlewareHandler<AppEnv> = async (c, next) => {
	const start = Date.now();
	await next();
	const ray = c.req.header("CF-Ray");
	if (ray) {
		console.log(`${c.req.method} ${c.req.path} ${clientIP(c)} cf-ray=${ray} ${Date.now() - start}ms`);
	} else {
		console.log(`${c.req.method} ${c.req.path} ${clientIP(c)} ${Date.now() - start}ms`);
	}
};

const cors: MiddlewareHandler<AppEnv> = async (c, next) => {
	const origin = c.req.header("Origin");
	const allowed = (c.env.CORS_ALLOWED_ORIGINS ?? "")
		.split(",")
		.map((o) => o.trim())
		.filter(Boolean);
	if (origin && allowed.includes(origin)) {
		c.header("Access-Control-Allow-Origin", origin);
		c.header("Vary", "Origin");
		c.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
		c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, If-Range");
		c.header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type");
		c.header("Access-Control-Max-Age", "86400");
		if (c.req.method === "OPTIONS") {
			return c.body(null, 204);
		}
	}
	await next();
};

app.use("*", logger);
app.use("*", securityHeaders);
app.use("*", cors);

// ---- routes --------------------------------------------------------------

app.route("/", healthRoutes);
app.route("/auth", authRoutes);
app.route("/auth/passkeys", passkeyRoutes);
app.route("/user", userRoutes);
app.route("/user", settingsRoutes);
app.route("/moderation", moderationRoutes);
app.route("/notifications", notificationRoutes);
// Register the translation/tafsir routes before /quran so they are not caught
// by quranRoutes' protected sub-router.
app.route("/quran/translations", quranEncRoutes);
app.route("/scholarships", scholarshipRoutes);
app.route("/quran", quranAudioRoutes);
app.route("/quran", quranRoutes);
app.route("/api/v1/quran", contentRoutes);
app.route("/adhkar", adhkarRoutes);
app.route("/dua", duaRoutes);
app.route("/hadith", hadithRoutes);
app.route("/hadeeth-enc", hadeethEncRoutes);
// More specific than /prayer so the public adhan audio sub-router is matched first.
app.route("/prayer/adhan", adhanRoutes);
app.route("/prayer", prayerRoutes);
app.route("/murajaah", murajaahRoutes);
app.route("/quran/khatm", khatmRoutes);

app.notFound((c) => error(c, 404, "NOT_FOUND", "Not found"));

app.onError((err, c) => {
	console.error("worker error", err);
	return handleError(c, err);
});

export default {
	fetch: app.fetch,
	async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
		// Cron runs every minute for prayer alerts; adhkar reminders only need a
		// ten-minute cadence, so they are gated to keep the extra runs cheap.
		await runPrayerAlerts(env);
		if (new Date().getMinutes() % 10 === 0) {
			await runAdhkarReminders(env);
		}
	},
} satisfies ExportedHandler<Env>;