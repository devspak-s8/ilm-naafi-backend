-- Top-level browsing groups for Hisnul Muslim adhkar.
--
-- The 132 source categories remain unchanged (morning/evening, travel, prayer,
-- etc. are separate rows). These tables add one optional navigation layer so
-- the app can show ~18 topics and then the relevant source categories/adhkar
-- inside each topic instead of one long flat list.

CREATE TABLE IF NOT EXISTS adhkar_groups (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  arabic_name TEXT,
  description TEXT,
  icon        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS adhkar_group_categories (
  group_id    INTEGER NOT NULL REFERENCES adhkar_groups(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES dhikr_categories(id) ON DELETE CASCADE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_adhkar_group_categories_group
  ON adhkar_group_categories (group_id, sort_order);
