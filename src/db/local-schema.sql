CREATE TABLE "academic_years" (
	"id" serial PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "academic_years_label_unique" UNIQUE("label")
);

CREATE TABLE "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"actor_id" integer,
	"actor_email" text,
	"actor_role" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"before_state" jsonb,
	"after_state" jsonb,
	"summary" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "campus_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "campus_settings_key_unique" UNIQUE("key")
);

CREATE TABLE "change_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"requester_id" integer NOT NULL,
	"requester_role" text NOT NULL,
	"request_type" text NOT NULL,
	"target_entry_id" integer,
	"department_id" integer,
	"section_id" integer,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"proposed_changes" jsonb DEFAULT '{}'::jsonb,
	"impact_summary" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"reviewed_by" integer,
	"review_notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "chat_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"title" text DEFAULT 'Campus Assistant Chat' NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "departments" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"hod_name" text DEFAULT '',
	"building" text DEFAULT 'Main Academic Block',
	"intake" integer,
	"established_year" integer,
	"active" boolean DEFAULT true NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "departments_code_unique" UNIQUE("code")
);

CREATE TABLE "event_registrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"registered" boolean DEFAULT false NOT NULL,
	"saved" boolean DEFAULT false NOT NULL,
	"reminder_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"organizer" text NOT NULL,
	"category" text NOT NULL,
	"event_date" text NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"venue" text NOT NULL,
	"registration_deadline" text,
	"registration_url" text,
	"eligibility" text DEFAULT 'All VVCE Students',
	"target_audience" text DEFAULT 'COLLEGE_WIDE',
	"department_id" integer,
	"semester" integer,
	"banner_url" text,
	"contact_info" text,
	"status" text DEFAULT 'UPCOMING' NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"show_on_timetable" boolean DEFAULT true NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "faculty_assignments" (
	"id" serial PRIMARY KEY NOT NULL,
	"faculty_id" integer NOT NULL,
	"subject_id" integer NOT NULL,
	"section_id" integer NOT NULL,
	"lab_batch" text,
	"assigned_hours" integer DEFAULT 3 NOT NULL,
	"is_locked" boolean DEFAULT false NOT NULL,
	"assigned_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "faculty_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"faculty_code" text NOT NULL,
	"full_name" text NOT NULL,
	"email" text NOT NULL,
	"department_id" integer NOT NULL,
	"designation" text DEFAULT 'Assistant Professor' NOT NULL,
	"qualification" text DEFAULT 'M.Tech',
	"eligible_subject_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lab_capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_weekly_hours" integer DEFAULT 16 NOT NULL,
	"max_daily_hours" integer DEFAULT 4 NOT NULL,
	"max_subjects" integer DEFAULT 2 NOT NULL,
	"cross_department_allowed" boolean DEFAULT false NOT NULL,
	"availability" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"show_phone_to_students" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "faculty_profiles_faculty_code_unique" UNIQUE("faculty_code"),
	CONSTRAINT "faculty_profiles_email_unique" UNIQUE("email")
);

CREATE TABLE "import_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"module_type" text NOT NULL,
	"file_name" text NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"imported_rows" integer DEFAULT 0 NOT NULL,
	"skipped_rows" integer DEFAULT 0 NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'COMPLETED' NOT NULL,
	"imported_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"target_role" text,
	"target_department_id" integer,
	"target_section_id" integer,
	"category" text DEFAULT 'OFFICIAL_NOTICE' NOT NULL,
	"priority" text DEFAULT 'NORMAL' NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"is_read" boolean DEFAULT false NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "rooms" (
	"id" serial PRIMARY KEY NOT NULL,
	"room_number" text NOT NULL,
	"building" text DEFAULT 'Academic Block A' NOT NULL,
	"floor" text DEFAULT '1st Floor' NOT NULL,
	"department_id" integer,
	"room_type" text DEFAULT 'CLASSROOM' NOT NULL,
	"capacity" integer DEFAULT 65 NOT NULL,
	"equipment" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lab_designation" text,
	"restrictions" text,
	"active" boolean DEFAULT true NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "rooms_room_number_unique" UNIQUE("room_number")
);

