-- Official migration 0022: Nutrition Flagship v2
-- Bidirectional Telegram auth/link tokens, atomic account merge audit/archive,
-- security audit log, ephemeral photo analysis sessions (zero image bytes),
-- daily training day-type overrides, account session epoch, and UI prefs.
-- Strictly additive; no FTS5 in main DB so wrangler d1 export stays supported.

ALTER TABLE accounts ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN merged_into_user_id TEXT;
--> statement-breakpoint
ALTER TABLE nutrition_profiles ADD COLUMN ui_prefs_json TEXT;
--> statement-breakpoint
ALTER TABLE nutrition_food_entries ADD COLUMN source_session_id TEXT;
--> statement-breakpoint
ALTER TABLE nutrition_food_entries ADD COLUMN source_cv_override REAL;
--> statement-breakpoint
ALTER TABLE nutrition_food_entries ADD COLUMN clarification_applied INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_nfe_photo_session
  ON nutrition_food_entries(source_session_id)
  WHERE source_session_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE nutrition_checkins ADD COLUMN trust_index_pct REAL;
--> statement-breakpoint
ALTER TABLE nutrition_checkins ADD COLUMN accurate_days_14d INTEGER;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS auth_link_tokens (
  id                    TEXT PRIMARY KEY,
  purpose               TEXT NOT NULL CHECK (purpose IN ('link_web_to_tg', 'login_tg_to_web', 'miniapp_handoff')),
  token_hash            TEXT NOT NULL UNIQUE,
  short_code_hash       TEXT,
  user_id               TEXT,
  pending_session_key   TEXT,
  confirmed_tg_user_id  INTEGER,
  confirmed_user_id     TEXT,
  device_label          TEXT,
  city_hint             TEXT,
  ip_mask               TEXT,
  attempts              INTEGER NOT NULL DEFAULT 0,
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'awaiting_confirm', 'confirmed', 'consumed', 'rejected', 'expired')),
  created_at_ms         INTEGER NOT NULL,
  expires_at_ms         INTEGER NOT NULL,
  consumed_at_ms        INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_auth_link_short_code
  ON auth_link_tokens(short_code_hash)
  WHERE short_code_hash IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_auth_link_expires ON auth_link_tokens(expires_at_ms);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_auth_link_pending_key
  ON auth_link_tokens(pending_session_key)
  WHERE pending_session_key IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS merge_audit (
  merge_id              TEXT PRIMARY KEY,
  source_user_id        TEXT NOT NULL,
  target_user_id        TEXT NOT NULL,
  snapshot_hash         TEXT NOT NULL,
  kept_goal_source      TEXT NOT NULL,
  summary_json          TEXT NOT NULL,
  created_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS merge_archive (
  id                    TEXT PRIMARY KEY,
  merge_id              TEXT NOT NULL REFERENCES merge_audit(merge_id) ON DELETE CASCADE,
  entity_type           TEXT NOT NULL,
  original_user_id      TEXT NOT NULL,
  original_id           TEXT NOT NULL,
  payload_json          TEXT NOT NULL,
  archived_at_ms        INTEGER NOT NULL,
  expires_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_merge_archive_exp ON merge_archive(expires_at_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS security_audit_log (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT,
  telegram_user_id      INTEGER,
  event_type            TEXT NOT NULL,
  meta_json             TEXT NOT NULL,
  created_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sec_audit_user_ts ON security_audit_log(user_id, created_at_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS photo_analysis_sessions (
  session_id            TEXT PRIMARY KEY,
  short_id              TEXT NOT NULL UNIQUE,
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_surface        TEXT NOT NULL,
  chat_id               INTEGER,
  chat_message_id       INTEGER,
  log_date              TEXT NOT NULL,
  meal_slot             TEXT NOT NULL DEFAULT 'other',
  draft_state_json      TEXT NOT NULL,
  questions_json        TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'awaiting_second_frame', 'committed', 'expired', 'cancelled')),
  committed_entry_id    TEXT,
  created_at_ms         INTEGER NOT NULL,
  updated_at_ms         INTEGER NOT NULL,
  expires_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_photo_sess_user_status ON photo_analysis_sessions(user_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_photo_sess_expires ON photo_analysis_sessions(expires_at_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS daily_daytype_overrides (
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  log_date              TEXT NOT NULL,
  day_type              TEXT NOT NULL,
  reason                TEXT NOT NULL,
  confirmed_at_ms       INTEGER NOT NULL,
  PRIMARY KEY (user_id, log_date)
);
