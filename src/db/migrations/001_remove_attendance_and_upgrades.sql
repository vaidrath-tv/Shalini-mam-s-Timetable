-- Migration 001: Remove Class Attendance & Add VVCE Blocks, Mentoring, Issues, Exam Room Plans, Home Rooms
-- Safe & idempotent on existing databases.

-- 1. Drop class attendance tables
DROP TABLE IF EXISTS "attendance_appeals" CASCADE;
DROP TABLE IF EXISTS "attendance_records" CASCADE;
DROP TABLE IF EXISTS "attendance_sessions" CASCADE;
DROP TABLE IF EXISTS "attendance_policies" CASCADE;

-- 2. Drop attendance-only columns from retained tables
ALTER TABLE IF EXISTS "event_participation_claims" DROP COLUMN IF EXISTS "attendance_faculty_id";
ALTER TABLE IF EXISTS "event_participation_claims" DROP COLUMN IF EXISTS "attendance_correction_status";
ALTER TABLE IF EXISTS "student_academic_records" DROP COLUMN IF EXISTS "attendance_pct";

-- 3. Departments informational metadata (intake & established year)
ALTER TABLE IF EXISTS "departments" ADD COLUMN IF NOT EXISTS "intake" integer;
ALTER TABLE IF EXISTS "departments" ADD COLUMN IF NOT EXISTS "established_year" integer;

-- 4. Sections: class teacher & home classroom
ALTER TABLE IF EXISTS "sections" ADD COLUMN IF NOT EXISTS "class_teacher_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null;
ALTER TABLE IF EXISTS "sections" ADD COLUMN IF NOT EXISTS "home_room_id" integer REFERENCES "rooms"("id") ON DELETE set null;

-- 5. Users: optional guardian contact fields
ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "guardian_name" text;
ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "guardian_phone" text;

-- 6. Faculty Profiles: opt-in student phone visibility
ALTER TABLE IF EXISTS "faculty_profiles" ADD COLUMN IF NOT EXISTS "show_phone_to_students" boolean DEFAULT false NOT NULL;

-- 7. Exam Seat Assignments: floor detail
ALTER TABLE IF EXISTS "exam_seat_assignments" ADD COLUMN IF NOT EXISTS "floor" text DEFAULT '';

-- 8. Buildings & Department Building Access
CREATE TABLE IF NOT EXISTS "buildings" (
  "id" serial PRIMARY KEY NOT NULL,
  "code" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "description" text DEFAULT '',
  "floors" integer DEFAULT 4 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "department_building_access" (
  "id" serial PRIMARY KEY NOT NULL,
  "department_id" integer NOT NULL REFERENCES "departments"("id") ON DELETE cascade,
  "building_id" integer NOT NULL REFERENCES "buildings"("id") ON DELETE cascade,
  "access_type" text DEFAULT 'HOME' NOT NULL,
  "priority" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

-- 9. Mentor Assignments
CREATE TABLE IF NOT EXISTS "mentor_assignments" (
  "id" serial PRIMARY KEY NOT NULL,
  "academic_year" text DEFAULT '2026-27' NOT NULL,
  "department_id" integer REFERENCES "departments"("id") ON DELETE cascade,
  "mentor_faculty_id" integer NOT NULL REFERENCES "faculty_profiles"("id") ON DELETE cascade,
  "student_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "assigned_by" integer REFERENCES "users"("id") ON DELETE set null,
  "mode" text DEFAULT 'AUTO' NOT NULL,
  "override_reason" text,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

-- 10. Private Student Issues & Timeline Updates
CREATE TABLE IF NOT EXISTS "student_issues" (
  "id" serial PRIMARY KEY NOT NULL,
  "student_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "raised_by_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "raised_by_role" text NOT NULL,
  "category" text DEFAULT 'ACADEMIC' NOT NULL,
  "title" text NOT NULL,
  "details" text NOT NULL,
  "status" text DEFAULT 'OPEN' NOT NULL,
  "visibility" text DEFAULT 'PRIVATE_MENTOR_CHAIN' NOT NULL,
  "escalated_to_role" text,
  "resolution_note" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "resolved_at" timestamp
);

CREATE TABLE IF NOT EXISTS "student_issue_updates" (
  "id" serial PRIMARY KEY NOT NULL,
  "issue_id" integer NOT NULL REFERENCES "student_issues"("id") ON DELETE cascade,
  "actor_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "actor_role" text NOT NULL,
  "actor_name" text NOT NULL,
  "action" text DEFAULT 'NOTE' NOT NULL,
  "note" text NOT NULL,
  "status_from" text,
  "status_to" text,
  "escalated_to_role" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);

-- 11. Mentor Meetings
CREATE TABLE IF NOT EXISTS "mentor_meetings" (
  "id" serial PRIMARY KEY NOT NULL,
  "mentor_faculty_id" integer NOT NULL REFERENCES "faculty_profiles"("id") ON DELETE cascade,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "academic_year" text DEFAULT '2026-27' NOT NULL,
  "meeting_date" text NOT NULL,
  "mode" text DEFAULT 'IN_PERSON' NOT NULL,
  "topics" text NOT NULL,
  "action_items" text DEFAULT '',
  "mentee_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "notes" text DEFAULT '',
  "created_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

-- 12. Exam Room Plans (per block / floor / room range)
CREATE TABLE IF NOT EXISTS "exam_room_plans" (
  "id" serial PRIMARY KEY NOT NULL,
  "department_id" integer NOT NULL REFERENCES "departments"("id") ON DELETE cascade,
  "year_or_semester" text DEFAULT 'ALL' NOT NULL,
  "exam_type" text DEFAULT 'ALL' NOT NULL,
  "building_id" integer REFERENCES "buildings"("id") ON DELETE set null,
  "building_name" text NOT NULL,
  "floor" text DEFAULT '',
  "room_from" integer,
  "room_to" integer,
  "explicit_room_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "priority" integer DEFAULT 1 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
