export type UserRole =
  | 'SUPER_ADMIN'
  | 'COLLEGE_ADMIN'
  | 'DEAN'
  | 'DEPT_ADMIN'
  | 'HOD'
  | 'FACULTY'
  | 'NON_FACULTY'
  | 'CR'
  | 'STUDENT';

export type AccountStatus =
  | 'ACTIVE'
  | 'PENDING_APPROVAL'
  | 'DISABLED'
  | 'TRANSFERRED_OUT'
  | 'PASSED_OUT'
  | 'SUSPENDED';

export interface AuthUser {
  id: number;
  uid: string | null;
  prn: string | null;
  employeeId?: string | null;
  email: string;
  fullName: string;
  dob?: string | null;
  fatherName?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
  role: UserRole;
  authorizedRoles?: UserRole[];
  departmentId: number | null;
  joiningYear?: number | null;
  yearOfStudy?: number | null;
  academicReviewStatus?: 'VALID' | 'COMPLETION_REVIEW' | 'ADMIN_REVIEW' | 'OVERRIDDEN' | 'UNPARSED' | null;
  semester: number | null;
  sectionId: number | null;
  labBatch: string | null;
  academicYear: string | null;
  mustResetPassword: boolean;
  tempPasswordExpiresAt?: string | null;
  usingDefaultPassword?: boolean;
  passwordNotSet?: boolean;
  facultyVerified?: boolean;
  isBasicFaculty?: boolean;
  active?: boolean;
  accountStatus?: AccountStatus;
  disabledReason?: string | null;
  disabledEffectiveDate?: string | null;
  lastLoginAt?: string | null;
  isDemo: boolean;
  phone?: string | null;
  designation?: string | null;
  preferences: {
    theme?: 'light' | 'dark' | 'system';
    notifications?: {
      timetableChanges?: boolean;
      events?: boolean;
      announcements?: boolean;
      emailNotifications?: boolean;
    };
    defaultCalendarView?: string;
    capabilities?: {
      canManageEvents?: boolean;
    };
  };
}

export interface UserProfileDetails {
  id: number;
  email: string;
  employeeId: string | null;
  prn: string | null;
  role: UserRole;
  accountStatus: AccountStatus;
  lastLoginAt: string | null;
  academicYear: string | null;
  departmentId: number | null;
  sectionId: number | null;
  fullName: string;
  designation: string | null;
  dob: string | null;
  gender: string | null;
  fatherName: string | null;
  phone: string | null;
  personalEmail: string | null;
  address: string | null;
  bloodGroup: string | null;
  emergencyContact: string | null;
  qualification: string | null;
  specialization: string | null;
  experienceYears: number | null;
  joiningDate: string | null;
  bio: string | null;
  profilePhotoData: string | null;
  completion: {
    completed: number;
    total: number;
    percentage: number;
  };
}

export interface ManagedUser {
  id: number;
  prn: string | null;
  employeeId?: string | null;
  email: string;
  fullName: string;
  dob?: string | null;
  fatherName?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
  role: UserRole;
  authorizedRoles?: UserRole[];
  departmentId: number | null;
  joiningYear?: number | null;
  yearOfStudy?: number | null;
  academicReviewStatus?: 'VALID' | 'COMPLETION_REVIEW' | 'ADMIN_REVIEW' | 'OVERRIDDEN' | 'UNPARSED' | null;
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
  } | null;
  semester: number | null;
  sectionId: number | null;
  labBatch: string | null;
  academicYear: string | null;
  phone?: string | null;
  designation?: string | null;
  facultyId?: number | null;
  facultyCode?: string | null;
  maxWeeklyHours?: number | null;
  assignedRoom?: FacultyRoomSummary | null;
  assignedHours?: number;
  assignedSubjects?: string[];
  assignedSections?: string[];
  canManageEvents?: boolean;
  mustResetPassword?: boolean;
  tempPasswordExpiresAt?: string | null;
  usingDefaultPassword?: boolean;
  passwordNotSet?: boolean;
  facultyVerified?: boolean;
  isBasicFaculty?: boolean;
  needsBranchAssignment?: boolean;
  active: boolean;
  accountStatus?: AccountStatus;
  disabledReason?: string | null;
  disabledEffectiveDate?: string | null;
  lastLoginAt?: string | null;
  isDemo: boolean;
  googleLinked?: boolean;
  pendingOnboarding?: {
    suggestedBatch?: string | null;
    suggestedBranch?: string | null;
    suggestedSerial?: string | null;
    isStudentPattern?: boolean;
    needsAdminReview?: boolean;
    needsBranchAssignment?: boolean;
    reviewReason?: string | null;
    prn?: string | null;
    joiningYear?: number | null;
    branchCode?: string | null;
    departmentCode?: string | null;
    branchLabel?: string | null;
    emailDerived?: boolean;
    adminEdited?: boolean;
    verified?: boolean;
    approved?: boolean;
    source?: string;
    createdAt?: string;
    approvedAt?: string;
    approvedBy?: number;
  } | null;
  createdAt?: string;
}

