CREATE INDEX "bloodwork_records_cat_id_recorded_at_idx" ON "cat_care"."bloodwork_records" USING btree ("cat_id","recorded_at");--> statement-breakpoint
CREATE INDEX "bowel_movements_cat_id_recorded_at_idx" ON "cat_care"."bowel_movements" USING btree ("cat_id","recorded_at");--> statement-breakpoint
CREATE INDEX "fluid_injections_cat_id_injected_at_idx" ON "cat_care"."fluid_injections" USING btree ("cat_id","injected_at");--> statement-breakpoint
CREATE INDEX "vomit_records_cat_id_recorded_at_idx" ON "cat_care"."vomit_records" USING btree ("cat_id","recorded_at");--> statement-breakpoint
CREATE INDEX "weight_records_cat_id_measured_at_idx" ON "cat_care"."weight_records" USING btree ("cat_id","measured_at");