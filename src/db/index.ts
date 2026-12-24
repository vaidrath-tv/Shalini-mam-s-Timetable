import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import * as schema from './schema.ts';

import { assertProductionDatabaseConfig } from './config.ts';

declare global {
  var _postgresPool: Pool | undefined;
  var _pgliteClient: PGlite | undefined;
  var _pgliteSchemaReady: Promise<void> | undefined;
}

const dbConfig = assertProductionDatabaseConfig(process.env, (socketPath) => fs.existsSync(socketPath));
const useCloudSql = dbConfig.mode === 'postgres';

export const createPool = () => {
  if (!global._postgresPool) {
    const databaseUrl = process.env.DATABASE_URL?.trim();
    global._postgresPool = databaseUrl
      ? new Pool({
          connectionString: databaseUrl,
          max: 10,
          connectionTimeoutMillis: 15000,
        })
      : new Pool({
          host: process.env.SQL_HOST,
          user: process.env.SQL_USER,
          password: process.env.SQL_PASSWORD,
          database: process.env.SQL_DB_NAME,
          max: 10,
          connectionTimeoutMillis: 15000,
        });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

function getPgliteClient(): PGlite {
  if (!global._pgliteClient) {
    const dataDir = path.resolve(process.cwd(), '.vvce-pgdata');
    fs.mkdirSync(dataDir, { recursive: true });
    const pidFile = path.join(dataDir, 'postmaster.pid');
    if (fs.existsSync(pidFile)) {
      try {
        fs.unlinkSync(pidFile);
      } catch {
        // ignore
      }
    }
    global._pgliteClient = new PGlite(dataDir);
  }
  return global._pgliteClient;
}

const EXTENDED_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS "room_bookings" (
  "id" serial PRIMARY KEY NOT NULL,
  "room_id" integer NOT NULL REFERENCES "rooms"("id") ON DELETE cascade,
  "requester_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "requester_role" text NOT NULL,
  "purpose" text DEFAULT 'GROUP_STUDY' NOT NULL,
  "title" text NOT NULL,
  "booking_date" text NOT NULL,
  "start_time" text NOT NULL,
  "end_time" text NOT NULL,
  "attendee_count" integer DEFAULT 4 NOT NULL,
  "notes" text,
  "status" text DEFAULT 'PENDING' NOT NULL,
  "reviewed_by" integer REFERENCES "users"("id") ON DELETE set null,
  "review_notes" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "personal_calendar_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "title" text NOT NULL,
  "description" text DEFAULT '',
  "event_date" text NOT NULL,
  "start_time" text NOT NULL,
  "end_time" text NOT NULL,
  "category" text DEFAULT 'STUDY_SESSION' NOT NULL,
  "color" text DEFAULT '#0F294A' NOT NULL,
  "reminder_minutes" integer DEFAULT 15,
  "recurrence" text DEFAULT 'NONE' NOT NULL,
  "notes" text DEFAULT '',
  "source_type" text DEFAULT 'PERSONAL' NOT NULL,
  "source_id" integer,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "event_participation_claims" (
  "id" serial PRIMARY KEY NOT NULL,
  "student_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "section_id" integer REFERENCES "sections"("id") ON DELETE set null,
  "event_name" text NOT NULL,
  "organizer" text NOT NULL,
  "event_category" text DEFAULT 'HACKATHON' NOT NULL,
  "event_date" text NOT NULL,
  "start_time" text NOT NULL,
  "end_time" text NOT NULL,
  "venue" text NOT NULL,
  "participation_type" text DEFAULT 'PARTICIPANT' NOT NULL,
  "team_name" text,
  "faculty_coordinator_id" integer REFERENCES "users"("id") ON DELETE set null,
  "faculty_coordinator_name" text,
  "description" text NOT NULL,
  "assigned_reviewer_id" integer REFERENCES "users"("id") ON DELETE set null,
  "status" text DEFAULT 'PENDING_VERIFICATION' NOT NULL,
  "reviewer_remarks" text,
  "documents" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "history" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "notification_acknowledgments" (
  "id" serial PRIMARY KEY NOT NULL,
  "notification_id" integer NOT NULL REFERENCES "notifications"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "acknowledged_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "academic_calendar_blocks" (
  "id" serial PRIMARY KEY NOT NULL,
  "academic_year" text DEFAULT '2026-27' NOT NULL,
  "title" text NOT NULL,
  "block_type" text DEFAULT 'HOLIDAY' NOT NULL,
  "start_date" text NOT NULL,
  "end_date" text NOT NULL,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "affects_all" boolean DEFAULT true NOT NULL,
  "description" text DEFAULT '',
  "created_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "faculty_leave_requests" (
  "id" serial PRIMARY KEY NOT NULL,
  "faculty_id" integer NOT NULL REFERENCES "faculty_profiles"("id") ON DELETE cascade,
  "user_id" integer REFERENCES "users"("id") ON DELETE set null,
  "start_date" text NOT NULL,
  "end_date" text NOT NULL,
  "leave_type" text DEFAULT 'CASUAL' NOT NULL,
  "reason" text NOT NULL,
  "status" text DEFAULT 'PENDING' NOT NULL,
  "substitute_assignments" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reviewed_by" integer REFERENCES "users"("id") ON DELETE set null,
  "review_notes" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "subject_modules" (
  "id" serial PRIMARY KEY NOT NULL,
  "subject_id" integer NOT NULL REFERENCES "subjects"("id") ON DELETE cascade,
  "module_no" integer NOT NULL,
  "title" text NOT NULL,
  "hours_allotted" integer DEFAULT 8 NOT NULL,
  "hours_completed" integer DEFAULT 0 NOT NULL,
  "class_type" text DEFAULT 'LECTURE' NOT NULL,
  "faculty_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null,
  "completed_by" integer REFERENCES "users"("id") ON DELETE set null,
  "completed_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "subject_allotments" (
  "id" serial PRIMARY KEY NOT NULL,
  "subject_id" integer NOT NULL REFERENCES "subjects"("id") ON DELETE cascade,
  "department_id" integer NOT NULL REFERENCES "departments"("id") ON DELETE cascade,
  "semester" integer NOT NULL,
  "academic_year" text DEFAULT '2026-27' NOT NULL,
  "faculty_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null,
  "total_hours" integer DEFAULT 40 NOT NULL,
  "weekly_hours" integer DEFAULT 4 NOT NULL,
  "weekly_lecture_hours" integer DEFAULT 3 NOT NULL,
  "weekly_lab_hours" integer DEFAULT 0 NOT NULL,
  "weekly_tutorial_hours" integer DEFAULT 0 NOT NULL,
  "sections_list" jsonb DEFAULT '["A"]'::jsonb NOT NULL,
  "lab_batches" jsonb DEFAULT '["B1","B2"]'::jsonb NOT NULL,
  "exam_windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "exam_schedules" (
  "id" serial PRIMARY KEY NOT NULL,
  "exam_type" text DEFAULT 'CIE' NOT NULL,
  "test_label" text NOT NULL,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "semester" integer,
  "section_id" integer REFERENCES "sections"("id") ON DELETE set null,
  "subject_id" integer REFERENCES "subjects"("id") ON DELETE set null,
  "title" text NOT NULL,
  "exam_date" text NOT NULL,
  "session" text DEFAULT 'MORNING' NOT NULL,
  "start_time" text NOT NULL,
  "end_time" text NOT NULL,
  "room_id" integer REFERENCES "rooms"("id") ON DELETE set null,
  "invigilator_faculty_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null,
  "seat_allocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "notes" text DEFAULT '',
  "status" text DEFAULT 'PUBLISHED' NOT NULL,
  "created_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "employee_id" text UNIQUE;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "dob" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "father_name" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "account_status" text DEFAULT 'ACTIVE' NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabled_reason" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabled_effective_date" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "token_version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "failed_login_attempts" integer DEFAULT 0 NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "locked_until" timestamp;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_login_at" timestamp;

CREATE TABLE IF NOT EXISTS "ai_timetable_sessions" (
  "id" serial PRIMARY KEY NOT NULL,
  "admin_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "semester" integer,
  "status" text DEFAULT 'EXTRACTING' NOT NULL,
  "extracted_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "generated_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "seed" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "how_to_apply" text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "cancel_reason" text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamp;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "cancelled_by" integer REFERENCES "users"("id") ON DELETE set null;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "completed_at" timestamp;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "archived_at" timestamp;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "deadline_reminder_sent_at" timestamp;

CREATE TABLE IF NOT EXISTS "event_attachments" (
  "id" serial PRIMARY KEY NOT NULL,
  "event_id" integer NOT NULL REFERENCES "events"("id") ON DELETE cascade,
  "attachment_uid" text NOT NULL UNIQUE,
  "kind" text DEFAULT 'BROCHURE' NOT NULL,
  "file_name" text NOT NULL,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "storage_name" text NOT NULL,
  "uploaded_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "promotion_runs" (
  "id" serial PRIMARY KEY NOT NULL,
  "department_id" integer NOT NULL REFERENCES "departments"("id") ON DELETE cascade,
  "from_semester" integer NOT NULL,
  "to_semester" integer NOT NULL,
  "academic_year" text NOT NULL,
  "next_academic_year" text NOT NULL,
  "rules_snapshot" jsonb NOT NULL,
  "summary" jsonb NOT NULL,
  "student_snapshots" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text DEFAULT 'APPLIED' NOT NULL,
  "executed_by" integer REFERENCES "users"("id") ON DELETE set null,
  "executed_at" timestamp DEFAULT now() NOT NULL,
  "undone_by" integer REFERENCES "users"("id") ON DELETE set null,
  "undone_at" timestamp
);

CREATE TABLE IF NOT EXISTS "student_academic_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "student_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "academic_year" text DEFAULT '2026-27' NOT NULL,
  "semester" integer NOT NULL,
  "section_id" integer REFERENCES "sections"("id") ON DELETE set null,
  "section_name" text DEFAULT '',
  "internal_marks_avg" double precision DEFAULT 70 NOT NULL,
  "subject_marks" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "backlog_subjects" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "outcome" text DEFAULT 'IN_PROGRESS' NOT NULL,
  "override_outcome" text,
  "override_reason" text,
  "promotion_run_id" integer REFERENCES "promotion_runs"("id") ON DELETE set null,
  "recorded_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "instructions" text DEFAULT '';
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "block_priority" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "room_seat_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "avoid_same_subject_adjacent" boolean DEFAULT false NOT NULL;
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "block_summary" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "reminder_1d_sent_at" timestamp;
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "reminder_morning_sent_at" timestamp;

CREATE TABLE IF NOT EXISTS "exam_seat_assignments" (
  "id" serial PRIMARY KEY NOT NULL,
  "exam_schedule_id" integer NOT NULL REFERENCES "exam_schedules"("id") ON DELETE cascade,
  "student_user_id" integer REFERENCES "users"("id") ON DELETE set null,
  "student_name" text NOT NULL,
  "prn" text NOT NULL,
  "section_id" integer REFERENCES "sections"("id") ON DELETE set null,
  "section_name" text DEFAULT '',
  "subject_code" text DEFAULT '',
  "subject_name" text DEFAULT '',
  "building" text DEFAULT '' NOT NULL,
  "room_id" integer REFERENCES "rooms"("id") ON DELETE set null,
  "room_number" text NOT NULL,
  "seat_number" text NOT NULL,
  "seat_index" integer DEFAULT 1 NOT NULL,
  "invigilator_faculty_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null,
  "invigilator_name" text DEFAULT '',
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "exam_notification_deliveries" (
  "id" serial PRIMARY KEY NOT NULL,
  "exam_schedule_id" integer REFERENCES "exam_schedules"("id") ON DELETE set null,
  "event_kind" text DEFAULT 'PUBLISHED' NOT NULL,
  "recipient_user_id" integer REFERENCES "users"("id") ON DELETE set null,
  "recipient_name" text NOT NULL,
  "recipient_role" text DEFAULT 'STUDENT' NOT NULL,
  "recipient_prn" text,
  "recipient_email" text,
  "channel" text DEFAULT 'IN_APP' NOT NULL,
  "status" text DEFAULT 'SENT' NOT NULL,
  "reason" text,
  "subject_line" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "faculty_assignments" ADD COLUMN IF NOT EXISTS "is_override" boolean DEFAULT false NOT NULL;
ALTER TABLE "faculty_assignments" ADD COLUMN IF NOT EXISTS "override_reason" text;

CREATE TABLE IF NOT EXISTS "faculty_rooms" (
  "id" serial PRIMARY KEY NOT NULL,
  "room_number" text NOT NULL UNIQUE,
  "building" text DEFAULT 'Block A' NOT NULL,
  "floor" text DEFAULT '1st Floor' NOT NULL,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "room_type" text DEFAULT 'FACULTY_CABIN' NOT NULL,
  "capacity" integer DEFAULT 1 NOT NULL,
  "facilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text DEFAULT 'AVAILABLE' NOT NULL,
  "notes" text DEFAULT '',
  "is_demo" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "faculty_room_allocations" (
  "id" serial PRIMARY KEY NOT NULL,
  "faculty_id" integer NOT NULL REFERENCES "faculty_profiles"("id") ON DELETE cascade,
  "room_id" integer NOT NULL REFERENCES "faculty_rooms"("id") ON DELETE cascade,
  "allocation_type" text DEFAULT 'AUTOMATIC' NOT NULL,
  "allocation_date" text NOT NULL,
  "allocated_by" integer REFERENCES "users"("id") ON DELETE set null,
  "status" text DEFAULT 'ACTIVE' NOT NULL,
  "reason" text DEFAULT '',
  "released_at" timestamp,
  "released_by" integer REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_faculty_room_allocations_active_faculty"
  ON "faculty_room_allocations" ("faculty_id") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "uq_faculty_room_allocations_active_room"
  ON "faculty_room_allocations" ("room_id") WHERE "status" = 'ACTIVE';

ALTER TABLE "departments" ADD COLUMN IF NOT EXISTS "office_room" text DEFAULT '';
ALTER TABLE "departments" ADD COLUMN IF NOT EXISTS "contact_email" text DEFAULT '';
ALTER TABLE "departments" ADD COLUMN IF NOT EXISTS "contact_phone" text DEFAULT '';
ALTER TABLE "departments" ADD COLUMN IF NOT EXISTS "description" text DEFAULT '';
ALTER TABLE "departments" ADD COLUMN IF NOT EXISTS "logo_icon" text DEFAULT 'Building2';
ALTER TABLE "departments" ADD COLUMN IF NOT EXISTS "is_block_verified" boolean DEFAULT false NOT NULL;

ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "photo_url" text;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "date_of_joining" text;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "experience_years" double precision;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "specialization" text;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "consultation_hours" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "personal_availability_note" text;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "availability_status" text DEFAULT 'BY_APPOINTMENT' NOT NULL;
ALTER TABLE "faculty_profiles" ADD COLUMN IF NOT EXISTS "show_email_public" boolean DEFAULT true NOT NULL;

ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "venue_block" text DEFAULT '';
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "venue_room_number" text DEFAULT '';
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "section_id" integer REFERENCES "sections"("id") ON DELETE set null;

CREATE TABLE IF NOT EXISTS "student_doubt_requests" (
  "id" serial PRIMARY KEY NOT NULL,
  "student_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "faculty_id" integer NOT NULL REFERENCES "faculty_profiles"("id") ON DELETE cascade,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "semester" integer,
  "section_id" integer REFERENCES "sections"("id") ON DELETE set null,
  "subject_id" integer REFERENCES "subjects"("id") ON DELETE set null,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "consultation_method" text DEFAULT 'FACE_TO_FACE' NOT NULL,
  "preferred_date" text,
  "preferred_time" text,
  "suggested_date" text,
  "suggested_time" text,
  "status" text DEFAULT 'SUBMITTED' NOT NULL,
  "rejection_reason" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "doubt_responses" (
  "id" serial PRIMARY KEY NOT NULL,
  "doubt_id" integer NOT NULL REFERENCES "student_doubt_requests"("id") ON DELETE cascade,
  "sender_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "sender_role" text NOT NULL,
  "message" text NOT NULL,
  "response_type" text DEFAULT 'ANSWER' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "faculty_meeting_requests" (
  "id" serial PRIMARY KEY NOT NULL,
  "organizer_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "organizer_faculty_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null,
  "department_id" integer REFERENCES "departments"("id") ON DELETE set null,
  "title" text NOT NULL,
  "description" text DEFAULT '',
  "meeting_type" text DEFAULT 'DEPARTMENT' NOT NULL,
  "meeting_date" text NOT NULL,
  "start_time" text NOT NULL,
  "end_time" text NOT NULL,
  "preferred_location" text DEFAULT '',
  "status" text DEFAULT 'PENDING' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "faculty_meeting_participants" (
  "id" serial PRIMARY KEY NOT NULL,
  "meeting_id" integer NOT NULL REFERENCES "faculty_meeting_requests"("id") ON DELETE cascade,
  "faculty_id" integer NOT NULL REFERENCES "faculty_profiles"("id") ON DELETE cascade,
  "user_id" integer REFERENCES "users"("id") ON DELETE set null,
  "response_status" text DEFAULT 'PENDING' NOT NULL,
  "suggested_date" text,
  "suggested_start_time" text,
  "suggested_end_time" text,
  "response_note" text,
  "responded_at" timestamp
);

CREATE TABLE IF NOT EXISTS "security_rate_limits" (
  "key" text PRIMARY KEY NOT NULL,
  "count" integer DEFAULT 1 NOT NULL,
  "reset_at" timestamp NOT NULL
);

-- Migration 001: Remove Class Attendance tables & attendance-only columns
DROP TABLE IF EXISTS "attendance_appeals" CASCADE;
DROP TABLE IF EXISTS "attendance_records" CASCADE;
DROP TABLE IF EXISTS "attendance_sessions" CASCADE;
DROP TABLE IF EXISTS "attendance_policies" CASCADE;
ALTER TABLE IF EXISTS "event_participation_claims" DROP COLUMN IF EXISTS "attendance_faculty_id";
ALTER TABLE IF EXISTS "event_participation_claims" DROP COLUMN IF EXISTS "attendance_correction_status";
ALTER TABLE IF EXISTS "student_academic_records" DROP COLUMN IF EXISTS "attendance_pct";

-- Migration 001: New columns & tables for VVCE Blocks, Mentoring, Issues, Exam Room Plans, Home Rooms
ALTER TABLE IF EXISTS "departments" ADD COLUMN IF NOT EXISTS "intake" integer;
ALTER TABLE IF EXISTS "departments" ADD COLUMN IF NOT EXISTS "established_year" integer;
ALTER TABLE IF EXISTS "sections" ADD COLUMN IF NOT EXISTS "class_teacher_id" integer REFERENCES "faculty_profiles"("id") ON DELETE set null;
ALTER TABLE IF EXISTS "sections" ADD COLUMN IF NOT EXISTS "home_room_id" integer REFERENCES "rooms"("id") ON DELETE set null;
ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "guardian_name" text;
ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "guardian_phone" text;
ALTER TABLE IF EXISTS "faculty_profiles" ADD COLUMN IF NOT EXISTS "show_phone_to_students" boolean DEFAULT false NOT NULL;
ALTER TABLE IF EXISTS "exam_seat_assignments" ADD COLUMN IF NOT EXISTS "floor" text DEFAULT '';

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

CREATE TABLE IF NOT EXISTS "calendar_day_overrides" (
  "id" serial PRIMARY KEY NOT NULL,
  "academic_year" text DEFAULT '2026-27' NOT NULL,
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

ALTER TABLE "timing_configs"
  ALTER COLUMN "working_days" SET DEFAULT '["MON","TUE","WED","THU","FRI"]'::jsonb;

ALTER TABLE "timing_configs"
  ALTER COLUMN "saturday_enabled" SET DEFAULT false;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "temp_password_expires_at" timestamp;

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

CREATE INDEX IF NOT EXISTS "idx_timetable_entries_section_day"
  ON "timetable_entries" ("section_id", "day_of_week");
CREATE INDEX IF NOT EXISTS "idx_timetable_entries_faculty_day"
  ON "timetable_entries" ("faculty_id", "day_of_week");
CREATE INDEX IF NOT EXISTS "idx_timetable_entries_room_day"
  ON "timetable_entries" ("room_id", "day_of_week");
CREATE INDEX IF NOT EXISTS "idx_timetable_entries_dept_sem"
  ON "timetable_entries" ("department_id", "semester");
CREATE INDEX IF NOT EXISTS "idx_timetable_entries_version_id"
  ON "timetable_entries" ("version_id");

CREATE INDEX IF NOT EXISTS "idx_faculty_assignments_section_id"
  ON "faculty_assignments" ("section_id");
CREATE INDEX IF NOT EXISTS "idx_faculty_assignments_faculty_id"
  ON "faculty_assignments" ("faculty_id");

CREATE INDEX IF NOT EXISTS "idx_users_department_section"
  ON "users" ("department_id", "section_id");
CREATE INDEX IF NOT EXISTS "idx_users_role_active"
  ON "users" ("role", "active");

CREATE INDEX IF NOT EXISTS "idx_faculty_profiles_department_id"
  ON "faculty_profiles" ("department_id");
CREATE INDEX IF NOT EXISTS "idx_faculty_profiles_user_id"
  ON "faculty_profiles" ("user_id");

CREATE INDEX IF NOT EXISTS "idx_notifications_user_id"
  ON "notifications" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_notifications_target_section"
  ON "notifications" ("target_section_id");

CREATE INDEX IF NOT EXISTS "idx_change_requests_requester_status"
  ON "change_requests" ("requester_id", "status");
CREATE INDEX IF NOT EXISTS "idx_change_requests_dept_status"
  ON "change_requests" ("department_id", "status");

CREATE INDEX IF NOT EXISTS "idx_event_registrations_user_event"
  ON "event_registrations" ("user_id", "event_id");

CREATE INDEX IF NOT EXISTS "idx_audit_logs_created_at"
  ON "audit_logs" ("created_at" DESC);

-- Migration 005: Principal personal/professional profile fields and private photo storage (PostgreSQL-persisted)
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
`;

export async function ensureLocalSchemaReady(): Promise<void> {
  if (!global._pgliteSchemaReady) {
    global._pgliteSchemaReady = (async () => {
      if (useCloudSql) {
        const pool = createPool();
        const check = await pool.query<{ exists: boolean }>(
          `SELECT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'departments'
          ) AS exists`
        );
        if (!check.rows[0]?.exists) {
          const __dirname = path.dirname(fileURLToPath(import.meta.url));
          const schemaSql = fs.readFileSync(path.join(__dirname, 'local-schema.sql'), 'utf8');
          await pool.query(schemaSql);
        }
        await pool.query(EXTENDED_TABLES_SQL);
        await ensureSafeIdentifierUniqueIndexes((sqlText) => pool.query(sqlText));
        return;
      }
      const client = getPgliteClient();
      await client.waitReady;
      const check = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'departments'
        ) AS exists`
      );
      if (!check.rows[0]?.exists) {
        const __dirname = path.dirname(fileURLToPath(import.meta.url));
        const schemaSql = fs.readFileSync(path.join(__dirname, 'local-schema.sql'), 'utf8');
        await client.exec(schemaSql);
      }
      await client.exec(EXTENDED_TABLES_SQL);
      await ensureSafeIdentifierUniqueIndexes(async (sqlText) => {
        const res = await client.query<Record<string, unknown>>(sqlText);
        return { rows: res.rows || [] };
      });
    })().catch((err) => {
      global._pgliteSchemaReady = undefined;
      throw err;
    });
  }
  await global._pgliteSchemaReady;
}

async function ensureSafeIdentifierUniqueIndexes(
  runQuery: (sqlText: string) => Promise<{ rows: Array<Record<string, unknown>> }>
): Promise<void> {
  const checks = [
    {
      name: 'email (case-insensitive)',
      dupSql: `SELECT LOWER(TRIM("email")) AS dup_key, COUNT(*)::int AS cnt FROM "users" GROUP BY 1 HAVING COUNT(*) > 1`,
      indexSql: `CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_email_lower" ON "users" (LOWER(TRIM("email")))`,
    },
    {
      name: 'PRN (normalized)',
      dupSql: `SELECT UPPER(REPLACE("prn", ' ', '')) AS dup_key, COUNT(*)::int AS cnt FROM "users" WHERE "prn" IS NOT NULL AND TRIM("prn") <> '' GROUP BY 1 HAVING COUNT(*) > 1`,
      indexSql: `CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_prn_norm" ON "users" (UPPER(REPLACE("prn", ' ', ''))) WHERE "prn" IS NOT NULL AND TRIM("prn") <> ''`,
    },
    {
      name: 'Employee ID (normalized)',
      dupSql: `SELECT UPPER(REPLACE("employee_id", ' ', '')) AS dup_key, COUNT(*)::int AS cnt FROM "users" WHERE "employee_id" IS NOT NULL AND TRIM("employee_id") <> '' GROUP BY 1 HAVING COUNT(*) > 1`,
      indexSql: `CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_employee_id_norm" ON "users" (UPPER(REPLACE("employee_id", ' ', ''))) WHERE "employee_id" IS NOT NULL AND TRIM("employee_id") <> ''`,
    },
  ];

  for (const check of checks) {
    try {
      const dupRes = await runQuery(check.dupSql);
      if (dupRes.rows && dupRes.rows.length > 0) {
        console.warn(
          `[db] Duplicate ${check.name} values detected (${dupRes.rows.length} group(s)). Skipping unique index creation; no records were merged or deleted. Review via Admin > Users > Duplicate Report.`
        );
        continue;
      }
      await runQuery(check.indexSql);
    } catch (err) {
      console.warn(`[db] Could not verify/create unique index for ${check.name}:`, err instanceof Error ? err.message : err);
    }
  }
}

export const db: NodePgDatabase<typeof schema> = useCloudSql
  ? drizzle(createPool(), { schema })
  : (drizzlePglite(getPgliteClient(), { schema }) as unknown as NodePgDatabase<typeof schema>);

