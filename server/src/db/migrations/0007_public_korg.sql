ALTER TABLE "users" ADD COLUMN "signer_public_key" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "credential_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_signer_public_key_unique" UNIQUE("signer_public_key");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_credential_id_unique" UNIQUE("credential_id");