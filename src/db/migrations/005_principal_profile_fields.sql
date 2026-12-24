-- Migration 005: Optional personal/professional profile fields and private photo storage
-- Safe, idempotent migration that preserves all existing rows and columns.
-- Profile photos are stored in PostgreSQL as validated JPG/PNG data URLs (max 1 MB decoded)
-- so they persist across Render free-plan redeploys and are kept separate from avatar_url
-- to prevent accidental exposure on directory endpoints.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "profile_photo_data" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "gender" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "personal_email" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "address" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "blood_group" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "emergency_contact" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "qualification" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "specialization" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "experience_years" double precision;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "joining_date" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "bio" text;
