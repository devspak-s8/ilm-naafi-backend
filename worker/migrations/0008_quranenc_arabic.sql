-- Uthmanic Hafs Quran text distributed with QuranEnc (Hafs_20.zip by the King
-- Fahd Glorious Quran Printing Complex), served beside QuranEnc translations
-- so the Arabic and the translation always line up on the same ayah.
CREATE TABLE IF NOT EXISTS quranenc_arabic_text (
  surah       INTEGER NOT NULL,
  ayah        INTEGER NOT NULL,
  text        TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  PRIMARY KEY (surah, ayah)
);
