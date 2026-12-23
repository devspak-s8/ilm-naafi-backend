/**
 * Find a longitude where Dhuhr falls at a chosen UTC minute, so the cron alert
 * path can be tested deterministically. Prints SQL for the local D1.
 *
 * Usage: node scripts/pick_alert_longitude.mjs [leadSeconds]
 */
const BASE = process.argv[3] || "https://api.ilm-naafi.com";
const leadSeconds = Number(process.argv[2] || 110);

const now = new Date();
const target = new Date(now.getTime() + leadSeconds * 1000);
const targetHHMM = `${String(target.getUTCHours()).padStart(2, "0")}:${String(target.getUTCMinutes()).padStart(2, "0")}`;
const targetMin = target.getUTCHours() * 60 + target.getUTCMinutes();

const toMin = (s) => {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
};

async function dhuhrAt(lon) {
  const url = `${BASE}/prayer/times?lat=0&lon=${lon.toFixed(4)}&tz=UTC&method=MWL`;
  const res = await fetch(url);
  const json = await res.json();
  if (!json.success) throw new Error(JSON.stringify(json.error));
  return json.data.times.dhuhr.local;
}

// Dhuhr in UTC moves 4 minutes earlier per degree of eastward longitude.
let lon = 15 * (12 - now.getUTCHours() - now.getUTCMinutes() / 60);
let hhmm = await dhuhrAt(lon);
for (let i = 0; i < 6; i += 1) {
  const delta = toMin(hhmm) - targetMin;
  if (delta === 0) break;
  lon += delta * (15 / 60);
  hhmm = await dhuhrAt(lon);
}

console.log(`now UTC      ${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`);
console.log(`target UTC   ${targetHHMM}`);
console.log(`longitude    ${lon.toFixed(4)}`);
console.log(`dhuhr UTC    ${hhmm}`);
console.log(`\nSQL:\n`);
console.log(
  `INSERT OR REPLACE INTO user_settings (user_id, settings, updated_at) VALUES ('ed08c5f2-36ca-4be1-a618-155d1d8035b7', '${JSON.stringify(
    {
      timezone: "UTC",
      prayer: {
        latitude: 0,
        longitude: Number(lon.toFixed(4)),
        method: "MWL",
        asr: "standard",
        highLatitude: "middle_of_night",
        elevation: 0,
        imsakOffset: 0,
        alerts: { enabled: true, beforeMinutes: 120 },
      },
    },
  )}', '2026-12-23T00:00:00Z');`,
);
console.log(`\nDELETE FROM prayer_alert_log WHERE user_id = 'ed08c5f2-36ca-4be1-a618-155d1d8035b7';`);
console.log(`DELETE FROM notifications WHERE user_id = 'ed08c5f2-36ca-4be1-a618-155d1d8035b7' AND type = 'prayer_alert';`);

const waitMs = target.getTime() + 5000 - Date.now();
console.log(`\nwait ${Math.max(0, Math.round(waitMs / 1000))}s before triggering /__scheduled`);
