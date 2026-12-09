// Pure business logic for Mentor-Mentee allocation, Student Issues visibility,
// Student contact masking, and Student Faculty Room Directory scoping.

export interface MentorCandidate {
  facultyId: number;
  departmentId: number;
  fullName: string;
  active: boolean;
}

export interface StudentCandidate {
  userId: number;
  departmentId: number;
  sectionId: number | null;
  sectionName: string;
  semester: number;
  prn: string;
  fullName: string;
}

export interface AutoMentorGroup {
  mentorFacultyId: number;
  mentorName: string;
  studentUserIds: number[];
  sectionsCovered: string[];
}

export interface AutoMentorAllocationResult {
  groups: AutoMentorGroup[];
  unassignedStudentIds: number[];
  warnings: string[];
  mentorsUsed: number;
  minPerMentor: number;
  maxPerMentor: number;
}

/**
 * Auto-allocates students of a single department to department faculty mentors.
 * Rules:
 * - Sort students by section (semester + sectionName), then USN/PRN, then name.
 * - Pick fewest k mentors satisfying ceil(N / max) <= k <= floor(N / min) and k <= M.
 * - If N < min or constraints cannot be strictly satisfied, pick closest valid k and emit warnings.
 * - Split sorted list into k contiguous groups of balanced size so students in the same section stay together;
 *   sections are only mixed at boundaries when remainders are small.
 * - Strict same-department boundary: students and mentors from other departments are ignored.
 */
export function computeAutoMentorAllocation(params: {
  departmentId: number;
  students: StudentCandidate[];
  mentors: MentorCandidate[];
  mentorMin?: number;
  mentorMax?: number;
}): AutoMentorAllocationResult {
  const mentorMin = Math.max(1, Math.floor(params.mentorMin ?? 10));
  const mentorMax = Math.max(mentorMin, Math.floor(params.mentorMax ?? 15));

  const deptStudents = params.students
    .filter((s) => s.departmentId === params.departmentId)
    .sort((a, b) => {
      if (a.semester !== b.semester) return a.semester - b.semester;
      const secCmp = (a.sectionName || '').localeCompare(b.sectionName || '');
      if (secCmp !== 0) return secCmp;
      const prnCmp = (a.prn || '').localeCompare(b.prn || '');
      if (prnCmp !== 0) return prnCmp;
      return a.fullName.localeCompare(b.fullName);
    });

  const deptMentors = params.mentors
    .filter((m) => m.departmentId === params.departmentId && m.active)
    .sort((a, b) => a.facultyId - b.facultyId);

  const N = deptStudents.length;
  const M = deptMentors.length;
  const warnings: string[] = [];

  if (N === 0) {
    return {
      groups: [],
      unassignedStudentIds: [],
      warnings: ['No active students found in this department.'],
      mentorsUsed: 0,
      minPerMentor: mentorMin,
      maxPerMentor: mentorMax,
    };
  }

  if (M === 0) {
    return {
      groups: [],
      unassignedStudentIds: deptStudents.map((s) => s.userId),
      warnings: ['No active faculty mentors available in this department.'],
      mentorsUsed: 0,
      minPerMentor: mentorMin,
      maxPerMentor: mentorMax,
    };
  }

  const kLower = Math.ceil(N / mentorMax);
  const kUpper = Math.floor(N / mentorMin);

  let k: number;
  if (kLower <= kUpper && kLower <= M) {
    // Pick fewest k mentors within [ceil(N/max), floor(N/min)] and <= M
    k = Math.max(1, kLower);
  } else if (N < mentorMin) {
    k = 1;
    warnings.push(
      `Only ${N} student(s) in department — below configured minimum of ${mentorMin} mentees per mentor.`
    );
  } else if (kLower > M) {
    k = M;
    warnings.push(
      `Insufficient mentors (${M}) to stay within max ${mentorMax} mentees/mentor for ${N} students (average ${(N / M).toFixed(1)}/mentor).`
    );
  } else {
    // Edge gap where ceil(N/max) > floor(N/min), e.g., N=16..19 with [10,15]
    k = Math.min(M, kLower);
    warnings.push(
      `Cannot keep every group strictly within ${mentorMin}–${mentorMax} for ${N} students; distributed evenly across ${k} mentor(s).`
    );
  }

  const baseSize = Math.floor(N / k);
  const remainder = N % k;
  const selectedMentors = deptMentors.slice(0, k);
  const groups: AutoMentorGroup[] = [];

  let cursor = 0;
  for (let i = 0; i < k; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    const slice = deptStudents.slice(cursor, cursor + size);
    cursor += size;
    const mentor = selectedMentors[i];
    const sectionsCovered = Array.from(
      new Set(slice.map((s) => `Sem ${s.semester}-${s.sectionName || 'A'}`))
    );
    groups.push({
      mentorFacultyId: mentor.facultyId,
      mentorName: mentor.fullName,
      studentUserIds: slice.map((s) => s.userId),
      sectionsCovered,
    });
  }

  return {
    groups,
    unassignedStudentIds: [],
    warnings,
    mentorsUsed: groups.length,
    minPerMentor: mentorMin,
    maxPerMentor: mentorMax,
  };
}