export interface FacultyRoomSummary {
  allocationId: number;
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string;
  departmentId: number | null;
  departmentCode: string | null;
  departmentName: string | null;
  roomType: string;
  capacity: number;
  facilities: string[];
  allocationType: string;
  allocationDate: string;
  reason?: string;
}

export interface AutoRoomAllocationResult {
  allocated: boolean;
  allocationType?: 'AUTOMATIC' | 'MANUAL';
  reason?: string;
  facultyId: number;
  facultyName: string;
  departmentName: string;
  room?: {
    id: number;
    roomNumber: string;
    building: string;
    floor: string;
    roomType: string;
    departmentId: number | null;
    departmentName: string | null;
    capacity: number;
    facilities: string[];
  };
  allocationId?: number;
  allocationDate?: string;
  confirmationMessage?: string;
  alertMessage?: string;
  otherAvailableRooms: Array<{
    id: number;
    roomNumber: string;
    building: string;
    floor: string;
    roomType: string;
    departmentId: number | null;
    departmentCode: string | null;
    departmentName: string | null;
    capacity: number;
    facilities: string[];
  }>;
}

export interface BrandingConfig {
  institutionName: string;
  shortName: string;
  city: string;
  productName: string;
  logoUrl: string;
  pilotBannerText?: string;
}

export interface Department {
  id: number;
  code: string;
  name: string;
  hodName: string;
  building: string;
  officeRoom?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  description?: string | null;
  logoIcon?: string | null;
  isBlockVerified?: boolean;
  intake?: number | null;
  establishedYear?: number | null;
  active: boolean;
  isDemo: boolean;
}

export interface BuildingFloorItem {
  id: number;
  buildingId: number;
  name: string;
  levelOrder: number;
  active: boolean;
  roomCount?: number;
}

export interface UnassignedRoomGroup {
  buildingName: string;
  roomCount: number;
  rooms: Room[];
}

export interface BuildingItem {
  id: number;
  code: string;
  name: string;
  description?: string | null;
  floors: number;
  roomCount?: number;
  active: boolean;
  floorsList?: BuildingFloorItem[];
  homeDepartmentIds?: number[];
  departments?: Array<{ departmentId: number; departmentCode: string; departmentName: string; accessType: string }>;
}

export interface Section {
  id: number;
  departmentId: number;
  departmentCode?: string;
  semester: number;
  name: string;
  timingGroup: 'A' | 'B';
  studentCount: number;
  labBatches: string[];
  academicYear: string;
  classTeacherId?: number | null;
  classTeacherName?: string | null;
  homeRoomId?: number | null;
  homeRoomNumber?: string | null;
  homeRoomBuilding?: string | null;
  active: boolean;
}

export interface Subject {
  id: number;
  code: string;
  name: string;
  departmentId: number;
  semester: number;
  credits: number;
  weeklyTheoryHours: number;
  weeklyLabHours: number;
  weeklyTutorialHours: number;
  requiredRoomType: string;
  consecutivePeriods: number;
  labBatchSplit: boolean;
}

export interface FacultyConsultationSlot {
  day: string;
  startTime: string;
  endTime: string;
  mode?: string;
  note?: string;
}

export interface FacultyProfile {
  id: number;
  userId: number | null;
  facultyCode: string;
  fullName: string;
  email: string;
  departmentId: number;
  designation: string;
  qualification: string | null;
  photoUrl?: string | null;
  dateOfJoining?: string | null;
  experienceYears?: number | null;
  specialization?: string | null;
  consultationHours?: FacultyConsultationSlot[];
  personalAvailabilityNote?: string | null;
  availabilityStatus?: string;
  showEmailPublic?: boolean;
  showPhoneToStudents?: boolean;
  eligibleSubjectIds: number[];
  labCapabilities: string[];
  maxWeeklyHours: number;
  maxDailyHours: number;
  maxSubjects: number;
  crossDepartmentAllowed: boolean;
  availability: Record<string, number[]>;
  status: string;
  isDemo: boolean;
  assignedRoom?: FacultyRoomSummary | null;
}

