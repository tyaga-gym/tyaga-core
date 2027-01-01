-- Migration: 0023_nutrition_bulk_goal.sql
-- Non-destructive extension of nutrition goal modes to support:
--   bulk (Набор массы) and mild_cut (Лёгкая сушка) alongside existing modes.
-- Uses additive nullable column goal_mode_v2 so existing D1 foreign keys
-- referencing nutrition_profiles(user_id) are never rebuilt or cascaded.

ALTER TABLE nutrition_profiles
  ADD COLUMN goal_mode_v2 TEXT
  CHECK (goal_mode_v2 IS NULL OR goal_mode_v2 IN ('bulk', 'lean_bulk', 'recomp', 'maintenance', 'mild_cut', 'mini_cut', 'cut'));

--> statement-breakpoint

ALTER TABLE nutrition_checkins
  ADD COLUMN goal_mode_v2 TEXT
  CHECK (goal_mode_v2 IS NULL OR goal_mode_v2 IN ('bulk', 'lean_bulk', 'recomp', 'maintenance', 'mild_cut', 'mini_cut', 'cut'));
