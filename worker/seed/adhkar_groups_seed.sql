-- Idempotent navigation groups for the full Hisnul Muslim content.
-- Apply after seed/hisnul_muslim_seed.sql.
-- This only adds grouping; it never changes adhkar or their source references.

INSERT OR REPLACE INTO adhkar_groups
  (id, slug, name, arabic_name, description, icon, sort_order, is_active, created_at, updated_at)
VALUES
  (1,  'morning-evening', 'Morning & Evening',      'أذكار الصباح والمساء',       'Morning and evening remembrances.',                                         'wb_sunny',    1,  1, datetime('now'), datetime('now')),
  (2,  'sleep',           'Sleep & Waking',         'النوم والاستيقاظ',           'Waking, sleeping and nighttime remembrances.',                              'bedtime',     2,  1, datetime('now'), datetime('now')),
  (3,  'prayer',          'Prayer',                 'الصلاة',                     'Prayer, witr, tashahhud and istikharah.',                                    'mosque',      3,  1, datetime('now'), datetime('now')),
  (4,  'purification',    'Purification',           'الطهارة والخلاء',            'Wudu and entering or leaving the restroom.',                                'water_drop',  4,  1, datetime('now'), datetime('now')),
  (5,  'home',            'Home',                   'المنزل',                     'Leaving and entering the home.',                                            'home',        5,  1, datetime('now'), datetime('now')),
  (6,  'mosque-adhan',    'Mosque & Adhan',         'المسجد والأذان',             'Adhan, going to the mosque, entering and leaving it.',                       'campaign',    6,  1, datetime('now'), datetime('now')),
  (7,  'clothing',        'Clothing',               'اللباس',                     'Dressing, new clothes and undressing.',                                     'checkroom',   7,  1, datetime('now'), datetime('now')),
  (8,  'food-fasting',    'Food & Fasting',         'الطعام والشراب والصيام',     'Before and after eating, guests, fasting and sacrifice.',                   'restaurant',  8,  1, datetime('now'), datetime('now')),
  (9,  'travel',          'Travel',                 'السفر',                      'Riding, travelling, towns, markets and returning.',                          'flight',      9,  1, datetime('now'), datetime('now')),
  (10, 'protection',      'Protection & Refuge',    'الحماية والاستعاذة',         'Refuge from harm, Satan, evil eye and enemies.',                             'shield',      10, 1, datetime('now'), datetime('now')),
  (11, 'distress',        'Worry & Hardship',       'الهم والكرب',                'Worry, grief, fear, debt, anger and hardship.',                              'healing',     11, 1, datetime('now'), datetime('now')),
  (12, 'forgiveness',     'Forgiveness & Repentance', 'الاستغفار والتوبة',        'Repentance, seeking forgiveness and responding to forgiveness.',             'volunteer_activism', 12, 1, datetime('now'), datetime('now')),
  (13, 'marriage-family', 'Marriage & Family',      'الزواج والأسرة',             'Marriage, wedding night, children and new parents.',                         'family_restroom', 13, 1, datetime('now'), datetime('now')),
  (14, 'illness-funerals','Illness & Funerals',     'المرض والجنائز',             'Illness, dying, funeral prayer, burial and graves.',                         'local_hospital', 14, 1, datetime('now'), datetime('now')),
  (15, 'weather-moon',    'Weather & Moon',         'الطقس والأهلة',              'Wind, thunder, rain and the new moon.',                                     'cloud',       15, 1, datetime('now'), datetime('now')),
  (16, 'social-etiquette','Social Etiquette',       'الآداب الاجتماعية',          'Greetings, gatherings, sneezing, praise and community manners.',             'groups',      16, 1, datetime('now'), datetime('now')),
  (17, 'hajj-umrah',      'Hajj & Umrah',           'الحج والعمرة',               'Hajj, Umrah, Arafat, Muzdalifah and Mina.',                                  'kaaba',       17, 1, datetime('now'), datetime('now')),
  (18, 'remembrance',     'Remembrance & Praise',   'الذكر والثناء',              'General tasbih, tahmid, tahlil, takbir and praise of the Prophet.',           'auto_awesome', 18, 1, datetime('now'), datetime('now'));

DELETE FROM adhkar_group_categories;

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 1, id, sort_order FROM dhikr_categories WHERE id IN (27);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 2, id, sort_order FROM dhikr_categories WHERE id IN (1,28,29,30,31);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 3, id, sort_order FROM dhikr_categories WHERE id IN (16,17,18,19,20,21,22,23,24,25,26,32,33,42);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 4, id, sort_order FROM dhikr_categories WHERE id IN (6,7,8,9);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 5, id, sort_order FROM dhikr_categories WHERE id IN (10,11);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 6, id, sort_order FROM dhikr_categories WHERE id IN (12,13,14,15);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 7, id, sort_order FROM dhikr_categories WHERE id IN (2,3,4,5);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 8, id, sort_order FROM dhikr_categories WHERE id IN (68,69,70,71,72,73,74,75,76,127);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 9, id, sort_order FROM dhikr_categories WHERE id IN (95,96,97,98,99,100,101,102,103,104,105);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 10, id, sort_order FROM dhikr_categories WHERE id IN (36,37,38,39,40,45,88,92,94,110,111,128);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 11, id, sort_order FROM dhikr_categories WHERE id IN (34,35,41,43,46,53,82,83,106,122,123,124,125,126);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 12, id, sort_order FROM dhikr_categories WHERE id IN (44,86,112,129);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 13, id, sort_order FROM dhikr_categories WHERE id IN (47,48,79,80,81);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 14, id, sort_order FROM dhikr_categories WHERE id IN (49,50,51,52,54,55,56,57,58,59,60);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 15, id, sort_order FROM dhikr_categories WHERE id IN (61,62,63,64,65,66,67);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 16, id, sort_order FROM dhikr_categories WHERE id IN (77,78,84,85,87,89,90,91,93,108,109,113,114,132);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 17, id, sort_order FROM dhikr_categories WHERE id IN (115,116,117,118,119,120,121);

INSERT INTO adhkar_group_categories (group_id, category_id, sort_order)
SELECT 18, id, sort_order FROM dhikr_categories WHERE id IN (107,130,131);
