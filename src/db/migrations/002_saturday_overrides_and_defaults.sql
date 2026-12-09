-- ============================================================================
-- Migration 002: Calendar Day Overrides (Saturday Rules) & MON-FRI Defaults
-- Safe & idempotent on existing databases. Never deletes existing SAT entries.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "calendar_day_overrides" (
  "id" serial PRIMARY KEY NOT NULL,
  "academic_year" text NOT NULL,
  "date" text NOT NULL,
  "kind" text NOT NULL,
  "follows_day" text,
  "scope" text DEFAULT 'COLLEGE' NOT NULL,
  "semester" integer,
  "department_id" integer REFERENCES "departments"("id") ON DELETE cascade,
  "reason" text,
  "created_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "calendar_day_overrides_unique_scope_idx"
  ON "calendar_day_overrides" ("date", "scope", COALESCE("semester", 0), COALESCE("department_id", 0));

CREATE INDEX IF NOT EXISTS "calendar_day_overrides_year_date_idx"
  ON "calendar_day_overrides" ("academic_year", "date");

-- Update defaults on timing_configs so new rows default to MON-FRI with regular Saturday disabled.
ALTER TABLE "timing_configs"
  ALTER COLUMN "working_days" SET DEFAULT '["MON","TUE","WED","THU","FRI"]'::jsonb;

ALTER TABLE "timing_configs"
  ALTER COLUMN "saturday_enabled" SET DEFAULT false;
