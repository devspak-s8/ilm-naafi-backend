/**
 * Validate our prayer times against an independent implementation (Aladhan).
 *
 * Usage: node scripts/check_prayer.mjs [baseUrl]
 *
 * Every comparison must be within TOLERANCE_MIN minutes. A failure here means we
 * must not ship prayer alerts, because a wrong Fajr during Ramadan is worse than
 * no feature at all.
 */
const BASE = process.argv[2] || "https://api.ilm-naafi.com";
const TOLERANCE_MIN = 3;

const CITIES = [
  { name: "Lagos", lat: 6.5244, lon: 3.3792, tz: "Africa/Lagos" },
  { name: "London", lat: 51.5074, lon: -0.1278, tz: "Europe/London" },
  { name: "New York", lat: 40.7128, lon: -74.006, tz: "America/New_York" },
  { name: "Cape Town", lat: -33.9249, lon: 18.4241, tz: "Africa/Johannesburg" },
];

const CONFIGS = [
  { method: "MWL", aladhan: 3, asr: "standard", school: 0 },
  { method: "KARACHI", aladhan: 1, asr: "standard", school: 0 },
  { method: "MWL", aladhan: 3, asr: "hanafi", school: 1 },
];

const DATES = ["2026-12-22", "2027-02-18"];
const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];

const toMinutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const diff = (a, b) => {
  const d = Math.abs(a - b);
  return Math.min(d, 1440 - d); // wrap around midnight
};

async function ours(city, date, config) {
  const url =
    `${BASE}/prayer/times?lat=${city.lat}&lon=${city.lon}&tz=${encodeURIComponent(city.tz)}` +
    `&date=${date}&method=${config.method}&asr=${config.asr}`;
  const res = await fetch(url);
  const json = await res.json();
  if (!json.success) throw new Error(`ours failed: ${JSON.stringify(json.error)}`);
  return json.data.times;
}

async function theirs(city, date, config) {
  const [y, m, d] = date.split("-");
  const url =
    `https://api.aladhan.com/v1/timings/${d}-${m}-${y}` +
    `?latitude=${city.lat}&longitude=${city.lon}` +
    `&method=${config.aladhan}&school=${config.school}&latitudeAdjustmentMethod=1`;
  const res = await fetch(url);
  const json = await res.json();
  if (json.code !== 200) throw new Error(`aladhan failed: ${json.status}`);
  const t = json.data.timings;
  return { fajr: t.Fajr, sunrise: t.Sunrise, dhuhr: t.Dhuhr, asr: t.Asr, maghrib: t.Maghrib, isha: t.Isha };
}

const results = [];
let failures = 0;
let worst = { minutes: 0 };

for (const city of CITIES) {
  for (const date of DATES) {
    for (const config of CONFIGS) {
      let a, b;
      try {
        a = await ours(city, date, config);
        b = await theirs(city, date, config);
      } catch (err) {
        console.error(`ERROR ${city.name} ${date} ${config.method}: ${err.message}`);
        failures += 1;
        continue;
      }
      for (const prayer of PRAYERS) {
        const mine = toMinutes(a[prayer]?.local);
        const reference = toMinutes(b[prayer]);
        if (mine === null || reference === null) {
          results.push({ city: city.name, date, config: config.method + "/" + config.asr, prayer, ours: a[prayer]?.local, ref: b[prayer], delta: null });
          continue;
        }
        const delta = diff(mine, reference);
        results.push({
          city: city.name,
          date,
          config: config.method + "/" + config.asr,
          prayer,
          ours: a[prayer].local,
          ref: b[prayer].slice(0, 5),
          delta,
        });
        if (delta > worst.minutes) worst = { minutes: delta, ...results[results.length - 1] };
        if (delta > TOLERANCE_MIN) failures += 1;
      }
      await new Promise((r) => setTimeout(r, 150)); // be polite to Aladhan
    }
  }
}

const checked = results.filter((r) => r.delta !== null);
console.log(`compared ${checked.length} prayer times across ${CITIES.length} cities, ${DATES.length} dates, ${CONFIGS.length} configs`);
const buckets = { "0 min": 0, "1 min": 0, "2 min": 0, "3 min": 0, ">3 min": 0 };
for (const r of checked) {
  if (r.delta === 0) buckets["0 min"] += 1;
  else if (r.delta === 1) buckets["1 min"] += 1;
  else if (r.delta === 2) buckets["2 min"] += 1;
  else if (r.delta === 3) buckets["3 min"] += 1;
  else buckets[">3 min"] += 1;
}
console.log("agreement:", buckets);
console.log("worst:", JSON.stringify(worst));

const worstRows = checked.filter((r) => r.delta > 0).sort((x, y) => y.delta - x.delta).slice(0, 8);
if (worstRows.length) {
  console.log("\nlargest differences:");
  for (const r of worstRows) {
    console.log(`  ${r.delta} min  ${r.city.padEnd(10)} ${r.date}  ${r.config.padEnd(18)} ${r.prayer.padEnd(8)} ours=${r.ours} ref=${r.ref}`);
  }
}

if (failures > 0) {
  console.error(`\nFAIL: ${failures} comparison(s) exceeded ${TOLERANCE_MIN} minutes`);
  process.exit(1);
}
console.log(`\nPASS: all comparisons within ${TOLERANCE_MIN} minutes`);
