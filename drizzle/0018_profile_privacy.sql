-- A shared link exposes a display name only. Journal and presence remain friends-only.
ALTER TABLE social_profiles ADD COLUMN public_link INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN accept_requests INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN share_history INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN share_presence INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE social_profiles ADD COLUMN share_focus INTEGER NOT NULL DEFAULT 1;
