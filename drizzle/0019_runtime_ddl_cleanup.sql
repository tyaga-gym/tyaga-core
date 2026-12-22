-- Move runtime DDL tables from request handlers into official migrations.
CREATE TABLE IF NOT EXISTS shared_programs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_program_members (
  program_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL,
  adopted_at TEXT,
  PRIMARY KEY (program_id, account_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_program_member
  ON shared_program_members(account_id, program_id);

CREATE TABLE IF NOT EXISTS exercise_hitl_votes (
  user_id TEXT NOT NULL,
  canonical_slug TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, canonical_slug)
);
