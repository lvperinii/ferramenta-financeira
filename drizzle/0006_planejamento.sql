CREATE TABLE "plan_actuals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"line_id" uuid NOT NULL,
	"month" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_amounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"line_id" uuid NOT NULL,
	"month" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"group" text NOT NULL,
	"section" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"payment" text NOT NULL,
	"category_id" uuid,
	"due_day" integer,
	"start_month" date NOT NULL,
	"end_month" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_actuals" ADD CONSTRAINT "plan_actuals_line_id_plan_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."plan_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_amounts" ADD CONSTRAINT "plan_amounts_line_id_plan_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."plan_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_lines" ADD CONSTRAINT "plan_lines_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_lines" ADD CONSTRAINT "plan_lines_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_actuals_line_month_uq" ON "plan_actuals" USING btree ("line_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_amounts_line_month_uq" ON "plan_amounts" USING btree ("line_id","month");--> statement-breakpoint
CREATE INDEX "plan_lines_user_idx" ON "plan_lines" USING btree ("user_id");