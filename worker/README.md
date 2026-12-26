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

- `/auth/*` - register, login, logout, refresh, verify-email,
  resend-verification, forgot-password, reset-password, me, sessions,
  delete-account. The emailed verify-email and reset-password links open
  browser-friendly GET pages on the API domain; the JSON POST endpoints
  continue to work for the app.
- `/user/*` - me, profile, delete-account, sessions
- `/quran/*` - surahs, ayahs, juz, search, reciters, audio, bookmarks,
  progress, continue. `quran_surahs` and `quran_ayahs` are seeded from the
  imported QuranEnc Hafs text (see Seeding content data). Reciters and audio
  are provider-backed from Quran Foundation when the local `quran_reciters` /
  `quran_audio` cache is empty.
- `/api/v1/quran/*` - Quran Foundation content (chapters, verses, juz,
  pages, search, resources including translations/tafsirs/recitations/chapter_reciters)
- `/adhkar/*` — categories, adhkar, completions, progress, reminders
- `/dua/*` — categories, duas (newly wired)
- `/notifications` - user notifications (list, mark read, read-all),
  native devices (`GET|POST|DELETE /notifications/devices`)
- `/notifications/push/subscribe|unsubscribe|subscriptions` - Web Push
  (VAPID; subscriptions received from the browser Push API)
- `/auth/passkeys/*` — WebAuthn passkeys (register options/verify,
  login options/verify, list, delete)
- `/user/settings` — per-user settings (JSON merge); `timezone` key
  (IANA name, e.g. `Africa/Lagos`) makes adhkar reminders fire on the
  user's local time. `explicit_content_filter` (default `true`) controls
  explicit-content blocking (see below).
- `/moderation/check` — authenticated explicit-content check (see below)
- `/hadith/*` — hadith served from the local D1 cache (see below)
- `/quran/translations/*` — QuranEnc.com translations & tafsirs from D1 (see below)
- `/hadeeth-enc/*` — HadeethEnc.com explained hadiths from D1 (see below)
- `/prayer/*` — prayer times, Ramadan suhoor/iftar, alert settings (see below)
- `/quran/khatm` - Quran completion plans and progress
- `/scholarships` - curated student funding opportunities (list, filters, detail)
- `/murajaah/check` - private Ghost Muraja'ah prototype (surah/ayah range + audio)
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

# 2. apply (resumable; tracks finished files in .hadith-data/applied.json)
node scripts/apply_sql.mjs .hadith-data
# parallel shards if you want it faster (disjoint files, one state file each):
#   node scripts/apply_sql.mjs .hadith-data --shard 0/3 --state .hadith-data/applied.shard0of3.json
# apply only specific repaired files:
#   node scripts/apply_sql.mjs .hadith-data --files tirmidhi_009.sql,tirmidhi_010.sql
```

Notes:

- `SUNNAH_API_KEY` is a Worker **secret** used only by the importer. It is never sent
  to clients and never called at request time.
- Cache tables: `hadith_collections`, `hadith_books`, `hadiths` (migration `0005`).
- Rows are keyed `collection:book:number`, so re-running is idempotent and refreshes.
  A handful of Sunnah.com narrations repeat a number inside one book with a different
  chain/text; those keep every row with `#2`, `#3` id suffixes instead of overwriting.
- One source record (`muslim:44:2525 a`) has no English translation upstream; it is
  stored with its Arabic and `NULL` English rather than inventing text.
- SQL is chunked by serialised size because D1 rejects statements over ~100 KB and
  rejects explicit `BEGIN`/`COMMIT`.
- If an older SQL batch was generated before duplicate suffixes existed, run
  `python scripts/fix_duplicate_hadith_ids.py`, then apply the printed files with
  `node scripts/apply_sql.mjs .hadith-data --files <list>`.
- Until the cache is populated the routes return `503 HADITH_NOT_IMPORTED` — they never
  fall back to hitting the upstream API.

## QuranEnc & HadeethEnc content (IslamHouse.com partnership)

Content from the IslamHouse.com family (QuranEnc.com — Quran translations & tafsir;
HadeethEnc.com — explained hadiths) is cached in D1 under their terms of use:

- Text is shown **verbatim and in full** (never shortened, never AI-rewritten; the
  AI rule is search/quote with source, never translate/summarise/rephrase).
