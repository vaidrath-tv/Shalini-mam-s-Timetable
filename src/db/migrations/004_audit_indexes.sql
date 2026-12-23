-- Migration 004: Idempotent performance indexes on high-traffic foreign keys
-- Safe to run multiple times on existing PostgreSQL / Cloud SQL / PGlite databases.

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
