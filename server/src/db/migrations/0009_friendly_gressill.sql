ALTER TABLE "markets" ADD COLUMN "share_id" text;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_share_id_unique" UNIQUE("share_id");