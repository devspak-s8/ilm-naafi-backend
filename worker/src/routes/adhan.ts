import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import {
	ADHAN_AUDIO,
	ADHAN_AUDIO_NOTIFICATION_NOTE,
	ADHAN_AUDIO_REVIEW_NOTE,
	ADHAN_AUDIO_REVIEW_STATUS,
	findAdhanAudio,
	publicAdhanAudio,
} from "../lib/adhan-audio";
import { error, handleError, ok } from "../lib/response";

/**
 * Public full-adhan audio catalogue and stream proxy.
 *
 * The Worker proxies bytes from the verified source (with Range support) so the
 * Flutter app only talks to the Ilm Nafi API. Files are small MP3s and are not
 * stored in D1 or the repository. Push notification sounds must remain bundled
 * in the app; this route is only for foreground "Time to pray" playback.
 */
export const adhanRoutes = new Hono<AppEnv>();

const UPSTREAM_TIMEOUT_MS = 15_000;
const USER_AGENT = "IlmNafi/1.0 (+https://ilm-naafi.com)";

function apiBaseURL(c: Context<AppEnv>): string {
	return (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, "");
}

function isSingleByteRange(value: string): boolean {
	return /^bytes=(?:\d+-\d*|-\d+)$/.test(value);
}

// GET /prayer/adhan — public catalogue of playable full-adhan recordings.
adhanRoutes.get("/", (c) => {
	const baseURL = apiBaseURL(c);
	return ok(c, {
		recordings: ADHAN_AUDIO.map((recording) => publicAdhanAudio(recording, baseURL)),
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		review_note: ADHAN_AUDIO_REVIEW_NOTE,
		notification_note: ADHAN_AUDIO_NOTIFICATION_NOTE,
	});
});

// GET|HEAD /prayer/adhan/:id/audio — stream proxied MP3, with optional Range.
adhanRoutes.on(["GET", "HEAD"], "/:id/audio", async (c) => {
	const recording = findAdhanAudio(c.req.param("id"));
	if (!recording) return error(c, 404, "ADHAN_AUDIO_NOT_FOUND", "Adhan audio not found");

	const headers = new Headers({
		Accept: "audio/mpeg, audio/*;q=0.9, */*;q=0.1",
		"User-Agent": USER_AGENT,
	});
	const range = c.req.header("Range")?.trim();
	if (range && isSingleByteRange(range)) headers.set("Range", range);

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
	let upstream: Response;
	try {
		upstream = await fetch(recording.upstream_url, {
			method: c.req.method === "HEAD" ? "HEAD" : "GET",
			headers,
			redirect: "follow",
			signal: controller.signal,
		});
	} catch (e) {
		console.error(`adhan audio upstream error for ${recording.id}`, e);
		return error(c, 503, "ADHAN_AUDIO_UNAVAILABLE", "Adhan audio is temporarily unavailable");
	} finally {
		clearTimeout(timer);
	}

	if (upstream.status === 416) {
		const out = new Headers({
			"Accept-Ranges": "bytes",
			"Cache-Control": "no-store",
		});
		const contentRange = upstream.headers.get("Content-Range");
		out.set("Content-Range", contentRange ?? `bytes */${recording.file_size_bytes}`);
		return new Response(null, { status: 416, headers: out });
	}

	const contentType = (upstream.headers.get("Content-Type") || "").toLowerCase();
	const hasBody = c.req.method === "HEAD" ? true : upstream.body !== null;
	if (!upstream.ok || !contentType.startsWith("audio/") || !hasBody) {
		console.error(`adhan audio upstream invalid response for ${recording.id}: ${upstream.status} ${contentType}`);
		return error(c, 503, "ADHAN_AUDIO_UNAVAILABLE", "Adhan audio is temporarily unavailable");
	}

	const out = new Headers({
		"Content-Type": contentType,
		"Accept-Ranges": "bytes",
		"Cache-Control": "public, max-age=86400",
		"Content-Disposition": `inline; filename="${recording.filename}"`,
	});
	for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
		const value = upstream.headers.get(name);
		if (value) out.set(name, value);
	}

	return new Response(c.req.method === "HEAD" ? null : upstream.body, {
		status: upstream.status,
		headers: out,
	});
});

// GET /prayer/adhan/:id — one recording's metadata.
adhanRoutes.get("/:id", (c) => {
	const recording = findAdhanAudio(c.req.param("id"));
	if (!recording) return error(c, 404, "ADHAN_AUDIO_NOT_FOUND", "Adhan audio not found");
	try {
		return ok(c, publicAdhanAudio(recording, apiBaseURL(c)));
	} catch (e) {
		return handleError(c, e);
	}
});
