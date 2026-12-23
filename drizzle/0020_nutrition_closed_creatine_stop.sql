ALTER TABLE nutrition_profiles ADD COLUMN creatine_stop_date TEXT;
--> statement-breakpoint
ALTER TABLE daily_nutrition_logs ADD COLUMN day_closed INTEGER NOT NULL DEFAULT 0;
