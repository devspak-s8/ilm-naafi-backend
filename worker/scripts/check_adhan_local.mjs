/**
 * Local checks for the public full-adhan audio catalogue and stream proxy.
 * No network or Cloudflare account: the Worker is bundled for Node and the
 * upstream audio responses are mocked.
 *
 *   node scripts/check_adhan_local.mjs
 */
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = path.join(process.env.TEMP || process.env.TMP || ".", "ilm-adhan-local-out.mjs");
const API = "https://api.ilm-naafi.com";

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

	const env = {
		APP_URL: API,
		CORS_ALLOWED_ORIGINS: "https://ilm-naafi.com",
	};
	const ctx = { waitUntil() {}, passThroughOnException() {} };
	const audioBytes = new Uint8Array(2048);
	for (let i = 0; i < audioBytes.length; i += 1) audioBytes[i] = i % 251;
	const upstreamCalls = [];
	let upstreamMode = "ok";

	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input.url;
		const method = init?.method ?? "GET";
		const headers = new Headers(init?.headers);
		upstreamCalls.push({ url, method, range: headers.get("range"), userAgent: headers.get("user-agent") });

		if (upstreamMode === "error") throw new Error("simulated upstream failure");
		if (upstreamMode === "html") {
			return new Response("<html>blocked</html>", { status: 200, headers: { "content-type": "text/html" } });
		}
		if (upstreamMode === "status-500") {
			return new Response("upstream error", { status: 500, headers: { "content-type": "text/plain" } });
		}
		if (upstreamMode === "range-not-satisfiable") {
			return new Response(null, { status: 416, headers: { "content-type": "audio/mpeg" } });
		}

		const range = headers.get("range");
		if (range) {
			const match = /^bytes=(\d+)-(\d*)$/.exec(range);
			if (match) {
				const start = Number(match[1]);
				const end = match[2] ? Math.min(Number(match[2]), audioBytes.length - 1) : audioBytes.length - 1;
				const chunk = audioBytes.slice(start, end + 1);
				return new Response(method === "HEAD" ? null : chunk, {
					status: 206,
					headers: {
						"content-type": "audio/mpeg",
						"content-length": String(chunk.length),
						"content-range": `bytes ${start}-${end}/${audioBytes.length}`,
						"accept-ranges": "bytes",
						etag: '"test-adhan-etag"',
					},
				});
			}
		}
		return new Response(method === "HEAD" ? null : audioBytes, {
			status: 200,
			headers: {
				"content-type": "audio/mpeg",
				"content-length": String(audioBytes.length),
				"accept-ranges": "bytes",
				etag: '"test-adhan-etag"',
			},
		});
	};

	async function request(pathname, options = {}) {
		const res = await worker.fetch(
			new Request(`${API}${pathname}`, {
				method: options.method ?? "GET",
				headers: options.headers ?? {},
			}),
			env,
			ctx,
		);
		const bytes = new Uint8Array(await res.arrayBuffer());
		const text = new TextDecoder().decode(bytes);
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {
			// Non-JSON response (e.g. binary audio).
		}
		return { res, text, bytes, json };
	}

	const catalog = await request("/prayer/adhan");
	check("catalog returns 200", catalog.res.status === 200);
	check("catalog uses API envelope", catalog.json?.success === true && Array.isArray(catalog.json?.data?.recordings));
	const recordings = catalog.json?.data?.recordings ?? [];
	check("catalog lists fifteen real recordings", recordings.length === 15, `got ${recordings.length}`);
	check(
		"catalog metadata is complete",
		recordings.every(
			(item) =>
				item.id &&
				item.title &&
				item.format === "mp3" &&
				item.mime_type === "audio/mpeg" &&
				item.duration_ms > 0 &&
				item.file_size_bytes > 0 &&
				typeof item.license === "string" &&
				item.license.length > 0 &&
				/^https:\/\//.test(item.license_url) &&
				/^https:\/\/(commons\.wikimedia\.org\/wiki\/File:|archive\.org\/details\/)/.test(item.source_url) &&
				item.attribution &&
				["wikimedia_commons", "internet_archive"].includes(item.provider) &&
				typeof item.transcoded === "boolean" &&
				(item.prayer === null || ["fajr", "dhuhr", "asr", "maghrib", "isha"].includes(item.prayer)) &&
				item.notes &&
				item.verified_at === "2026-12-26",
		),
	);
	check(
		"catalog includes named reciters and Qatar prayer recordings",
		recordings.some((item) => item.reciter === "Aaqib Azeez") &&
			recordings.some((item) => item.reciter === "Sabah Fakhri") &&
			recordings.some((item) => item.reciter === "Saeed Hatamzadeh-Varmazyar") &&
			["fajr", "dhuhr", "asr", "maghrib", "isha"].every((prayer) =>
				recordings.some((item) => item.prayer === prayer && item.provider === "internet_archive"),
			),
	);
	check(
		"catalog has unique IDs and no upstream URLs",
		new Set(recordings.map((item) => item.id)).size === recordings.length &&
			recordings.every(
				(item) =>
					item.audio_url === `${API}/prayer/adhan/${item.id}/audio` &&
					!("upstream_url" in item),
			),
	);
	check(
		"catalog marks recordings pending review and not alert-eligible",
		catalog.json?.data?.review_status === "pending_ustaz_review" &&
			recordings.every((item) => item.review_status === "pending_ustaz_review" && item.alert_eligible === false) &&
			String(catalog.json?.data?.review_note).toLowerCase().includes("preview only") &&
			String(catalog.json?.data?.notification_note).toLowerCase().includes("bundle"),
	);
	check("catalog reads no upstream audio bytes", upstreamCalls.length === 0);

	const detail = await request("/prayer/adhan/aaqib-azeez-adhan");
	check(
		"detail returns one recording",
		detail.res.status === 200 &&
			detail.json?.data?.id === "aaqib-azeez-adhan" &&
			detail.json?.data?.reciter === "Aaqib Azeez" &&
			detail.json?.data?.audio_url === `${API}/prayer/adhan/aaqib-azeez-adhan/audio`,
	);
	const missing = await request("/prayer/adhan/not-a-real-recording");
	check(
		"unknown detail returns 404 JSON",
		missing.res.status === 404 && missing.json?.error?.code === "ADHAN_AUDIO_NOT_FOUND",
	);

	upstreamMode = "ok";
	upstreamCalls.length = 0;
	const full = await request("/prayer/adhan/aaqib-azeez-adhan/audio");
	check(
		"audio stream returns MP3 bytes",
		full.res.status === 200 &&
			full.res.headers.get("content-type") === "audio/mpeg" &&
			full.res.headers.get("content-length") === String(audioBytes.length) &&
			full.bytes.length === audioBytes.length &&
			Buffer.compare(Buffer.from(full.bytes), Buffer.from(audioBytes)) === 0,
	);
	check(
		"audio stream sets cache and inline filename headers",
		full.res.headers.get("cache-control") === "public, max-age=86400" &&
			full.res.headers.get("accept-ranges") === "bytes" &&
			full.res.headers.get("content-disposition") === 'inline; filename="adhan-aaqib-azeez.mp3"',
	);
	check(
		"upstream request uses verified URL, GET and identifying user agent",
		upstreamCalls.length === 1 &&
			upstreamCalls[0].url === "https://upload.wikimedia.org/wikipedia/commons/7/7d/The_Adhan_-_Muslim_Call_to_Prayer_-_Aaqib_Azeez.mp3" &&
			upstreamCalls[0].method === "GET" &&
			upstreamCalls[0].range === null &&
			String(upstreamCalls[0].userAgent).includes("IlmNafi/1.0"),
	);

	upstreamCalls.length = 0;
	const ranged = await request("/prayer/adhan/azaan-mahur/audio", { headers: { Range: "bytes=100-199" } });
	check(
		"single byte range is forwarded and preserved",
		ranged.res.status === 206 &&
			ranged.res.headers.get("content-range") === "bytes 100-199/2048" &&
			ranged.res.headers.get("content-length") === "100" &&
			upstreamCalls[0]?.range === "bytes=100-199" &&
			Buffer.compare(Buffer.from(ranged.bytes), Buffer.from(audioBytes.slice(100, 200))) === 0,
	);
	check(
		"transcoded OGG source maps to its verified MP3 URL",
		upstreamCalls[0]?.url ===
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ae/AzaanMaahur.ogg/AzaanMaahur.ogg.mp3",
	);

	upstreamCalls.length = 0;
	const multiRange = await request("/prayer/adhan/doha-fajr-adhan/audio", {
		headers: { Range: "bytes=0-1,4-5" },
	});
	check(
		"multi-range request is not forwarded (full 200 returned)",
		multiRange.res.status === 200 &&
			upstreamCalls[0]?.range === null &&
			upstreamCalls[0]?.url ===
				"https://archive.org/download/adhan.recordings.from.doha.qatar/Adhan_Doha_Qatar_01_Fajr_Adhan.mp3",
	);

	upstreamCalls.length = 0;
	const head = await request("/prayer/adhan/aaqib-azeez-adhan/audio", { method: "HEAD" });
	check(
		"HEAD returns headers with no body",
		head.res.status === 200 &&
			head.res.headers.get("content-type") === "audio/mpeg" &&
			head.res.headers.get("content-length") === String(audioBytes.length) &&
			upstreamCalls[0]?.method === "HEAD" &&
			head.text === "",
	);

	upstreamMode = "range-not-satisfiable";
	const badRange = await request("/prayer/adhan/aaqib-azeez-adhan/audio", { headers: { Range: "bytes=99999-" } });
	check(
		"upstream 416 passes through with Content-Range fallback",
		badRange.res.status === 416 && badRange.res.headers.get("content-range") === "bytes */1448294",
	);

	for (const [mode, label] of [
		["error", "network error"],
		["status-500", "upstream 500"],
		["html", "non-audio response"],
	]) {
		upstreamMode = mode;
		const failedStream = await request("/prayer/adhan/aaqib-azeez-adhan/audio");
		check(
			`${label} returns 503 ADHAN_AUDIO_UNAVAILABLE`,
			failedStream.res.status === 503 && failedStream.json?.error?.code === "ADHAN_AUDIO_UNAVAILABLE",
		);
	}

	upstreamMode = "ok";
	upstreamCalls.length = 0;
	const unknownAudio = await request("/prayer/adhan/not-a-real-recording/audio");
	check(
		"unknown audio id returns 404 without calling upstream",
		unknownAudio.res.status === 404 &&
			unknownAudio.json?.error?.code === "ADHAN_AUDIO_NOT_FOUND" &&
			upstreamCalls.length === 0,
	);

	const preflight = await request("/prayer/adhan/aaqib-azeez-adhan/audio", {
		method: "OPTIONS",
		headers: { Origin: "https://ilm-naafi.com" },
	});
	check(
		"CORS preflight allows Range for the web app",
		preflight.res.status === 204 &&
			String(preflight.res.headers.get("access-control-allow-headers")).includes("Range") &&
			String(preflight.res.headers.get("access-control-expose-headers")).includes("Content-Range"),
	);

	globalThis.fetch = originalFetch;
	console.log(`\n${passed} passed, ${failed} failed`);
	if (failed > 0) process.exit(1);
} catch (e) {
	console.error(e);
	process.exit(1);
}
