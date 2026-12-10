CREATE SCHEMA "weather";
--> statement-breakpoint
CREATE TABLE "weather"."places" (
	"id" text PRIMARY KEY NOT NULL,
	"osm_type" text,
	"osm_id" text,
	"name" text NOT NULL,
	"class" text,
	"type" text,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
