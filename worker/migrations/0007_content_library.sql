-- Content from the IslamHouse.com family (QuranEnc.com, HadeethEnc.com),
-- cached locally under their terms of use:
--   * text shown verbatim and in full, never edited;
--   * source + publication name + version shown with the content;
--   * version metadata retained per row; latest version checked before release;
--   * free to users; errors reported back to the publisher.
--
-- Each row of these tables is published content. The API returns the
-- attribution stored in content_sources alongside the text.

CREATE TABLE IF NOT EXISTS content_sources (
  source_key      TEXT PRIMARY KEY,   -- e.g. 'quranenc:english_saheeh', 'hadeethenc:en'
  provider        TEXT NOT NULL,      -- 'QuranEnc.com' | 'HadeethEnc.com'
  kind            TEXT NOT NULL,      -- 'translation' | 'tafsir' | 'hadith_explanation'
  language_code   TEXT NOT NULL,
  title           TEXT NOT NULL,
  version         TEXT,
  attribution     TEXT NOT NULL,      -- exact line to show wherever the text appears
  source_url      TEXT NOT NULL,
  license_note    TEXT,
  item_count      INTEGER,
  last_checked_at TEXT NOT NULL,
  imported_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quran_ayah_translations (
  translation_key TEXT NOT NULL,      -- QuranEnc key, e.g. 'english_saheeh', 'arabic_yaseer'
  surah           INTEGER NOT NULL,
  ayah            INTEGER NOT NULL,
  text            TEXT NOT NULL,
  footnotes       TEXT,
  source_version  TEXT NOT NULL,
  imported_at     TEXT NOT NULL,
  PRIMARY KEY (translation_key, surah, ayah)
);

CREATE INDEX IF NOT EXISTS idx_quran_ayah_translations_surah
  ON quran_ayah_translations (surah, ayah);

-- HadeethEnc.com: simplified explanations and translations of authentic hadiths.
CREATE TABLE IF NOT EXISTS hadeethenc_categories (
  language    TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  title       TEXT NOT NULL,
  num         INTEGER NOT NULL DEFAULT 0,
  parent_id   INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL,
  PRIMARY KEY (language, category_id)
);

CREATE TABLE IF NOT EXISTS hadeethenc_hadeeths (
  language       TEXT NOT NULL,
  id             INTEGER NOT NULL,
  title          TEXT,
  hadeeth        TEXT NOT NULL,
  explanation    TEXT,
  hints          TEXT,                -- as published (JSON array string)
  hadeeth_ar     TEXT,                -- Arabic original, when provided
  grade          TEXT,
  attribution    TEXT,
  tarteeb        INTEGER,
  reference      TEXT,
  words_meanings TEXT,
  ar_version     INTEGER,
  imported_at    TEXT NOT NULL,
  PRIMARY KEY (language, id)
);

CREATE TABLE IF NOT EXISTS hadeethenc_category_hadeeth (
  language    TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  hadeeth_id  INTEGER NOT NULL,
  PRIMARY KEY (language, category_id, hadeeth_id)
);

CREATE INDEX IF NOT EXISTS idx_hadeethenc_cat_hadeeth_hadeeth
  ON hadeethenc_category_hadeeth (language, hadeeth_id);
