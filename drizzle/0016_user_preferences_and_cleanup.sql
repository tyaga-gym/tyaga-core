-- Migration: 0016_user_preferences_and_cleanup.sql
-- Drops unused bodyweight_logs (superseded by bodyweight_documents) and adds
-- account-scoped user_preferences for gym inventory, exercise notes, supplements, and DOTS targets.

DROP TABLE IF EXISTS bodyweight_logs;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id    TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
