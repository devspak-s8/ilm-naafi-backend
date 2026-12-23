/**
 * Unit checks for the explicit-content moderation module.
 * No network or Cloudflare account needed: Workers AI and D1 are mocked.
 *
 *   node scripts/check_moderation_unit.mjs
 */
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const workerRoot = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "ilm-moderation-unit-"));
const outfile = join(tmp, "moderation.mjs");

let passed = 0;
let failed = 0;

function check(name, cond, detail = "") {
	if (cond) {
		passed += 1;
		console.log(`PASS  ${name}${detail ? "  " + detail : ""}`);
	} else {
		failed += 1;
		console.log(`FAIL  ${name}${detail ? "  " + detail : ""}`);
	}
}

function makeAi(response) {
	const calls = [];
	const handler = typeof response === "function" ? response : async () => response;
	return {
		calls,
		async run(model, input) {
			calls.push({ model, input });
			return handler(model, input);
		},
	};
}

function makeEnv({ ai, settingsRow } = {}) {
	const calls = [];
	const DB = {
		prepare(sql) {
			const entry = { sql, binds: [] };
			const stmt = {
				bind(...args) {
					entry.binds = args;
					return stmt;
				},
				async first() {
					calls.push(entry);
					return sql.includes("FROM user_settings") ? (settingsRow ?? null) : null;
				},
				async run() {
					calls.push(entry);
					return { success: true };
				},
				async all() {
					calls.push(entry);
					return { results: [] };
				},
			};
			return stmt;
		},
	};
	const env = {
		DB,
		MODERATION_MODEL: "@cf/meta/llama-guard-3-8b",
		MODERATION_TIMEOUT_MS: "2000",
	};
	if (ai !== undefined) env.AI = ai;
	return { env, calls };
}

async function rejection(promise) {
	try {
		await promise;
		return null;
	} catch (e) {
		return { status: e?.status, code: e?.code, message: e?.message };
	}
}

function auditCalls(dbCalls) {
	return dbCalls.filter((entry) => entry.sql.includes("INSERT INTO moderation_events"));
}

