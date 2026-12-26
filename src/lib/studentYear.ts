/**
 * Pure, shared helpers for VVCE student year-of-study derivation, term-to-semester mapping,
 * and institutional PRN/email parsing.
 *
 * Rules:
 * - Always use the app's configured academic year start (e.g. "2026-27" -> 2026), NEVER the calendar year.
 * - Year of study = currentAcademicYearStart - joiningYear + 1.
 * - Valid years: 1..4. Above 4 -> COMPLETION_REVIEW. Below 1 -> ADMIN_REVIEW.
 * - Never overwrite a manual admin override automatically.
 * - Never guess a student's section.
 */

export type AcademicTerm = 'ODD' | 'EVEN';

export type AcademicReviewStatus =
  | 'VALID'
  | 'COMPLETION_REVIEW'
  | 'ADMIN_REVIEW'
  | 'OVERRIDDEN'
  | 'UNPARSED';

export type AcademicOverrideField = 'year' | 'semester' | 'branch' | 'section';

export interface StudentAcademicAssignmentMeta {
  manualOverride?: boolean;
  overrideFields?: AcademicOverrideField[];
  overrideReason?: string | null;
  overriddenBy?: number | null;
  overriddenAt?: string | null;
  lastAssignedAcademicYear?: string | null;
  lastAssignedTerm?: AcademicTerm | null;
  lastPromotedAcademicYear?: string | null;
  lastPromotionRunId?: number | null;
  reviewReason?: string | null;
  updatedAt?: string | null;
}

export const STUDENT_BRANCH_CODE_MAP: Readonly<
  Record<string, { departmentCode: string; branchLabel: string }>
> = {
  cseaiml: { departmentCode: 'CSE-AIML', branchLabel: 'CSE (AI & ML)' },
  cse: { departmentCode: 'CSE', branchLabel: 'Computer Science & Engineering' },
  cv: { departmentCode: 'CV', branchLabel: 'Civil Engineering' },
  ec: { departmentCode: 'ECE', branchLabel: 'Electronics & Communication' },
  eee: { departmentCode: 'EEE', branchLabel: 'Electrical & Electronics' },
  me: { departmentCode: 'ME', branchLabel: 'Mechanical Engineering' },
};

const STRICT_STUDENT_LOCAL_REGEX = /^(\d{2})vvce([a-z]+)(\d{4})$/;

/**
 * Extracts the starting 4-digit year from an academic year label such as "2026-27", "2026-2027", or "2026".
 * Intentionally never falls back to the current calendar year.
 */
export function parseAcademicYearStart(label: string | null | undefined): number | null {
  if (!label || typeof label !== 'string') return null;
  const trimmed = label.trim();
  const match = /^(\d{4})(?:\s*[-/]\s*(\d{2,4}))?$/.exec(trimmed);
  if (!match) return null;
  const start = Number(match[1]);
  if (!Number.isInteger(start) || start < 1990 || start > 2100) return null;
  return start;
}

export function normalizeAcademicTerm(term: string | null | undefined): AcademicTerm {
  return String(term || '').trim().toUpperCase() === 'EVEN' ? 'EVEN' : 'ODD';
}

export function deriveSemesterFromYearAndTerm(yearOfStudy: number, term: AcademicTerm): number {
  const safeYear = Math.max(1, Math.min(4, Math.trunc(yearOfStudy)));
  return term === 'EVEN' ? safeYear * 2 : safeYear * 2 - 1;
}

export interface ParsedStudentIdentity {
  isStudentPattern: boolean;
  matched: boolean;
  prn: string | null;
  joiningYear: number | null;
  admissionAcademicYear: string | null;
  branchCode: string | null;
  departmentCode: string | null;
  branchLabel: string | null;
  source: 'EMAIL' | 'PRN' | 'NONE';
  reason: string | null;
}

/**
 * Parses joining year, PRN, and branch code from either a student's @vvce.ac.in email or PRN.
 * Exact full branch code match is enforced so "cseaiml" is never read as "cse".
 */
