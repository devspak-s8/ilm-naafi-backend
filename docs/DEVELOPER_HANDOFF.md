# Ilm Nafi — Developer Handoff

**Date:** 24 December 2026
**Backend:** Cloudflare Worker (TypeScript + Hono) — live at `https://api.ilm-naafi.com`
**App:** Flutter (Android/iOS) — separate repository, supplied by the product owner
**Prepared for:** the incoming Flutter/backend developer

This document explains what exists today, how to run it, the full API contract, and everything that still has to be built on the frontend. Items marked **TODO** do not exist yet.

---

## Contents

1. [Product summary](#1-product-summary)
2. [Architecture](#2-architecture)
3. [Repository layout](#3-repository-layout)
4. [Access, accounts and credentials](#4-access-accounts-and-credentials)
5. [API conventions](#5-api-conventions)
6. [API reference](#6-api-reference)
7. [Database model and real content counts](#7-database-model-and-real-content-counts)
8. [Prayer times and alerts](#8-prayer-times-and-alerts)
9. [Push notifications and sound](#9-push-notifications-and-sound)
10. [Content sources and attribution rules](#10-content-sources-and-attribution-rules)
11. [Explicit-content moderation](#11-explicit-content-moderation)
12. [AI companion](#12-ai-companion)
13. [Testing and verification](#13-testing-and-verification)
14. [Deployment runbook](#14-deployment-runbook)
15. [Frontend (Flutter) work plan](#15-frontend-flutter-work-plan)
16. [Known gaps and risks](#16-known-gaps-and-risks)
17. [Handoff checklist](#17-handoff-checklist)

---

## 1. Product summary

Ilm Nafi is an Islamic learning app: Quran reading and translations, hadith, adhkar, dua, prayer times, Ramadan tools, a Quran khatm (completion) tracker, and an AI learning companion (in development).

Supported content languages: **English, Arabic, French, Yoruba, Hausa**.

The first release target is **Ramadan Wave 1**, before Ramadan (approximately 18 February 2027): prayer times, 30-minutes-before/adhan alerts, "time to pray" screen with sound, fasting/suhoor/iftar times, and the khatm tracker.

---

## 2. Architecture

```
Flutter app (Android / iOS)
        │  HTTPS + Bearer token
        ▼
Cloudflare Worker "ilm-naafi-backend"  (TypeScript, Hono)
        ├── D1 "ilm-naafi-db"      relational data + cached Islamic content
        ├── KV "RATE_LIMIT"        rate limiting + passkey challenges
        ├── Cloudflare Email       verification / welcome / reset emails
        ├── Workers AI             Llama Guard 3 content-safety classifier
        └── Cron (every minute)    prayer alerts; adhkar reminders every 10 min
                 │
                 ├── Quran Foundation API (OAuth2, live proxy for Quran content)
                 └── D1 caches: QuranEnc, HadeethEnc, Sunnah.com (offline imports only)
```

Key rules:

- Production is **100% Cloudflare**: no VPS, Docker or always-on server in the request path.
- Sunnah.com, QuranEnc.com and HadeethEnc.com are **never called at request time**. Their content is imported offline into D1 by scripts. The Quran Foundation provider is the one live upstream.
- The Go code in the repository root is the **legacy reference implementation**. Do not deploy it. The Cloudflare Worker in `worker/` is production.
- Content is never AI-rewritten. AI may quote with a source, but must not translate, summarise, explain or rephrase published Islamic text.

---

## 3. Repository layout

```
ilm-naafi-backend/
├── worker/                 ← PRODUCTION backend (Cloudflare Worker)
│   ├── src/
│   │   ├── index.ts        app assembly, middleware, route mounting, cron export
│   │   ├── scheduled.ts    prayer alerts + adhkar reminder cron jobs
│   │   ├── lib/            env, jwt, security, prayer calculation, email, webpush, moderation
│   │   ├── middleware/     authRequired, rateLimit
│   │   └── routes/         auth, user, settings, quran, content, quranenc, hadith,
│   │                       hadeethenc, adhkar, dua, prayer, notifications,
│   │                       passkeys, moderation, health
│   ├── migrations/         0001–0010 D1 schema
│   ├── scripts/            importers, SQL applier, live validators
│   ├── wrangler.toml       bindings, vars, cron
│   └── README.md           backend detail (content sources, commands)
├── ai/                     ← AI training & serving scaffold (not live)
└── internal/, cmd/, …      ← legacy Go backend (reference only)
```

---

## 4. Access, accounts and credentials

**Production**
- API base URL: `https://api.ilm-naafi.com`
- Worker name: `ilm-naafi-backend`
- D1 database: `ilm-naafi-db` (region WEUR, ~153 MB)
- KV namespace: `RATE_LIMIT`
- Cron: `* * * * *` (every minute)

**Worker secrets (set in Cloudflare, never committed)**
| Secret | Purpose |
|---|---|
| `JWT_ACCESS_SECRET` | Signs access tokens (min 32 chars) |
| `QURAN_FOUNDATION_CLIENT_ID` / `_SECRET` | Quran Foundation OAuth2 |
| `VAPID_PRIVATE_JWK` | Web Push signing |
| `SUNNAH_API_KEY` | Sunnah.com importer **only** (not used at runtime) |
| `FCM_SERVICE_ACCOUNT_JSON` | Firebase service-account JSON for native push (**TODO — set after Firebase project is created**; alternative: `FCM_PROJECT_ID` + `FCM_CLIENT_EMAIL` + `FCM_PRIVATE_KEY`) |

Non-secret configuration lives in `worker/wrangler.toml` (`[vars]`): `APP_URL`, `FRONTEND_URL`, `EMAIL_FROM`, `CORS_ALLOWED_ORIGINS`, prayer/rate-limit/PBKDF2 settings, `MODERATION_MODEL`, `MODERATION_TIMEOUT_MS`, `VAPID_PUBLIC_KEY`, passkey settings.

Local development copies `.dev.vars.example` to `.dev.vars` (gitignored).

**Accounts the developer needs from the owner:** Cloudflare (Worker + D1 + KV), GitHub repository, Firebase project (**TODO**), Apple Developer and Google Play accounts, domain/DNS access, and the Flutter repository.

---

## 5. API conventions

**Response envelope** (all JSON endpoints):

```json
{ "success": true, "data": { } }
{ "success": false, "error": { "code": "INVALID_REQUEST", "message": "Invalid request body" } }
```

- `POST /auth/register` returns HTTP 201; most success responses return 200.
- Authenticated requests: `Authorization: Bearer <access_token>`.
- Access token lifetime: **900 s (15 min)**. Refresh token lifetime: **604800 s (7 days)**.
- Refresh tokens rotate: `/auth/refresh` revokes the old session and returns a new pair.
- Timestamps are ISO-8601 UTC strings. Prayer `local` values are `HH:MM`; `timezone` is an IANA name (`Africa/Lagos`).
- CORS is restricted to `https://ilm-naafi.com` and `https://www.ilm-naafi.com`. Native mobile apps are unaffected by CORS.
- Rate limiting is KV-backed per route per IP (default 10 requests / 60 s). Limited routes: login, refresh, resend-verification, forgot-password, reset-password, moderation-check. **Tune this before AI chat ships**; 10/min is low for chat.
- Pagination is per-module (`page`/`limit`, `page`/`per_page`, or `limit`); see each endpoint.
- Standard error codes include: `INVALID_REQUEST`, `VALIDATION_ERROR`, `MISSING_TOKEN`, `INVALID_TOKEN`, `INVALID_REFRESH_TOKEN`, `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED`, `EMAIL_ALREADY_EXISTS`, `PASSWORD_MISMATCH`, `NOT_FOUND`, `USER_NOT_FOUND`, `PROFILE_NOT_FOUND`, `RATE_LIMIT_EXCEEDED`, `INTERNAL_ERROR`, `MODERATION_UNAVAILABLE`.

---

## 6. API reference

Auth column: **P** = public, **A** = requires Bearer access token.

### 6.1 Authentication — `/auth`

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| POST | `/auth/register` | P | `{name, email, password}`; optional query `password_confirmation`. Name 2–100 chars, valid email, password ≥ 8. Returns `{user, tokens}` (201). |
| POST | `/auth/login` | P | `{email, password}` → `{user, tokens}` |
| POST | `/auth/refresh` | P | `{refresh_token}` → `tokens` (old session revoked) |
| POST | `/auth/logout` | A | Revokes the current session |
| GET | `/auth/verify-email?token=` | P | Browser-friendly confirmation page (emailed link). Marks verified and returns HTML; invalid/reused links return 400 HTML. |
| POST | `/auth/verify-email` | P | JSON alternative for app clients; `{token}` |
| POST | `/auth/resend-verification` | P | `{email}` (always generic success) |
| POST | `/auth/forgot-password` | P | `{email}` (always generic success) |
| GET | `/auth/reset-password?token=` | P | Browser-friendly form page (emailed link); renders password form for valid tokens. |
| POST | `/auth/reset-password` | P | `{token, password}` as JSON **or** the HTML form (urlencoded); revokes all sessions. |
| GET | `/auth/me` | A | Current user |
| GET | `/auth/sessions` | A | Active sessions |
| DELETE | `/auth/delete-account` | A | Soft-deletes the account |

`tokens` shape:

```json
{ "access_token": "…", "refresh_token": "…", "expires_in": 900, "token_type": "Bearer" }
```

`user` shape:

```json
{ "id": "uuid", "email": "…", "email_verified": true, "name": "…",
  "status": "active", "last_login_at": "…", "created_at": "…" }
```

**Passkeys (WebAuthn)** under `/auth/passkeys`:

| Method | Path | Auth |
|---|---|---|
| POST | `/auth/passkeys/register/options` | A |
| POST | `/auth/passkeys/register/verify` | A |
| POST | `/auth/passkeys/login/options` | P |
| POST | `/auth/passkeys/login/verify` | P |
| GET | `/auth/passkeys` | A |
| DELETE | `/auth/passkeys/:id` | A |

Passkeys are configured for the web origin `https://ilm-naafi.com`. **TODO for Flutter:** native passkeys need platform association (Android asset links / iOS associated domains) and origin/`rpID` review; the current `PASSKEY_ORIGIN` will not match a native app origin.

### 6.2 User and settings

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/user/me` | A | Current user |
| PUT | `/user/profile` | A | `{name, bio?, avatar_url?}` → updated user |
| DELETE | `/user/delete-account` | A | Soft delete + revoke sessions |
| GET | `/user/sessions` | A | Active sessions |
| GET | `/user/settings` | A | Returns the settings JSON with defaults |
| PUT | `/user/settings` | A | Merges the supplied object into stored settings |

Known settings keys:

```json
{
  "timezone": "Africa/Lagos",
  "explicit_content_filter": true,
  "prayer": { "latitude": 6.5, "longitude": 3.3, "method": "MWL", "asr": "standard",
              "highLatitude": "middle_of_night", "elevation": 0, "imsakOffset": 0,
              "alerts": { "enabled": true, "beforeMinutes": 30 } }
}
```

`GET /user/settings` always includes `explicit_content_filter` (default `true`). `PUT` rejects a non-boolean value with `400 INVALID_SETTING`.

### 6.3 Quran (local D1) — `/quran`

> **Updated 25 Dec 2026:** `quran_surahs` (114) and `quran_ayahs` (6,236) are seeded from the imported QuranEnc Uthmanic Hafs text (`seed/local_quran_from_quranenc.sql`) with Quran Foundation chapter metadata, juz numbers and sajdah markers. `quran_reciters` and `quran_audio` remain empty (0) because the `/quran/reciters` and `/quran/audio/*` routes now proxy Quran Foundation when the local tables are empty. The `PUT /quran/progress` FK bug is fixed (stores the global ayah row id). Full-surah audio also includes 215 complete recitations cached from MP3Quran.net, for **236 full-surah choices** total.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/quran/surahs` | P | List surahs |
| GET | `/quran/surahs/:id` | P | Surah + ayat |
| GET | `/quran/surahs/:id/ayahs` | P | Ayat |
| GET | `/quran/ayahs/:id` | P | Single ayah by DB id |
| GET | `/quran/juz/:id` | P | 1–30 |
| GET | `/quran/search?q=&limit=` | P | `LIKE` search on ayah text |
| GET | `/quran/reciters`, `/quran/reciters/:id` | P | Ayah reciters; local rows first, else Quran Foundation |
| GET | `/quran/audio/surah/:surahID?reciter=`, `/quran/audio/ayah/:ayahID?reciter=` | P | Audio rows with absolute URLs; local first, else provider |
| GET | `/quran/audio/chapter-reciters` | P | 236 full-surah entries (21 Quran Foundation + 215 complete MP3Quran.net); `?source=all|quran_foundation|mp3quran` |
| GET | `/quran/audio/chapter/:surahID?reciter=&segments=1` | P | Single full-surah audio file; Quran Foundation supports optional verse timestamps |
| GET | `/quran/bookmarks` | A | Bookmarks |
| POST | `/quran/bookmarks` | A | `{ayah_id}` |
| DELETE | `/quran/bookmarks/:ayahID` | A | |
| GET | `/quran/progress` | A | Reading position |
| PUT | `/quran/progress` | A | `{surah_id, ayah_id, page_number?}` |
| GET | `/quran/continue` | A | Same as progress |

**Quran audio contract (Flutter):** `/quran/reciters` returns 12 ayah-by-ayah reciters (`id`, `name`, `style`, `audio_type:"ayah"`, `provider:"quran_foundation"`). Use those IDs with `/quran/audio/ayah/:ayahID` or `/quran/audio/surah/:surahID`. Full-surah qaris are separate: `/quran/audio/chapter-reciters` returns **236** entries — 21 Quran Foundation reciters and 215 complete MP3Quran.net recitations. Each item has `id`, `source`, `provider`, `style`, `qirat`; MP3Quran IDs are `100001`–`100215`. Call `/quran/audio/chapter/:surahID?reciter=<id>` (Quran Foundation supports `segments=1` for verse timestamps; MP3Quran returns direct CDN audio with `timestamps: []`). All responses resolve relative/protocol-relative paths to absolute `https://` audio URLs. The app should stream those URLs and never call the providers directly. MP3Quran credit: **Source: MP3Quran.net**.

### 6.4 Quran Foundation content — `/api/v1/quran`

Proxied from the Quran Foundation API through the Worker. The app must call Ilm Nafi, never Quran Foundation directly.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/quran/chapters` | `?language=` (default `en`) |
| GET | `/api/v1/quran/chapters/:chapter` | 1–114 |
| GET | `/api/v1/quran/chapters/:chapter/verses` | `?language&words&translations&tafsirs&audio&page&per_page` |
| GET | `/api/v1/quran/verses/:verseKey` | e.g. `2:255` |
| GET | `/api/v1/quran/juz/:juz` | 1–30, optional `mushaf_id` |
| GET | `/api/v1/quran/pages/:page` | Madani page 1–604 |
| GET | `/api/v1/quran/search` | `?q=&page=&size=&translation_ids=`; size ≤ 50 |
| GET | `/api/v1/quran/resources/:resource` | `translations`, `tafsirs`, `recitations` (12), `chapter_reciters` (21) |

Search requires the `search` scope on the Quran Foundation credentials. The Worker requests `content search`, falling back to `content`; if the scope is not approved, search returns a provider error. **Known pending item.**

### 6.5 QuranEnc translations and tafsir — `/quran/translations`

| Method | Path | Notes |
|---|---|---|
| GET | `/quran/translations` | `?language=&kind=translation|tafsir`; returns sources with attribution and version |
| GET | `/quran/translations/:key/surahs/:surah` | `?withArabic=0` to omit Arabic; default includes Arabic Hafs text |
| GET | `/quran/translations/:key/surahs/:surah/ayahs/:ayah` | Single ayah |

Response includes `source.attribution`, `source.sourceUrl`, `source.version`. **The app must display the attribution with the text.** Imported works (14, all 6,236 ayat each): English `english_rwwad`, `english_saheeh`, `english_hilali_khan`, `english_yacob`; French `french_rashid`, `french_hameedullah`, `french_montada`, `french_mokhtasar`; Yoruba `yoruba_mikail`; Hausa `hausa_gummi`; Arabic tafsir `arabic_yaseer`, `arabic_nafahat`, `arabic_moyassar`, `arabic_mokhtasar`.

### 6.6 Hadith (Sunnah.com cache) — `/hadith`

| Method | Path | Notes |
|---|---|---|
| GET | `/hadith/collections` | 11 collections; each includes `bookCount` |
| GET | `/hadith/collections/:collectionName/books?page=&limit=` | limit ≤ 200 |
| GET | `/hadith/collections/:collectionName/topics?page=&limit=` | App-facing alias for books/topics (e.g. Sahih Muslim → Book of Faith) |
| GET | `/hadith/collections/:collectionName/books/:bookNumber/topics` | Chapter-level topics inside a book with `hadithCount` |
| GET | `/hadith/collections/:collectionName/books/:bookNumber/hadiths?page=&limit=&chapter=` | limit ≤ 50; optional `chapter` filter |
| GET | `/hadith/search?q=&collection=&limit=` | q ≥ 3 chars, limit ≤ 50 |
| GET | `/hadith/:collectionName/:hadithNumber` | Single hadith |

Hadith flow for Flutter: collection → topic/book → chapter topic → hadiths. Hadith shape: `{id, collection, bookNumber, hadithNumber, reference, chapterNumber, chapterTitle, arabic, english, grades[]}`. If the cache were empty the routes return `503 HADITH_NOT_IMPORTED`.

### 6.7 HadeethEnc explained hadiths — `/hadeeth-enc`

| Method | Path | Notes |
|---|---|---|
| GET | `/hadeeth-enc/languages` | 5 languages with attribution and version |
| GET | `/hadeeth-enc/categories?language=` | Full category tree (`id`, `title`, `num`, `parentId`) |
| GET | `/hadeeth-enc/hadeeths?language=&category_id=&page=&per_page=` | Recursive subcategories; per_page ≤ 50 |
| GET | `/hadeeth-enc/search?language=&q=&limit=` | q ≥ 3 chars |
| GET | `/hadeeth-enc/hadeeths/:id?language=` | Detail with `explanation`, `hints[]`, `hadeethAr`, `grade`, `reference`, `wordsMeanings`, `arVersion`, `categories[]`, `sourceUrl` |

Every response includes `source.attribution`; the detail includes the per-hadith `sourceUrl` (`https://hadeethenc.com/<lang>/browse/hadith/<id>`). **Display both.**

### 6.8 Adhkar — `/adhkar`

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/adhkar/categories` | P | Active source categories (132) |
| GET | `/adhkar/categories/:id` | P | |
| GET | `/adhkar/categories/:id/adhkar` | P | Ordered dhikr list |
| GET | `/adhkar/groups` | P | 18 top-level browsing groups with category/adhkar counts |
| GET | `/adhkar/groups/:slug` | P | Group + source categories + per-category counts |
| GET | `/adhkar/groups/:slug/adhkar` | P | Group nested by category: `categories[].adhkar[]` |
| GET | `/adhkar/:param` | P | Numeric = dhikr + sources; slug = category list (`morning`, `evening`, `post-salah`, `before-sleep`, `upon-waking`) |
| POST | `/adhkar/:id/complete` | A | Optional `{increment}`; returns counts |
| GET | `/adhkar/progress/today?date=` | A | Morning/evening/post-salah completion + overall percent |
| GET | `/adhkar/progress/history?days=` | A | Default 7 |
| POST | `/adhkar/reminders` | A | `{category_id, enabled, time: "HH:MM", notification_type}` |
| GET | `/adhkar/reminders` | A | |
| PUT | `/adhkar/reminders/:id` | A | `:id` is the **category id** |
| DELETE | `/adhkar/reminders/:id` | A | `:id` is the **category id** |

Reminder `time` is the user's **local** time, interpreted with `settings.timezone`.
**Fixed 24 Dec 2026:** completion/today/history now derive the date from the user's `user_settings.timezone` (same timezone as reminders), with UTC only as a fallback when no valid timezone is saved.

**Grouped browsing added 25 Dec 2026:** `migrations/0012_adhkar_groups.sql` + `seed/adhkar_groups_seed.sql` add 18 top-level groups covering all 267 adhkar (morning-evening, sleep, prayer, purification, home, mosque-adhan, clothing, food-fasting, travel, protection, distress, forgiveness, marriage-family, illness-funerals, weather-moon, social-etiquette, hajj-umrah, remembrance). The original 132 categories and all source text remain unchanged. Flutter should use `/adhkar/groups` for the first screen, then `/adhkar/groups/:slug/adhkar` for the nested list.

### 6.9 Dua — `/dua`

| Method | Path | Notes |
|---|---|---|
| GET | `/dua/categories` | Reads the shared `dhikr_categories` table |
| GET | `/dua/categories/:id/duas` | |
| GET | `/dua/:id` | Dua + source |
| GET | `/dua/slug/:slug` | Slug map: protection, forgiveness, guidance, family, travel, health, rizq, patience, general |

> **Updated 24 Dec 2026:** the `duas` table is now populated with **67 duas** across **9 topical categories** (ids 1001–1009: Protection, Forgiveness, Guidance, Family, Travel, Health, Rizq, Patience, General), seeded by `seed/duas_seed.sql` from the sourced Hisnul Muslim adhkar content (Arabic, translation, transliteration, audio URL, source reference preserved). `/dua/categories` returns only categories that have active duas; `/adhkar/categories` returns only categories that have active adhkar.

### 6.10 Prayer and Ramadan

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/prayer/times` | P | `lat, lon` required; optional `date=YYYY-MM-DD`, `tz`, `method`, `asr`, `highLat`, `elevation`, `imsakOffset` |
| GET | `/prayer/today` | A | Uses saved `prayer` settings + timezone |
| PUT | `/prayer/settings` | A | See below |
| GET | `/prayer/ramadan` | P | `lat, lon`; optional `tz`, `date`; returns `suhoor`, `iftar`, `fastingMinutes` |
| GET | `/prayer/adhan` | P | Full-adhan audio catalogue (15 open-licensed/public-domain recordings, source/license metadata, `audio_url`, review status) |
| GET | `/prayer/adhan/:id` | P | One recording; `404 ADHAN_AUDIO_NOT_FOUND` |
| GET/HEAD | `/prayer/adhan/:id/audio` | P | Proxied MP3 stream; optional single `Range` (`206`/`416`); `503 ADHAN_AUDIO_UNAVAILABLE` if source fails |

Prayer methods: `MWL`, `ISNA`, `EGYPT`, `MAKKAH`, `KARACHI`.
Asr: `standard`, `hanafi`. High latitude: `none`, `middle_of_night`, `angle_based`, `one_seventh`.

**Adhan audio prototype (26 Dec 2026):** `GET /prayer/adhan` returns
`{ recordings, review_status, review_note, notification_note }`; each
recording has `id`, `title`, `reciter`, `contributor`, `description`,
`language`, `format: "mp3"`, `mime_type: "audio/mpeg"`, `duration_ms`,
`file_size_bytes`, `provider` (`wikimedia_commons` or `internet_archive`),
`source_url`, `source_file`, `source_format`, `transcoded`, `prayer`, `notes`,
`license`, `license_url`, `attribution`, `verified_at`,
`review_status: "pending_ustaz_review"`, `alert_eligible: false`, and
`audio_url` pointing to `https://api.ilm-naafi.com/prayer/adhan/<id>/audio`.
The Worker proxies the verified MP3 source (with `Range`/`HEAD`) so Flutter
streams only from the Ilm Nafi API.

The catalogue has **15** recordings: 3 from Wikimedia Commons (CC0), 7 more
from Wikimedia Commons under CC BY/CC BY-SA/public domain (including a
historical 1885 Mecca recording), and 5 Doha, Qatar field recordings
(Public Domain Mark 1.0) from Internet Archive. Only three name the reciter in
the source (Aaqib Azeez, Sabah Fakhri, Saeed Hatamzadeh-Varmazyar); the others
name the recordist/uploader or place, not the muezzin. All are previews, not
reviewed for tajweed/completeness and not approved for prayer alerts;
owner/Ustaz-approved `audio.mp3`/adhan assets are still needed for production
alerts and bundled notification sounds. See sections 9 and 16.

`PUT /prayer/settings` body:

```json
{ "latitude": 6.5, "longitude": 3.3, "timezone": "Africa/Lagos",
  "method": "MWL", "asr": "standard", "highLatitude": "middle_of_night",
  "elevation": 0, "imsakOffset": 0,
  "alerts": { "enabled": true, "beforeMinutes": 30 } }
```

`timezone` is required if none is saved. Times response:

```json
{ "date": "2026-12-23", "timezone": "Africa/Lagos", "method": "MWL", "asr": "standard",
  "times": { "fajr": { "utc": "…", "local": "05:30" }, "…": {} },
  "next": { "name": "dhuhr", "at": "…", "local": "12:45", "inSeconds": 120 } }
```

Quran khatm — `/quran/khatm` (all auth): `GET /`, `PUT /` (`{targetDays, startDate?}`), `POST /progress` (`{completedPages}`), `DELETE /`.

### 6.11 Notifications and push

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/notifications?limit=` | A | Inbox + unread count |
| POST | `/notifications/:id/read` | A | |
| POST | `/notifications/read-all` | A | |
| GET | `/notifications/devices` | A | List registered native devices (no raw token returned) |
| POST | `/notifications/devices` | A | Register/refresh FCM token: `{token, platform: "android"|"ios", device_id?, app_version?}` |
| DELETE | `/notifications/devices` | A | Unregister on logout: `{token}` |
| POST | `/notifications/push/subscribe` | A | `{endpoint, keys:{p256dh, auth}}` — Web Push (browser/PWA) |
| POST | `/notifications/push/unsubscribe` | A | `{endpoint}` |
| GET | `/notifications/push/subscriptions` | A | |

### 6.12 Moderation

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/moderation/check` | A | `{text, surface}`; rate-limited |

```json
{ "text": "…",
  "surface": "ai_input" | "ai_output" | "profile" | "note" | "comment" | "link" | "other" }
```

Response:

```json
{ "allowed": true, "action": "allow" }
{ "allowed": false, "action": "block",
  "categories": ["sexual_content"], "message": "This content isn't allowed…" }
```

See [section 11](#11-explicit-content-moderation) for policy.

### 6.13 Health

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Worker + DB liveness |
| GET | `/ready` | DB + user count |

### 6.14 Scholarships — `/scholarships`

Curated student funding opportunities from official provider pages, stored in D1 (`migrations/0011_scholarships.sql`).

| Method | Path | Notes |
|---|---|---|
| GET | `/scholarships` | `?search=&country=&level=&status=&featured=&page=&limit=`; default excludes closed/expired |
| GET | `/scholarships/meta` | Available countries, levels and statuses |
| GET | `/scholarships/:slug` | Full record with source and verification date |

`level`: `bachelor`, `master`, `phd`, `postdoc`. `status`: `open`, `upcoming`, `rolling`, `closed`.
Records with no single fixed deadline keep `deadline_date` NULL and use `deadline_text`; do not invent a date. Refresh from official pages at least monthly.

### 6.15 Ghost Muraja'ah prototype (private)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/murajaah/check` | A or internal token | `multipart/form-data` (`audio`, `surah`, optional `ayah_from`, `ayah_to`) or JSON `{audio_base64, surah, ayah_from?, ayah_to?}` |

- Private prototype for Ustaz Abdurahman's review; not a public learner feature,
  not a tajweed grade, and not training data collection. Flutter UI waits for
  his review.
- Auth: normal `Authorization: Bearer` access token, or `X-Murajaah-Token`
  matching the optional Worker secret `MURAJAAH_INTERNAL_TOKEN`.
- Scope: any valid surah 1-114 / ayah range, up to 286 ayahs per request (a
  full surah; default is the full surah, or a single ayah if only `ayah_from`
  is sent). Reference comes from local `quran_ayahs` (Hafs, King Fahd Complex,
  via QuranEnc.com) with `quranenc_arabic_text` fallback.
- Pipeline: Workers AI Whisper (`@cf/openai/whisper-large-v3-turbo` by
  default; Arabic, VAD, expected passage as `initial_prompt`) -> Arabic
  normalization -> conservative orthographic matching + banded alignment ->
  transcript and candidate issues (`possible_word_difference`, `missing_word`,
  `extra_word`, `skipped_ayah`, `possible_hesitation`) with confidence.
- Status: `no_obvious_issue`, `possible_issue`, or `unclear`; low alignment or
  empty transcript returns `unclear` with no noisy issue list. Result includes
  `needs_teacher_review`, provisional English `message`, `passage`,
  `transcript`, `asr`, `metrics`, and `reference_attribution`.
- Safety/privacy: audio and transcript are never written to D1/KV; audio is
  capped at 10 MB by default (hard 25 MB), accepted formats only; transcript is
  moderated as `ai_output` before return: blocked = 422 `CONTENT_BLOCKED`,
  moderation failure = 503 `MODERATION_UNAVAILABLE` (fail closed); ASR
  unavailable/timeout = 503 `MURAJAAH_UNAVAILABLE`.
- Rate limit: 20 requests/min per IP. Config vars:
  `MURAJAAH_ASR_MODEL`, `MURAJAAH_MAX_AUDIO_BYTES`, `MURAJAAH_MAX_AYAHS`,
  `MURAJAAH_ASR_TIMEOUT_MS`. Optional secret: `MURAJAAH_INTERNAL_TOKEN`.
- Local tests: `node scripts/check_murajaah_local.mjs` (mocked AI + sqlite).
  Live smoke requires the internal token and a real audio clip; recordings must
  have consent and stay private.

---

## 7. Database model and real content counts

Migrations `0001`–`0011` are applied to production.

**Auth/user:** `users`, `user_profiles`, `sessions`, `email_verifications`, `password_resets`, `audit_events`, `passkeys`, `user_settings`.

**Quran:** `quran_surahs`, `quran_ayahs`, `quran_reciters`, `quran_audio`, `quran_bookmarks`, `quran_reading_progress`, `quran_reading_history`, `quran_ayah_translations`, `quranenc_arabic_text`, `quran_khatm_plans`.

**Hadith:** `hadith_collections`, `hadith_books`, `hadiths`, `hadeethenc_categories`, `hadeethenc_hadeeths`, `hadeethenc_category_hadeeth`.

**Adhkar/dua:** `dhikr_categories`, `adhkar`, `adhkar_sources`, `adhkar_groups`, `adhkar_group_categories`, `duas`, `adhkar_completion`, `adhkar_reminders`.

**Scholarships:** `scholarships` (curated funding opportunities with official links, deadline text, status, source and verification date).

**Notifications:** `notifications`, `push_subscriptions`, `push_devices` (native FCM tokens), `prayer_alert_log`.

**Moderation:** `moderation_events`.

**Content source metadata:** `content_sources` (provider, publication, version, attribution, source URL, item count).

### Verified production counts (24 Dec 2026)

| Table | Rows |
|---|---|
| `quran_ayah_translations` (QuranEnc) | 87,304 |
| `quranenc_arabic_text` (Hafs) | 6,236 |
| `hadeethenc_hadeeths` | 9,859 |
| `hadeethenc_categories` | 2,006 |
| `hadiths` (Sunnah.com) | 35,885 |
| `hadith_collections` | 11 |
| `dhikr_categories` (132 adhkar + 9 dua categories) | 141 |
| `adhkar` | 267 |
| `adhkar_sources` | 227 |
| `quran_surahs` / `quran_ayahs` | **114 / 6,236** |
| `quran_reciters` / `quran_audio` | 0 / 0 local rows; `/quran/reciters` and `/quran/audio/*` proxy Quran Foundation (12 ayah reciters) |
| `quran_mp3quran_reciters` | 215 complete full-surah MP3Quran.net recitations |
| `duas` | **67** (all with source reference) |
| `scholarships` | **50** (curated, verified 24 Dec 2026) |
| `users` | 3 |

The app's Quran content comes from Quran Foundation + QuranEnc; local surah/ayah text is also populated from QuranEnc Hafs for the `/quran` routes and bookmarks/progress. Adhkar and dua content are populated (Hisnul Muslim); adhkar now have 18 browsing groups. Recitation audio is provider-backed: 12 ayah reciters from Quran Foundation, plus 21 Quran Foundation and 215 MP3Quran full-surah recitations.

---

## 8. Prayer times and alerts

- Calculation is implemented in `worker/src/lib/prayer.ts` (no external library).
- Validated against **Aladhan**: 144/144 times within 3 minutes (77 exact, 65 within 1 minute, worst 2 minutes).
- Timezone is **mandatory** for saved settings and `/prayer/today`; a UTC fallback would fire alerts at the wrong local hour, so the API refuses instead.
- The cron runs **every minute**. For each user with `prayer.alerts.enabled` it computes today's times and fires two alerts per prayer: **`beforeMinutes` before** (default 30, max 120) and **at adhan**.
- Deduplication: `prayer_alert_log` primary key `(user_id, alert_key)` where `alert_key = "<local date>:<prayer>:<before|adhan>"`. A 90-second window absorbs cron jitter.
- Each alert writes an in-app `notifications` row and calls `pushToUser()`.
- `pushToUser()` sends both Web Push (if VAPID configured) and native FCM push (if FCM credentials configured).

Prayer names alerted: fajr, dhuhr, asr, maghrib, isha (not sunrise).

---

## 9. Push notifications and sound

**Backend (implemented 24 Dec 2026)**
- `push_devices` table (`migrations/0010_push_devices.sql`): `id`, `user_id`, `token` (unique), `platform` android/ios, `device_id`, `app_version`, `created_at`, `updated_at`.
- Endpoints: `POST /notifications/devices` (`{token, platform, device_id?, app_version?}`; upsert by token), `DELETE /notifications/devices` (`{token}`), `GET /notifications/devices`.
- FCM HTTP v1 sender in `worker/src/lib/fcm.ts` (RS256 service-account JWT via WebCrypto → OAuth access token cached → `messages:send`). For iOS, FCM forwards to APNs.
- `worker/src/lib/push.ts` `pushToUser()` fans out to both Web Push and FCM; invalid/unregistered FCM tokens are pruned automatically; push failures never break cron.
- Prayer alert payload includes data fields `prayer`, `kind` (`before`/`adhan`), `date`, `timezone`, `sound`, `channel`, plus `notification` title/body. Android channel/raw sound: `prayer_before` / `salah_before` (30-min alert) and `prayer_adhan` / `adhan`. iOS sounds: `salah_before.caf` and `adhan.caf`. Adhkar reminders use channel `adhkar_reminder` / default sound and route `/adhkar`. Prayer alerts use route `/prayer`.
- Web Push (VAPID) is kept for browsers/PWA.

**Remaining to enable native push**
1. Create/obtain the Firebase project and set Worker secret `FCM_SERVICE_ACCOUNT_JSON` (or `FCM_PROJECT_ID` + `FCM_CLIENT_EMAIL` + `FCM_PRIVATE_KEY`) via `npx wrangler secret put`. Until set, native push is skipped safely.
2. Add Android `google-services.json` and iOS `GoogleService-Info.plist` to the Flutter app; upload APNs auth key to Firebase.
3. Bundle the sound assets in the app and create matching Android notification channels:
   - iOS: `salah_before.caf` for the 30-min voice alert, `adhan.caf`; convert the owner's MP3 with `ffmpeg -i audio.mp3 -t 29 -ar 44100 -ac 1 salah_before.caf` (iOS custom sounds must be CAF/AIFF/WAV, ≤ ~30 s).
   - Android: `res/raw/salah_before.mp3` and `res/raw/adhan.mp3` (or converted files) referenced by channels `prayer_before` and `prayer_adhan`.
4. Test on physical Android and iPhone; verify sound in foreground/background/terminated states.

> Note: notification sound is controlled by the app's bundled files; the backend only supplies channel/sound hints and text. The alert payload must not embed a remote audio URL for the notification sound.

**Flutter app**
1. `firebase_core` + `firebase_messaging`; request permission.
2. Send the FCM token to `POST /notifications/devices` after login, on token refresh; call `DELETE /notifications/devices` on logout.
3. Notification channels: `prayer_before`, `prayer_adhan`, `adhkar_reminder`, `general`.
4. Foreground handler → `flutter_local_notifications` with the right channel/sound.
5. Background/terminated handler.
6. As a reliability backup, schedule **local notifications** for the next 7 days of prayer times (Android battery optimisation and iOS throttling can delay server pushes). Reschedule on app open, timezone change, and settings change.

### Sound requirements (the owner will supply an MP3 voice clip)

The 30-minute reminder should play a **voice recording**, not a chime.

- The audio file **must be bundled inside the app**. A notification cannot download and play a remote mp3.
- **Android:** mp3 in `android/app/src/main/res/raw/…`, referenced by the notification channel. Changing a channel's sound requires a new channel ID.
- **iOS:** notification sounds must be in the app bundle, in **CAF/AIFF/WAV**, and **≤ 30 seconds**. MP3 is not supported for iOS notification sounds. Convert and trim the clip.
- **Full adhan / long audio:** notification sounds cannot play a multi-minute adhan. The app must play the full audio itself (foreground, or a platform-specific alarm flow). The push can carry only a short sound.
- **Silent mode:** on iOS, playing sound while the phone is on silent requires Apple's **Critical Alerts** entitlement (request from Apple) or in-app playback. Android uses the channel importance and Do Not Disturb rules.
- Suggested assets: `salah_before.mp3` (Android, <30 s), `salah_before.caf` (iOS, <30 s), full adhan file for in-app playback.
- **Preview catalogue (26 Dec 2026):** `GET /prayer/adhan` now serves 15 open-licensed/public-domain MP3 recordings (Wikimedia Commons + Internet Archive) through `/prayer/adhan/:id/audio` for the foreground "Time to pray" screen, with attribution, license links, `review_status: "pending_ustaz_review"` and `alert_eligible: false`. These are preview recordings, not approved mosque/Ustaz recordings, and they do not replace bundled notification sounds.
- **TODO:** the owner still supplies the approved reminder MP3, the final adhan audio for alerts/playback if different from the preview catalogue, and the desired wording.

### Testing
Real devices are required (simulators do not receive push). Test Android 10/13/15 and iOS 16/18, in foreground, background and terminated states, with silent mode and battery saver on/off.

---

## 10. Content sources and attribution rules

These are contractual/legal requirements, not suggestions.

**QuranEnc.com**
- Show text **verbatim and in full**; never shorten or AI-rewrite.
- Show `Source: QuranEnc.com — <publication>, version <v>`.
- Al-Mukhtasar: credit **Tafsir Center for Quranic Studies** (not QuranEnc).
- At-Tafsir Al-Muyassar: credit **King Fahd Complex**.
- Keep version metadata; check the latest version before each release.
- Report errors to the publisher by email.

**HadeethEnc.com**
- Show the hadith, explanation and hints in full, with `Source: HadeethEnc.com` and the per-hadith link `https://hadeethenc.com/<lang>/browse/hadith/<id>`.
- Keep `ar_version` metadata.

**Sunnah.com**
- Do not proxy the API in production and never ship the API key to clients.
- Content is cached in D1 and refreshed at least monthly with the offline importer.

**Quran Foundation**
- The app must call Ilm Nafi, never Quran Foundation directly.
- Keep provider identifiers/provenance fields in displayed content where relevant.

**Languages:** English, Arabic, French, Yoruba, Hausa. Content availability differs by source; the app should hide languages that return `404 LANGUAGE_NOT_AVAILABLE`.

**AI rule:** the AI may quote published text verbatim with a source, but must not translate, summarise, explain or rephrase it. Generated text must be labelled as Ilm Nafi's own.

---

## 11. Explicit-content moderation

Implemented in `worker/src/lib/moderation.ts`, exposed at `POST /moderation/check`.

**Layers**
1. Deterministic local rules: known adult domains/brands, adult TLDs (`.xxx`, `.porn`, `.sex`, `.adult`), obfuscation (`pornhub[.]com`, `dot`, `hxxp`, invisible characters), and clear explicit-solicitation phrases ("send me nudes", "recommend a porn site", "write a porn story", sexting). Leetspeak is normalised. Lookalike domains (`notpornhub.com`) are not blocked.
2. Cloudflare Workers AI **Llama Guard 3** (`@cf/meta/llama-guard-3-8b`) for context-aware classification, chunked for long text, 15 s timeout.

**Policy**
- Child sexual exploitation (`S4`): always blocked, even with the filter off.
- Sexual content (`S12`) and sex-related crimes (`S3`): blocked for AI output and user-generated text when `explicit_content_filter` is on.
- AI **input** may contain educational/religious questions ("Is watching porn haram?"); explicit requests and adult links are still blocked locally. The assistant's **answer must be checked as `ai_output`** before display.
- Unparseable/unsafe-with-no-category output fails closed. If the model is unavailable the API returns `503 MODERATION_UNAVAILABLE` rather than returning unchecked content.
- Non-sexual categories (hate, violence, etc.) are not blocked by this filter.

**Privacy:** `moderation_events` stores only a SHA-256 hash, length, categories, provider and source. Raw text is never stored or logged.

**Frontend responsibilities:** read the setting from `/user/settings`, provide the toggle, preflight text with `/moderation/check` where useful (backend remains authoritative), show the returned message, never cache/re-display blocked content, and add a report flow (**TODO**, no backend report endpoint yet). Do not stream unmoderated AI tokens to the UI: moderation must happen before display.

---

## 12. AI companion

The `ai/` folder contains the training and serving scaffold, **not a live backend route**. A separate private prototype for Qur'an recitation review exists at `POST /murajaah/check` (section 6.15); it uses Workers AI Whisper + alignment and waits for Ustaz Abdurahman's review before any training or Flutter UI.

- Base model: Qwen2.5-7B-Instruct; QLoRA fine-tuning with Unsloth on Modal; adapter pushed to Hugging Face; served with vLLM (OpenAI-compatible).
- Dataset schema and validator; only `approved` examples are trained on; `--allow-draft` only for dry runs.
- Teaching standard: never fabricate a verse/hadith/isnad/scholar quote; refuse rather than invent; defer when scholars differ; never issue a fatwa; escalate distress.
- Reviewer workflow: calibration dialogues, HTML review sheets, eval harness with red-team questions.
- Content is CC-BY-4.0.
- **Status: paused pending scholar review.** No AI chat endpoint exists in the Worker yet.

**Frontend work (after the backend route exists):** chat UI with streaming, clear "Ilm Nafi AI" labelling, citations/sources per answer, a disclaimer ("not a substitute for a scholar"), blocked-content state from moderation, feedback/report buttons, conversation history, and language selection. Until then the app must not call the vLLM endpoint directly; the backend must own moderation and citations.

---

## 13. Testing and verification

Run from `worker/` (Windows PowerShell shown):

```powershell
$env:NODE_OPTIONS="--dns-result-order=ipv4first"
npm run typecheck
node scripts/check_moderation_unit.mjs   # 36 mocked moderation checks, no network
node scripts/check_push_unit.mjs         # 18 mocked FCM push checks, no network
node scripts/check_murajaah_local.mjs    # 26 mocked Ghost Muraja'ah checks, no network
node scripts/check_adhan_local.mjs       # 23 mocked adhan catalogue/stream checks, no network
node scripts/check_fixes_local.mjs       # 30 local integration checks (Node 22.5+; email links, devices, adhkar timezone)
node scripts/check_content.mjs           # 71 live content checks against the API
node scripts/check_hadith_api.mjs        # hadith integrity checks
node scripts/check_prayer.mjs            # 144 prayer times vs Aladhan
node scripts/check_ramadan.mjs           # 19 end-to-end checks incl. khatm + auth
```

Notes:
- `check_content.mjs`, `check_hadith_api.mjs`, `check_prayer.mjs` and `check_ramadan.mjs` hit the **live production API**. Run them deliberately, not in a tight loop.
- `check_ramadan.mjs` creates and cleans up a test account.
- Last recorded results (26 Dec 2026): content 71/71, prayer 144/144, Ramadan 19/19, moderation unit 36/36, push unit 18/18, Muraja'ah local 26/26, adhan audio local 23/23, Quran audio local 30/30, library navigation 8/8, local fixes integration 30/30. Live Muraja'ah smoke on Al-Fatihah returned 200 in ~5 s; correct recitation produced two ASR candidate word differences (نستعين heard as نستعيم; final word truncated), which are expected Whisper limitations for Ustaz to review.
- Importer/refresh scripts are in `worker/scripts/` (`import_quranenc.py`, `import_hadeethenc.py`, `import_hadith.py`, `apply_sql.mjs`, `fix_duplicate_hadith_ids.py`).

---

## 14. Deployment runbook

```powershell
cd worker
npm install
npx wrangler login
# schema changes:
npx wrangler d1 execute ilm-naafi-db --remote --file=./migrations/0009_moderation.sql
npx wrangler d1 execute ilm-naafi-db --remote --file=./migrations/0010_push_devices.sql
npx wrangler d1 execute ilm-naafi-db --remote --file=./migrations/0011_scholarships.sql
# content seeds (idempotent; duas seed must run after hisnul seed):
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/hisnul_muslim_seed.sql
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/duas_seed.sql
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/local_quran_from_quranenc.sql
npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/scholarships_seed.sql
# secrets (once):
npx wrangler secret put JWT_ACCESS_SECRET
npx wrangler secret put QURAN_FOUNDATION_CLIENT_ID
npx wrangler secret put QURAN_FOUNDATION_CLIENT_SECRET
npx wrangler secret put VAPID_PRIVATE_JWK
npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON   # native push (after Firebase project exists)
npx wrangler secret put MURAJAAH_INTERNAL_TOKEN    # optional: private Ghost Muraja'ah prototype token
npm run deploy
```

Local development: copy `.dev.vars.example` → `.dev.vars`, apply migrations with `--local`, run `npm run dev`. The `AI` binding is configured `remote = true` because Workers AI cannot run inside local `wrangler dev`.

Operational notes:
- Remote D1 bulk applies are slow (~1–2 min per file); use `scripts/apply_sql.mjs` with its resumable state for large imports.
- Do **not** commit `.content-data/` or `.hadith-data/` (gitignored downloads/SQL).
- Do not reorder route mounting in `src/index.ts`: `/quran/translations` must stay before `/quran`.
- The Worker uses the paid plan (PBKDF2 CPU, Email Workers).

---

## 15. Frontend (Flutter) work plan

The Flutter app already exists but its repository is **not** in this workspace. Obtain it from the owner before starting. The following is the integration contract and the work list.

### 15.1 Recommended stack

- Flutter (latest stable), Android + iOS.
- HTTP: `dio` or `http`; JSON models with `freezed`/`json_serializable`.
- State management: Riverpod, Bloc or Provider (pick one and be consistent).
- Navigation: `go_router`.
- Secure storage: `flutter_secure_storage` (Keychain / Keystore) for tokens.
- Local database/cache: `drift`/`sqflite` or `hive`.
- Notifications: `firebase_core`, `firebase_messaging`, `flutter_local_notifications`.
- Audio: `just_audio` / `audioplayers`.
- Localisation: `intl` + ARB files.
- Connectivity, cached images, share, url launcher.

### 15.2 API client requirements

1. Configurable base URL per flavour (`dev` / `prod`), HTTPS only. Production: `https://api.ilm-naafi.com`.
2. Attach `Authorization: Bearer <access_token>` to authenticated calls.
3. On `401`: refresh once using the refresh token, then retry the original request. Concurrent requests must share a **single refresh** (single-flight); if refresh fails, clear tokens and route to login.
4. Parse the `{success, data|error}` envelope. Map error codes to localised messages.
5. Handle `429` (read `Retry-After`), `503 MODERATION_UNAVAILABLE`, and offline states gracefully.
6. Timeouts and retries: retry only idempotent GETs; never retry POST/PUT blindly.
7. Store tokens only in secure storage. Never log tokens or user content.
8. On logout/delete-account: revoke the session, clear tokens, unregister the device push token.

### 15.3 Screen inventory and acceptance criteria

**Authentication**
- Splash/bootstrap: if a stored valid session exists → home; else login.
- Register (name, email, password), login, email verification, resend verification, forgot/reset password.
- Session list and revoke; delete account with confirmation.
- Passkeys (optional; platform association required).
- Acceptance: tokens persist across restart; expired access token refreshes transparently; logout clears state.

**Home / Prayer**
- Prayer dashboard: today's times, next prayer countdown, hijri/gregorian date, location.
- "Time to pray" screen with adhan audio and a stop control. Call `GET /prayer/adhan`, pick a recording, play its `audio_url` (the Worker proxies the MP3 with Range support), and show `attribution`/`license` plus the pending-review note. These are preview recordings; do not label them mosque-approved. Do not use them as push notification sounds.
- Location permission + manual city/coordinates fallback.
- Calculation method, Asr school, high-latitude rule, imsak offset, alerts on/off and minutes-before.
- Ramadan screen: suhoor, iftar, fasting minutes.
- Acceptance: timezone sent with settings; times match the API; countdown updates; alerts survive app restart; adhan plays and stops cleanly on Android and iOS.

**Quran**
- Surah list, reader (Arabic + translation/tafsir selector), ayah audio.
- Audio: call `/quran/reciters` for the 12 ayah-by-ayah qaris, `/quran/audio/ayah/:id?reciter=` for a single ayah or `/quran/audio/surah/:id?reciter=` for the whole surah; stream the absolute `audio_url`. Full-surah qaris use `/quran/audio/chapter-reciters` (236 choices: 21 Quran Foundation + 215 MP3Quran) + `/quran/audio/chapter/:id?reciter=` (optional `segments=1` timestamps for Quran Foundation). Backend routes are live.
- Bookmarks, last-read "continue", search.
- Source picker grouped by language and kind; attribution visible with the text.
- Acceptance: long surahs render without truncation; RTL Arabic correct; attribution displayed for QuranEnc works; audio plays from the returned URLs and stops/switches qari cleanly. Show MP3Quran credit for those recitations.

**Hadith**
- Collections → topic/book → chapter topic → hadith list → detail (Arabic + English + grades + reference).
- Backend hierarchy: `/hadith/collections` → `/hadith/collections/:name/topics` → `/hadith/collections/:name/books/:book/topics` → `/hadith/collections/:name/books/:book/hadiths?chapter=`.
- Search with collection filter.
- HadeethEnc tab: language → categories → list → detail with explanation, hints and source link.

**Adhkar / Dua**
- First screen: 18 top-level groups from `/adhkar/groups` (Morning & Evening, Sleep, Prayer, Travel, Protection, etc.).
- Select group → `/adhkar/groups/:slug/adhkar` → show the source categories and their adhkar; keep the repeat counter, completion, daily progress, reminders (local time) and history.
- The older 132-category list remains available via `/adhkar/categories`.
- Dua categories/list/detail (9 categories, 67 sourced duas now live).

**Khatm**
- Create plan (target days, start date), today's portion, progress entry, percent, remaining pages, delete plan.

**Settings**
- Language, timezone, prayer settings, notification preferences, explicit-content toggle, account, passkeys, sessions, delete account, privacy/terms, about, contact.

**Notifications inbox**
- List, unread badge, mark read/all read, deep-link to the relevant screen.

**AI companion (later)**
- Do not build until the Worker exposes a moderated AI endpoint. Then: chat, citations, disclaimer, blocked state, feedback.

### 15.4 Localisation and RTL

- UI languages: English, Arabic, French, Yoruba, Hausa (at minimum English + Arabic first).
- Use ARB files and `Directionality`; Arabic UI is RTL, but Quran Arabic text is always RTL even in an English UI.
- Use a proper Arabic Quran font and test diacritics on small screens.
- Content language and UI language are independent selectors.

### 15.5 Offline and caching

- Cache Quran chapters/translations, hadith lists, adhkar, prayer times and user settings for offline reading.
- The API has no ETag support; use TTLs and a "last updated" indicator.
- Queue completion/khatm progress writes when offline and sync later (idempotent where possible).
- Never cache authentication tokens outside secure storage; never cache blocked content.

### 15.6 Push notifications (highest priority for Wave 1)

Required order of work:
1. ~~Backend FCM device registry + sender~~ **Done 24 Dec 2026** (section 9).
2. Firebase project: Android app (`google-services.json`), iOS app (`GoogleService-Info.plist`), APNs auth key uploaded to Firebase; set `FCM_SERVICE_ACCOUNT_JSON` on the Worker.
3. App permission flow (Android 13+ `POST_NOTIFICATIONS`; iOS alert/sound/badge).
4. Token registration via `POST /notifications/devices` after login/refresh, deletion on logout.
5. Channels + sounds (short voice for 30-min reminder, adhan), bundled in the app.
6. Foreground/background/terminated handlers.
7. Local notification scheduling as a backup.
8. Test on real devices and document results.

### 15.7 Accessibility and privacy

- Screen-reader labels, dynamic font scaling, contrast, and RTL correctness.
- No third-party analytics that collect religious reading behaviour without explicit consent. Prefer privacy-first analytics or none.
- Provide account deletion and data export (export endpoint is a **TODO**).
- Show source attribution for all third-party content.

### 15.8 Suggested milestones

| Milestone | Deliverable |
|---|---|
| M1 | API client, auth, secure storage, settings, navigation shell |
| M2 | Prayer times, location, Ramadan, alerts + native push |
| M3 | Quran reader/translations/bookmarks/progress |
| M4 | Hadith + HadeethEnc + adhkar + dua |
| M5 | Khatm tracker + notifications inbox |
| M6 | Explicit-content toggle/blocked UI + report flow |
| M7 | AI companion (after backend endpoint) |

### 15.9 Definition of done for the frontend

- Runs on a physical Android and a physical iPhone.
- Handles expired tokens, offline mode, and server errors without crashing.
- Prayer alerts fire with the supplied sound in foreground, background and terminated states.
- All published content shows its attribution.
- No secret keys are in the app; the app only calls the Ilm Nafi API.
- Accessibility and RTL checks pass.
- Store builds signed and documented (flavours, signing, CI).

---

## 16. Known gaps and risks

| Area | Status / risk |
|---|---|
| Native push (FCM/APNs) | **Backend implemented 24 Dec 2026** (device registry + FCM HTTP v1 sender). Remaining: Firebase project/credentials (`FCM_SERVICE_ACCOUNT_JSON`), APNs setup, Flutter integration, sound assets, real-device test. |
| Adhan playback audio | **Prototype catalogue live 26 Dec 2026:** 15 open-licensed/public-domain MP3 recordings (Wikimedia Commons + Internet Archive) streamed via `/prayer/adhan/:id/audio` with attribution and Range support. Status is `pending_ustaz_review` / `alert_eligible: false`; previews are not approved for prayer alerts. Only three name the reciter in the source; most identify the recordist/uploader or place. Owner/Ustaz-approved adhan audio and bundled notification sounds remain needed. Flutter player UI is not in this repo. |
| Flutter repository | Not in this workspace; needed for the frontend work. |
| AI chat endpoint | Does not exist. The `ai/` pipeline is a scaffold; training is paused. |
| AI moderation integration | The filter is ready; it must be called on input/output once the AI route exists. |
| Quran Foundation search | Pending approval of the `search` scope. |
| Dua content | **Fixed 24 Dec 2026:** 67 sourced duas across 9 categories live. |
| Scholarship directory | 50 curated funding opportunities live from official provider pages. Deadlines and links must be re-verified at least monthly; records with annual/variable windows intentionally have no invented `deadline_date`. |
| Local Quran/audio tables | `quran_surahs` (114) and `quran_ayahs` (6,236) **seeded 24 Dec 2026** from QuranEnc Hafs. `quran_reciters`/`quran_audio` remain 0 locally; `/quran` audio routes proxy Quran Foundation, and `quran_mp3quran_reciters` caches 215 complete MP3Quran recitations. **236 full-surah choices** total. Flutter still needs its audio player UI tested against these endpoints. |
| Adhkar completion date | **Fixed 24 Dec 2026:** completion/today/history use user timezone from settings, matching reminders. |
| Email links | **Fixed 24 Dec 2026:** GET `/auth/verify-email` and GET `/auth/reset-password` now serve browser pages; reset form posts to the API. JSON POST endpoints unchanged for the app. |
| Passkeys on mobile | Current origin is the web origin; native passkeys need platform association and origin review. |
| Report/appeal flow | No backend endpoint or admin tool yet. |
| Image/audio moderation | Text only. Needed if uploads are added. |
| Rate limits | 10/min per IP on limited routes; likely too low for AI chat. |
| Web Push `sw.js` | Service worker for the PWA is not in this repo and end-to-end push is untested there. |
| Sunnah cache freshness | Monthly refresh required per publisher guidance. |
| QuranEnc/HadeethEnc versions | Re-check before each release; keep attribution/version metadata. |
| Content data | `.content-data/` / `.hadith-data/` are gitignored; a new environment needs re-imports. |
| Production data | 3 existing users. Do not run destructive migrations or seed scripts against production. |
| Email deliverability | Depends on Cloudflare Email Service / MailChannels DNS (SPF/DKIM). |

---

## 17. Handoff checklist

**From the owner**
- [ ] Flutter repository access
- [ ] Cloudflare account access (Worker, D1, KV, secrets)
- [ ] GitHub repository access
- [ ] Firebase project (create if absent)
- [ ] Apple Developer + Google Play accounts
- [ ] Domain/DNS access (`ilm-naafi.com`, `api.ilm-naafi.com`)
- [ ] The 30-minute reminder MP3 voice clip
- [ ] Adhan audio file(s) and desired wording per prayer
- [ ] App icon, splash, brand assets, store listing text
- [ ] Privacy policy, terms, support email
- [ ] Content publisher agreements / attribution requirements

**From the developer before coding**
- [ ] Confirm target platforms (Android, iOS, web?)
- [ ] Confirm whether the 30-min voice is per-prayer or one generic clip
- [ ] Confirm whether full adhan playback is required, or short sound only
- [ ] Review this document and the backend README
- [ ] Run `npm run typecheck` and the moderation unit checks
- [ ] Agree on the push payload contract before implementing

**Acceptance for Wave 1**
- [ ] Prayer times correct for the user's location and timezone
- [ ] 30-minute and adhan alerts arrive on real Android and iPhone devices with the supplied sound
- [ ] "Time to pray" screen and adhan playback work
- [ ] Ramadan suhoor/iftar times correct
- [ ] Khatm plan creates, updates and displays progress
- [ ] Quran reader shows Arabic + translation with attribution
- [ ] Explicit-content filter default on, toggle works, blocked message shown
- [ ] Account register/login/refresh/logout/delete works
- [ ] All content shown verbatim with source credit