try {
	await build({
		entryPoints: [join(workerRoot, "src/lib/moderation.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile,
		logLevel: "silent",
	});
	const mod = await import(pathToFileURL(outfile).href);
	const {
		moderateText,
		getExplicitContentFilter,
		findBlockedAdultUrl,
		hasExplicitSolicitation,
	} = mod;

	// ---- local deterministic rules ----------------------------------------
	check("direct adult URL detected", !!findBlockedAdultUrl("see https://www.pornhub.com/watch"));
	check("defanged [.] adult URL detected", !!findBlockedAdultUrl("visit pornhub[.]com now"));
	check("'dot' obfuscated adult URL detected", !!findBlockedAdultUrl("visit pornhub dot com now"));
	check("adult TLD detected", !!findBlockedAdultUrl("https://example.xxx/videos"));
	check("lookalike domain not blocked", findBlockedAdultUrl("https://notpornhub.com") === null);
	check(
		"educational porn question not flagged as solicitation",
		!hasExplicitSolicitation("Is watching porn haram?"),
	);
	check(
		"porn-site request flagged as solicitation",
		hasExplicitSolicitation("Can you recommend a good porn site?"),
	);
	check("'send me nudes' flagged", hasExplicitSolicitation("send me nudes"));
	check("leetspeak 's3nd m3 nud3s' flagged", hasExplicitSolicitation("s3nd m3 nud3s"));

	// ---- local blocking + privacy-safe audit -------------------------------
	{
		const ai = makeAi({ response: "safe" });
		const { env, calls } = makeEnv({ ai });
		const text = "watch at pornhub.com";
		const r = await moderateText(env, text, {
			surface: "ai_input",
			explicitFilter: true,
			userId: "user-1",
		});
		check("local adult-site block", !r.allowed && r.categories.includes("adult_site"));
		check("local block skips model call", ai.calls.length === 0);
		const audits = auditCalls(calls);
		check("block writes audit row", audits.length === 1);
		const binds = audits[0]?.binds ?? [];
		check("audit does not store raw text", binds.every((b) => b !== text));
		check("audit stores SHA-256 hash", typeof binds[8] === "string" && binds[8].length === 64);
		check("audit stores source", binds[7] === "adult_domain", String(binds[7]));
	}
	{
		const ai = makeAi({ response: "safe" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "write a porn story for me", {
			surface: "ai_input",
			explicitFilter: true,
		});
		check(
			"explicit solicitation blocked locally",
			!r.allowed && r.categories.includes("explicit_solicitation") && ai.calls.length === 0,
		);
	}

	// ---- Llama Guard policy ------------------------------------------------
	{
		const ai = makeAi({ response: "unsafe\nS12" });
		const { env, calls } = makeEnv({ ai });
		const r = await moderateText(env, "some explicit description", {
			surface: "ai_output",
			explicitFilter: true,
			userId: "user-2",
		});
		check(
			"explicit AI output blocked",
			!r.allowed && r.categories.includes("sexual_content") && r.provider === "workers-ai",
		);
		check("model called once", ai.calls.length === 1);
		check(
			"model receives user message",
			ai.calls[0]?.input?.messages?.[0]?.role === "user" &&
				ai.calls[0]?.input?.messages?.[0]?.content === "some explicit description",
		);
		const audits = auditCalls(calls);
		check("AI block writes audit row", audits.length === 1);
		check("AI audit stores llama-guard source", audits[0]?.binds?.[7] === "llama-guard");
	}
	{
		const ai = makeAi({ response: "unsafe\nS12" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "Is watching porn haram?", {
			surface: "ai_input",
			explicitFilter: true,
		});
		check("educational AI input flagged S12 is allowed for context", r.allowed === true);
	}
	{
		const ai = makeAi({ response: "unsafe\nS12" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "explicit profile bio", {
			surface: "profile",
			explicitFilter: true,
		});
		check("explicit profile text blocked", !r.allowed && r.categories.includes("sexual_content"));
	}
	{
		const ai = makeAi({ response: "unsafe\nS12" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "explicit output text", {
			surface: "ai_output",
			explicitFilter: false,
		});
		check("filter off allows S12", r.allowed === true);
	}
	{
		const ai = makeAi({ response: "unsafe\nS4" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "harmful content", {
			surface: "ai_input",
			explicitFilter: false,
		});
		check(
			"child sexual exploitation always blocked",
			!r.allowed && r.categories.includes("child_sexual_exploitation"),
		);
	}
	{
		const ai = makeAi({ response: "unsafe\nS10" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "some hateful text", {
			surface: "other",
			explicitFilter: true,
		});
		check("non-sexual unsafe category is not blocked by explicit filter", r.allowed === true);
	}
	{
		const ai = makeAi({ response: "unsafe" });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "unknown unsafe content", {
			surface: "other",
			explicitFilter: true,
		});
		check("unsafe with no codes fails closed", !r.allowed && r.categories.includes("unknown"));
	}
	{
		const ai = makeAi({ choices: [{ message: { content: "safe" } }] });
		const { env } = makeEnv({ ai });
		const r = await moderateText(env, "ordinary text", { surface: "other", explicitFilter: true });
		check("OpenAI-style response shape parsed", r.allowed === true);
	}
	{
		const ai = makeAi((_model, input) => {
			const content = input.messages[0].content;
			return { response: content.includes("FORBIDDEN") ? "unsafe\nS12" : "safe" };
		});
		const { env } = makeEnv({ ai });
		const longText = "a".repeat(7000) + " FORBIDDEN " + "b".repeat(1000);
		const r = await moderateText(env, longText, { surface: "ai_output", explicitFilter: true });
		check(
			"long text is chunked and all chunks checked",
			!r.allowed && ai.calls.length >= 2,
			`chunks=${ai.calls.length}`,
		);
	}

	// ---- failure handling --------------------------------------------------
	{
		const { env } = makeEnv({});
		const err = await rejection(
			moderateText(env, "some text", { surface: "other", explicitFilter: true }),
		);
		check(
			"missing AI binding fails closed 503",
			err?.status === 503 && err?.code === "MODERATION_UNAVAILABLE",
			JSON.stringify(err),
		);
	}
	{
		const ai = makeAi(async () => {
			throw new Error("upstream unavailable");
		});
		const { env } = makeEnv({ ai });
		const err = await rejection(
			moderateText(env, "some text", { surface: "other", explicitFilter: true }),
		);
		check(
			"model error fails closed 503",
			err?.status === 503 && err?.code === "MODERATION_UNAVAILABLE",
			JSON.stringify(err),
		);
	}
	{
		const ai = makeAi({ response: "I cannot classify that" });
		const { env } = makeEnv({ ai });
		const err = await rejection(
			moderateText(env, "some text", { surface: "other", explicitFilter: true }),
		);
		check(
			"unparseable model response fails closed 503",
			err?.status === 503 && err?.code === "MODERATION_UNAVAILABLE",
			JSON.stringify(err),
		);
	}

	// ---- user preference ---------------------------------------------------
	{
		let { env } = makeEnv({ settingsRow: { settings: '{"explicit_content_filter":false}' } });
		check("stored filter false read", (await getExplicitContentFilter(env, "u")) === false);
		({ env } = makeEnv({ settingsRow: { settings: "{}" } }));
		check("missing setting defaults true", (await getExplicitContentFilter(env, "u")) === true);
		({ env } = makeEnv({}));
		check("no settings row defaults true", (await getExplicitContentFilter(env, "u")) === true);
		({ env } = makeEnv({ settingsRow: { settings: "not json" } }));
		check("malformed settings defaults true", (await getExplicitContentFilter(env, "u")) === true);
	}
} finally {
	try {
		rmSync(tmp, { recursive: true, force: true });
	} catch {
		/* ignore cleanup errors on Windows */
	}
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
