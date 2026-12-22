CREATE TABLE "cat_care"."vomit_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cat_id" uuid NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"vomit_type" text NOT NULL,
	"vomit_type_other" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cat_care"."vomit_records" ADD CONSTRAINT "vomit_records_cat_id_cats_id_fk" FOREIGN KEY ("cat_id") REFERENCES "cat_care"."cats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cat_care"."vomit_records" ADD CONSTRAINT "vomit_records_recorded_by_players_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "app_auth"."players"("id") ON DELETE no action ON UPDATE no action;
