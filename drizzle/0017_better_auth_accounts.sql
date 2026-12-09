CREATE TABLE "app_auth"."accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider_id" text NOT NULL,
	"account_id" text NOT NULL,
	"password" text,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_provider_id_account_id_unique" UNIQUE("provider_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "app_auth"."login_exchange_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_exchange_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "app_auth"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "app_auth"."verifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_auth"."players" ADD COLUMN "email_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TEMP TABLE "user_id_map" AS SELECT u."id" AS "old_id", COALESCE(p."id", u."id") AS "new_id" FROM "admin"."users" u LEFT JOIN "app_auth"."players" p ON p."email" = u."email";--> statement-breakpoint
INSERT INTO "app_auth"."players" ("id", "google_sub", "email", "name", "email_verified", "avatar_url", "created_at", "updated_at") SELECT u."id", u."google_sub", u."email", u."name", false, u."avatar_url", u."created_at", u."updated_at" FROM "admin"."users" u JOIN "user_id_map" m ON m."old_id" = u."id" WHERE m."new_id" = u."id" AND NOT EXISTS (SELECT 1 FROM "app_auth"."players" p WHERE p."id" = u."id");--> statement-breakpoint
INSERT INTO "app_auth"."accounts" ("id", "user_id", "provider_id", "account_id", "created_at", "updated_at") SELECT gen_random_uuid(), p."id", 'google', p."google_sub", p."created_at", p."updated_at" FROM "app_auth"."players" p WHERE p."google_sub" NOT LIKE 'house-player-%';--> statement-breakpoint
INSERT INTO "app_auth"."accounts" ("id", "user_id", "provider_id", "account_id", "created_at", "updated_at") SELECT gen_random_uuid(), m."new_id", 'google', u."google_sub", u."created_at", u."updated_at" FROM "admin"."users" u JOIN "user_id_map" m ON m."old_id" = u."id" WHERE u."google_sub" NOT LIKE 'house-player-%' ON CONFLICT ("provider_id", "account_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "app_auth"."accounts" ("id", "user_id", "provider_id", "account_id", "password", "created_at", "updated_at") SELECT gen_random_uuid(), p."id", 'credential', p."id"::text, p."password_hash", p."created_at", p."updated_at" FROM "app_auth"."players" p WHERE p."password_hash" IS NOT NULL;--> statement-breakpoint
INSERT INTO "app_auth"."accounts" ("id", "user_id", "provider_id", "account_id", "password", "created_at", "updated_at") SELECT gen_random_uuid(), m."new_id", 'credential', m."new_id"::text, u."password_hash", u."created_at", u."updated_at" FROM "admin"."users" u JOIN "user_id_map" m ON m."old_id" = u."id" WHERE u."password_hash" IS NOT NULL ON CONFLICT ("provider_id", "account_id") DO NOTHING;--> statement-breakpoint
DROP TABLE "admin"."login_exchange_codes" CASCADE;--> statement-breakpoint
DROP TABLE "admin"."refresh_tokens" CASCADE;--> statement-breakpoint
DROP TABLE "app_auth"."refresh_tokens" CASCADE;--> statement-breakpoint
ALTER TABLE "admin"."users" DROP CONSTRAINT "users_approved_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "admin"."invite_whitelist" DROP CONSTRAINT "invite_whitelist_created_by_users_id_fk";--> statement-breakpoint
UPDATE "admin"."invite_whitelist" w SET "created_by" = m."new_id" FROM "user_id_map" m WHERE m."old_id" = w."created_by";--> statement-breakpoint
UPDATE "admin"."users" u SET "approved_by" = m."new_id" FROM "user_id_map" m WHERE m."old_id" = u."approved_by";--> statement-breakpoint
UPDATE "admin"."users" u SET "id" = m."new_id" FROM "user_id_map" m WHERE m."old_id" = u."id";--> statement-breakpoint
DROP TABLE "user_id_map";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP CONSTRAINT "users_google_sub_unique";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP CONSTRAINT "users_email_unique";--> statement-breakpoint
ALTER TABLE "app_auth"."players" DROP CONSTRAINT "players_google_sub_unique";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP COLUMN "google_sub";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP COLUMN "email";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP COLUMN "name";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP COLUMN "avatar_url";--> statement-breakpoint
ALTER TABLE "admin"."users" DROP COLUMN "password_hash";--> statement-breakpoint
ALTER TABLE "app_auth"."players" DROP COLUMN "google_sub";--> statement-breakpoint
ALTER TABLE "app_auth"."players" DROP COLUMN "password_hash";--> statement-breakpoint
ALTER TABLE "app_auth"."accounts" ADD CONSTRAINT "accounts_user_id_players_id_fk" FOREIGN KEY ("user_id") REFERENCES "app_auth"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_auth"."login_exchange_codes" ADD CONSTRAINT "login_exchange_codes_user_id_players_id_fk" FOREIGN KEY ("user_id") REFERENCES "app_auth"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_auth"."sessions" ADD CONSTRAINT "sessions_user_id_players_id_fk" FOREIGN KEY ("user_id") REFERENCES "app_auth"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin"."users" ADD CONSTRAINT "users_id_players_id_fk" FOREIGN KEY ("id") REFERENCES "app_auth"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin"."users" ADD CONSTRAINT "users_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "admin"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin"."invite_whitelist" ADD CONSTRAINT "invite_whitelist_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "admin"."users"("id") ON DELETE no action ON UPDATE no action;
