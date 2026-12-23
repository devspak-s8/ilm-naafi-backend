-- Prayer alerts and Quran khatm plans (Ramadan wave 1).

-- One row per fired alert, so a second cron run in the same minute cannot
-- duplicate a notification. alert_key = "<local date>:<prayer>:<before|adhan>".
CREATE TABLE IF NOT EXISTS prayer_alert_log (
  user_id    TEXT NOT NULL,
  alert_key  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, alert_key)
);

CREATE INDEX IF NOT EXISTS idx_prayer_alert_log_created
  ON prayer_alert_log (created_at);

-- Quran completion plan. Pages (1..604, Madani mushaf) rather than juz, because
-- "read 20 pages today" is actionable and juz boundaries fall mid-page.
CREATE TABLE IF NOT EXISTS quran_khatm_plans (
  user_id         TEXT PRIMARY KEY,
  target_days     INTEGER NOT NULL,
  start_date      TEXT NOT NULL,             -- YYYY-MM-DD in the user's timezone
  completed_pages INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
