-- Isolated catalog database schema (tyaga_catalog_db).
-- Kept separate from main DB for two reasons:
--   1. Cloudflare D1 does not support `wrangler d1 export` on databases with FTS5 virtual tables.
--   2. ODbL 1.0 isolation: Open Food Facts cache lives in its own table as a Collective Database (ODbL §4.5),
--      preserving MITNC-1.0 compatibility for Tyaga's own code and curated catalog.

CREATE TABLE IF NOT EXISTS catalog_foods (
  id                    TEXT PRIMARY KEY,
  canonical_name_ru     TEXT NOT NULL,
  brand                 TEXT,
  category              TEXT NOT NULL,
  barcode_ean           TEXT,
  default_state         TEXT NOT NULL DEFAULT 'as_packaged',
  yield_factor_default  REAL NOT NULL DEFAULT 1.0,
  default_package_g     REAL,
  kcal_100              REAL NOT NULL,
  protein_100           REAL NOT NULL,
  fat_100               REAL NOT NULL,
  carbs_100             REAL NOT NULL,
  fiber_100             REAL NOT NULL DEFAULT 0,
  polyols_100           REAL NOT NULL DEFAULT 0,
  origin_source         TEXT NOT NULL,
  license_code          TEXT NOT NULL DEFAULT 'CC0',
  verified_count        INTEGER NOT NULL DEFAULT 1,
  updated_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_cat_ean ON catalog_foods(barcode_ean) WHERE barcode_ean IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS catalog_aliases (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  food_id               TEXT NOT NULL REFERENCES catalog_foods(id) ON DELETE CASCADE,
  alias_normalized      TEXT NOT NULL,
  weight                REAL NOT NULL DEFAULT 1.0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_cat_alias_norm ON catalog_aliases(alias_normalized);
--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
  food_id UNINDEXED,
  search_text,
  tokenize = 'unicode61 remove_diacritics 0'
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS off_barcode_cache (
  barcode_ean           TEXT PRIMARY KEY,
  product_name_ru       TEXT NOT NULL,
  brand                 TEXT,
  package_grams         REAL,
  kcal_100              REAL NOT NULL,
  protein_100           REAL NOT NULL,
  fat_100               REAL NOT NULL,
  carbs_100             REAL NOT NULL,
  fiber_100             REAL NOT NULL DEFAULT 0,
  license_notice        TEXT NOT NULL DEFAULT 'Open Food Facts (ODbL 1.0)',
  fetched_at_ms         INTEGER NOT NULL,
  expires_at_ms         INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS product_consensus_queue (
  id                    TEXT PRIMARY KEY,
  consensus_key         TEXT NOT NULL,
  user_hash             TEXT NOT NULL,
  proposed_json         TEXT NOT NULL,
  created_at_ms         INTEGER NOT NULL,
  promoted_food_id      TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_pcq_unique_vote ON product_consensus_queue(consensus_key, user_hash);