CREATE TABLE "sections" (
	"id" serial PRIMARY KEY NOT NULL,
	"department_id" integer NOT NULL,
	"semester" integer NOT NULL,
	"name" text NOT NULL,
	"timing_group" text DEFAULT 'B' NOT NULL,
	"student_count" integer DEFAULT 60 NOT NULL,
	"lab_batches" jsonb DEFAULT '["B1","B2"]'::jsonb NOT NULL,
	"academic_year" text DEFAULT '2026-27' NOT NULL,
	"class_teacher_id" integer,
	"home_room_id" integer,
	"active" boolean DEFAULT true NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "subjects" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"department_id" integer NOT NULL,
	"semester" integer NOT NULL,
	"credits" integer DEFAULT 3 NOT NULL,
	"weekly_theory_hours" integer DEFAULT 3 NOT NULL,
	"weekly_lab_hours" integer DEFAULT 0 NOT NULL,
	"weekly_tutorial_hours" integer DEFAULT 0 NOT NULL,
	"required_room_type" text DEFAULT 'CLASSROOM' NOT NULL,
	"consecutive_periods" integer DEFAULT 1 NOT NULL,
	"lab_batch_split" boolean DEFAULT false NOT NULL,
	"academic_year" text DEFAULT '2026-27' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "timetable_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_id" integer,
	"department_id" integer NOT NULL,
	"semester" integer NOT NULL,
	"section_id" integer NOT NULL,
	"lab_batch" text,
	"day_of_week" text NOT NULL,
	"slot_index" integer NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"duration_slots" integer DEFAULT 1 NOT NULL,
	"entry_type" text DEFAULT 'LECTURE' NOT NULL,
	"subject_id" integer,
	"faculty_id" integer,
	"room_id" integer,
	"title" text NOT NULL,
	"notes" text,
	"is_locked" boolean DEFAULT false NOT NULL,
	"is_cancelled" boolean DEFAULT false NOT NULL,
	"substitution_reason" text,
	"specific_date" text,
	"is_demo" boolean DEFAULT false NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "timetable_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_number" integer DEFAULT 1 NOT NULL,
	"label" text NOT NULL,
	"department_id" integer,
	"semester" integer,
	"section_id" integer,
	"status" text DEFAULT 'PUBLISHED' NOT NULL,
	"quality_score" integer DEFAULT 100,
	"summary" text,
	"snapshot" jsonb,
	"created_by" integer,
	"published_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "timing_configs" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_name" text NOT NULL,
	"label" text NOT NULL,
	"applicable_semesters" jsonb NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"morning_break_start" text NOT NULL,
	"morning_break_end" text NOT NULL,
	"lunch_start" text NOT NULL,
	"lunch_end" text NOT NULL,
	"period_duration_minutes" integer DEFAULT 60 NOT NULL,
	"working_days" jsonb DEFAULT '["MON","TUE","WED","THU","FRI"]'::jsonb NOT NULL,
	"saturday_enabled" boolean DEFAULT false NOT NULL,
	"saturday_end_time" text DEFAULT '12:30' NOT NULL,
	"allow_break_override" boolean DEFAULT false NOT NULL,
	"slots" jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "timing_configs_group_name_unique" UNIQUE("group_name")
);

CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"uid" text,
	"prn" text,
	"employee_id" text,
	"email" text NOT NULL,
	"full_name" text NOT NULL,
	"dob" text,
	"father_name" text,
	"guardian_name" text,
	"guardian_phone" text,
	"role" text DEFAULT 'STUDENT' NOT NULL,
	"password_hash" text,
	"temp_password_expires_at" timestamp,
	"must_reset_password" boolean DEFAULT false NOT NULL,
	"department_id" integer,
	"semester" integer,
	"section_id" integer,
	"lab_batch" text,
	"academic_year" text DEFAULT '2026-27',
	"avatar_url" text,
	"account_status" text DEFAULT 'ACTIVE' NOT NULL,
	"disabled_reason" text,
	"disabled_effective_date" text,
	"token_version" integer DEFAULT 1 NOT NULL,
	"failed_login_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp,
	"last_login_at" timestamp,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_prn_unique" UNIQUE("prn"),
	CONSTRAINT "users_employee_id_unique" UNIQUE("employee_id"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);

ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "campus_settings" ADD CONSTRAINT "campus_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_target_entry_id_timetable_entries_id_fk" FOREIGN KEY ("target_entry_id") REFERENCES "public"."timetable_entries"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "events" ADD CONSTRAINT "events_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "faculty_assignments" ADD CONSTRAINT "faculty_assignments_faculty_id_faculty_profiles_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty_profiles"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "faculty_assignments" ADD CONSTRAINT "faculty_assignments_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "faculty_assignments" ADD CONSTRAINT "faculty_assignments_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "faculty_assignments" ADD CONSTRAINT "faculty_assignments_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "faculty_profiles" ADD CONSTRAINT "faculty_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "faculty_profiles" ADD CONSTRAINT "faculty_profiles_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_target_department_id_departments_id_fk" FOREIGN KEY ("target_department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_target_section_id_sections_id_fk" FOREIGN KEY ("target_section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "sections" ADD CONSTRAINT "sections_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_version_id_timetable_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."timetable_versions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_faculty_id_faculty_profiles_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty_profiles"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_versions" ADD CONSTRAINT "timetable_versions_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_versions" ADD CONSTRAINT "timetable_versions_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "timetable_versions" ADD CONSTRAINT "timetable_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "users" ADD CONSTRAINT "users_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "users" ADD CONSTRAINT "users_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;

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

