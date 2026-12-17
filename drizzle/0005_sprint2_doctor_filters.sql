CREATE TYPE "public"."doctor_title" AS ENUM('professor', 'consultant', 'specialist');--> statement-breakpoint
CREATE TYPE "public"."place_type" AS ENUM('clinic', 'center', 'hospital');--> statement-breakpoint
CREATE TABLE "cities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"governorate_id" uuid NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "cities_name_per_governorate" UNIQUE("governorate_id","name")
);
--> statement-breakpoint
CREATE TABLE "governorates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "governorates_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doctor_id" uuid NOT NULL,
	"clinic_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	CONSTRAINT "slots_one_per_time" UNIQUE("doctor_id","clinic_id","starts_at"),
	CONSTRAINT "slots_end_after_start" CHECK ("slots"."ends_at" > "slots"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "clinics" ADD COLUMN "place_type" "place_type";--> statement-breakpoint
ALTER TABLE "clinics" ADD COLUMN "city_id" uuid;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "gender" "gender";--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "title" "doctor_title";--> statement-breakpoint
ALTER TABLE "cities" ADD CONSTRAINT "cities_governorate_id_governorates_id_fk" FOREIGN KEY ("governorate_id") REFERENCES "public"."governorates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slots" ADD CONSTRAINT "slots_doctor_clinic_fk" FOREIGN KEY ("doctor_id","clinic_id") REFERENCES "public"."doctor_clinics"("doctor_id","clinic_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_doctor_time" ON "appointments" USING btree ("doctor_id","starts_at");