export function parseStudentPrnOrEmail(input: {
  email?: string | null;
  prn?: string | null;
}): ParsedStudentIdentity {
  const tryLocal = (rawLocal: string, source: 'EMAIL' | 'PRN'): ParsedStudentIdentity | null => {
    const clean = rawLocal.trim().toLowerCase().replace(/\s+/g, '');
    if (!clean) return null;
    const match = STRICT_STUDENT_LOCAL_REGEX.exec(clean);
    if (!match) return null;

    const yy = Number(match[1]);
    const branchCode = match[2];
    const joiningYear = 2000 + yy;
    const admissionAcademicYear = `${joiningYear}-${String((joiningYear + 1) % 100).padStart(2, '0')}`;
    const branchMeta = Object.prototype.hasOwnProperty.call(STUDENT_BRANCH_CODE_MAP, branchCode)
      ? STUDENT_BRANCH_CODE_MAP[branchCode]
      : null;

    if (!branchMeta) {
      return {
        isStudentPattern: true,
        matched: false,
        prn: clean,
        joiningYear,
        admissionAcademicYear,
        branchCode,
        departmentCode: null,
        branchLabel: null,
        source,
        reason: `Unknown branch code "${branchCode}" — branch left blank for admin assignment.`,
      };
    }

    return {
      isStudentPattern: true,
      matched: true,
      prn: clean,
      joiningYear,
      admissionAcademicYear,
      branchCode,
      departmentCode: branchMeta.departmentCode,
      branchLabel: branchMeta.branchLabel,
      source,
      reason: null,
    };
  };

  const emailRaw = String(input.email || '').trim().toLowerCase();
  if (emailRaw.endsWith('@vvce.ac.in')) {
    const localPart = emailRaw.split('@')[0] || '';
    const parsedFromEmail = tryLocal(localPart, 'EMAIL');
    if (parsedFromEmail) return parsedFromEmail;
  }

  const prnRaw = String(input.prn || '').trim().toLowerCase();
  if (prnRaw) {
    const parsedFromPrn = tryLocal(prnRaw, 'PRN');
    if (parsedFromPrn) return parsedFromPrn;
  }

  return {
    isStudentPattern: false,
    matched: false,
    prn: null,
    joiningYear: null,
    admissionAcademicYear: null,
    branchCode: null,
    departmentCode: null,
    branchLabel: null,
    source: 'NONE',
    reason: 'Email/PRN does not match the VVCE student format (<yy>vvce<branch><4 digits>).',
  };
}

export interface ComputeStudentYearInput {
  joiningYear: number | null;
  currentAcademicYearStart: number | null;
  currentTerm: AcademicTerm;
  existingOverride?: StudentAcademicAssignmentMeta | null;
  existingYearOfStudy?: number | null;
  existingSemester?: number | null;
  existingDepartmentId?: number | null;
  existingSectionId?: number | null;
  parsedDepartmentId?: number | null;
}

export interface ComputeStudentYearResult {
  status: AcademicReviewStatus;
  rawYearOfStudy: number | null;
  yearOfStudy: number | null;
  semester: number | null;
  departmentId: number | null;
  sectionId: number | null; // NEVER guessed; only preserved from existing/override
  overridden: boolean;
  reviewReason: string | null;
  needsSection: boolean;
}

/**
 * Computes a student's year of study and semester purely from joiningYear + app's current academic year & term.
 * - Preserves manual overrides unconditionally (never overwrites them automatically).
 * - Never guesses a student's section.
 * - Sends year > 4 to COMPLETION_REVIEW and year < 1 to ADMIN_REVIEW without deleting accounts.
 */