/**
 * Suggests the best mentor in the same department for a newly joined student.
 * Prefers mentors who already handle the student's section and are below mentorMax,
 * otherwise picks the least-loaded mentor below mentorMax (or least-loaded overall with warning).
 */
export function suggestMentorForNewStudent(params: {
  departmentId: number;
  sectionId: number | null;
  mentors: Array<{
    facultyId: number;
    departmentId: number;
    fullName: string;
    active: boolean;
    currentCount: number;
    sectionIds: Array<number | null>;
  }>;
  mentorMax?: number;
}): {
  recommendedFacultyId: number | null;
  recommendedName: string | null;
  currentCount: number;
  exceedsMax: boolean;
  reason: string;
} {
  const maxLimit = Math.max(1, params.mentorMax ?? 15);
  const deptMentors = params.mentors.filter((m) => m.departmentId === params.departmentId && m.active);
  if (deptMentors.length === 0) {
    return {
      recommendedFacultyId: null,
      recommendedName: null,
      currentCount: 0,
      exceedsMax: false,
      reason: 'No active mentors in this department.',
    };
  }

  const underMax = deptMentors.filter((m) => m.currentCount < maxLimit);
  const pool = underMax.length > 0 ? underMax : deptMentors;

  const sorted = [...pool].sort((a, b) => {
    const aSameSec = params.sectionId !== null && a.sectionIds.includes(params.sectionId) ? 0 : 1;
    const bSameSec = params.sectionId !== null && b.sectionIds.includes(params.sectionId) ? 0 : 1;
    if (aSameSec !== bSameSec) return aSameSec - bSameSec;
    if (a.currentCount !== b.currentCount) return a.currentCount - b.currentCount;
    return a.facultyId - b.facultyId;
  });

  const best = sorted[0];
  const exceedsMax = best.currentCount >= maxLimit;
  const sameSection = params.sectionId !== null && best.sectionIds.includes(params.sectionId);
  const reason = exceedsMax
    ? `All department mentors are at/above ${maxLimit} mentees; ${best.fullName} has the lowest load (${best.currentCount}).`
    : sameSection
    ? `${best.fullName} already mentors students in this section (${best.currentCount}/${maxLimit}).`
    : `${best.fullName} has the lowest active mentee count (${best.currentCount}/${maxLimit}).`;

  return {
    recommendedFacultyId: best.facultyId,
    recommendedName: best.fullName,
    currentCount: best.currentCount,
    exceedsMax,
    reason,
  };
}

// ============================================================================
// STUDENT ISSUE PRIVACY & VISIBILITY RULES
// ============================================================================
export interface IssueVisibilityContext {
  viewerUserId: number;
  viewerRole: string;
  viewerDepartmentId: number | null;
  viewerFacultyId: number | null;
  issueStudentUserId: number;
  issueDepartmentId: number;
  studentMentorFacultyId: number | null;
  studentClassTeacherFacultyId: number | null;
}

/**
 * Private issue visibility rules:
 * - Student can see ONLY their own issues.
 * - Top admins (SUPER_ADMIN, COLLEGE_ADMIN, DEAN) can view all issues.
 * - HOD and DEPT_ADMIN can view issues of their OWN department only.
 * - Faculty can view ONLY if they are the student's active Mentor OR the student's section Class Teacher.
 * - Other faculty (including subject teachers), other students, and non-faculty NEVER see the issue.
 */
