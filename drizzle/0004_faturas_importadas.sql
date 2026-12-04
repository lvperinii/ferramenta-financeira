CREATE TABLE "bill_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"due_date" date NOT NULL,
	"closing_date" date,
	"total_amount" numeric(14, 2),
	"file_name" text NOT NULL,
	"file_hash" text NOT NULL,
	"rows_inserted" integer NOT NULL,
	"rows_skipped" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "imported_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"purchase_date" date NOT NULL,
	"description" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"installment_number" integer,
	"total_installments" integer,
	"card_final" text,
	"bank_category" text,
	"category_id" uuid,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "reserve" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bill_imports" ADD CONSTRAINT "bill_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_imports" ADD CONSTRAINT "bill_imports_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_transactions" ADD CONSTRAINT "imported_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_transactions" ADD CONSTRAINT "imported_transactions_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_transactions" ADD CONSTRAINT "imported_transactions_import_id_bill_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."bill_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_transactions" ADD CONSTRAINT "imported_transactions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bill_imports_user_hash_uq" ON "bill_imports" USING btree ("user_id","file_hash");--> statement-breakpoint
CREATE INDEX "bill_imports_card_idx" ON "bill_imports" USING btree ("card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "imported_transactions_user_key_uq" ON "imported_transactions" USING btree ("user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "imported_transactions_card_due_idx" ON "imported_transactions" USING btree ("card_id","due_date");