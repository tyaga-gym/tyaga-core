-- Official migration 0021: Granular nutrition diary, Telegram bot linking,
-- idempotency, anonymized AI usage telemetry, and incremental sync changelog.
-- Uses accounts(id) and extends daily_nutrition_logs (no FTS5 in main DB so
-- wrangler d1 export stays fully supported).

CREATE TABLE IF NOT EXISTS nutrition_food_entries (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  log_date              TEXT NOT NULL,
  meal_slot             TEXT NOT NULL DEFAULT 'other',
  local_time_hhmm       TEXT,
  tz_offset_min         INTEGER NOT NULL DEFAULT 180,
  food_ref_type         TEXT NOT NULL DEFAULT 'ad_hoc',
  food_ref_id           TEXT,
  display_name          TEXT NOT NULL,
  grams                 REAL NOT NULL CHECK (grams > 0),
  weight_state          TEXT NOT NULL DEFAULT 'as_packaged',
  yield_factor_applied  REAL NOT NULL DEFAULT 1.0,
  kcal                  REAL NOT NULL CHECK (kcal >= 0),
  protein_g             REAL NOT NULL CHECK (protein_g >= 0),
  fat_g                 REAL NOT NULL CHECK (fat_g >= 0),
  carbs_g               REAL NOT NULL CHECK (carbs_g >= 0),
  fiber_g               REAL NOT NULL DEFAULT 0 CHECK (fiber_g >= 0),
  polyols_g             REAL NOT NULL DEFAULT 0 CHECK (polyols_g >= 0),
  alcohol_g             REAL NOT NULL DEFAULT 0 CHECK (alcohol_g >= 0),
  source_type           TEXT NOT NULL,
  confidence            REAL NOT NULL CHECK (confidence BETWEEN 0.0 AND 1.0),
  sigma_kcal            REAL NOT NULL CHECK (sigma_kcal >= 0),
  rho_intra             REAL NOT NULL DEFAULT 0.35 CHECK (rho_intra BETWEEN 0.0 AND 1.0),
  input_channel         TEXT NOT NULL,
  entry_kind            TEXT NOT NULL DEFAULT 'item',
  telegram_chat_id      INTEGER,
  telegram_message_id   INTEGER,
  bot_card_message_id   INTEGER,
  client_mutation_id    TEXT,
  revision              INTEGER NOT NULL DEFAULT 1,
  created_at_ms         INTEGER NOT NULL,
  updated_at_ms         INTEGER NOT NULL,
  deleted_at_ms         INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_nfe_user_date ON nutrition_food_entries(user_id, log_date) WHERE deleted_at_ms IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_nfe_tg_msg ON nutrition_food_entries(telegram_chat_id, telegram_message_id) WHERE telegram_message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_nfe_bot_card ON nutrition_food_entries(telegram_chat_id, bot_card_message_id) WHERE bot_card_message_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_nfe_client_mut ON nutrition_food_entries(user_id, client_mutation_id) WHERE client_mutation_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN entry_mode TEXT NOT NULL DEFAULT 'manual_override';
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN entries_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN fiber_g REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN alcohol_g REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN var_rand_day REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN sd_corr_day REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN sigma_kcal_day REAL NOT NULL DEFAULT 210;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN weighted_confidence REAL NOT NULL DEFAULT 0.75;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN photo_kcal_share REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN weighed_kcal_share REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN day_status TEXT NOT NULL DEFAULT 'open';
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN has_merge_ambiguity INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN updated_at_ms INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN deleted_at_ms INTEGER;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS user_foods (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  normalized_name       TEXT NOT NULL,
  brand                 TEXT,
  barcode_ean           TEXT,
  default_state         TEXT NOT NULL DEFAULT 'as_packaged',
  default_package_g     REAL,
  kcal_100              REAL NOT NULL,
  protein_100           REAL NOT NULL,
  fat_100               REAL NOT NULL,
  carbs_100             REAL NOT NULL,
  fiber_100             REAL NOT NULL DEFAULT 0,
  polyols_100           REAL NOT NULL DEFAULT 0,
  source_type           TEXT NOT NULL DEFAULT 'label_ocr',
  use_count             INTEGER NOT NULL DEFAULT 1,
  last_used_at_ms       INTEGER NOT NULL,
  revision              INTEGER NOT NULL DEFAULT 1,
  updated_at_ms         INTEGER NOT NULL,
  deleted_at_ms         INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_user_foods_lookup ON user_foods(user_id, normalized_name) WHERE deleted_at_ms IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_user_foods_ean ON user_foods(user_id, barcode_ean) WHERE barcode_ean IS NOT NULL AND deleted_at_ms IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS user_recipes (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  normalized_name       TEXT NOT NULL,
  total_raw_grams       REAL NOT NULL,
  cooked_weight_grams   REAL,
  servings_count        REAL,
  kcal_total            REAL NOT NULL,
  protein_total         REAL NOT NULL,
  fat_total             REAL NOT NULL,
  carbs_total           REAL NOT NULL,
  fiber_total           REAL NOT NULL DEFAULT 0,
  ingredients_json      TEXT NOT NULL,
  revision              INTEGER NOT NULL DEFAULT 1,
  updated_at_ms         INTEGER NOT NULL,
  deleted_at_ms         INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_user_recipes_name ON user_recipes(user_id, normalized_name) WHERE deleted_at_ms IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS telegram_links (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  telegram_user_id      INTEGER NOT NULL,
  telegram_chat_id      INTEGER NOT NULL,
  telegram_username     TEXT,
  is_shadow_origin      INTEGER NOT NULL DEFAULT 0,
  notifications_opt_in  INTEGER NOT NULL DEFAULT 0,
  reminder_local_hhmm   TEXT DEFAULT '20:30',
  is_bot_blocked        INTEGER NOT NULL DEFAULT 0,
  default_grain_mode    TEXT,
  default_meat_mode     TEXT,
  linked_at_ms          INTEGER NOT NULL,
  revoked_at_ms         INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_tg_links_active_tg ON telegram_links(telegram_user_id) WHERE revoked_at_ms IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_tg_links_active_user ON telegram_links(user_id) WHERE revoked_at_ms IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS telegram_link_tokens (
  token_hash            TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at_ms         INTEGER NOT NULL,
  expires_at_ms         INTEGER NOT NULL,
  consumed_at_ms        INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_tg_tokens_exp ON telegram_link_tokens(expires_at_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS telegram_processed_updates (
  update_id             INTEGER PRIMARY KEY,
  received_at_ms        INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_tg_updates_ts ON telegram_processed_updates(received_at_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS nutrition_ai_usage_logs (
  id                    TEXT PRIMARY KEY,
  user_hash             TEXT NOT NULL,
  channel               TEXT NOT NULL,
  provider_model        TEXT NOT NULL,
  cache_tier            TEXT NOT NULL,
  input_tokens          INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens         INTEGER NOT NULL DEFAULT 0,
  audio_seconds         REAL NOT NULL DEFAULT 0,
  latency_ms            INTEGER NOT NULL,
  verifier_status       TEXT NOT NULL,
  estimated_cost_usd    REAL NOT NULL DEFAULT 0,
  created_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_logs_ts ON nutrition_ai_usage_logs(created_at_ms);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_logs_user_ts ON nutrition_ai_usage_logs(user_hash, created_at_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS nutrition_sync_changelog (
  seq                   INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id               TEXT NOT NULL,
  entity_type           TEXT NOT NULL,
  entity_id             TEXT NOT NULL,
  updated_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_nsc_user_seq ON nutrition_sync_changelog(user_id, seq);
