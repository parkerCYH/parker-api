CREATE TABLE "weather"."favorites" (
	"player_id" uuid NOT NULL,
	"place_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_player_id_place_id_pk" PRIMARY KEY("player_id","place_id")
);
--> statement-breakpoint
ALTER TABLE "weather"."favorites" ADD CONSTRAINT "favorites_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "weather"."places"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "weather"."favorites" ADD CONSTRAINT "favorites_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "app_auth"."players"("id") ON DELETE cascade ON UPDATE no action;
