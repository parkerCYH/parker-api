CREATE TABLE "cat_care"."bloodwork_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cat_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text NOT NULL,
	"bloodwork_record_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cat_care"."bloodwork_jobs" ADD CONSTRAINT "bloodwork_jobs_cat_id_cats_id_fk" FOREIGN KEY ("cat_id") REFERENCES "cat_care"."cats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cat_care"."bloodwork_jobs" ADD CONSTRAINT "bloodwork_jobs_bloodwork_record_id_bloodwork_records_id_fk" FOREIGN KEY ("bloodwork_record_id") REFERENCES "cat_care"."bloodwork_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bloodwork_jobs_cat_id_idx" ON "cat_care"."bloodwork_jobs" USING btree ("cat_id");--> statement-breakpoint
CREATE INDEX "bloodwork_jobs_requested_by_idx" ON "cat_care"."bloodwork_jobs" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "bloodwork_jobs_bloodwork_record_id_idx" ON "cat_care"."bloodwork_jobs" USING btree ("bloodwork_record_id");--> statement-breakpoint
ALTER TABLE "cat_care"."bloodwork_jobs" ADD CONSTRAINT "bloodwork_jobs_requested_by_players_id_fk" FOREIGN KEY ("requested_by") REFERENCES "app_auth"."players"("id") ON DELETE no action ON UPDATE no action;