export function computeStudentAcademicAssignment(
  input: ComputeStudentYearInput
): ComputeStudentYearResult {
  const overrideMeta = input.existingOverride;
  if (overrideMeta?.manualOverride === true) {
    const secId = input.existingSectionId ?? null;
    return {
      status: 'OVERRIDDEN',
      rawYearOfStudy:
        input.joiningYear != null && input.currentAcademicYearStart != null
          ? input.currentAcademicYearStart - input.joiningYear + 1
          : null,
      yearOfStudy: input.existingYearOfStudy ?? (input.existingSemester ? Math.ceil(input.existingSemester / 2) : null),
      semester: input.existingSemester ?? null,
      departmentId: input.existingDepartmentId ?? null,
      sectionId: secId,
      overridden: true,
      reviewReason: overrideMeta.overrideReason || 'Manually overridden by administrator.',
      needsSection: secId === null,
    };
  }

  if (input.currentAcademicYearStart == null || !Number.isInteger(input.currentAcademicYearStart)) {
    const secId = input.existingSectionId ?? null;
    return {
      status: 'ADMIN_REVIEW',
      rawYearOfStudy: null,
      yearOfStudy: input.existingYearOfStudy ?? null,
      semester: input.existingSemester ?? null,
      departmentId: input.existingDepartmentId ?? input.parsedDepartmentId ?? null,
      sectionId: secId,
      overridden: false,
      reviewReason: 'Current academic year is not configured in Academic Setup.',
      needsSection: secId === null,
    };
  }

  if (input.joiningYear == null || !Number.isInteger(input.joiningYear)) {
    const secId = input.existingSectionId ?? null;
    return {
      status: 'UNPARSED',
      rawYearOfStudy: null,
      yearOfStudy: input.existingYearOfStudy ?? null,
      semester: input.existingSemester ?? null,
      departmentId: input.existingDepartmentId ?? input.parsedDepartmentId ?? null,
      sectionId: secId,
      overridden: false,
      reviewReason: 'Joining year could not be derived from email/PRN; admin review required.',
      needsSection: secId === null,
    };
  }

  const rawYear = input.currentAcademicYearStart - input.joiningYear + 1;
  const resolvedDeptId = input.existingDepartmentId ?? input.parsedDepartmentId ?? null;
  const secId = input.existingSectionId ?? null;

  if (rawYear > 4) {
    return {
      status: 'COMPLETION_REVIEW',
      rawYearOfStudy: rawYear,
      yearOfStudy: input.existingYearOfStudy ?? null,
      semester: input.existingSemester ?? null,
      departmentId: resolvedDeptId,
      sectionId: secId,
      overridden: false,
      reviewReason: `Calculated year of study is ${rawYear} (above 4). Flagged for completion review — account kept intact.`,
      needsSection: false,
    };
  }

  if (rawYear < 1) {
    return {
      status: 'ADMIN_REVIEW',
      rawYearOfStudy: rawYear,
      yearOfStudy: input.existingYearOfStudy ?? null,
      semester: input.existingSemester ?? null,
      departmentId: resolvedDeptId,
      sectionId: secId,
      overridden: false,
      reviewReason: `Calculated year of study is ${rawYear} (below 1 — future joining year ${input.joiningYear}). Flagged for admin review.`,
      needsSection: false,
    };
  }

  const computedSemester = deriveSemesterFromYearAndTerm(rawYear, input.currentTerm);
  return {
    status: 'VALID',
    rawYearOfStudy: rawYear,
    yearOfStudy: rawYear,
    semester: computedSemester,
    departmentId: resolvedDeptId,
    sectionId: secId, // NEVER guess a section
    overridden: false,
    reviewReason: null,
    needsSection: secId === null,
  };
}

export function formatYearOfStudyLabel(yearOfStudy: number | null | undefined): string {
  if (!yearOfStudy || !Number.isInteger(yearOfStudy)) return '—';
  if (yearOfStudy === 1) return '1st Year';
  if (yearOfStudy === 2) return '2nd Year';
  if (yearOfStudy === 3) return '3rd Year';
  if (yearOfStudy === 4) return '4th Year';
  return `Year ${yearOfStudy}`;
}

export function formatAcademicReviewStatusLabel(status: string | null | undefined): string {
  switch (String(status || '').toUpperCase()) {
    case 'VALID':
      return 'Valid';
    case 'COMPLETION_REVIEW':
      return 'Completion Review';
    case 'ADMIN_REVIEW':
      return 'Admin Review';
    case 'OVERRIDDEN':
      return 'Overridden';
    case 'UNPARSED':
      return 'Needs Joining Year';
    default:
      return 'Pending';
  }
}