- Every response carries `source.attribution` with the exact credit line and version:
  - `Source: QuranEnc.com — <publication>, version <v>`
  - Al-Mukhtasar is credited to **Tafsir Center for Quranic Studies**, not QuranEnc.
  - At-Tafsir Al-Muyassar is credited to **King Fahd Complex**.
  - HadeethEnc: `Source: HadeethEnc.com`; per-hadeeth link
    `https://hadeethenc.com/<lang>/browse/hadith/<id>`; `ar_version` kept per row.
- Versions change when a translation is corrected: **re-check the latest version
  before each release** and report any error to the publisher by email.
- Content stays free to users; nothing here calls QuranEnc/HadeethEnc at request time.

### Endpoints

```
GET /quran/translations?language=&kind=translation|tafsir
GET /quran/translations/:key/surahs/:surah[?withArabic=0]
GET /quran/translations/:key/surahs/:surah/ayahs/:ayah

GET /hadeeth-enc/languages
GET /hadeeth-enc/categories?language=en
GET /hadeeth-enc/hadeeths?language=en&category_id=&page=&per_page=
GET /hadeeth-enc/search?language=en&q=&limit=
GET /hadeeth-enc/hadeeths/:id?language=en
```

### What is imported

- QuranEnc (all 6,236 ayat each, migration `0007`/`0008`):
  - English: `english_rwwad` 1.0.22, `english_saheeh` 1.1.2, `english_hilali_khan` 1.1.3,
    `english_yacob` 1.0.2
  - French: `french_rashid` 1.0.6, `french_hameedullah` 1.0.5, `french_montada` 1.0.0
  - Yoruba: `yoruba_mikail` 1.0.11 · Hausa: `hausa_gummi` 1.2.3
  - Tafsir (Arabic): `arabic_yaseer` 1.0.22, `arabic_nafahat` 1.0.0,
    `arabic_moyassar` 1.0.1, `arabic_mokhtasar` 1.0.0 · French: `french_mokhtasar` 1.0.0
  - Uthmanic Hafs Arabic text from `Hafs_20.zip` (`quranenc_arabic_text`) accompanies
    every translation so the Arabic and translation always match on the same ayah.
- HadeethEnc (migration `0007`): Arabic 3,582 · English 2,328 · French 1,790 ·
  Hausa 1,753 · Yoruba 406 hadeeths with explanations, grades, attribution and hints.

Not imported (deliberately): `english_waleed` (publisher marks "in progress, not
complete" — 3,675/6,236 ayat empty) and `arabic_saadi` (not in QuranEnc's API or
SQLite exports; hosted separately).

### Refresh

```bash
# download/extract the bulk SQLite zips into .content-data/quranenc/<key>/
# (https://quranenc.com/downloads/sqlite/<key>.zip) and Hafs_20.zip,
# and HadeethEnc per-language zips into .content-data/hadeethenc/<lang>.zip
# (https://hadeethenc.com/en/browse/download/<lang>/sqlite)
python scripts/import_quranenc.py          # emits .content-data/sql_quranenc/*.sql
python scripts/import_hadeethenc.py        # emits .content-data/sql_hadeethenc/*.sql
node scripts/apply_sql.mjs .content-data/sql_quranenc
node scripts/apply_sql.mjs .content-data/sql_hadeethenc
```

`apply_sql.mjs` is idempotent and resumable (hashes each file in `applied.json`;
supports `--shard i/n --state <file>` for parallel shards). Importer scripts re-check
the live QuranEnc version list and warn if a configured version is stale.

A channel with no import yet returns `503 QURANENC_NOT_IMPORTED` /
`503 HADEETHENC_NOT_IMPORTED`; never an upstream call.

### Verification

```bash
$env:NODE_OPTIONS="--dns-result-order=ipv4first"; node scripts/check_content.mjs
```

## Prayer times, alerts and Ramadan

Calculated locally — no external prayer-time API, no runtime dependency.

