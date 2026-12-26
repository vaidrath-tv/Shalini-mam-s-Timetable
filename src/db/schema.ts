import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  doublePrecision,
  jsonb,
  timestamp,
} from 'drizzle-orm/pg-core';

// 1. Departments
export const departments = pgTable('departments', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  hodName: text('hod_name').default(''),
  building: text('building').default('Main Academic Block'),
  officeRoom: text('office_room').default(''),
  contactEmail: text('contact_email').default(''),
  contactPhone: text('contact_phone').default(''),
  description: text('description').default(''),
  logoIcon: text('logo_icon').default('Building2'),
  isBlockVerified: boolean('is_block_verified').notNull().default(false),
  intake: integer('intake'),
  establishedYear: integer('established_year'),
  active: boolean('active').notNull().default(true),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 2. Academic Years
export const academicYears = pgTable('academic_years', {
  id: serial('id').primaryKey(),
  label: text('label').notNull().unique(),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  currentTerm: text('current_term').notNull().default('ODD'), // 'ODD' | 'EVEN'
  isCurrent: boolean('is_current').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 3. Sections
export const sections = pgTable('sections', {
  id: serial('id').primaryKey(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  semester: integer('semester').notNull(),
  name: text('name').notNull(),
  timingGroup: text('timing_group').notNull().default('B'), // 'A' or 'B'
  studentCount: integer('student_count').notNull().default(60),
  labBatches: jsonb('lab_batches').$type<string[]>().notNull().default(['B1', 'B2']),
  academicYear: text('academic_year').notNull().default('2026-27'),
  classTeacherId: integer('class_teacher_id'),
  homeRoomId: integer('home_room_id'),
  active: boolean('active').notNull().default(true),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 4. Users (Students, CR, Faculty, HOD, Dean, Admins)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').unique(), // Firebase Auth UID when linked with Google
  prn: text('prn').unique(), // Exact institutional PRN/USN for students
  employeeId: text('employee_id').unique(), // Institutional Employee/College ID for faculty & non-faculty
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull(),
  dob: text('dob'), // YYYY-MM-DD (profile metadata only; never used as password)
  fatherName: text('father_name'),
  guardianName: text('guardian_name'),
  guardianPhone: text('guardian_phone'),
  role: text('role').notNull().default('STUDENT'), // SUPER_ADMIN | COLLEGE_ADMIN | DEAN | DEPT_ADMIN | HOD | FACULTY | NON_FACULTY | CR | STUDENT
  passwordHash: text('password_hash'),
  tempPasswordExpiresAt: timestamp('temp_password_expires_at'),
  mustResetPassword: boolean('must_reset_password').notNull().default(false),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  joiningYear: integer('joining_year'),
  yearOfStudy: integer('year_of_study'),
  academicReviewStatus: text('academic_review_status'), // VALID | COMPLETION_REVIEW | ADMIN_REVIEW | OVERRIDDEN | UNPARSED
  semester: integer('semester'),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  labBatch: text('lab_batch'),
  academicYear: text('academic_year').default('2026-27'),
  avatarUrl: text('avatar_url'),
  profilePhotoData: text('profile_photo_data'), // Private JPG/PNG data URL (<= 1 MB), returned only to the owner
  gender: text('gender'),
  personalEmail: text('personal_email'),
  address: text('address'),
  bloodGroup: text('blood_group'),
  emergencyContact: text('emergency_contact'),
  qualification: text('qualification'),
  specialization: text('specialization'),
  experienceYears: doublePrecision('experience_years'),
  joiningDate: text('joining_date'),
  bio: text('bio'),
  accountStatus: text('account_status').notNull().default('ACTIVE'), // ACTIVE | DISABLED | TRANSFERRED_OUT | PASSED_OUT | SUSPENDED
  disabledReason: text('disabled_reason'),
  disabledEffectiveDate: text('disabled_effective_date'),
  tokenVersion: integer('token_version').notNull().default(1),
  failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until'),
  lastLoginAt: timestamp('last_login_at'),
  preferences: jsonb('preferences')
    .$type<{
      theme?: 'light' | 'dark' | 'system';
      notifications?: {
        timetableChanges?: boolean;
        events?: boolean;
        announcements?: boolean;
        emailNotifications?: boolean;
      };
      defaultCalendarView?: string;
      aadhaarHash?: string;
      aadhaarLast4?: string;
      phone?: string | null;
      designation?: string | null;
      readNotificationIds?: number[];
      capabilities?: {
        canManageEvents?: boolean;
      };
      academicAssignment?: {
        manualOverride?: boolean;
        overrideFields?: Array<'year' | 'semester' | 'branch' | 'section'>;
        overrideReason?: string | null;
        overriddenBy?: number | null;
        overriddenAt?: string | null;
        lastAssignedAcademicYear?: string | null;
        lastAssignedTerm?: 'ODD' | 'EVEN' | null;
        lastPromotedAcademicYear?: string | null;
        lastPromotionRunId?: number | null;
        reviewReason?: string | null;
        updatedAt?: string | null;
      };
    }>()
    .notNull()
    .default({}),
  isDemo: boolean('is_demo').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 5. Subjects
export const subjects = pgTable('subjects', {
  id: serial('id').primaryKey(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  semester: integer('semester').notNull(),
  credits: integer('credits').notNull().default(3),
  weeklyTheoryHours: integer('weekly_theory_hours').notNull().default(3),
  weeklyLabHours: integer('weekly_lab_hours').notNull().default(0),
  weeklyTutorialHours: integer('weekly_tutorial_hours').notNull().default(0),
  requiredRoomType: text('required_room_type').notNull().default('CLASSROOM'),
  consecutivePeriods: integer('consecutive_periods').notNull().default(1),
  labBatchSplit: boolean('lab_batch_split').notNull().default(false),
  academicYear: text('academic_year').notNull().default('2026-27'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 6. Faculty Profiles (Academic-only; strictly NO salary/bank/HR fields)
export const facultyProfiles = pgTable('faculty_profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  facultyCode: text('faculty_code').notNull().unique(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull().unique(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  designation: text('designation').notNull().default('Assistant Professor'),
  qualification: text('qualification').default(''),
  photoUrl: text('photo_url'),
  dateOfJoining: text('date_of_joining'),
  experienceYears: doublePrecision('experience_years'),
  specialization: text('specialization'),
  consultationHours: jsonb('consultation_hours')
    .$type<Array<{ day: string; startTime: string; endTime: string; mode?: string; note?: string }>>()
    .notNull()
    .default([]),
  personalAvailabilityNote: text('personal_availability_note'),
  availabilityStatus: text('availability_status').notNull().default('BY_APPOINTMENT'), // AVAILABLE | BUSY | IN_MEETING | ON_LEAVE | BY_APPOINTMENT
  showEmailPublic: boolean('show_email_public').notNull().default(true),
  showPhoneToStudents: boolean('show_phone_to_students').notNull().default(false),
  eligibleSubjectIds: jsonb('eligible_subject_ids').$type<number[]>().notNull().default([]),
  labCapabilities: jsonb('lab_capabilities').$type<string[]>().notNull().default([]),
  maxWeeklyHours: integer('max_weekly_hours').notNull().default(16),
  maxDailyHours: integer('max_daily_hours').notNull().default(4),
  maxSubjects: integer('max_subjects').notNull().default(2),
  crossDepartmentAllowed: boolean('cross_department_allowed').notNull().default(false),
  availability: jsonb('availability')
    .$type<Record<string, number[]>>() // e.g. { MON: [0,1,2,3,4,5], ... } unavailable or available slots
    .notNull()
    .default({}),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | ON_LEAVE | INACTIVE
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 7. Faculty Assignments (Subject-Section-Faculty mapping with lock support)
export const facultyAssignments = pgTable('faculty_assignments', {
  id: serial('id').primaryKey(),
  facultyId: integer('faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  sectionId: integer('section_id')
    .references(() => sections.id, { onDelete: 'cascade' })
    .notNull(),
  labBatch: text('lab_batch'),
  assignedHours: integer('assigned_hours').notNull().default(3),
  isLocked: boolean('is_locked').notNull().default(false),
  isOverride: boolean('is_override').notNull().default(false),
  overrideReason: text('override_reason'),
  assignedBy: integer('assigned_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 8. Rooms & Laboratories (all campus spaces: classrooms, labs, seminar halls, offices, chambers, washrooms, etc.)
export const rooms = pgTable('rooms', {
  id: serial('id').primaryKey(),
  roomNumber: text('room_number').notNull(), // Unique within a block (enforced by per-block unique index)
  name: text('name').default(''),
  buildingId: integer('building_id').references(() => buildings.id, { onDelete: 'restrict' }),
  floorId: integer('floor_id').references(() => buildingFloors.id, { onDelete: 'restrict' }),
  building: text('building').notNull().default('Academic Block A'),
  floor: text('floor').notNull().default('Ground Floor'),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  roomType: text('room_type').notNull().default('CLASSROOM'), // CLASSROOM | LAB | COMPUTER_LAB | FACULTY_CHAMBER | OFFICE_ROOM | HOD_CABIN | LIBRARY | SEMINAR_HALL | STAFF_ROOM | WASHROOM | OTHER (+ legacy PHYSICS_LAB, CHEMISTRY_LAB, ELECTRONICS_LAB, STUDY_ROOM, AUDITORIUM, SPORTS_FACILITY)
  capacity: integer('capacity').notNull().default(65),
  equipment: jsonb('equipment').$type<string[]>().notNull().default([]),
  labDesignation: text('lab_designation'),
  restrictions: text('restrictions'),
  status: text('status').notNull().default('AVAILABLE'), // AVAILABLE | MAINTENANCE | UNAVAILABLE | INACTIVE
  notes: text('notes').default(''),
  active: boolean('active').notNull().default(true),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 9. VVCE College Timing Configuration (Group A & Group B)
export const timingConfigs = pgTable('timing_configs', {
  id: serial('id').primaryKey(),
  groupName: text('group_name').notNull().unique(), // 'A' or 'B'
  label: text('label').notNull(),
  applicableSemesters: jsonb('applicable_semesters').$type<number[]>().notNull(),
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  morningBreakStart: text('morning_break_start').notNull(),
  morningBreakEnd: text('morning_break_end').notNull(),
  lunchStart: text('lunch_start').notNull(),
  lunchEnd: text('lunch_end').notNull(),
  periodDurationMinutes: integer('period_duration_minutes').notNull().default(60),
  workingDays: jsonb('working_days').$type<string[]>().notNull().default(['MON', 'TUE', 'WED', 'THU', 'FRI']),
  saturdayEnabled: boolean('saturday_enabled').notNull().default(false),
  saturdayEndTime: text('saturday_end_time').notNull().default('12:30'),
  allowBreakOverride: boolean('allow_break_override').notNull().default(false),
  slots: jsonb('slots')
    .$type<Array<{ index: number; label: string; startTime: string; endTime: string; isBreak?: boolean; breakType?: 'MORNING' | 'LUNCH' }>>()
    .notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 10. Timetable Versions (Audit & Rollback)
export const timetableVersions = pgTable('timetable_versions', {
  id: serial('id').primaryKey(),
  versionNumber: integer('version_number').notNull().default(1),
  label: text('label').notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  semester: integer('semester'),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('PUBLISHED'), // DRAFT | PUBLISHED | ROLLED_BACK
  qualityScore: integer('quality_score').default(100),
  summary: text('summary'),
  snapshot: jsonb('snapshot').$type<unknown[]>(),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  publishedAt: timestamp('published_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 11. Timetable Entries
export const timetableEntries = pgTable('timetable_entries', {
  id: serial('id').primaryKey(),
  versionId: integer('version_id').references(() => timetableVersions.id, { onDelete: 'set null' }),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  semester: integer('semester').notNull(),
  sectionId: integer('section_id')
    .references(() => sections.id, { onDelete: 'cascade' })
    .notNull(),
  labBatch: text('lab_batch'),
  dayOfWeek: text('day_of_week').notNull(), // MON | TUE | WED | THU | FRI | SAT
  slotIndex: integer('slot_index').notNull(),
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  durationSlots: integer('duration_slots').notNull().default(1),
  entryType: text('entry_type').notNull().default('LECTURE'),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  facultyId: integer('faculty_id').references(() => facultyProfiles.id, { onDelete: 'set null' }),
  roomId: integer('room_id').references(() => rooms.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  notes: text('notes'),
  isLocked: boolean('is_locked').notNull().default(false),
  isCancelled: boolean('is_cancelled').notNull().default(false),
  substitutionReason: text('substitution_reason'),
  specificDate: text('specific_date'), // Optional ISO YYYY-MM-DD for dated events/exams
  isDemo: boolean('is_demo').notNull().default(false),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 12. Campus Events & Academic Calendar Activities
export const events = pgTable('events', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  organizer: text('organizer').notNull(),
  category: text('category').notNull(), // HACKATHON | SPORTS | CULTURAL | WORKSHOP | SEMINAR | GUEST_LECTURE | TECHNICAL | CLUB | FEST | CONFERENCE | NSS_NCC | EXAM | DEADLINE | HOLIDAY | COLLEGE_EVENT
  eventDate: text('event_date').notNull(), // YYYY-MM-DD
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  venue: text('venue').notNull(),
  venueBlock: text('venue_block').default(''),
  venueRoomNumber: text('venue_room_number').default(''),
  registrationDeadline: text('registration_deadline'),
  registrationUrl: text('registration_url'),
  eligibility: text('eligibility').default('All VVCE Students'),
  targetAudience: text('target_audience').default('COLLEGE_WIDE'), // COLLEGE_WIDE | DEPARTMENT | SEMESTER
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  semester: integer('semester'),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  bannerUrl: text('banner_url'),
  contactInfo: text('contact_info'),
  howToApply: text('how_to_apply'),
  cancelReason: text('cancel_reason'),
  cancelledAt: timestamp('cancelled_at'),
  cancelledBy: integer('cancelled_by').references(() => users.id, { onDelete: 'set null' }),
  completedAt: timestamp('completed_at'),
  archivedAt: timestamp('archived_at'),
  deadlineReminderSentAt: timestamp('deadline_reminder_sent_at'),
  status: text('status').notNull().default('UPCOMING'), // UPCOMING | ONGOING | COMPLETED | ARCHIVED | CANCELLED | PENDING_APPROVAL | REJECTED
  isFeatured: boolean('is_featured').notNull().default(false),
  showOnTimetable: boolean('show_on_timetable').notNull().default(true),
  isDemo: boolean('is_demo').notNull().default(false),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 13. Event Registrations & Saved Bookmarks
export const eventRegistrations = pgTable('event_registrations', {
  id: serial('id').primaryKey(),
  eventId: integer('event_id')
    .references(() => events.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  registered: boolean('registered').notNull().default(false),
  saved: boolean('saved').notNull().default(false),
  reminderEnabled: boolean('reminder_enabled').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 14. Notifications & Official Announcements
export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }), // null = role/dept/campus broadcast
  targetRole: text('target_role'),
  targetDepartmentId: integer('target_department_id').references(() => departments.id, { onDelete: 'set null' }),
  targetSectionId: integer('target_section_id').references(() => sections.id, { onDelete: 'set null' }),
  category: text('category').notNull().default('OFFICIAL_NOTICE'), // TIMETABLE_CHANGE | ROOM_CHANGE | SUBSTITUTION | CANCELLATION | EVENT | HACKATHON | SPORTS | WORKSHOP | OFFICIAL_NOTICE | EMAIL_UPDATE | MENTORING | EXAM
  priority: text('priority').notNull().default('NORMAL'), // LOW | NORMAL | HIGH | URGENT
  title: text('title').notNull(),
  message: text('message').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
  isRead: boolean('is_read').notNull().default(false),
  isDemo: boolean('is_demo').notNull().default(false),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 19. Change Requests (Faculty / CR timetable & leave requests)
export const changeRequests = pgTable('change_requests', {
  id: serial('id').primaryKey(),
  requesterId: integer('requester_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  requesterRole: text('requester_role').notNull(),
  requestType: text('request_type').notNull(), // TIMETABLE_CHANGE | ERROR_REPORT | LEAVE_REQUEST | SUBSTITUTION | EVENT_INFO | ROOM_MISMATCH
  targetEntryId: integer('target_entry_id').references(() => timetableEntries.id, { onDelete: 'set null' }),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  proposedChanges: jsonb('proposed_changes').$type<Record<string, unknown>>().default({}),
  impactSummary: text('impact_summary'),
  status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED
  reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewNotes: text('review_notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 20. Data Import Jobs
export const importJobs = pgTable('import_jobs', {
  id: serial('id').primaryKey(),
  moduleType: text('module_type').notNull(), // FACULTY | STUDENTS | SUBJECTS | ROOMS | EVENTS | TIMETABLE
  fileName: text('file_name').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  importedRows: integer('imported_rows').notNull().default(0),
  skippedRows: integer('skipped_rows').notNull().default(0),
  warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
  errors: jsonb('errors').$type<string[]>().notNull().default([]),
  status: text('status').notNull().default('COMPLETED'),
  importedBy: integer('imported_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 21. Audit Logs
export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorId: integer('actor_id').references(() => users.id, { onDelete: 'set null' }),
  actorEmail: text('actor_email'),
  actorRole: text('actor_role'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id'),
  beforeState: jsonb('before_state').$type<Record<string, unknown> | null>(),
  afterState: jsonb('after_state').$type<Record<string, unknown> | null>(),
  summary: text('summary').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 22. AI Chat Sessions
export const chatSessions = pgTable('chat_sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull().default('Campus Assistant Chat'),
  messages: jsonb('messages')
    .$type<Array<{ role: 'user' | 'assistant'; content: string; sources?: string[]; timestamp: string }>>()
    .notNull()
    .default([]),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 23. Campus Branding & Institutional Settings (Replaceable Logo, etc.)
export const campusSettings = pgTable('campus_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 24. Room Bookings & Study Reservations (Double-booking protected)
export const roomBookings = pgTable('room_bookings', {
  id: serial('id').primaryKey(),
  roomId: integer('room_id')
    .references(() => rooms.id, { onDelete: 'cascade' })
    .notNull(),
  requesterId: integer('requester_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  requesterRole: text('requester_role').notNull(),
  purpose: text('purpose').notNull().default('GROUP_STUDY'),
  title: text('title').notNull(),
  bookingDate: text('booking_date').notNull(), // YYYY-MM-DD
  startTime: text('start_time').notNull(), // HH:MM
  endTime: text('end_time').notNull(), // HH:MM
  attendeeCount: integer('attendee_count').notNull().default(4),
  notes: text('notes'),
  status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED | CANCELLED
  reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewNotes: text('review_notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 25. Personal Calendar Events (Strictly private per authenticated user)
export const personalCalendarEvents = pgTable('personal_calendar_events', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  description: text('description').default(''),
  eventDate: text('event_date').notNull(), // YYYY-MM-DD
  startTime: text('start_time').notNull(), // HH:MM
  endTime: text('end_time').notNull(), // HH:MM
  category: text('category').notNull().default('STUDY_SESSION'),
  color: text('color').notNull().default('#0F294A'),
  reminderMinutes: integer('reminder_minutes').default(15),
  recurrence: text('recurrence').notNull().default('NONE'), // NONE | DAILY | WEEKLY | MONTHLY
  notes: text('notes').default(''),
  sourceType: text('source_type').notNull().default('PERSONAL'), // PERSONAL | OFFICIAL_TIMETABLE | OFFICIAL_EVENT
  sourceId: integer('source_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 26. Event Participation Claims
export const eventParticipationClaims = pgTable('event_participation_claims', {
  id: serial('id').primaryKey(),
  studentUserId: integer('student_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  eventName: text('event_name').notNull(),
  organizer: text('organizer').notNull(),
  eventCategory: text('event_category').notNull().default('HACKATHON'),
  eventDate: text('event_date').notNull(), // YYYY-MM-DD
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  venue: text('venue').notNull(),
  participationType: text('participation_type').notNull().default('PARTICIPANT'),
  teamName: text('team_name'),
  facultyCoordinatorId: integer('faculty_coordinator_id').references(() => users.id, { onDelete: 'set null' }),
  facultyCoordinatorName: text('faculty_coordinator_name'),
  description: text('description').notNull(),
  assignedReviewerId: integer('assigned_reviewer_id').references(() => users.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('PENDING_VERIFICATION'),
  reviewerRemarks: text('reviewer_remarks'),
  documents: jsonb('documents')
    .$type<
      Array<{
        id: string;
        docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE';
        fileName: string;
        mimeType: string;
        sizeBytes: number;
        storageName: string;
        uploadedAt: string;
      }>
    >()
    .notNull()
    .default([]),
  history: jsonb('history')
    .$type<
      Array<{
        action: string;
        status: string;
        actorName: string;
        actorRole: string;
        remarks?: string;
        timestamp: string;
      }>
    >()
    .notNull()
    .default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 27. Notification Acknowledgments ("I have seen this update")
export const notificationAcknowledgments = pgTable('notification_acknowledgments', {
  id: serial('id').primaryKey(),
  notificationId: integer('notification_id')
    .references(() => notifications.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  acknowledgedAt: timestamp('acknowledged_at').defaultNow().notNull(),
});

// 28. Academic Calendar Blocks (Holidays & Exam Weeks that block timetable/calendar dates)
export const academicCalendarBlocks = pgTable('academic_calendar_blocks', {
  id: serial('id').primaryKey(),
  academicYear: text('academic_year').notNull().default('2026-27'),
  title: text('title').notNull(),
  blockType: text('block_type').notNull().default('HOLIDAY'), // HOLIDAY | EXAM_WEEK | EVENT_BLOCK
  startDate: text('start_date').notNull(), // YYYY-MM-DD
  endDate: text('end_date').notNull(), // YYYY-MM-DD
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  affectsAll: boolean('affects_all').notNull().default(true),
  description: text('description').default(''),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 29. Faculty Leave & Substitute Requests
export const facultyLeaveRequests = pgTable('faculty_leave_requests', {
  id: serial('id').primaryKey(),
  facultyId: integer('faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  startDate: text('start_date').notNull(), // YYYY-MM-DD
  endDate: text('end_date').notNull(), // YYYY-MM-DD
  leaveType: text('leave_type').notNull().default('CASUAL'), // CASUAL | MEDICAL | ACADEMIC_DUTY | CONFERENCE | EMERGENCY
  reason: text('reason').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED
  substituteAssignments: jsonb('substitute_assignments')
    .$type<
      Array<{
        entryId: number;
        dayOfWeek: string;
        slotIndex: number;
        sectionId: number;
        sectionLabel: string;
        subjectTitle: string;
        substituteFacultyId: number;
        substituteFacultyName: string;
      }>
    >()
    .notNull()
    .default([]),
  reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewNotes: text('review_notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 30. Subject Syllabus Modules (Module-level hour tracking & completion)
export const subjectModules = pgTable('subject_modules', {
  id: serial('id').primaryKey(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  moduleNo: integer('module_no').notNull(),
  title: text('title').notNull(),
  hoursAllotted: integer('hours_allotted').notNull().default(8),
  hoursCompleted: integer('hours_completed').notNull().default(0),
  classType: text('class_type').notNull().default('LECTURE'), // LECTURE | LAB | TUTORIAL
  facultyId: integer('faculty_id').references(() => facultyProfiles.id, { onDelete: 'set null' }),
  completedBy: integer('completed_by').references(() => users.id, { onDelete: 'set null' }),
  completedAt: timestamp('completed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 31. Subject Syllabus Allotments (Total/Weekly Hours, Sections, Lab Batches, Exam Windows)
export const subjectAllotments = pgTable('subject_allotments', {
  id: serial('id').primaryKey(),
  subjectId: integer('subject_id')
    .references(() => subjects.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  semester: integer('semester').notNull(),
  academicYear: text('academic_year').notNull().default('2026-27'),
  facultyId: integer('faculty_id').references(() => facultyProfiles.id, { onDelete: 'set null' }),
  totalHours: integer('total_hours').notNull().default(40),
  weeklyHours: integer('weekly_hours').notNull().default(4),
  weeklyLectureHours: integer('weekly_lecture_hours').notNull().default(3),
  weeklyLabHours: integer('weekly_lab_hours').notNull().default(0),
  weeklyTutorialHours: integer('weekly_tutorial_hours').notNull().default(0),
  sectionsList: jsonb('sections_list').$type<string[]>().notNull().default(['A']),
  labBatches: jsonb('lab_batches').$type<string[]>().notNull().default(['B1', 'B2']),
  examWindows: jsonb('exam_windows')
    .$type<Array<{ type: string; label: string; startDate: string; endDate: string }>>()
    .notNull()
    .default([]),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 32. Exam & Event Timetable Schedules (CIE/CCE, SEE Date Sheet + Hall Seating, Class Tests, Timetable Events)
export const examSchedules = pgTable('exam_schedules', {
  id: serial('id').primaryKey(),
  examType: text('exam_type').notNull().default('CIE'), // CIE | CCE | SEE | CLASS_TEST | EVENT
  testLabel: text('test_label').notNull(), // e.g., CIE-1, SEE Odd 2026-27
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  semester: integer('semester'),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  examDate: text('exam_date').notNull(), // YYYY-MM-DD
  session: text('session').notNull().default('MORNING'), // MORNING | AFTERNOON | CUSTOM
  startTime: text('start_time').notNull(),
  endTime: text('end_time').notNull(),
  roomId: integer('room_id').references(() => rooms.id, { onDelete: 'set null' }),
  invigilatorFacultyId: integer('invigilator_faculty_id').references(() => facultyProfiles.id, { onDelete: 'set null' }),
  seatAllocations: jsonb('seat_allocations')
    .$type<
      Array<{
        roomId: number;
        roomNumber: string;
        building: string;
        floor?: string;
        capacity: number;
        roomCapacity?: number;
        manualSeats?: number | null;
        allocatedSeats: number;
        sections: string[];
        invigilatorId?: number | null;
        invigilatorName: string;
        invigilators?: Array<{ facultyId: number; name: string }>;
        prnFrom?: string | null;
        prnTo?: string | null;
        locked?: boolean;
        outsidePreferredBlock?: boolean;
      }>
    >()
    .notNull()
    .default([]),
  instructions: text('instructions').default(''),
  blockPriority: jsonb('block_priority').$type<string[]>().notNull().default([]),
  roomSeatOverrides: jsonb('room_seat_overrides').$type<Record<string, number>>().notNull().default({}),
  avoidSameSubjectAdjacent: boolean('avoid_same_subject_adjacent').notNull().default(false),
  blockSummary: jsonb('block_summary')
    .$type<
      Array<{
        building: string;
        roomRange: string;
        roomCount: number;
        totalSeats: number;
      }>
    >()
    .notNull()
    .default([]),
  reminder1dSentAt: timestamp('reminder_1d_sent_at'),
  reminderMorningSentAt: timestamp('reminder_morning_sent_at'),
  notes: text('notes').default(''),
  status: text('status').notNull().default('PUBLISHED'), // PUBLISHED | DRAFT | CANCELLED
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 33. AI Timetable Assistant Sessions (Structured Spec + Deterministic Scheduler Runs)
export const aiTimetableSessions = pgTable('ai_timetable_sessions', {
  id: serial('id').primaryKey(),
  adminUserId: integer('admin_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  semester: integer('semester'),
  status: text('status').notNull().default('EXTRACTING'), // EXTRACTING | CONFIRMING | GENERATED | DRAFT | PUBLISHED
  extractedSpec: jsonb('extracted_spec').$type<Record<string, unknown>>().notNull().default({}),
  generatedPayload: jsonb('generated_payload').$type<Record<string, unknown>>().notNull().default({}),
  messages: jsonb('messages').$type<Array<Record<string, unknown>>>().notNull().default([]),
  seed: integer('seed').notNull().default(1),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 34. Event Attachments (Brochures, PPT, PDF, DOC/DOCX, Posters — max 10 MB)
export const eventAttachments = pgTable('event_attachments', {
  id: serial('id').primaryKey(),
  eventId: integer('event_id')
    .references(() => events.id, { onDelete: 'cascade' })
    .notNull(),
  attachmentUid: text('attachment_uid').notNull().unique(),
  kind: text('kind').notNull().default('BROCHURE'), // BROCHURE | PPT | PDF | POSTER | DOCUMENT
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  storageName: text('storage_name').notNull(),
  uploadedBy: integer('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 35. Semester Promotion Runs (Auditability + One-Click Undo of Last Run)
export const promotionRuns = pgTable('promotion_runs', {
  id: serial('id').primaryKey(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  fromSemester: integer('from_semester').notNull(),
  toSemester: integer('to_semester').notNull(),
  academicYear: text('academic_year').notNull(),
  nextAcademicYear: text('next_academic_year').notNull(),
  rulesSnapshot: jsonb('rules_snapshot')
    .$type<{
      minInternalMarks: number;
      maxAllowedBacklogs: number;
    }>()
    .notNull(),
  summary: jsonb('summary')
    .$type<{
      total: number;
      promoted: number;
      promotedWithBacklogs: number;
      detained: number;
      withheld: number;
      graduated: number;
    }>()
    .notNull(),
  studentSnapshots: jsonb('student_snapshots')
    .$type<
      Array<{
        userId: number;
        fullName: string;
        prn: string | null;
        before: {
          semester: number | null;
          sectionId: number | null;
          academicYear: string | null;
          accountStatus: string;
        };
        after: {
          semester: number | null;
          sectionId: number | null;
          academicYear: string | null;
          accountStatus: string;
        };
        outcome: 'PROMOTED' | 'PROMOTED_WITH_BACKLOGS' | 'DETAINED' | 'WITHHELD' | 'GRADUATED';
        autoOutcome: 'PROMOTED' | 'PROMOTED_WITH_BACKLOGS' | 'DETAINED' | 'WITHHELD' | 'GRADUATED';
        manualOverride: boolean;
        overrideReason: string | null;
        internalMarksAvg: number;
        backlogSubjects: Array<{
          subjectId?: number | null;
          subjectCode: string;
          subjectName: string;
          semester: number;
          cleared: boolean;
        }>;
        academicRecordId: number | null;
      }>
    >()
    .notNull()
    .default([]),
  status: text('status').notNull().default('APPLIED'), // APPLIED | UNDONE
  executedBy: integer('executed_by').references(() => users.id, { onDelete: 'set null' }),
  executedAt: timestamp('executed_at').defaultNow().notNull(),
  undoneBy: integer('undone_by').references(() => users.id, { onDelete: 'set null' }),
  undoneAt: timestamp('undone_at'),
});

// 36. Student Academic Records (Full Semester-by-Semester Academic History & Supplementary Backlogs)
export const studentAcademicRecords = pgTable('student_academic_records', {
  id: serial('id').primaryKey(),
  studentUserId: integer('student_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  academicYear: text('academic_year').notNull().default('2026-27'),
  semester: integer('semester').notNull(),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  sectionName: text('section_name').default(''),
  internalMarksAvg: doublePrecision('internal_marks_avg').notNull().default(70),
  subjectMarks: jsonb('subject_marks')
    .$type<
      Array<{
        subjectId?: number | null;
        subjectCode: string;
        subjectName: string;
        internalMarks: number;
        maxMarks: number;
        passed: boolean;
        isBacklog: boolean;
      }>
    >()
    .notNull()
    .default([]),
  backlogSubjects: jsonb('backlog_subjects')
    .$type<
      Array<{
        subjectId?: number | null;
        subjectCode: string;
        subjectName: string;
        semester: number;
        cleared: boolean;
        clearedInYear?: string | null;
      }>
    >()
    .notNull()
    .default([]),
  outcome: text('outcome').notNull().default('IN_PROGRESS'), // IN_PROGRESS | PROMOTED | PROMOTED_WITH_BACKLOGS | DETAINED | WITHHELD | GRADUATED
  overrideOutcome: text('override_outcome'),
  overrideReason: text('override_reason'),
  promotionRunId: integer('promotion_run_id').references(() => promotionRuns.id, { onDelete: 'set null' }),
  recordedAt: timestamp('recorded_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 37. Exam Seat Assignments (Student-wise Seat Slips for CCE/CIE/SEE)
export const examSeatAssignments = pgTable('exam_seat_assignments', {
  id: serial('id').primaryKey(),
  examScheduleId: integer('exam_schedule_id')
    .references(() => examSchedules.id, { onDelete: 'cascade' })
    .notNull(),
  studentUserId: integer('student_user_id').references(() => users.id, { onDelete: 'set null' }),
  studentName: text('student_name').notNull(),
  prn: text('prn').notNull(),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  sectionName: text('section_name').default(''),
  subjectCode: text('subject_code').default(''),
  subjectName: text('subject_name').default(''),
  building: text('building').notNull().default(''),
  floor: text('floor').default(''),
  roomId: integer('room_id').references(() => rooms.id, { onDelete: 'set null' }),
  roomNumber: text('room_number').notNull(),
  seatNumber: text('seat_number').notNull(),
  seatIndex: integer('seat_index').notNull().default(1),
  invigilatorFacultyId: integer('invigilator_faculty_id').references(() => facultyProfiles.id, { onDelete: 'set null' }),
  invigilatorName: text('invigilator_name').default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 38. Exam Notification Delivery Logs (In-App + Email delivery tracking for Admins)
export const examNotificationDeliveries = pgTable('exam_notification_deliveries', {
  id: serial('id').primaryKey(),
  examScheduleId: integer('exam_schedule_id').references(() => examSchedules.id, { onDelete: 'set null' }),
  eventKind: text('event_kind').notNull().default('PUBLISHED'), // PUBLISHED | UPDATED | REMINDER_1D | REMINDER_MORNING | CANCELLED
  recipientUserId: integer('recipient_user_id').references(() => users.id, { onDelete: 'set null' }),
  recipientName: text('recipient_name').notNull(),
  recipientRole: text('recipient_role').notNull().default('STUDENT'),
  recipientPrn: text('recipient_prn'),
  recipientEmail: text('recipient_email'),
  channel: text('channel').notNull().default('IN_APP'), // IN_APP | EMAIL
  status: text('status').notNull().default('SENT'), // SENT | FAILED | SKIPPED
  reason: text('reason'),
  subjectLine: text('subject_line'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 39. Faculty Rooms (Dedicated Faculty Office / Cabin Inventory)
export const facultyRooms = pgTable('faculty_rooms', {
  id: serial('id').primaryKey(),
  roomNumber: text('room_number').notNull().unique(),
  building: text('building').notNull().default('Block A'),
  floor: text('floor').notNull().default('1st Floor'),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  roomType: text('room_type').notNull().default('FACULTY_CABIN'), // FACULTY_CABIN | HOD_OFFICE | DEAN_OFFICE | SHARED_STAFF_ROOM | RESEARCH_CABIN | LAB_INCHARGE_ROOM
  capacity: integer('capacity').notNull().default(1),
  facilities: jsonb('facilities').$type<string[]>().notNull().default([]),
  status: text('status').notNull().default('AVAILABLE'), // AVAILABLE | UNAVAILABLE | MAINTENANCE
  notes: text('notes').default(''),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 40. Faculty Room Allocations (Historical & Active Faculty-to-Room Assignments)
export const facultyRoomAllocations = pgTable('faculty_room_allocations', {
  id: serial('id').primaryKey(),
  facultyId: integer('faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  roomId: integer('room_id')
    .references(() => facultyRooms.id, { onDelete: 'cascade' })
    .notNull(),
  allocationType: text('allocation_type').notNull().default('AUTOMATIC'), // AUTOMATIC | MANUAL | TRANSFER
  allocationDate: text('allocation_date').notNull(), // YYYY-MM-DD
  allocatedBy: integer('allocated_by').references(() => users.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | TRANSFERRED | RELEASED
  reason: text('reason').default(''),
  releasedAt: timestamp('released_at'),
  releasedBy: integer('released_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 41. Student–Faculty Academic Doubt Requests
export const studentDoubtRequests = pgTable('student_doubt_requests', {
  id: serial('id').primaryKey(),
  studentUserId: integer('student_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  facultyId: integer('faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  semester: integer('semester'),
  sectionId: integer('section_id').references(() => sections.id, { onDelete: 'set null' }),
  subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  consultationMethod: text('consultation_method').notNull().default('FACE_TO_FACE'), // FACE_TO_FACE | ONLINE | EMAIL
  preferredDate: text('preferred_date'),
  preferredTime: text('preferred_time'),
  suggestedDate: text('suggested_date'),
  suggestedTime: text('suggested_time'),
  status: text('status').notNull().default('SUBMITTED'), // SUBMITTED | PENDING | ACCEPTED | TIME_SUGGESTED | ANSWERED | RESOLVED | REJECTED
  rejectionReason: text('rejection_reason'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 42. Doubt Thread Responses
export const doubtResponses = pgTable('doubt_responses', {
  id: serial('id').primaryKey(),
  doubtId: integer('doubt_id')
    .references(() => studentDoubtRequests.id, { onDelete: 'cascade' })
    .notNull(),
  senderUserId: integer('sender_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  senderRole: text('sender_role').notNull(),
  message: text('message').notNull(),
  responseType: text('response_type').notNull().default('ANSWER'), // ANSWER | INFO_REQUEST | STUDENT_REPLY | TIME_SUGGESTION | STATUS_UPDATE
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 43. Faculty Meeting Requests (Timetable-Conflict-Aware)
export const facultyMeetingRequests = pgTable('faculty_meeting_requests', {
  id: serial('id').primaryKey(),
  organizerUserId: integer('organizer_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  organizerFacultyId: integer('organizer_faculty_id').references(() => facultyProfiles.id, { onDelete: 'set null' }),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').default(''),
  meetingType: text('meeting_type').notNull().default('DEPARTMENT'), // ACADEMIC | DEPARTMENT | RESEARCH | PROJECT_DISCUSSION | ADMINISTRATIVE | OTHER
  meetingDate: text('meeting_date').notNull(), // YYYY-MM-DD
  startTime: text('start_time').notNull(), // HH:MM
  endTime: text('end_time').notNull(), // HH:MM
  preferredLocation: text('preferred_location').default(''),
  status: text('status').notNull().default('PENDING'), // PENDING | ACCEPTED | RESCHEDULED | CANCELLED | COMPLETED
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 44. Faculty Meeting Participants
export const facultyMeetingParticipants = pgTable('faculty_meeting_participants', {
  id: serial('id').primaryKey(),
  meetingId: integer('meeting_id')
    .references(() => facultyMeetingRequests.id, { onDelete: 'cascade' })
    .notNull(),
  facultyId: integer('faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  responseStatus: text('response_status').notNull().default('PENDING'), // PENDING | ACCEPTED | REJECTED | TIME_SUGGESTED
  suggestedDate: text('suggested_date'),
  suggestedStartTime: text('suggested_start_time'),
  suggestedEndTime: text('suggested_end_time'),
  responseNote: text('response_note'),
  respondedAt: timestamp('responded_at'),
});

// 45. Campus Buildings / Blocks
export const buildings = pgTable('buildings', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // e.g., M-Block, C-Block, D-Block, B-Block, E-Block, A-Block
  name: text('name').notNull(),
  description: text('description').default(''),
  floors: integer('floors').notNull().default(4),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 45b. Building Floors (including Ground Floor at level_order = 0)
export const buildingFloors = pgTable('building_floors', {
  id: serial('id').primaryKey(),
  buildingId: integer('building_id')
    .references(() => buildings.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(), // e.g., "Ground Floor", "1st Floor", "2nd Floor"
  levelOrder: integer('level_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 46. Department Building Access (HOME / SHARED / ALLOWED)
export const departmentBuildingAccess = pgTable('department_building_access', {
  id: serial('id').primaryKey(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  buildingId: integer('building_id')
    .references(() => buildings.id, { onDelete: 'cascade' })
    .notNull(),
  accessType: text('access_type').notNull().default('HOME'), // HOME | SHARED | ALLOWED
  priority: integer('priority').notNull().default(1),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 47. Mentor-Mentee Assignments (one active mentor per student per academic year)
export const mentorAssignments = pgTable('mentor_assignments', {
  id: serial('id').primaryKey(),
  academicYear: text('academic_year').notNull().default('2026-27'),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'cascade' }),
  mentorFacultyId: integer('mentor_faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  studentUserId: integer('student_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  assignedBy: integer('assigned_by').references(() => users.id, { onDelete: 'set null' }),
  mode: text('mode').notNull().default('AUTO'), // AUTO | MANUAL
  overrideReason: text('override_reason'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 48. Private Student Issues
export const studentIssues = pgTable('student_issues', {
  id: serial('id').primaryKey(),
  studentUserId: integer('student_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  raisedByUserId: integer('raised_by_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  raisedByRole: text('raised_by_role').notNull(),
  category: text('category').notNull().default('ACADEMIC'), // ACADEMIC | FINANCIAL | PERSONAL | TRANSPORT_HOSTEL | OTHER
  title: text('title').notNull(),
  details: text('details').notNull(),
  status: text('status').notNull().default('OPEN'), // OPEN | IN_PROGRESS | ESCALATED | RESOLVED
  visibility: text('visibility').notNull().default('PRIVATE_MENTOR_CHAIN'),
  escalatedToRole: text('escalated_to_role'), // MENTOR | CLASS_TEACHER | HOD | DEAN
  resolutionNote: text('resolution_note'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  resolvedAt: timestamp('resolved_at'),
});

// 49. Private Student Issue Timeline Updates
export const studentIssueUpdates = pgTable('student_issue_updates', {
  id: serial('id').primaryKey(),
  issueId: integer('issue_id')
    .references(() => studentIssues.id, { onDelete: 'cascade' })
    .notNull(),
  actorUserId: integer('actor_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  actorRole: text('actor_role').notNull(),
  actorName: text('actor_name').notNull(),
  action: text('action').notNull().default('NOTE'), // NOTE | STATUS_CHANGE | ESCALATION | RESOLUTION
  note: text('note').notNull(),
  statusFrom: text('status_from'),
  statusTo: text('status_to'),
  escalatedToRole: text('escalated_to_role'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 50. Mentor Meetings
export const mentorMeetings = pgTable('mentor_meetings', {
  id: serial('id').primaryKey(),
  mentorFacultyId: integer('mentor_faculty_id')
    .references(() => facultyProfiles.id, { onDelete: 'cascade' })
    .notNull(),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
  academicYear: text('academic_year').notNull().default('2026-27'),
  meetingDate: text('meeting_date').notNull(), // YYYY-MM-DD
  mode: text('mode').notNull().default('IN_PERSON'), // IN_PERSON | ONLINE | PHONE
  topics: text('topics').notNull(),
  actionItems: text('action_items').default(''),
  menteeUserIds: jsonb('mentee_user_ids').$type<number[]>().notNull().default([]),
  notes: text('notes').default(''),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 51. Exam Room Plans (per block / floor / room range)
export const examRoomPlans = pgTable('exam_room_plans', {
  id: serial('id').primaryKey(),
  departmentId: integer('department_id')
    .references(() => departments.id, { onDelete: 'cascade' })
    .notNull(),
  yearOrSemester: text('year_or_semester').notNull().default('ALL'), // e.g., 'YEAR_1', 'SEM_3', 'ALL'
  examType: text('exam_type').notNull().default('ALL'), // CCE | SEE | ALL
  buildingId: integer('building_id').references(() => buildings.id, { onDelete: 'set null' }),
  buildingName: text('building_name').notNull(),
  floor: text('floor').default(''),
  roomFrom: integer('room_from'),
  roomTo: integer('room_to'),
  explicitRoomIds: jsonb('explicit_room_ids').$type<number[]>().notNull().default([]),
  priority: integer('priority').notNull().default(1),
  active: boolean('active').notNull().default(true),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 52. Calendar Day Overrides (Saturday Planner: HOLIDAY / WORKING_AS with scope)
export const calendarDayOverrides = pgTable('calendar_day_overrides', {
  id: serial('id').primaryKey(),
  academicYear: text('academic_year').notNull().default('2026-27'),
  date: text('date').notNull(), // YYYY-MM-DD
  kind: text('kind').notNull(), // HOLIDAY | WORKING_AS
  followsDay: text('follows_day'), // MON | TUE | WED | THU | FRI (nullable)
  scope: text('scope').notNull().default('COLLEGE'), // COLLEGE | SEMESTER | DEPARTMENT
  semester: integer('semester'),
  departmentId: integer('department_id').references(() => departments.id, { onDelete: 'cascade' }),
  reason: text('reason'),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});







