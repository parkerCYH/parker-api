ALTER TABLE "admin"."users" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "app_auth"."players" ADD COLUMN "password_hash" text;