CREATE TYPE "public"."submission_status" AS ENUM('prepared', 'submitting', 'done');--> statement-breakpoint
CREATE TABLE "bet_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"side" "bet_side" NOT NULL,
	"amount" bigint NOT NULL,
	"quoted_shares" bigint NOT NULL,
	"invocation_hash" text NOT NULL,
	"auth_key" text,
	"status" "submission_status" DEFAULT 'prepared' NOT NULL,
	"tx_hash" text,
	"shares" bigint,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bet_submissions_auth_key_unique" UNIQUE("auth_key")
);
--> statement-breakpoint
ALTER TABLE "bet_submissions" ADD CONSTRAINT "bet_submissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_submissions" ADD CONSTRAINT "bet_submissions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;