export interface RoomUsageCounts {
  timetableEntries: number;
  bookings: number;
  facultyAllocations: number;
  sectionHomeRooms: number;
  examSchedules: number;
  examSeatAssignments: number;
}

export interface Room {
  id: number;
  roomNumber: string;
  name?: string | null;
  buildingId?: number | null;
  floorId?: number | null;
  building: string;
  floor: string;
  departmentId: number | null;
  departmentCode?: string | null;
  departmentName?: string | null;
  roomType: string;
  capacity: number;
  equipment: string[];
  labDesignation: string | null;
  restrictions: string | null;
  status?: string;
  notes?: string | null;
  active: boolean;
  isAutoSchedulable?: boolean;
  usage?: RoomUsageCounts;
}

export interface TimingSlot {
  index: number;
  label: string;
  startTime: string;
  endTime: string;
  isBreak?: boolean;
  breakType?: 'MORNING' | 'LUNCH';
}

export interface TimingConfig {
  id: number;
  groupName: 'A' | 'B';
  label: string;
  applicableSemesters: number[];
  startTime: string;
  endTime: string;
  morningBreakStart: string;
  morningBreakEnd: string;
  lunchStart: string;
  lunchEnd: string;
  periodDurationMinutes: number;
  workingDays: string[];
  saturdayEnabled: boolean;
  saturdayEndTime: string;
  allowBreakOverride: boolean;
  slots: TimingSlot[];
}

export interface TimetableEntry {
  id: number;
  departmentId: number;
  semester: number;
  sectionId: number;
  labBatch: string | null;
  dayOfWeek: string;
  slotIndex: number;
  startTime: string;
  endTime: string;
  durationSlots: number;
  entryType: string;
  subjectId: number | null;
  facultyId: number | null;
  roomId: number | null;
  title: string;
  notes: string | null;
  isLocked: boolean;
  isCancelled: boolean;
  substitutionReason: string | null;
  specificDate?: string | null;
  subjectCode?: string | null;
  subjectName?: string | null;
  facultyName?: string;
  roomNumber?: string;
  roomBuilding?: string;
  sectionName?: string;
  timingGroup?: string;
  departmentCode?: string;
  facultyCabin?: string | null;
  labInstructors?: Array<{ facultyId: number; fullName: string; role: string; cabin?: string | null }>;
}

export interface CalendarDayOverride {
  id: number;
  academicYear: string;
  date: string;
  kind: 'HOLIDAY' | 'WORKING_AS';
  followsDay: 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | null;
  scope: 'COLLEGE' | 'SEMESTER' | 'DEPARTMENT';
  semester: number | null;
  departmentId: number | null;
  reason: string | null;
  createdBy?: number | null;
  createdAt?: string;
}

export interface ConflictItem {
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
  dayOfWeek?: string;
  slotIndex?: number;
  entryIds?: number[];
  facultyId?: number;
  roomId?: number;
}

