ALTER TABLE "circles" ADD COLUMN "agent_last_offer_seq" bigint;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "nudged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "announced_at" timestamp with time zone;