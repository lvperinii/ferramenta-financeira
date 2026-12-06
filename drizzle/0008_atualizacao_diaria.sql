ALTER TABLE "connections" ADD COLUMN "next_auto_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "webhook_registered" boolean;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_update_request_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_update_request_error" text;