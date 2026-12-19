CREATE TABLE "doctor_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doctor_id" uuid NOT NULL,
	"rating" integer NOT NULL,
	"comment" text NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "doctor_reviews_rating_range" CHECK ("doctor_reviews"."rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "slot_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slot_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"fee_piastres" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"extended_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	CONSTRAINT "slot_holds_nonnegative_fee" CHECK ("slot_holds"."fee_piastres" >= 0),
	CONSTRAINT "slot_holds_valid_expiry" CHECK ("slot_holds"."expires_at" > "slot_holds"."created_at"),
	CONSTRAINT "slot_holds_valid_close" CHECK (("slot_holds"."closed_at" is null and "slot_holds"."close_reason" is null) or
    ("slot_holds"."closed_at" is not null and coalesce("slot_holds"."close_reason" in ('expired', 'released', 'consumed'), false)))
);
--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT "doctors_nonnegative_counts";--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "university" text;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "patients_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "years_of_experience" integer;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "about" text;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "professional_experience" text;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "subspecialties" text[] DEFAULT ARRAY[]::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "questions_and_answers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "doctor_reviews" ADD CONSTRAINT "doctor_reviews_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slot_holds" ADD CONSTRAINT "slot_holds_slot_id_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."slots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slot_holds" ADD CONSTRAINT "slot_holds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doctor_reviews_public" ON "doctor_reviews" USING btree ("doctor_id","published_at","id") WHERE "doctor_reviews"."published_at" is not null;--> statement-breakpoint
CREATE INDEX "slot_holds_by_slot" ON "slot_holds" USING btree ("slot_id","expires_at") WHERE "slot_holds"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "slot_holds_due" ON "slot_holds" USING btree ("expires_at") WHERE "slot_holds"."closed_at" is null;--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_nonnegative_counts" CHECK ("doctors"."rating_count" >= 0 and "doctors"."completed_visit_count" >= 0 and "doctors"."patients_count" >= 0 and "doctors"."years_of_experience" >= 0);