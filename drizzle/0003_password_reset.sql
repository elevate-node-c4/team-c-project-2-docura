CREATE TABLE "password_reset_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_authorizations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "password_reset_authorizations_expires_after_created" CHECK ("password_reset_authorizations"."expires_at" > "password_reset_authorizations"."created_at")
);
--> statement-breakpoint
ALTER TABLE "password_reset_authorizations" ADD CONSTRAINT "password_reset_authorizations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "password_reset_authorizations_user_id_idx" ON "password_reset_authorizations" USING btree ("user_id");