```
GET  /prayer/times?lat=&lon=&tz=&date=&method=&asr=&highLat=&elevation=&imsakOffset=
GET  /prayer/today                      (auth; uses stored location + timezone)
PUT  /prayer/settings                   (auth; latitude, longitude, timezone, method, alerts)
GET  /prayer/ramadan?lat=&lon=&tz=      suhoor (imsak) + iftar (maghrib) + fasting minutes
GET  /prayer/adhan                     public full-adhan audio catalogue
GET  /prayer/adhan/:id                 one recording + source/license metadata
GET  /prayer/adhan/:id/audio           proxied MP3 stream (supports Range/HEAD)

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

### Full adhan audio playback

The "Time to pray" screen can stream real full-adhan recordings from
`GET /prayer/adhan` (public, no auth). The catalogue currently has **15
open-licensed / public-domain MP3 recordings** from Wikimedia Commons and the
Internet Archive, verified on 26 Dec 2026:

| ID | Recording | Credit | Length |
|---|---|---|---|
| `aaqib-azeez-adhan` | Adhan by Aaqib Azeez | Aaqib Azeez; uploaded by Atcovi | ~86.5 s |
| `beautiful-adhan` | Beautiful Adhan | Adam-synagda | ~154 s |
| `adhan-announcement` | Adhan (short recording) | Aishatu98 | ~42.1 s |
| `prophets-mosque-adhan` | Call to Prayer from the Prophet's Mosque | ejaz215 (Freesound 33937) | ~186.6 s |
| `azan-andrewler` | Adhan (Andrewler recording) | Andrewler | ~183.5 s |
| `hassan-ii-mosque-adhan` | Adhan at Hassan II Mosque, Casablanca | Fraguando | ~175.7 s |
| `nigeria-call-to-prayer` | Call to Prayer from Nigeria | Isaacayodele32 | ~64.9 s |
| `sabah-fakhry-adhan` | Adhan by Sabah Fakhri | Sabah Fakhri | ~158.2 s |
| `mecca-adhan-1885` | Adhan Recorded in Mecca (1885, historical) | Christiaan Snouck Hurgronje | ~90.1 s |
| `azaan-mahur` | Azaan in Dastgah Mahur | Saeed Hatamzadeh-Varmazyar | ~168 s |
| `doha-fajr-adhan` | Fajr Adhan — Doha, Qatar | Doha, Qatar (Internet Archive) | ~217.2 s |
| `doha-dhuhr-adhan` | Dhuhr Adhan — Doha, Qatar | Doha, Qatar (Internet Archive) | ~178.9 s |
| `doha-asr-adhan` | Asr Adhan — Doha, Qatar | Doha, Qatar (Internet Archive) | ~187.5 s |
| `doha-maghrib-adhan` | Maghrib Adhan — Doha, Qatar | Doha, Qatar (Internet Archive) | ~198.7 s |
| `doha-isha-adhan` | Isha Adhan — Doha, Qatar | Doha, Qatar (Internet Archive) | ~181 s |

Only three recordings name the reciter in the source (Aaqib Azeez, Sabah Fakhri
and Saeed Hatamzadeh-Varmazyar); for the rest, the source names the
recordist/uploader or only the place, and the muezzin is not identified.

Each recording includes `id`, `title`, `reciter`, `contributor`, `description`,
`format`, `mime_type`, `duration_ms`, `file_size_bytes`, `provider`,
`source_url`, `source_file`, `source_format`, `transcoded`, `prayer`, `notes`,
`license`, `license_url`, `attribution`, `review_status`, `alert_eligible`,
`verified_at`, and `audio_url`. The catalogue response also includes
`review_status: "pending_ustaz_review"`, `review_note`, and
`notification_note`.

- `audio_url` is always on the Ilm Nafi API:
  `https://api.ilm-naafi.com/prayer/adhan/<id>/audio`. The Worker proxies the
  verified MP3 source and supports single `Range` requests and `HEAD`, so
  Flutter can stream, seek and stop playback without calling the source directly.
- These are **open-licensed / public-domain previews**: `alert_eligible` is
  `false` and `review_status` is `pending_ustaz_review`. Some are CC BY or
  CC BY-SA, so the app must show the returned `attribution` and `license_url`.
  They have not been reviewed for tajweed, completeness or suitability for
  prayer alerts; owner/Ustaz-approved recordings are still required for
  production alerts.
- These files are for foreground playback only. Push notifications cannot
  stream a full adhan; the app must bundle the short `salah_before` / `adhan`
  notification sounds as documented in section 9 of
  `docs/DEVELOPER_HANDOFF.md`.
- Audio is streamed, never stored in D1 or the repo. Attribution, license and
  source metadata are returned with every item and must be shown where the
  recording is offered.

