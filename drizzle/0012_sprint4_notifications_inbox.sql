ALTER TABLE "notifications" ADD COLUMN "params" jsonb;--> statement-breakpoint
CREATE INDEX "notifications_inbox" ON "notifications" USING btree ("user_id","created_at","id");