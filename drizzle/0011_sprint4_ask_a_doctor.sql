CREATE TYPE "public"."question_status" AS ENUM('pending', 'answered', 'emergency');--> statement-breakpoint
CREATE TABLE "doctor_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"specialty_id" uuid NOT NULL,
	"status" "question_status" DEFAULT 'pending' NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"overdue_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_questions_answered" CHECK (("doctor_questions"."status" = 'answered') = ("doctor_questions"."answer" IS NOT NULL AND "doctor_questions"."answered_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "question_id" uuid;--> statement-breakpoint
ALTER TABLE "doctor_questions" ADD CONSTRAINT "doctor_questions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doctor_questions" ADD CONSTRAINT "doctor_questions_specialty_id_specialties_id_fk" FOREIGN KEY ("specialty_id") REFERENCES "public"."specialties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doctor_questions_by_user" ON "doctor_questions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "doctor_questions_by_status" ON "doctor_questions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "doctor_questions_by_time" ON "doctor_questions" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_question_id_doctor_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."doctor_questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_by_question" ON "notifications" USING btree ("question_id");