Local test (23 mocked checks, no network):
`node scripts/check_adhan_local.mjs`.

### Verification (do not trust these numbers without re-running)

```bash
node scripts/check_prayer.mjs      # diffs 144 times against Aladhan
node scripts/check_ramadan.mjs     # 19 end-to-end checks incl. khatm + auth
node scripts/check_adhan_local.mjs # 23 mocked adhan catalogue/stream checks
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
- Notifications are also **pushed** to the user's devices:
  - Native Android/iOS Flutter app: register the FCM token with
    `POST /notifications/devices` `{ token, platform: "android"|"ios",
    device_id?, app_version? }`, list with `GET /notifications/devices`,
    remove on logout with `DELETE /notifications/devices` `{ token }`.
    The Worker sends FCM HTTP v1 (`src/lib/fcm.ts`). Required secrets:
    `FCM_SERVICE_ACCOUNT_JSON` (full Firebase service-account JSON), or
    `FCM_PROJECT_ID` + `FCM_CLIENT_EMAIL` + `FCM_PRIVATE_KEY` (PKCS#8 PEM).
    Invalid/unregistered tokens are pruned automatically. Without these
    secrets, native push is skipped and everything else still works.
  - Prayer alerts include channel/sound hints for the app:
    `prayer_before` (iOS sound `salah_before.caf`, Android raw resource
    `salah_before`) and `prayer_adhan` (iOS `adhan.caf`, Android `adhan`);
    adhkar reminders use channel `adhkar_reminder` / default sound. The
    Flutter app must bundle those sound files and create matching Android
    notification channels.
  - Web/PWA: subscribe via `POST /notifications/push/subscribe` with a
    browser `PushSubscription` (`endpoint`, `keys.p256dh`, `keys.auth`).
    VAPID keys: `VAPID_PUBLIC_KEY` (vars) + `VAPID_PRIVATE_JWK` (secret) —
    an ES256 P-256 JWK. Generate a fresh pair with:
    `node -e "const{generateKeyPairSync}=require('node:crypto');const{k}=generateKeyPairSync('ec',{namedCurve:'P-256'});console.log(JSON.stringify(k.export({format:'jwk'})))"`

Response envelope: `{ "success": true, "data": ... }` /
`{ "success": false, "error": { "code", "message" } }`.

## Content moderation (explicit-content filter)

Explicit sexual content is blocked in the Worker before it can be shown. The
current public content (Quran, hadith, adhkar, dua) is curated and does not use
this filter; it exists for the AI companion and any future user-generated text,
links or uploads.

- **Engine:** Cloudflare Workers AI Llama Guard 3
  (`@cf/meta/llama-guard-3-8b`, `[ai] binding = "AI"`) plus local deterministic
  rules for known adult domains / adult TLDs and clear explicit-solicitation
  phrases. No external moderation API and no extra key; Workers AI has zero
  data retention.
- **Policy**
  - Child sexual exploitation (`S4`) is always blocked, even if the user
    switches the filter off.
  - Sexual content (`S12`) and sex-related crimes (`S3`) are blocked for AI
    output and user-generated text when the user's `explicit_content_filter`
    setting is on (default **on**).
  - AI *input* may contain educational/religious questions (e.g. "Is watching
    porn haram?"). Clear explicit requests and known adult links are blocked
    locally; otherwise input flagged `S12`/`S3` is allowed through to the
    assistant, and its **answer must be checked as `ai_output`** before being
    sent. Do not stream unmoderated tokens to clients.
  - Classifier failure fails closed with `503 MODERATION_UNAVAILABLE`; local
    blocks still work without the model.
- **Privacy:** blocked text is recorded in `moderation_events` as a SHA-256
  hash, length, categories and source only — raw submitted text is never stored
  or logged.
- **Setting:** `GET /user/settings` returns `explicit_content_filter` (default
  `true`). `PUT /user/settings` accepts
  `{ "explicit_content_filter": true|false }`.
- **Endpoint:** authenticated and rate-limited (10/min per IP by default):

```
POST /moderation/check
{ "text": "...", "surface": "ai_input" | "ai_output" | "profile" | "note" | "comment" | "link" | "other" }
-> { allowed, action, categories?, message? }
```

  `surface` defaults to `other` (UGC-style: explicit text blocked). Backend
  routes must call `moderateText()` themselves; `/moderation/check` is for
  frontend preflight and testing, not a substitute for server-side checks.

Apply the audit table and deploy:

```bash
npx wrangler d1 execute ilm-naafi-db --remote --file=./migrations/0009_moderation.sql
npm run deploy
```

Unit checks (mocked AI + D1, no network):

```bash
node scripts/check_moderation_unit.mjs
```

## Scholarship directory

Curated student funding opportunities are served from D1 (`scholarships`,
migration `0011`). Every record has an official application link, source
metadata, a verification date, and an explicit deadline note. Records with no
single fixed deadline keep `deadline_date` NULL and use `deadline_text`; the API
never invents a date.

```text
GET /scholarships?search=&country=&level=&status=&featured=&page=&limit=
GET /scholarships/meta
GET /scholarships/:slug
```

- `level`: bachelor, master, phd, postdoc
- `status`: open, upcoming, rolling, closed
- Default list excludes closed/expired records; pass `status=closed` or
  `include_closed=1` to include them.
- Responses include `days_left` when a single deadline date is known.

Refresh data with research from official provider pages, then update
`seed/scholarships_seed.sql` and apply it. Re-verify deadlines at least monthly;
do not scrape random aggregator sites or copy unverified dates.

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
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/duas_seed.sql
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/scholarships_seed.sql

# local
npx wrangler d1 execute ilm-naafi-db --local --file=./seed/hisnul_muslim_seed.sql
npx wrangler d1 execute ilm-naafi-db --local --file=./seed/duas_seed.sql
```

