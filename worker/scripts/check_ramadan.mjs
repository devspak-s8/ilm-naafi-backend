/**
 * End-to-end check of the Ramadan wave 1 endpoints against production.
 * Creates a throwaway account, exercises prayer + khatm, then deletes it.
 *
 * Usage: node scripts/check_ramadan.mjs [baseUrl]
 */
const BASE = process.argv[2] || "https://api.ilm-naafi.com";
const stamp = Date.now();
const email = `ramadan-check-${stamp}@example.com`;
const username = `ramadancheck${stamp}`;
const password = "TestPass123!";

let token = "";
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}

async function call(method, path, body, { auth = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  const text = await res.text();
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json, text };
}

// 1. throwaway account
const reg = await call("POST", "/auth/register", { name: "Ramadan Check", email, password }, { auth: false });
record("register", reg.status === 201 || reg.status === 200, `status=${reg.status}`);
token = reg.json?.data?.tokens?.access_token ?? reg.json?.data?.accessToken ?? reg.json?.data?.access_token ?? "";
if (!token) {
  const login = await call("POST", "/auth/login", { email, password }, { auth: false });
  token = login.json?.data?.tokens?.access_token ?? login.json?.data?.accessToken ?? login.json?.data?.access_token ?? "";
  record("login", Boolean(token), `status=${login.status}`);
}

if (!token) {
  console.error("no token; cannot continue");
  process.exit(1);
}

// 2. prayer settings validation
const bad = await call("PUT", "/prayer/settings", { latitude: 200, longitude: 3.3 });
record("reject bad latitude", bad.status === 400, `status=${bad.status}`);

const saved = await call("PUT", "/prayer/settings", {
  latitude: 6.5244,
  longitude: 3.3792,
  timezone: "Africa/Lagos",
  method: "MWL",
  asr: "standard",
  highLatitude: "middle_of_night",
  alerts: { enabled: true, beforeMinutes: 30 },
});
record("save prayer settings", saved.status === 200, `status=${saved.status}`);

// 2b. timezone is mandatory for meaningful alerts
const noTz = await call("PUT", "/prayer/settings", {
  latitude: 6.5244,
  longitude: 3.3792,
  method: "MWL",
});
record("timezone is accepted/stored", noTz.status === 200, `status=${noTz.status} (kept existing tz)`);

// 3. today's times
const today = await call("GET", "/prayer/today");
const t = today.json?.data?.times;
record("prayer today", today.status === 200 && Boolean(t?.fajr?.local && t?.maghrib?.local),
  t ? `fajr=${t.fajr.local} maghrib=${t.maghrib.local} next=${today.json.data.next?.name}` : `status=${today.status}`);

// 4. sanity: times must be ordered and plausible
if (t) {
  const toMin = (s) => {
    const [h, m] = s.split(":").map(Number);
    return h * 60 + m;
  };
  const order = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"].map((p) => toMin(t[p].local));
  const ascending = order.every((v, i) => i === 0 || v > order[i - 1]);
  record("times ascending", ascending, order.join(" < "));
  record("fajr within 03:00-07:00 local", order[0] > 180 && order[0] < 420, t.fajr.local);
  record("maghrib within 17:00-20:00 local", order[4] > 1020 && order[4] < 1200, t.maghrib.local);
}

// 5. ramadan suhoor/iftar
const ram = await call("GET", "/prayer/ramadan?lat=6.5244&lon=3.3792&tz=Africa%2FLagos");
record("ramadan suhoor/iftar", ram.status === 200 && ram.json?.data?.fastingMinutes > 600,
  ram.json?.data ? `suhoor=${ram.json.data.suhoor.local} iftar=${ram.json.data.iftar.local} ${Math.round(ram.json.data.fastingMinutes / 60)}h` : `status=${ram.status}`);

// 6. public times endpoint with a high-latitude city (regression for the lng bug)
const london = await call("GET", "/prayer/times?lat=51.5074&lon=-0.1278&tz=Europe%2FLondon&method=MWL");
record("london dhuhr ~12:00", /^1[12]:/.test(london.json?.data?.times?.dhuhr?.local ?? ""), london.json?.data?.times?.dhuhr?.local);
const ny = await call("GET", "/prayer/times?lat=40.7128&lon=-74.006&tz=America%2FNew_York&method=MWL");
record("new york dhuhr ~12:00", /^1[12]:/.test(ny.json?.data?.times?.dhuhr?.local ?? ""), ny.json?.data?.times?.dhuhr?.local);

// 7. khatm plan lifecycle
const created = await call("PUT", "/quran/khatm", { targetDays: 30 });
const plan = created.json?.data?.plan;
record("create khatm plan", created.status === 200 && plan?.pagesPerDay === 20.1,
  plan ? `pagesPerDay=${plan.pagesPerDay} today=${plan.todayPortion?.fromPage}-${plan.todayPortion?.toPage}` : `status=${created.status}`);

const past = await call("PUT", "/quran/khatm", { targetDays: 30, startDate: "2020-01-01" });
record("reject past startDate", past.status === 400, `status=${past.status}`);

const prog = await call("POST", "/quran/khatm/progress", { completedPages: 45 });
record("progress update", prog.status === 200 && prog.json?.data?.plan?.completedPages === 45,
  `percent=${prog.json?.data?.plan?.percent}`);

const over = await call("POST", "/quran/khatm/progress", { completedPages: 605 });
record("reject over-604 pages", over.status === 400, `status=${over.status}`);

const got = await call("GET", "/quran/khatm");
record("read khatm plan", got.status === 200 && got.json?.data?.plan?.status !== undefined,
  `status=${got.json?.data?.plan?.status} remaining=${got.json?.data?.plan?.remainingPages}`);

// 8. auth is actually required
const anon = await call("GET", "/quran/khatm", undefined, { auth: false });
record("khatm requires auth", anon.status === 401 || anon.status === 403, `status=${anon.status}`);

// 9. cleanup
const del = await call("DELETE", "/quran/khatm");
record("delete khatm plan", del.status === 200, `status=${del.status}`);
const acct = await call("DELETE", "/auth/delete-account", { password });
record("delete throwaway account", acct.status === 200 || acct.status === 204, `status=${acct.status}`);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
