-- Additional full-surah reciters from MP3Quran.net.
--
-- Quran Foundation exposes a small chapter-reciter catalogue; MP3Quran.net
-- publishes a much larger free catalogue with direct CDN audio. These rows are
-- cached metadata only (no audio bytes). Local IDs are assigned above 100000
-- so they can share the existing integer `reciter` API parameter without
-- colliding with Quran Foundation chapter-reciter IDs.
--
-- Source: https://mp3quran.net/eng/ (API v3, no key required)
-- Refresh with: node scripts/build_mp3quran_seed.mjs
--               npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/mp3quran_reciters_seed.sql

CREATE TABLE IF NOT EXISTS quran_mp3quran_reciters (
  id                INTEGER PRIMARY KEY,
  source_reciter_id INTEGER NOT NULL,
  source_moshaf_id  INTEGER NOT NULL,
  name              TEXT NOT NULL,
  arabic_name       TEXT,
  style             TEXT,
  qirat             TEXT,
  audio_base_url    TEXT NOT NULL,
  surah_total       INTEGER NOT NULL,
  surah_list        TEXT NOT NULL,
  source_url        TEXT NOT NULL,
  is_active         INTEGER NOT NULL DEFAULT 1,
  verified_at       TEXT NOT NULL,
  UNIQUE (source_reciter_id, source_moshaf_id)
);

CREATE INDEX IF NOT EXISTS idx_quran_mp3quran_active
  ON quran_mp3quran_reciters (is_active, name);