`seed/duas_seed.sql` adds nine topical dua categories (ids 1001-1009:
Protection, Forgiveness, Guidance, Family, Travel, Health, Rizq, Patience,
General) and 67 duas copied from the already-sourced Hisnul Muslim adhkar
rows, preserving references, Arabic, translation and transliteration. Both
seed files are idempotent; apply `duas_seed.sql` after the Hisnul Muslim
seed (the latter deletes `duas` before re-seeding `adhkar`).

Local Quran tables are seeded from the imported QuranEnc Uthmanic Hafs text:

```bash
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/local_quran_from_quranenc.sql
```

That fills `quran_surahs` (114) and `quran_ayahs` (6,236, with juz numbers
and sajdah markers) from `quranenc_arabic_text`, together with Quran
Foundation chapter metadata. QuranEnc translations/tafsir are served from D1
(`/quran/translations*`); recitation audio is served by the public `/quran`
audio routes below, which fill from Quran Foundation when the local
`quran_reciters` / `quran_audio` tables are empty.

## Quran recitation audio (Flutter-ready)

The Worker combines Quran Foundation audio metadata with a cached MP3Quran.net
full-surah catalogue and always returns **absolute https audio URLs**; Flutter
should never call either provider directly. The existing app-wired routes
work, and the full-surah catalogue has grown to **236 recitations** (21 Quran
Foundation + 215 complete MP3Quran recitations):

```
GET /quran/reciters?language=en
GET /quran/reciters/:id?language=en
GET /quran/audio/surah/:surahID?reciter=<ayah recitation id>
GET /quran/audio/ayah/:ayahID?reciter=<ayah recitation id>
```

- `/quran/reciters` lists ayah-by-ayah recitations (currently 12, including
  styles such as Murattal/Mujawwad/Muallim). Each item keeps the old local
  fields (`id`, `name`, `identifier`, `description`, `audio_base_url`,
  `is_active`) and adds `style`, `reciter_name`, `audio_type: "ayah"`,
  `provider: "quran_foundation"`.
- `/quran/audio/surah/:surahID?reciter=` returns one row per ayah in the
  existing `quran_audio` shape (`ayah_id`, `reciter_id`, `surah_id`,
  `audio_url`, `duration_ms`, `start_ms`, `end_ms`, `format`) plus
  `ayah_number`, `verse_key`, `provider`. Example for Al-Fatihah with reciter
  `7` returns 7 rows; Al-Baqarah returns 286 rows.
- `/quran/audio/ayah/:ayahID?reciter=` resolves the local DB ayah to its
  surah:ayah verse key and returns one audio row.
- If the local `quran_reciters` / `quran_audio` tables are populated later,
  those rows are returned first; otherwise the Worker calls Quran Foundation.