export function canViewStudentIssue(ctx: IssueVisibilityContext): boolean {
  if (ctx.viewerUserId === ctx.issueStudentUserId) return true;
  if (['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(ctx.viewerRole)) return true;
  if (['HOD', 'DEPT_ADMIN'].includes(ctx.viewerRole)) {
    return ctx.viewerDepartmentId !== null && ctx.viewerDepartmentId === ctx.issueDepartmentId;
  }
  if (ctx.viewerRole === 'FACULTY' && ctx.viewerFacultyId !== null) {
    return (
      ctx.viewerFacultyId === ctx.studentMentorFacultyId ||
      ctx.viewerFacultyId === ctx.studentClassTeacherFacultyId
    );
  }
  return false;
}

export const ESCALATION_CHAIN = ['MENTOR', 'CLASS_TEACHER', 'HOD', 'DEAN'] as const;
export type EscalationLevel = (typeof ESCALATION_CHAIN)[number];

export function getNextEscalationLevel(current: string): EscalationLevel | null {
  const idx = ESCALATION_CHAIN.indexOf(current as EscalationLevel);
  if (idx < 0) return 'CLASS_TEACHER';
  if (idx >= ESCALATION_CHAIN.length - 1) return null;
  return ESCALATION_CHAIN[idx + 1];
}

// ============================================================================
// STUDENT FACULTY ROOM DIRECTORY FILTERING
// ============================================================================
export interface DirectoryFacultyRecord {
  facultyId: number;
  fullName: string;
  designation: string;
  departmentId: number;
  departmentCode: string;
  email: string;
  phone: string | null;
  showPhoneToStudents: boolean;
  building: string | null;
  floor: string | null;
  cabinNumber: string | null;
  visitingHours: string | null;
}

export interface StudentDirectoryEntry {
  facultyId: number;
  fullName: string;
  designation: string;
  departmentCode: string;
  relationLabels: string[];
  email: string;
  phone: string | null;
  building: string | null;
  floor: string | null;
  cabinNumber: string | null;
  visitingHours: string | null;
}

/**
 * Filters faculty directory strictly for a STUDENT / CR:
 * - Includes ONLY the student's Class Teacher, active Mentor, and Subject Teachers of their own section.
 * - Exposes phone number ONLY for Class Teacher and Mentor, OR when the subject teacher explicitly enabled showPhoneToStudents.
 */
export function filterFacultyDirectoryForStudent(params: {
  allFaculty: DirectoryFacultyRecord[];
  classTeacherFacultyId: number | null;
  mentorFacultyId: number | null;
  subjectTeacherFacultyIds: number[];
}): StudentDirectoryEntry[] {
  const subjectSet = new Set(params.subjectTeacherFacultyIds);
  const result: StudentDirectoryEntry[] = [];

  for (const f of params.allFaculty) {
    const isCT = params.classTeacherFacultyId !== null && f.facultyId === params.classTeacherFacultyId;
    const isMentor = params.mentorFacultyId !== null && f.facultyId === params.mentorFacultyId;
    const isSubject = subjectSet.has(f.facultyId);

    if (!isCT && !isMentor && !isSubject) continue;

    const relationLabels: string[] = [];
    if (isCT) relationLabels.push('Class Teacher');
    if (isMentor) relationLabels.push('Mentor');
    if (isSubject) relationLabels.push('Subject Teacher');

    const allowPhone = isCT || isMentor || Boolean(f.showPhoneToStudents);

    result.push({
      facultyId: f.facultyId,
      fullName: f.fullName,
      designation: f.designation,
      departmentCode: f.departmentCode,
      relationLabels,
      email: f.email,
      phone: allowPhone ? f.phone : null,
      building: f.building,
      floor: f.floor,
      cabinNumber: f.cabinNumber,
      visitingHours: f.visitingHours,
    });
  }

  return result.sort((a, b) => {
    const rank = (labels: string[]) =>
      labels.includes('Class Teacher') ? 0 : labels.includes('Mentor') ? 1 : 2;
    const rDiff = rank(a.relationLabels) - rank(b.relationLabels);
    if (rDiff !== 0) return rDiff;
    return a.fullName.localeCompare(b.fullName);
  });
}

/**
 * Masks student contact info according to viewer relationship:
 * - Admin, Mentor, and Class Teacher see phone & guardianPhone.
 * - Subject teachers see only name/USN/section (no phone/guardianPhone).
 * - Students never see other students' contact details.
 */
export function filterStudentContactForViewer(params: {
  viewerRole: string;
  viewerUserId: number;
  isMentorOrClassTeacher: boolean;
  student: {
    userId: number;
    fullName: string;
    prn: string | null;
    sectionName: string | null;
    email: string;
    phone: string | null;
    guardianName: string | null;
    guardianPhone: string | null;
  };
}) {
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'HOD', 'DEPT_ADMIN'].includes(params.viewerRole);
  const isSelf = params.viewerUserId === params.student.userId;
  const canSeePhones = isAdmin || isSelf || params.isMentorOrClassTeacher;
  const canSeeEmail = isAdmin || isSelf || params.isMentorOrClassTeacher;

  return {
    userId: params.student.userId,
    fullName: params.student.fullName,
    prn: params.student.prn,
    sectionName: params.student.sectionName,
    email: canSeeEmail ? params.student.email : null,
    phone: canSeePhones ? params.student.phone : null,
    guardianName: canSeePhones ? params.student.guardianName : null,
    guardianPhone: canSeePhones ? params.student.guardianPhone : null,
  };
}
