-- Migration 003: Random 72-hour one-time passwords & Principal hardening
-- Safe and idempotent to run multiple times.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "temp_password_expires_at" timestamp;

-- Invalidate legacy first-time passwords (accounts still on their initial/reset password
-- that were NOT issued with a tracked 72-hour expiry).
-- Excludes demo accounts and the Principal account (managed via PRINCIPAL_INITIAL_PASSWORD).
UPDATE "users"
SET
  "password_hash" = NULL,
  "temp_password_expires_at" = NULL,
  "token_version" = COALESCE("token_version", 1) + 1
WHERE
  "must_reset_password" = true
  AND "is_demo" = false
  AND LOWER("email") <> 'principal@vvce.ac.in'
  AND "temp_password_expires_at" IS NULL
  AND "password_hash" IS NOT NULL;