Full-surah (single MP3) qaris are separate because Quran Foundation's chapter
reciter IDs are **not interchangeable** with ayah-by-ayah recitation IDs:

```
GET /quran/audio/chapter-reciters?language=en&source=all|quran_foundation|mp3quran
GET /quran/audio/chapter/:surahID?reciter=<full-surah reciter id>&segments=1
```

- `/quran/audio/chapter-reciters` returns **236** full-surah entries by default:
  21 Quran Foundation chapter reciters plus 215 complete MP3Quran.net
  recitations. Use `?source=mp3quran` for the 215 MP3Quran entries only, or
  `?source=quran_foundation` for the old 21-entry list.
- Every item has a stable integer `id`, `name`, `style`, `qirat`,
  `audio_type: "chapter"`, `source`, `provider`, and for MP3Quran
  `source_reciter_id`, `source_moshaf_id`, `surah_total`, `source_url`.
- `/quran/audio/chapter/:surahID?reciter=` works with either source. Quran
  Foundation IDs return `{audio_url, duration_ms, file_size, format,
  timestamps, reciter_id, surah_id, surah_number}`; pass `segments=1` for
  verse timestamps. MP3Quran IDs are `100001`–`100215` and return the direct
  CDN `audio_url` (`001.mp3` … `114.mp3`), with `timestamps: []` because that
  source does not provide verse timing in this cache.
- MP3Quran metadata is seeded by `seed/mp3quran_reciters_seed.sql`; regenerate
  it with `node scripts/build_mp3quran_seed.mjs`. Audio stays on
  `cdn.mp3quran.net`; attribution is `Source: MP3Quran.net`.
- Without `reciter`, the route returns `400 INVALID_RECITER_ID`.

Raw provider resource lists are also corrected under
`/api/v1/quran/resources/:resource` for `translations`, `tafsirs`,
`recitations`, and `chapter_reciters` (previously the list key mismatch
returned empty arrays).

Flutter wiring checklist:

1. Reciter picker: `GET /quran/reciters`.
2. Play an ayah: `GET /quran/audio/ayah/<local ayah id>?reciter=<id>` and play
   `data.audio_url` with the platform audio player; show `duration_ms`.
3. Play a whole surah ayah-by-ayah: `GET /quran/audio/surah/<surah id>?reciter=<id>`
   and play the returned rows in order (use row `audio_url`; keep existing
   local progress/bookmark IDs).
4. Optional full-surah single-file player: pick from
   `/quran/audio/chapter-reciters` (236 entries; filter by `source=mp3quran`
   or `source=quran_foundation` if desired), then
   `/quran/audio/chapter/<surah id>?reciter=<id>&segments=1`; use
   `timestamps[].timestamp_from/timestamp_to` for verse highlighting when
   available.
5. Do not store audio files in D1 or the repo; stream from the returned CDN
   URLs. Attribution/provenance is included in `source`/`provider`; MP3Quran
   audio credit is **MP3Quran.net**.

The `/quran/audio` routes are public (no auth required), matching the existing
Quran read routes. Tests: `node scripts/check_quran_audio_local.mjs` mocks
OAuth/Quran Foundation and MP3Quran rows, and verifies URL resolution, shapes
and validation.


## Grouped adhkar and hadith topics (Flutter-ready)

### Adhkar groups

The original 132 Hisnul Muslim categories remain available, but the app can
now show 18 short top-level topics first:

```
GET /adhkar/groups
GET /adhkar/groups/:slug
GET /adhkar/groups/:slug/adhkar
```

- `/adhkar/groups` returns each group with `category_count` and
  `adhkar_count`; all 267 adhkar are covered across the 18 groups.
- `/adhkar/groups/:slug` returns the group plus its source categories and
  per-category counts.
- `/adhkar/groups/:slug/adhkar` returns the groups nested by category:
  `categories[].adhkar[]`, ready for “select topic → list adhkar”.
- Example slugs: `morning-evening`, `sleep`, `prayer`, `travel`,
  `protection`, `distress`, `forgiveness`, `marriage-family`,
  `illness-funerals`, `hajj-umrah`.
- The older `/adhkar/categories` and `/adhkar/categories/:id/adhkar` routes
  remain unchanged.
- Apply `migrations/0012_adhkar_groups.sql` then
  `seed/adhkar_groups_seed.sql`. The seed is idempotent and does not modify
  adhkar text or sources.

