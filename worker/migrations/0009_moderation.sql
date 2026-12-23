-- Explicit-content moderation: privacy-preserving audit log.
--
-- We never store the submitted text here. Only a SHA-256 hash, its length,
-- the safety categories and the action are kept so repeated abuse can be
-- investigated without retaining potentially illegal or explicit material.

CREATE TABLE IF NOT EXISTS moderation_events (
  id          TEXT PRIMARY KEY,
  user_id     TEXT,
  surface     TEXT NOT NULL,          -- ai_input | ai_output | profile | note | comment | link | other
  direction   TEXT NOT NULL,          -- input | output
  action      TEXT NOT NULL,          -- block
  categories  TEXT NOT NULL DEFAULT '[]',
  provider    TEXT NOT NULL,          -- local | workers-ai
  source      TEXT NOT NULL,          -- adult_domain | explicit_solicitation | llama-guard
  text_hash   TEXT,
  text_length INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_moderation_events_created
  ON moderation_events (created_at);

CREATE INDEX IF NOT EXISTS idx_moderation_events_user_created
  ON moderation_events (user_id, created_at);