export interface EventAttachmentMeta {
  id: number;
  attachmentUid: string;
  eventId: number;
  kind: 'BROCHURE' | 'PPT' | 'PDF' | 'POSTER' | 'DOCUMENT' | string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface CampusEvent {
  id: number;
  title: string;
  description: string;
  organizer: string;
  category: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  venueBlock?: string | null;
  venueRoomNumber?: string | null;
  registrationDeadline: string | null;
  registrationUrl: string | null;
  eligibility: string | null;
  targetAudience: string | null;
  departmentId: number | null;
  departmentCode?: string | null;
  departmentName?: string | null;
  semester: number | null;
  sectionId?: number | null;
  bannerUrl: string | null;
  contactInfo: string | null;
  howToApply?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  completedAt?: string | null;
  archivedAt?: string | null;
  attachments?: EventAttachmentMeta[];
  status: string; // UPCOMING | ONGOING | COMPLETED | ARCHIVED | CANCELLED | PENDING_APPROVAL | REJECTED
  isFeatured: boolean;
  showOnTimetable: boolean;
  isDemo: boolean;
  createdBy?: number | null;
  createdByName?: string | null;
  registrationCount?: number;
  isRegistered?: boolean;
  isSaved?: boolean;
}

export interface NotificationItem {
  id: number;
  category: string;
  priority: string;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
  isRead: boolean;
  requiresAck?: boolean;
  acknowledgedByMe?: boolean;
  acknowledgmentCount?: number;
  isDemo: boolean;
  createdAt: string;
}

export interface RequestHistoryEntry {
  action: string;
  status: string;
  actorName: string;
  actorRole: string;
  remarks?: string;
  timestamp: string;
}

export type RequestStatus =
  | 'SUBMITTED'
  | 'PENDING'
  | 'PENDING_REVIEW'
  | 'INFO_REQUESTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'RESOLVED';

export interface ChangeRequestItem {
  id: number;
  requesterId: number;
  requesterName?: string;
  requesterEmail?: string;
  requesterPrn?: string | null;
  requesterRole: string;
  requestType: string;
  departmentId: number | null;
  sectionId: number | null;
  title: string;
  description: string;
  proposedChanges?: {
    newPhone?: string;
    oldPhone?: string | null;
    priority?: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
    assignedReviewerId?: number | null;
    assignedReviewerName?: string | null;
    assignedReviewerRole?: string | null;
    history?: RequestHistoryEntry[];
    [key: string]: unknown;
  };
  impactSummary: string | null;
  status: RequestStatus;
  reviewNotes: string | null;
  assignedReviewerId?: number | null;
  assignedReviewerName?: string | null;
  assignedReviewerRole?: string | null;
  priority?: string;
  history?: RequestHistoryEntry[];
  createdAt: string;
  updatedAt?: string;
}

export type RequestRoutingConfig = Record<string, string>;

export interface ReferenceData {
  departments: Department[];
  academicYears: Array<{
    id: number;
    label: string;
    startDate: string;
    endDate: string;
    currentTerm?: 'ODD' | 'EVEN';
    isCurrent: boolean;
  }>;
  sections: Section[];
  subjects: Subject[];
  rooms: Room[];
  timings: TimingConfig[];
  faculty: FacultyProfile[];
}

export type LoginPortal = 'STUDENT_CR' | 'FACULTY' | 'NON_FACULTY' | 'ADMIN';

export interface FacultyAvailabilityResult {
  facultyId: number;
  userId: number | null;
  fullName: string;
  email: string;
  departmentId: number;
  departmentCode: string;
  departmentName: string;
  designation: string;
  subjectsHandled: string[];
  teachesMySection: boolean;
  status: 'FREE' | 'IN_CLASS' | 'BUSY' | 'UNKNOWN';
  statusLabel: string;
  currentActivity: string | null;
  availableTimeSlots: Array<{ startTime: string; endTime: string; label: string }>;
  nextClass: { title: string; startTime: string; endTime: string; roomNumber: string; sectionLabel: string } | null;
  location: string | null;
  disclaimer: string;
}

export interface RoomAvailabilityResult {
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string;
  roomType: string;
  capacity: number;
  equipment: string[];
  status: 'AVAILABLE' | 'OCCUPIED' | 'BOOKED' | 'EVENT' | 'MAINTENANCE' | 'UNVERIFIED';
  statusLabel: string;
  availableTime: string;
  currentConflict: string | null;
  nextBooking: { label: string; startTime: string; endTime: string } | null;
  restrictions: string | null;
}

export interface RoomBookingItem {
  id: number;
  roomId: number;
  roomNumber?: string;
  building?: string;
  requesterId: number;
  requesterName?: string;
  requesterPrn?: string | null;
  requesterRole: string;
  purpose: string;
  title: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  attendeeCount: number;
  notes: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNotes: string | null;
  createdAt: string;
}

export interface PersonalCalendarEvent {
  id: number;
  userId: number;
  title: string;
  description: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  category: string;
  color: string;
  reminderMinutes: number | null;
  recurrence: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  notes: string;
  sourceType: 'PERSONAL' | 'OFFICIAL_TIMETABLE' | 'OFFICIAL_EVENT';
  sourceId: number | null;
  createdAt: string;
}

export interface ClaimDocumentMeta {
  id: string;
  docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

export type EventClaimStatus =
  | 'SUBMITTED'
  | 'PENDING_VERIFICATION'
  | 'INFO_REQUESTED'
  | 'VERIFIED'
  | 'APPROVED'
  | 'REJECTED'
  | 'RESOLVED';

export interface EventParticipationClaim {
  id: number;
  studentUserId: number;
  studentName?: string;
  studentPrn?: string | null;
  studentEmail?: string;
  departmentId: number | null;
  departmentCode?: string | null;
  sectionId: number | null;
  sectionLabel?: string | null;
  eventName: string;
  organizer: string;
  eventCategory: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  participationType: string;
  teamName: string | null;
  facultyCoordinatorId: number | null;
  facultyCoordinatorName: string | null;
  description: string;
  assignedReviewerId: number | null;
  assignedReviewerName?: string | null;
  status: EventClaimStatus;
  reviewerRemarks: string | null;
  documents: ClaimDocumentMeta[];
  history: RequestHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface AcademicCalendarBlock {
  id: number;
  academicYear: string;
  title: string;
  blockType: 'HOLIDAY' | 'EXAM_WEEK' | 'EVENT_BLOCK';
  startDate: string;
  endDate: string;
  departmentId: number | null;
  departmentCode?: string | null;
  affectsAll: boolean;
  description: string | null;
  createdAt: string;
}

export interface FacultyLeaveRequestItem {
  id: number;
  facultyId: number;
  facultyName: string;
  facultyCode: string;
  departmentCode: string;
  userId: number | null;
  startDate: string;
  endDate: string;
  leaveType: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  substituteAssignments: Array<{
    entryId: number;
    dayOfWeek: string;
    slotIndex: number;
    sectionId: number;
    sectionLabel: string;
    subjectTitle: string;
    substituteFacultyId: number;
    substituteFacultyName: string;
  }>;
  reviewedByName?: string | null;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubjectModuleItem {
  id: number;
  subjectId: number;
  moduleNo: number;
  title: string;
  hoursAllotted: number;
  hoursCompleted: number;
  classType: 'LECTURE' | 'LAB' | 'TUTORIAL' | string;
  facultyId: number | null;
  facultyName?: string | null;
  completedBy?: number | null;
  completedAt?: string | null;
}

export interface SubjectAllotmentItem {
  id: number;
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  departmentId: number;
  departmentCode: string;
  semester: number;
  academicYear: string;
  facultyId: number | null;
  facultyName: string | null;
  totalHours: number;
  weeklyHours: number;
  weeklyLectureHours: number;
  weeklyLabHours: number;
  weeklyTutorialHours: number;
  sectionsList: string[];
  labBatches: string[];
  examWindows: Array<{ type: string; label: string; startDate: string; endDate: string }>;
  modules: SubjectModuleItem[];
  plannedModuleHours: number;
  completedHours: number;
  remainingHours: number;
  completionPct: number;
}

export interface ExamBlockSummaryItem {
  building: string;
  roomRange: string;
  roomCount: number;
  totalSeats: number;
}

export interface ExamSeatAllocationRoom {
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
}

export interface ExamSeatSlipItem {
  id?: number;
  examScheduleId?: number;
  studentUserId: number | null;
  studentName: string;
  prn: string;
  sectionId: number | null;
  sectionName: string;
  subjectCode: string;
  subjectName: string;
  building: string;
  floor?: string;
  roomId: number | null;
  roomNumber: string;
  seatNumber: string;
  seatIndex: number;
  invigilatorFacultyId: number | null;
  invigilatorName: string;
}

export interface StudentExamSeatInfo {
  building: string;
  floor?: string;
  roomNumber: string;
  seatNumber: string | null;
  seatRange?: string | null;
  prn: string;
  studentName: string;
  sectionName: string;
  invigilatorName?: string | null;
}

export interface ExamRoomPlanItem {
  id: number;
  departmentId: number;
  departmentCode?: string;
  departmentName?: string;
  yearOrSemester: string;
  examType: 'CCE' | 'SEE' | 'ALL' | string;
  buildingId: number | null;
  buildingName: string;
  floor: string;
  roomFrom: number | null;
  roomTo: number | null;
  explicitRoomIds: number[];
  priority: number;
  active: boolean;
}

export interface ExamScheduleItem {
  id: number;
  examType: 'CIE' | 'CCE' | 'SEE' | 'CLASS_TEST' | 'EVENT' | string;
  testLabel: string;
  departmentId: number | null;
  departmentCode?: string | null;
  semester: number | null;
  sectionId: number | null;
  sectionLabel?: string | null;
  subjectId: number | null;
  subjectCode?: string | null;
  subjectName?: string | null;
  title: string;
  examDate: string;
  session: string;
  startTime: string;
  endTime: string;
  roomId: number | null;
  roomNumber?: string | null;
  blockName?: string | null;
  invigilatorFacultyId: number | null;
  invigilatorName?: string | null;
  seatAllocations: ExamSeatAllocationRoom[];
  instructions?: string | null;
  blockPriority?: string[];
  roomSeatOverrides?: Record<string, number>;
  avoidSameSubjectAdjacent?: boolean;
  blockSummary?: ExamBlockSummaryItem[];
  reminder1dSentAt?: string | null;
  reminderMorningSentAt?: string | null;
  mySeat?: StudentExamSeatInfo | null;
  isInvigilator?: boolean;
  canViewSeating?: boolean;
  seatRange?: string | null;
  notes?: string | null;
  status: string;
  createdAt: string;
}

export interface ExamAutofillPreviewResponse {
  totalStudents: number;
  totalAllocated: number;
  totalAvailableCapacity: number;
  shortfall: number;
  warning: string | null;
  avoidSameSubjectAdjacent: boolean;
  usedFallbackPlaceholders: boolean;
  seatAllocations: ExamSeatAllocationRoom[];
  blockSummary: ExamBlockSummaryItem[];
  seatSlips: ExamSeatSlipItem[];
  skippedBusyRooms: Array<{ roomId: number; roomNumber: string; building: string; floor?: string | null; reason: string }>;
  outsidePreferredBlockRooms?: string[];
  settingsUsed?: {
    minSeatsPerRoom: number;
    maxSeatsPerRoom: number;
    invigilatorsPerRoom: number;
    includeLabs: boolean;
  };
}

export interface ExamDeliveryLogItem {
  id: number;
  examScheduleId: number | null;
  examTitle?: string | null;
  examDate?: string | null;
  testLabel?: string | null;
  eventKind: 'PUBLISHED' | 'UPDATED' | 'REMINDER_1D' | 'REMINDER_MORNING' | 'CANCELLED' | string;
  recipientUserId: number | null;
  recipientName: string;
  recipientRole: string;
  recipientPrn: string | null;
  recipientEmail: string | null;
  channel: 'IN_APP' | 'EMAIL' | string;
  status: 'SENT' | 'FAILED' | 'SKIPPED' | string;
  reason: string | null;
  subjectLine: string | null;
  createdAt: string;
}

export interface FreeStudyRoomItem {
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string;
  roomType: string;
  capacity: number;
  equipment: string[];
  freeUntil: string;
  freeDurationMinutes: number | null;
  nextActivity: { label: string; startTime: string; endTime: string } | null;
  isDedicatedStudyRoom: boolean;
  restrictions: string | null;
}

export interface PromotionRulesConfig {
  minInternalMarks: number;
  maxAllowedBacklogs: number;
}

export interface StudentBacklogSubject {
  subjectId?: number | null;
  subjectCode: string;
  subjectName: string;
  semester: number;
  cleared: boolean;
  clearedInYear?: string | null;
}

export type PromotionOutcome =
  | 'PROMOTED'
  | 'PROMOTED_WITH_BACKLOGS'
  | 'DETAINED'
  | 'WITHHELD'
  | 'GRADUATED';

export interface PromotionStudentPreview {
  userId: number;
  fullName: string;
  prn: string | null;
  email: string;
  currentSemester: number;
  currentSectionId: number | null;
  currentSectionName: string;
  internalMarksAvg: number;
  backlogSubjects: StudentBacklogSubject[];
  backlogCount: number;
  autoOutcome: PromotionOutcome;
  finalOutcome: PromotionOutcome;
  manualOverride: boolean;
  overrideReason: string | null;
  reasons: string[];
  targetSemester: number;
  targetSectionName: string;
  targetAcademicYear: string;
}

export interface PromotionRunItem {
  id: number;
  departmentId: number;
  departmentCode?: string;
  departmentName?: string;
  fromSemester: number;
  toSemester: number;
  academicYear: string;
  nextAcademicYear: string;
  rulesSnapshot: PromotionRulesConfig;
  summary: {
    total: number;
    promoted: number;
    promotedWithBacklogs: number;
    detained: number;
    withheld: number;
    graduated: number;
  };
  status: 'APPLIED' | 'UNDONE' | string;
  executedByName?: string | null;
  executedAt: string;
  undoneByName?: string | null;
  undoneAt?: string | null;
  canUndo?: boolean;
}

export interface StudentAcademicRecordItem {
  id: number;
  studentUserId: number;
  departmentId: number | null;
  departmentCode?: string | null;
  academicYear: string;
  semester: number;
  sectionId: number | null;
  sectionName: string | null;
  internalMarksAvg: number;
  subjectMarks: Array<{
    subjectId?: number | null;
    subjectCode: string;
    subjectName: string;
    internalMarks: number;
    maxMarks: number;
    passed: boolean;
    isBacklog: boolean;
  }>;
  backlogSubjects: StudentBacklogSubject[];
  outcome: string;
  overrideOutcome: string | null;
  overrideReason: string | null;
  promotionRunId: number | null;
  recordedAt: string;
}

export interface DepartmentFacultyCardItem {
  id: number;
  userId: number | null;
  facultyCode: string;
  employeeId: string | null;
  fullName: string;
  email: string | null;
  showEmailPublic: boolean;
  departmentId: number;
  departmentCode: string;
  departmentName: string;
  departmentBlock: string;
  designation: string;
  qualification: string | null;
  photoUrl: string | null;
  dateOfJoining: string | null;
  experienceYears: number | null;
  specialization: string | null;
  consultationHours: FacultyConsultationSlot[];
  personalAvailabilityNote: string | null;
  availabilityStatus: string;
  status: string;
  assignedRoom: FacultyRoomSummary | null;
  subjectsTeaching: Array<{
    subjectId: number;
    code: string;
    name: string;
    semester: number;
    sectionNames: string[];
    types: string[];
  }>;
  semestersAssigned: number[];
  sectionsAssigned: string[];
  classesHandledCount: number;
}

export interface DepartmentDetailsPayload {
  department: Department;
  stats: {
    facultyCount: number;
    studentCount: number;
    subjectCount: number;
    sectionCount: number;
    eventCount: number;
  };
  faculty: DepartmentFacultyCardItem[];
  subjects: Subject[];
  sections: Section[];
  events: CampusEvent[];
}

export interface FacultyDetailedProfile {
  faculty: DepartmentFacultyCardItem & {
    departmentOfficeRoom: string | null;
    maxWeeklyHours: number;
    maxDailyHours: number;
    maxSubjects: number;
  };
  teachingAssignments: Array<{
    subjectId: number | null;
    subjectCode: string;
    subjectName: string;
    semester: number;
    sectionId: number;
    sectionLabel: string;
    theorySlots: number;
    labSlots: number;
    tutorialSlots: number;
    totalSlots: number;
  }>;
  weeklyTimetable: TimetableEntry[];
  todayDayCode: string;
  todaySchedule: TimetableEntry[];
  upcomingClasses: TimetableEntry[];
  currentTimetableStatus: 'IN_CLASS' | 'NO_CLASS_SCHEDULED';
  currentClassTitle: string | null;
  canEditAvailability: boolean;
  canEditProfile: boolean;
}

export interface DoubtResponseItem {
  id: number;
  doubtId: number;
  senderUserId: number;
  senderName: string;
  senderRole: string;
  message: string;
  responseType: string;
  createdAt: string;
}

export interface StudentDoubtRequest {
  id: number;
  studentUserId: number;
  studentName: string;
  studentPrn: string | null;
  studentEmail: string;
  facultyId: number;
  facultyName: string;
  facultyDesignation: string;
  facultyCode: string;
  departmentId: number | null;
  departmentCode: string | null;
  departmentName: string | null;
  semester: number | null;
  sectionId: number | null;
  sectionLabel: string | null;
  subjectId: number | null;
  subjectCode: string | null;
  subjectName: string | null;
  title: string;
  description: string;
  consultationMethod: 'FACE_TO_FACE' | 'ONLINE' | 'EMAIL' | string;
  preferredDate: string | null;
  preferredTime: string | null;
  suggestedDate: string | null;
  suggestedTime: string | null;
  status: 'SUBMITTED' | 'PENDING' | 'ACCEPTED' | 'TIME_SUGGESTED' | 'ANSWERED' | 'RESOLVED' | 'REJECTED' | string;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
  responses: DoubtResponseItem[];
}

export interface FacultyMeetingParticipantItem {
  id: number;
  meetingId: number;
  facultyId: number;
  userId: number | null;
  facultyName: string;
  facultyCode: string;
  designation: string;
  departmentCode: string;
  responseStatus: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'TIME_SUGGESTED' | string;
  suggestedDate: string | null;
  suggestedStartTime: string | null;
  suggestedEndTime: string | null;
  responseNote: string | null;
  respondedAt: string | null;
}

export interface FacultyMeetingItem {
  id: number;
  organizerUserId: number;
  organizerName: string;
  organizerFacultyId: number | null;
  departmentId: number | null;
  departmentCode: string | null;
  departmentName: string | null;
  title: string;
  description: string;
  meetingType: string;
  meetingDate: string;
  startTime: string;
  endTime: string;
  preferredLocation: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  participants: FacultyMeetingParticipantItem[];
  isOrganizer: boolean;
  myParticipant: FacultyMeetingParticipantItem | null;
}

export type TimetableExportFormat = 'pdf' | 'xlsx' | 'csv';
export type TimetableExportScope =
  | 'COLLEGE'
  | 'DEPARTMENT'
  | 'SEMESTER'
  | 'SECTION'
  | 'FACULTY'
  | 'SUBJECT'
  | 'ROOM'
  | 'MY_CLASS'
  | 'MY_SECTION'
  | 'MY_PERSONAL'
  | 'MY_TEACHING';

export interface FacultyContactCard {
  facultyId: number;
  fullName: string;
  designation: string;
  email: string | null;
  phone: string | null;
  cabin: string | null;
  building: string | null;
  floor: string | null;
  visitingHours?: string | null;
}

export interface StudentAcademicProfilePayload {
  classTeacher: FacultyContactCard | null;
  mentor: FacultyContactCard | null;
  sectionLabel: string | null;
  semester: number | null;
  homeRoom: { roomNumber: string; building: string; floor: string } | null;
  subjects: Array<{
    subjectId: number;
    code: string;
    name: string;
    credits: number;
    type: 'Theory' | 'Lab' | 'Theory + Lab' | string;
    facultyName: string;
    facultyEmail: string | null;
    facultyCabin: string | null;
  }>;
  totalCredits: number;
}

export type MyStudentRow = FacultyMyStudentRow;

export interface FacultyMyStudentRow {
  userId: number;
  prn: string | null;
  fullName: string;
  email: string;
  phone: string | null;
  guardianName: string | null;
  guardianPhone: string | null;
  departmentCode?: string | null;
  semester: number | null;
  sectionId: number | null;
  sectionName: string | null;
  classTeacherName: string | null;
  mentorName: string | null;
  openIssuesCount: number;
  lastMeetingDate: string | null;
  relation?: 'CLASS' | 'MENTEE' | 'BOTH';
}

export interface StudentIssueUpdateItem {
  id: number;
  issueId: number;
  actorUserId: number;
  actorRole: string;
  actorName: string;
  action: string;
  note: string;
  statusFrom: string | null;
  statusTo: string | null;
  escalatedToRole: string | null;
  createdAt: string;
}

export interface StudentIssueItem {
  id: number;
  studentUserId: number;
  studentName?: string;
  studentPrn?: string | null;
  sectionName?: string | null;
  sectionLabel?: string | null;
  departmentId: number | null;
  departmentCode?: string | null;
  raisedByUserId: number;
  raisedByRole: string;
  category: 'ACADEMIC' | 'FINANCIAL' | 'PERSONAL' | 'TRANSPORT_HOSTEL' | 'OTHER' | string;
  title: string;
  details: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'ESCALATED' | 'RESOLVED' | string;
  visibility: string;
  escalatedToRole: string | null;
  nextEscalationRole?: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  updates?: StudentIssueUpdateItem[];
}

export interface MentorMeetingItem {
  id: number;
  mentorFacultyId: number;
  mentorName?: string;
  departmentId: number | null;
  academicYear: string;
  meetingDate: string;
  mode: 'IN_PERSON' | 'ONLINE' | 'PHONE' | string;
  topics: string;
  actionItems: string;
  menteeUserIds: number[];
  menteeNames?: string[];
  mentees?: Array<{ userId: number; fullName: string; prn: string }>;
  notes: string;
  createdAt: string;
}

export type NavSection =
  | 'dashboard'
  | 'timetable'
  | 'my_exams'
  | 'freetime'
  | 'study_rooms'
  | 'builder'
  | 'scheduler'
  | 'compliance'
  | 'versions'
  | 'conflicts'
  | 'leaves'
  | 'academic_setup'
  | 'promotion'
  | 'events'
  | 'calendar'
  | 'claims'
  | 'my_students'
  | 'mentors'
  | 'issues'
  | 'users'
  | 'faculty'
  | 'faculty_rooms'
  | 'academics'
  | 'rooms'
  | 'doubts'
  | 'meetings'
  | 'requests'
  | 'notifications'
  | 'reports'
  | 'permissions'
  | 'backup'
  | 'import'
  | 'audit'
  | 'assistant'
  | 'profile'
  | 'settings';





