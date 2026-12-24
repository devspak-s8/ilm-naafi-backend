-- =============================================================================
-- ILM NAFI — Dua content seed
--
-- The `duas` table shares `dhikr_categories` with adhkar. This seed adds nine
-- topical dua categories (ids 1001-1009 matching `/dua/slug/:slug`) and copies
-- the relevant supplications from the already-imported Hisnul Muslim adhkar
-- (seed/hisnul_muslim_seed.sql), preserving Arabic, transliteration, English
-- translation, audio URL and the original source reference. Only adhkar that
-- have a source record are included, so every dua carries attribution.
--
-- Idempotent. Apply AFTER seed/hisnul_muslim_seed.sql:
--   npx wrangler d1 execute ilm-naafi-db --remote --file=./seed/duas_seed.sql
-- =============================================================================

PRAGMA foreign_keys = ON;

INSERT OR REPLACE INTO dhikr_categories
  (id, name, arabic_name, description, icon, sort_order, is_active, created_at, updated_at)
VALUES
  (1001, 'Protection', 'الحماية', 'Supplications for protection and refuge in Allah', 'shield', 1, 1, datetime('now'), datetime('now')),
  (1002, 'Forgiveness', 'المغفرة', 'Supplications seeking Allah''s forgiveness and repentance', 'heart', 2, 1, datetime('now'), datetime('now')),
  (1003, 'Guidance', 'الهداية', 'Supplications for guidance and sound judgement', 'compass', 3, 1, datetime('now'), datetime('now')),
  (1004, 'Family', 'الأسرة', 'Supplications for spouses, children and family', 'home', 4, 1, datetime('now'), datetime('now')),
  (1005, 'Travel', 'السفر', 'Supplications for travelling and returning', 'map', 5, 1, datetime('now'), datetime('now')),
  (1006, 'Health', 'الصحة', 'Supplications for health, illness and healing', 'health', 6, 1, datetime('now'), datetime('now')),
  (1007, 'Rizq', 'الرزق', 'Supplications for provision, work and debt', 'coins', 7, 1, datetime('now'), datetime('now')),
  (1008, 'Patience', 'الصبر', 'Supplications in times of worry, grief and hardship', 'sun', 8, 1, datetime('now'), datetime('now')),
  (1009, 'General', 'عام', 'Everyday supplications for meals, gatherings and gratitude', 'star', 9, 1, datetime('now'), datetime('now'));

DELETE FROM duas WHERE category_id IN (1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009);

INSERT INTO duas
  (category_id, title, arabic_text, transliteration, translation, source_id, audio_url, sort_order, is_active, created_at, updated_at)
SELECT
  CASE a.category_id
    WHEN 39  THEN 1001
    WHEN 45  THEN 1001
    WHEN 88  THEN 1001
    WHEN 94  THEN 1001
    WHEN 128 THEN 1001

    WHEN 129 THEN 1002
    WHEN 44  THEN 1002

    WHEN 26  THEN 1003
    WHEN 40  THEN 1003
    WHEN 43  THEN 1003

    WHEN 47  THEN 1004
    WHEN 48  THEN 1004
    WHEN 73  THEN 1004
    WHEN 79  THEN 1004
    WHEN 80  THEN 1004
    WHEN 81  THEN 1004

    WHEN 95  THEN 1005
    WHEN 96  THEN 1005
    WHEN 97  THEN 1005
    WHEN 98  THEN 1005
    WHEN 99  THEN 1005
    WHEN 100 THEN 1005
    WHEN 101 THEN 1005
    WHEN 102 THEN 1005
    WHEN 103 THEN 1005
    WHEN 104 THEN 1005
    WHEN 105 THEN 1005

    WHEN 49  THEN 1006
    WHEN 51  THEN 1006
    WHEN 124 THEN 1006
    WHEN 125 THEN 1006

    WHEN 41  THEN 1007
    WHEN 90  THEN 1007
    WHEN 91  THEN 1007

    WHEN 34  THEN 1008
    WHEN 35  THEN 1008
    WHEN 46  THEN 1008
    WHEN 53  THEN 1008
    WHEN 57  THEN 1008
    WHEN 82  THEN 1008
    WHEN 126 THEN 1008

    WHEN 68  THEN 1009
    WHEN 69  THEN 1009
    WHEN 70  THEN 1009
    WHEN 77  THEN 1009
    WHEN 85  THEN 1009
    WHEN 123 THEN 1009
  END,
  COALESCE(NULLIF(TRIM(a.title), ''), c.name),
  a.arabic_text,
  a.transliteration,
  a.translation,
  (SELECT s.id FROM adhkar_sources s WHERE s.dhikr_id = a.id ORDER BY s.id ASC LIMIT 1),
  a.audio_url,
  a.sort_order,
  1,
  datetime('now'),
  datetime('now')
FROM adhkar a
JOIN dhikr_categories c ON c.id = a.category_id
WHERE a.category_id IN (
    39, 45, 88, 94, 128,
    129, 44,
    26, 40, 43,
    47, 48, 73, 79, 80, 81,
    95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105,
    49, 51, 124, 125,
    41, 90, 91,
    34, 35, 46, 53, 57, 82, 126,
    68, 69, 70, 77, 85, 123
  )
  AND a.is_active = 1
  AND EXISTS (SELECT 1 FROM adhkar_sources s WHERE s.dhikr_id = a.id)
ORDER BY a.category_id, a.sort_order, a.id;
