# Ilm Nafi Worker (Cloudflare)

The backend rewritten as a Cloudflare Worker — fully serverless: **Workers + D1 + KV + MailChannels**. No VPS, no Docker, nothing to keep running. Go code remains in the repo root for reference/tooling.

## Stack

- **Runtime**: Cloudflare Workers (TypeScript, Hono)
- **Database**: D1 (SQLite) — schema in `migrations/0001_init.sql`
- **Rate limiting**: Workers KV (`RATE_LIMIT` namespace)
- **Email**: Cloudflare Email Service (native send_email binding) with MailChannels fallback
- **Passkeys**: WebAuthn via @simplewebauthn/server
- **Emails sent**: verification, welcome, password reset, security notifications
- **Passwords**: PBKDF2-HMAC-SHA256 via WebCrypto (100,000 iterations — the Workers maximum)
- **Quran content**: Quran Foundation provider (OAuth2 client credentials)

## Setup

```bash
cd worker
npm install
```

### 1. Log in to Cloudflare

```bash
npx wrangler login
```

### 2. Create the resources

```bash
# D1 database — copy the printed database_id into wrangler.toml
npx wrangler d1 create ilm-naafi-db

# KV namespace for rate limiting — copy the id into wrangler.toml
npx wrangler kv namespace create RATE_LIMIT
```

Edit `wrangler.toml`: replace `REPLACE_WITH_DATABASE_ID` and `REPLACE_WITH_KV_ID`.

### 3. Configure secrets

```bash
npx wrangler secret put JWT_ACCESS_SECRET            # min 32 chars
npx wrangler secret put QURAN_FOUNDATION_CLIENT_ID   # from Quran Foundation
npx wrangler secret put QURAN_FOUNDATION_CLIENT_SECRET
```

For local dev, copy `.dev.vars.example` to `.dev.vars` and fill values.

Non-secret settings live in `[vars]` in `wrangler.toml`:
- `APP_URL` — must be your public API URL (used in email links)
- `EMAIL_FROM` / `EMAIL_FROM_NAME`
- `CORS_ALLOWED_ORIGINS` — comma-separated frontend origins
- `RATE_LIMIT_REQUESTS` / `RATE_LIMIT_WINDOW`
- `QURAN_FOUNDATION_ENV` — `prelive` or `production`

### 4. Apply the schema

```bash
# production
npx wrangler d1 execute ilm-naafi-db --remote --file=./migrations/0001_init.sql

# local
npx wrangler d1 execute ilm-naafi-db --local --file=./migrations/0001_init.sql
```

### 5. Deploy

```bash
npm run deploy
```

This publishes the Worker. It serves on `*.workers.dev` immediately.

### 6. Attach your domain

In the Cloudflare dashboard (or wrangler): add a route for `api.ilmnafi.com` →
`ilm-naafi-backend` Worker. If you already created a Tunnel CNAME for
`api.ilmnafi.com`, delete that DNS record first — the Worker replaces it.

## Email (Cloudflare-first)

Email is sent through Cloudflare's own email path:

1. **Email Workers** (primary) — the native `send_email` binding already wired
   in `wrangler.toml`. Requires the **Workers Paid plan**. In the dashboard,
   enable **Workers & Pages → ilm-naafi-backend → Settings → Email Workers**
   and make sure `noreply@ilmnafi.com` is on a domain in your account.
2. **MailChannels** (automatic fallback) — used when the binding is absent or
   a send is rejected. Needs these DNS records on the sending domain:
   - **SPF**: `TXT` → `v=spf1 include:relay.mailchannels.net -all`
   - **DKIM**: `CNAME` `mailchannels._domainkey` → `dkim.mailchannels.net`

## Free vs paid plan

PBKDF2 password hashing needs more CPU than the free tier allows per request
(10 ms). For development you can lower `PBKDF2_ITERATIONS` to `10000`; for
production use the **Workers Paid plan ($5/month)**. Cloudflare's WebCrypto
caps PBKDF2 at 100,000 iterations — the code clamps to that ceiling
automatically.

## API surface

Same as the Go backend, plus the dua module which was never wired in Go:

- `/auth/*` — register, login, logout, refresh, verify-email,
  resend-verification, forgot-password, reset-password, me, sessions,
  delete-account
- `/user/*` — me, profile, delete-account, sessions
- `/quran/*` — surahs, ayahs, juz, search, reciters, audio, bookmarks,
  progress, continue
- `/api/v1/quran/*` — Quran Foundation content (chapters, verses, juz,
  pages, search, resources)
- `/adhkar/*` — categories, adhkar, completions, progress, reminders
- `/dua/*` — categories, duas (newly wired)
- `/notifications` — user notifications (list, mark read, read-all)
- `/notifications/push/subscribe|unsubscribe|subscriptions` — Web Push
  (VAPID; subscriptions received from the browser Push API)
- `/auth/passkeys/*` — WebAuthn passkeys (register options/verify,
  login options/verify, list, delete)
- `/user/settings` — per-user settings (JSON merge); `timezone` key
  (IANA name, e.g. `Africa/Lagos`) makes adhkar reminders fire on the
  user's local time
- `/hadith/*` — hadith served from the local D1 cache (see below)
- `/prayer/*` — prayer times, Ramadan suhoor/iftar, alert settings (see below)
- `/quran/khatm` — Quran completion plans and progress
- `/health`, `/ready`

## Hadith cache (Sunnah.com)

Sunnah.com's API terms ask integrators **not** to proxy their API from a production
app, and to "make your own cache or database to serve your app" instead. So the API is
used only by an offline importer, and every request is served from D1.

Endpoints (all read from D1, no upstream call):

```
GET /hadith/collections
GET /hadith/collections/:collection/books?page=&limit=
GET /hadith/collections/:collection/books/:book/hadiths?page=&limit=
GET /hadith/search?q=&collection=&limit=
GET /hadith/:collection/:hadithNumber
```

Refresh the cache (monthly, per their guidance):

```bash
# 1. fetch into chunked SQL (respects their rate limit; resumable)
export SUNNAH_API_KEY=...            # PowerShell: $env:SUNNAH_API_KEY="..."
python scripts/import_hadith.py --all --out .hadith-data
python scripts/import_hadith.py --short --out .hadith-data   # small collections

# 2. apply in filename order
for f in .hadith-data/*.sql; do
  npx wrangler d1 execute ilm-naafi-db --remote --file="$f"
done
```

Notes:

- `SUNNAH_API_KEY` is a Worker **secret** used only by the importer. It is never sent
  to clients and never called at request time.
- Cache tables: `hadith_collections`, `hadith_books`, `hadiths` (migration `0005`).
- Rows are keyed `collection:book:number`, so re-running is idempotent and refreshes.
- SQL is chunked by serialised size because D1 rejects statements over ~100 KB and
  rejects explicit `BEGIN`/`COMMIT`.
- Until the cache is populated the routes return `503 HADITH_NOT_IMPORTED` — they never
  fall back to hitting the upstream API.

## Prayer times, alerts and Ramadan

Calculated locally — no external prayer-time API, no runtime dependency.

```
GET  /prayer/times?lat=&lon=&tz=&date=&method=&asr=&highLat=&elevation=&imsakOffset=
GET  /prayer/today                      (auth; uses stored location + timezone)
PUT  /prayer/settings                   (auth; latitude, longitude, timezone, method, alerts)
GET  /prayer/ramadan?lat=&lon=&tz=      suhoor (imsak) + iftar (maghrib) + fasting minutes

GET    /quran/khatm                     (auth; plan + today's page range + on_track/behind)
PUT    /quran/khatm                     { targetDays, startDate? }  resets progress
POST   /quran/khatm/progress            { completedPages }  (0..604)
DELETE /quran/khatm
```

