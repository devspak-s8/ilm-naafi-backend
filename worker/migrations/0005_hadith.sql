-- Hadith content cached locally from the Sunnah.com API.
--
-- Sunnah.com's terms ask integrators NOT to proxy their API in production and to
-- "make your own cache or database to serve your app". So the API key is used only
-- by worker/scripts/import_hadith.py (offline), and runtime reads come from here.
--
-- Refresh at least monthly: re-run the importer, then deploy.

CREATE TABLE IF NOT EXISTS hadith_collections (
  name          TEXT PRIMARY KEY,
  title_en      TEXT NOT NULL,
  title_ar      TEXT,
  intro_en      TEXT,
  total_hadith  INTEGER,
  imported_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hadith_books (
  collection    TEXT NOT NULL,
  book_number   TEXT NOT NULL,
  name_en       TEXT,
  name_ar       TEXT,
  hadith_start  INTEGER,
  hadith_end    INTEGER,
  hadith_count  INTEGER,
  imported_at   TEXT NOT NULL,
  PRIMARY KEY (collection, book_number)
);

-- id = "<collection>:<book>:<hadithNumber>" so re-runs replace cleanly and a
-- number that repeats across books (some collections restart) never collides.
CREATE TABLE IF NOT EXISTS hadiths (
  id                TEXT PRIMARY KEY,
  collection        TEXT NOT NULL,
  book_number       TEXT NOT NULL,
  hadith_number     TEXT NOT NULL,
  arabic            TEXT,
  english           TEXT,
  grades            TEXT,
  chapter_number    TEXT,
  chapter_title_en  TEXT,
  reference         TEXT NOT NULL,
  imported_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hadiths_collection_book
  ON hadiths (collection, book_number);
CREATE INDEX IF NOT EXISTS idx_hadiths_number
  ON hadiths (collection, hadith_number);