### Hadith hierarchy

```
GET /hadith/collections
GET /hadith/collections/:collectionName/topics
GET /hadith/collections/:collectionName/books/:bookNumber/topics
GET /hadith/collections/:collectionName/books/:bookNumber/hadiths?chapter=
```

- `/hadith/collections` now includes `bookCount` (e.g. Sahih Muslim has 57).
- `/hadith/collections/:name/topics` is the app-facing name for the
  collection’s books: Sahih Muslim → The Book of Faith, Purification, etc.
- `/books/:book/topics` lists chapter-level topics inside a book with
  `chapterTitle` and `hadithCount`.
- `/hadiths?chapter=` filters a book’s hadiths to one chapter topic, so the
  flow is: collection → topic/book → chapter → hadiths.
- The original `/books` and `/books/:book/hadiths` routes still work; `books`
  is retained as the underlying library term.

To rebuild the seed SQL after changing the source datasets:

```bash
python build_seed.py   # (script kept with the datasets; see repo history)
```

## Ghost Muraja'ah prototype (private)

`POST /murajaah/check` is the internal prototype for Ustaz Abdurahman's
review. It is not a public learner feature and not a tajweed grader.

- **Auth:** normal user Bearer token, or `X-Murajaah-Token` equal to the
  Worker secret `MURAJAAH_INTERNAL_TOKEN` when configured. Without either,
  the route returns 401. Rate limit is 20 requests/min per IP.
- **Input:** `multipart/form-data` with `audio` file + `surah` (1-114), optional
  `ayah_from`, `ayah_to`; or JSON `{audio_base64, surah, ayah_from?, ayah_to?}`.
  Omit both ayah fields to check the full surah; send only `ayah_from` to
  check that single ayah. Max 286 ayahs (a full surah); audio defaults to
  10 MB (`MURAJAAH_MAX_AUDIO_BYTES`, hard cap 25 MB). Accepted containers:
  MP3/MPEG, WAV, M4A/MP4, OGG, WebM, FLAC, AAC/ADTS.
- **Reference:** local `quran_ayahs` (Hafs, King Fahd Complex, via
  QuranEnc.com), with fallback to `quranenc_arabic_text`. All 114 surahs /
  6,236 ayahs are reachable by choosing any valid surah/ayah range.
- **Pipeline:** Workers AI Whisper (`MURAJAAH_ASR_MODEL`, default
  `@cf/openai/whisper-large-v3-turbo`; Arabic, VAD, expected passage as
  `initial_prompt`) -> Arabic normalization (diacritics, alef/hamza,
  taa-marbuta, dagger alif) -> conservative weak-letter variant matching +
  banded word alignment -> candidate `possible_word_difference`,
  `missing_word`, `extra_word`, `skipped_ayah`, `possible_hesitation`.
- **Result:** `prototype: true`, `status` = `no_obvious_issue` |
  `possible_issue` | `unclear`, `issues[]` with confidence,
  `needs_teacher_review`, `metrics`, `passage`, `transcript`, `asr`, `message`,
  and `reference_attribution`. Low-alignment audio and empty transcripts return
  `unclear` rather than invented errors. English wording is provisional
  pending Ustaz review.
- **Safety/privacy:** audio and transcript are held in memory only, not stored
  in D1 or KV. The transcript is checked through the existing moderation
  pipeline as `ai_output` before return (422 `CONTENT_BLOCKED`; moderation
  failure is 503 `MODERATION_UNAVAILABLE`, fail closed). Missing/failed ASR
  is 503 `MURAJAAH_UNAVAILABLE`.
- **Config** (`wrangler.toml`): `MURAJAAH_ASR_MODEL`,
  `MURAJAAH_MAX_AUDIO_BYTES`, `MURAJAAH_MAX_AYAHS`,
  `MURAJAAH_ASR_TIMEOUT_MS`. Optional secret:
  `npx wrangler secret put MURAJAAH_INTERNAL_TOKEN`.
- **Local check:** `node scripts/check_murajaah_local.mjs` (mocked AI +
  node:sqlite). Live smoke needs the internal token and a real recitation
  clip; never commit recordings.

This implements the MVP starting plan in `docs/ghost-murajaah/`. Training and
Flutter UI wait for Ustaz Abdurahman's review of the prototype and wording.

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