- Methods: `MWL` (default), `ISNA`, `EGYPT`, `MAKKAH`, `KARACHI`.
- Asr: `standard` (Shafi'i/Maliki/Hanbali) or `hanafi`.
- High latitude: `middle_of_night` (default), `angle_based`, `one_seventh`, `none`.
- Times are computed as UTC instants and formatted with `Intl` in the user's IANA
  timezone, so DST is handled automatically.

**Timezone is mandatory.** `PUT /prayer/settings` requires an IANA `timezone`
(the frontend can send `Intl.DateTimeFormat().resolvedOptions().timeZone`), and
`GET /prayer/today` refuses with `400 PRAYER_TIMEZONE_REQUIRED` if it is missing.
A UTC fallback would silently fire alerts at the wrong local hour, which is worse
than an error.

### Alerts

The Cron Trigger runs **every minute** (`* * * * *`) and calls `runPrayerAlerts`;
the adhkar reminder pass is gated to every 10th minute. Two alerts per prayer:
"N minutes before" (`alerts.beforeMinutes`, default 30, max 120) and "it is time".

- Deduped by `prayer_alert_log (user_id, alert_key)` where
  `alert_key = "<local date>:<prayer>:<before|adhan>"`, so a retry or a second run
  in the same minute cannot duplicate a notification.
- Fires within a 90-second window after the due time, absorbing cron jitter.
- Users without a valid timezone are skipped rather than alerted wrongly.
- Push failures are logged and never break the run.

### Verification (do not trust these numbers without re-running)

```bash
node scripts/check_prayer.mjs      # diffs 144 times against Aladhan
node scripts/check_ramadan.mjs     # 19 end-to-end checks incl. khatm + auth
```

Last run: 144/144 prayer times within 3 minutes (77 exact, 65 within 1 min,
worst 2 min); 19/19 endpoint checks passed; alert firing + dedupe confirmed with
12 cron triggers producing exactly one notification. The Aladhan diff caught two
real bugs — a missing longitude correction (times were only correct on the
Greenwich meridian) and a UTC fallback for users with no timezone.

## Adhkar reminders & push notifications

- A Cron Trigger runs every 10 minutes and creates notifications for
  enabled adhkar reminders whose time fell inside the window.
- Reminder `time` values are the user's **local time**; the timezone comes
  from `user_settings` (`{"timezone": "Africa/Lagos"}`), default `UTC`.
- Notifications are also **pushed** to the user's devices when they've
  subscribed via `POST /notifications/push/subscribe` with a browser
  `PushSubscription` (`endpoint`, `keys.p256dh`, `keys.auth`).
- VAPID keys: `VAPID_PUBLIC_KEY` (vars) + `VAPID_PRIVATE_JWK` (secret) —
  an ES256 P-256 JWK. Generate a fresh pair with:
  `node -e "const{generateKeyPairSync}=require('node:crypto');const{k}=generateKeyPairSync('ec',{namedCurve:'P-256'});console.log(JSON.stringify(k.export({format:'jwk'})))"`

Response envelope: `{ "success": true, "data": ... }` /
`{ "success": false, "error": { "code", "message" } }`.

## Local development

```bash
npm run db:apply:local
npm run dev           # http://localhost:8787
```

## Seeding content data

The **full Hisnul Muslim (Fortress of the Muslim) book** is available as a
seed — 132 chapters, 267 adhkar with Arabic text, English translation,
transliteration (85%), repeat counts, audio URLs, and source references
(83%). Generated from MIT-licensed datasets (asellam/HisnElMuslim,
YousefAsalya/Islamic-Pro-azkar-API, uthumany/hisn-al-muslim-api).

```bash
# production
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/hisnul_muslim_seed.sql

# local
npx wrangler d1 execute ilm-naafi-db --local --file=./seed/hisnul_muslim_seed.sql
```

To rebuild the seed SQL after changing the source datasets:

```bash
python build_seed.py   # (script kept with the datasets; see repo history)
```

## Differences from the Go version

- Passwords use PBKDF2 instead of argon2id. Legacy argon2id hashes can't be
  verified in Workers — pre-existing users must use "forgot password".
- Refresh tokens are now correctly stored (the Go version never persisted
  `refresh_token_hash`, so `/auth/refresh` was always broken); refresh
  rotates sessions as originally intended.
- The `refresh_tokens` table was dropped (unused by the Go code).
- `dua` endpoints are wired (they existed in Go but were never routed).
- `audio` and `notifications` service stubs were not ported (they were not
  routed in Go either).