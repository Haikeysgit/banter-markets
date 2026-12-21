CREATE TABLE "withdrawals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"to_address" text NOT NULL,
	"amount" bigint NOT NULL,
	"invocation_hash" text NOT NULL,
	"auth_key" text,
	"status" "submission_status" DEFAULT 'prepared' NOT NULL,
	"tx_hash" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "withdrawals_auth_key_unique" UNIQUE("auth_key")
);
--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;