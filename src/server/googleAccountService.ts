import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { academicYears, departments, users } from '../db/schema.ts';
import {
  BLOCKED_PERSONAL_EMAIL_MESSAGE,
  isAllowedCollegeEmail,
  verifyPassword,
} from './auth.ts';
import {
  isDefaultPasswordEligibleRole,
  readConfiguredDefaultUserPassword,
  resolveDefaultPasswordPatchForRole,
} from './passwordService.ts';
import {
  computeStudentAcademicAssignment,
  normalizeAcademicTerm,
  parseAcademicYearStart,
  type AcademicTerm,
} from '../lib/studentYear.ts';

export interface StudentBranchMapping {
  departmentCode: string;
  branchLabel: string;
}

/**
 * Exact branch code mappings for VVCE student email addresses:
 * `<2-digit year>vvce<branch><4 digits>@vvce.ac.in`
 * Lookup is strictly exact full-string match, so `cseaiml` is never read as `cse`.
 */
export const STUDENT_BRANCH_CODE_MAP: ReadonlyMap<string, StudentBranchMapping> = new Map<
  string,
  StudentBranchMapping
>([
  ['cseaiml', { departmentCode: 'CSE-AIML', branchLabel: 'CSE (AI & ML)' }],
  ['cse', { departmentCode: 'CSE', branchLabel: 'Computer Science & Engineering' }],
  ['cv', { departmentCode: 'CV', branchLabel: 'Civil Engineering' }],
  ['ec', { departmentCode: 'ECE', branchLabel: 'Electronics & Communication' }],
  ['eee', { departmentCode: 'EEE', branchLabel: 'Electrical & Electronics' }],
  ['me', { departmentCode: 'ME', branchLabel: 'Mechanical Engineering' }],
]);

export type StudentEmailParseStatus = 'MATCHED' | 'UNKNOWN_BRANCH' | 'NON_STUDENT_FORMAT';

export interface StudentEmailSuggestion {
  matched: boolean;
  isStudentPattern: boolean;
  status: StudentEmailParseStatus;
  reason: string | null;
  prn: string | null;
  joiningYear: number | null;
  academicYear: string | null;
  branchCode: string | null;
  departmentCode: string | null;
  branchLabel: string | null;
  suggestedBatch: string | null;
  suggestedBranch: string | null;
  suggestedSerial: string | null;
  verified: boolean;
}

const STRICT_STUDENT_EMAIL_REGEX = /^(\d{2})vvce([a-z]+)(\d{4})@vvce\.ac\.in$/;
const STRICT_STUDENT_PRN_REGEX = /^(\d{2})vvce([a-z]+)(\d{4})$/;

/**
 * Parses VVCE institutional student email addresses strictly matching:
 * `<2-digit year>vvce<branch><4 digits>@vvce.ac.in`
 *
 * Example: `26vvcecseaiml0198@vvce.ac.in` ->
 *   prn: '26vvcecseaiml0198', joiningYear: 2026, departmentCode: 'CSE-AIML', branchLabel: 'CSE (AI & ML)'
 *
 * Unknown branch codes or non-matching formats NEVER guess branch/PRN/role and go to admin review.
 */
export function parseStudentInstitutionalEmail(email: string | null | undefined): StudentEmailSuggestion {
  const clean = String(email || '').trim().toLowerCase();
  const match = clean.match(STRICT_STUDENT_EMAIL_REGEX);
  if (!match) {
    return {
      matched: false,
      isStudentPattern: false,
      status: 'NON_STUDENT_FORMAT',
      reason: 'Email does not match the student format <yy>vvce<branch><4 digits>@vvce.ac.in.',
      prn: null,
      joiningYear: null,
      academicYear: null,
      branchCode: null,
      departmentCode: null,
      branchLabel: null,
      suggestedBatch: null,
      suggestedBranch: null,
      suggestedSerial: null,
      verified: false,
    };
  }

  const yyStr = match[1];
  const rawBranch = match[2]; // Full branch segment between 'vvce' and 4 trailing digits
  const serial = match[3];
  const localPart = clean.slice(0, clean.indexOf('@'));
  const branchMapping = STUDENT_BRANCH_CODE_MAP.get(rawBranch);

  const yy = Number(yyStr);
  const joiningYear = yy <= 49 ? 2000 + yy : 1900 + yy;
  const academicYear = `${joiningYear}-${String(joiningYear + 1).slice(-2)}`;

  if (!branchMapping) {
    return {
      matched: false,
      isStudentPattern: true,
      status: 'UNKNOWN_BRANCH',
      reason: `Unknown branch code "${rawBranch}". Branch left blank for admin assignment.`,
      prn: localPart,
      joiningYear,
      academicYear,
      branchCode: rawBranch,
      departmentCode: null,
      branchLabel: null,
      suggestedBatch: String(joiningYear),
      suggestedBranch: null,
      suggestedSerial: serial,
      verified: false,
    };
  }

  return {
    matched: true,
    isStudentPattern: true,
    status: 'MATCHED',
    reason: null,
    prn: localPart,
    joiningYear,
    academicYear,
    branchCode: rawBranch,
    departmentCode: branchMapping.departmentCode,
    branchLabel: branchMapping.branchLabel,
    suggestedBatch: String(joiningYear),
    suggestedBranch: branchMapping.departmentCode,
    suggestedSerial: serial,
    verified: true,
  };
}

export function isStudentEmailPrnFormat(raw: string | null | undefined): boolean {
  const clean = String(raw || '').trim().replace(/\s+/g, '').toLowerCase();
  return STRICT_STUDENT_PRN_REGEX.test(clean);
}

/**
 * Formats a PRN for storage: student-email-format PRNs stay lowercase (e.g. `26vvcecseaiml0198`),
 * while legacy institutional USNs (e.g. `4VV24CI012`) are trimmed, whitespace-free, and uppercased.
 * All lookups and uniqueness checks remain strictly case-insensitive.
 */
export function formatPrnForStorage(raw: string | null | undefined): string {
  const compact = String(raw || '').trim().replace(/\s+/g, '');
  if (!compact) return '';
  const lower = compact.toLowerCase();
  if (STRICT_STUDENT_PRN_REGEX.test(lower)) {
    return lower;
  }
  return compact.toUpperCase();
}

export function isGoogleEmailVerified(decoded: {
  email?: string | null;
  email_verified?: boolean | null;
}): boolean {
  return Boolean(decoded?.email && decoded.email_verified === true);
}

export function normalizeIdentifierKey(raw: string | null | undefined): string {
  return String(raw || '').trim().replace(/\s+/g, '').toUpperCase();
}

export function normalizeEmailKey(raw: string | null | undefined): string {
  return String(raw || '').trim().toLowerCase();
}

export function hasAdminEditLock(preferences: unknown): boolean {
  if (!preferences || typeof preferences !== 'object') return false;
  const prefs = preferences as Record<string, unknown>;
  if (prefs.adminEdited === true || prefs.adminLocked === true) return true;
  const pending = prefs.pendingOnboarding;
  if (pending && typeof pending === 'object' && (pending as Record<string, unknown>).adminEdited === true) {
    return true;
  }
  return false;
}

export class GoogleAccountError extends Error {
  code: string;
  statusCode: number;

  constructor(code: string, message: string, statusCode = 403) {
    super(message);
    this.name = 'GoogleAccountError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type MinimalUserRecord = {
  id: number;
  uid: string | null;
  prn: string | null;
  employeeId: string | null;
  email: string;
  fullName: string;
  role: string;
  departmentId: number | null;
  joiningYear?: number | null;
  yearOfStudy?: number | null;
  semester?: number | null;
  sectionId?: number | null;
  academicReviewStatus?: string | null;
  academicYear: string | null;
  avatarUrl: string | null;
  passwordHash: string | null;
  tempPasswordExpiresAt?: Date | string | null;
  accountStatus: string;
  active: boolean;
  mustResetPassword: boolean;
  preferences: unknown;
};

export interface AcademicPeriodLookup {
  label: string;
  startYear: number | null;
  term: AcademicTerm;
}

export interface GoogleAccountRepo<TUser extends MinimalUserRecord = MinimalUserRecord> {
  findByEmailIgnoreCase: (normalizedEmail: string) => Promise<TUser | null>;
  findByPrnIgnoreCase: (normalizedPrnUpper: string) => Promise<TUser | null>;
  findByUid: (uid: string) => Promise<TUser | null>;
  findDepartmentIdByCode: (departmentCode: string) => Promise<number | null>;
  findCurrentAcademicPeriod?: () => Promise<AcademicPeriodLookup | null>;
  updateUser: (
    id: number,
    patch: Partial<{
      uid: string;
      fullName: string;
      avatarUrl: string | null;
      role: 'STUDENT' | 'CR' | 'FACULTY' | 'UNASSIGNED';
      prn: string | null;
      departmentId: number | null;
      joiningYear: number | null;
      yearOfStudy: number | null;
      semester: number | null;
      academicReviewStatus: string | null;
      academicYear: string | null;
      passwordHash: string | null;
      mustResetPassword: boolean;
      tempPasswordExpiresAt: Date | null;
      accountStatus: 'ACTIVE' | 'PENDING_APPROVAL';
      active: boolean;
      preferences: Record<string, unknown>;
    }>
  ) => Promise<TUser>;
  createPendingUser: (data: {
    uid: string;
    email: string;
    fullName: string;
    avatarUrl: string | null;
    role: 'STUDENT' | 'FACULTY' | 'UNASSIGNED';
    prn: string | null;
    employeeId: null;
    departmentId: number | null;
    joiningYear?: number | null;
    yearOfStudy?: number | null;
    semester?: number | null;
    academicReviewStatus?: string | null;
    academicYear: string | null;
    passwordHash: string | null;
    tempPasswordExpiresAt?: Date | null;
    accountStatus: 'ACTIVE' | 'PENDING_APPROVAL';
    active: boolean;
    mustResetPassword: boolean;
    preferences: Record<string, unknown>;
  }) => Promise<TUser>;
}

const defaultRepo: GoogleAccountRepo<typeof users.$inferSelect> = {
  async findByEmailIgnoreCase(normalizedEmail: string) {
    const rows = await db
      .select()
      .from(users)
      .where(sql`LOWER(TRIM(${users.email})) = ${normalizedEmail}`)
      .limit(1);
    return rows[0] || null;
  },
  async findByPrnIgnoreCase(normalizedPrnUpper: string) {
    const rows = await db
      .select()
      .from(users)
      .where(sql`UPPER(REPLACE(COALESCE(${users.prn}, ''), ' ', '')) = ${normalizedPrnUpper}`)
      .limit(1);
    return rows[0] || null;
  },
  async findByUid(uid: string) {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] || null;
  },
  async findDepartmentIdByCode(departmentCode: string) {
    const cleanCode = departmentCode.trim().toUpperCase();
    const rows = await db
      .select({ id: departments.id })
      .from(departments)
      .where(sql`UPPER(TRIM(${departments.code})) = ${cleanCode}`)
      .limit(1);
    return rows[0]?.id ?? null;
  },
  async findCurrentAcademicPeriod() {
    const rows = await db
      .select()
      .from(academicYears)
      .orderBy(sql`${academicYears.isCurrent} DESC`, sql`${academicYears.startDate} DESC`, sql`${academicYears.id} DESC`)
      .limit(1);
    const current = rows[0];
    if (!current) return null;
    return {
      label: current.label,
      startYear: parseAcademicYearStart(current.label),
      term: normalizeAcademicTerm(current.currentTerm),
    };
  },
  async updateUser(id, patch) {
    const [updated] = await db.update(users).set(patch).where(eq(users.id, id)).returning();
    return updated;
  },
  async createPendingUser(data) {
    const [created] = await db
      .insert(users)
      .values({
        uid: data.uid,
        email: data.email,
        fullName: data.fullName,
        avatarUrl: data.avatarUrl,
        role: data.role,
        prn: data.prn,
        employeeId: null,
        departmentId: data.departmentId,
        joiningYear: data.joiningYear ?? null,
        yearOfStudy: data.yearOfStudy ?? null,
        semester: data.semester ?? null,
        academicReviewStatus: data.academicReviewStatus ?? null,
        passwordHash: data.passwordHash,
        tempPasswordExpiresAt: data.tempPasswordExpiresAt ?? null,
        accountStatus: data.accountStatus,
        active: data.active,
        mustResetPassword: data.mustResetPassword,
        tokenVersion: 1,
        academicYear: data.academicYear,
        preferences: data.preferences,
        isDemo: false,
      })
      .returning();
    return created;
  },
};

export interface ResolveGoogleAccountResult<TUser extends MinimalUserRecord = MinimalUserRecord> {
  user: TUser;
  isNew: boolean;
  linkedNow: boolean;
  autoApproved: boolean;
  needsAdminReview: boolean;
  needsBranchAssignment: boolean;
  isBasicFaculty: boolean;
  filledFields: string[];
  suggestion: StudentEmailSuggestion | null;
}

export interface PendingMigrationPatch {
  role: 'STUDENT' | 'CR' | 'FACULTY';
  accountStatus: 'ACTIVE';
  active: true;
  prn: string | null;
  departmentId: number | null;
  academicYear: string | null;
  preferences: Record<string, unknown>;
  needsBranchAssignment: boolean;
  isBasicFaculty: boolean;
}

/**
 * Pure classifier for migrating accounts previously stuck in PENDING_APPROVAL due to the
 * old Google Sign-In approval rule. Never touches rejected/disabled/suspended accounts or
 * unapproved personal emails.
 */
export function classifyPendingGoogleAccount(
  row: {
    email: string;
    role: string;
    prn: string | null;
    departmentId: number | null;
    academicYear: string | null;
    accountStatus: string;
    active: boolean;
    disabledReason?: string | null;
    preferences: unknown;
  },
  resolvedDeptId: number | null,
  nowIso = new Date().toISOString()
): PendingMigrationPatch | null {
  if (row.accountStatus !== 'PENDING_APPROVAL') return null;
  if (row.disabledReason && row.disabledReason.trim()) return null;

  const existingPrefs =
    row.preferences && typeof row.preferences === 'object'
      ? { ...(row.preferences as Record<string, unknown>) }
      : {};
  const existingPending =
    existingPrefs.pendingOnboarding && typeof existingPrefs.pendingOnboarding === 'object'
      ? (existingPrefs.pendingOnboarding as Record<string, unknown>)
      : null;

  if (existingPending?.source !== 'GOOGLE_SIGNIN') return null;

  const normalizedEmail = normalizeEmailKey(row.email);
  if (!isAllowedCollegeEmail(normalizedEmail)) return null;

  // Never alter admin-assigned leadership/admin roles automatically
  if (['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(row.role)) {
    return null;
  }

  const parsed = parseStudentInstitutionalEmail(normalizedEmail);
  const adminLocked = hasAdminEditLock(existingPrefs);

  if (parsed.isStudentPattern) {
    const keepPrn = row.prn && row.prn.trim() ? row.prn.trim() : null;
    const nextPrn = adminLocked ? keepPrn : keepPrn || parsed.prn;
    const nextDeptId = adminLocked
      ? row.departmentId ?? null
      : row.departmentId ?? (parsed.matched ? resolvedDeptId : null);
    const nextAcademicYear = adminLocked
      ? row.academicYear ?? null
      : row.academicYear && row.academicYear.trim()
      ? row.academicYear.trim()
      : parsed.academicYear;
    const needsBranchAssignment = nextDeptId === null;

    if (existingPrefs.joiningYear == null && parsed.joiningYear != null && !adminLocked) {
      existingPrefs.joiningYear = parsed.joiningYear;
    }

    existingPrefs.pendingOnboarding = {
      ...existingPending,
      isStudentPattern: true,
      needsAdminReview: needsBranchAssignment,
      needsBranchAssignment,
      reviewReason: needsBranchAssignment
        ? parsed.status === 'UNKNOWN_BRANCH'
          ? parsed.reason
          : `Department record "${parsed.departmentCode}" not found. Admin can assign branch.`
        : null,
      prn: nextPrn,
      joiningYear: adminLocked ? existingPrefs.joiningYear ?? null : parsed.joiningYear,
      branchCode: parsed.branchCode,
      departmentCode: parsed.matched ? parsed.departmentCode : null,
      branchLabel: parsed.matched ? parsed.branchLabel : null,
      verified: !needsBranchAssignment,
      approved: true,
      autoApproved: true,
      autoApprovedAt: nowIso,
      migratedFromPendingAt: nowIso,
    };

    return {
      role: 'STUDENT',
      accountStatus: 'ACTIVE',
      active: true,
      prn: nextPrn,
      departmentId: nextDeptId,
      academicYear: nextAcademicYear,
      preferences: existingPrefs,
      needsBranchAssignment,
      isBasicFaculty: false,
    };
  }

  // Non-student @vvce.ac.in email -> active Faculty with BASIC unverified access ONLY
  // (preserve existing STUDENT/CR role if already explicitly assigned)
  const resolvedRole: 'STUDENT' | 'CR' | 'FACULTY' =
    row.role === 'STUDENT' || row.role === 'CR' ? row.role : 'FACULTY';
  const isBasicFaculty = resolvedRole === 'FACULTY';

  if (isBasicFaculty) {
    existingPrefs.facultyVerified = false;
    existingPrefs.accessTier = 'BASIC_UNVERIFIED';
  }
  existingPrefs.pendingOnboarding = {
    ...existingPending,
    isStudentPattern: false,
    needsAdminReview: isBasicFaculty,
    needsBranchAssignment: false,
    reviewReason: isBasicFaculty
      ? 'Basic Faculty access only until verified by VVCE Administration.'
      : null,
    verified: !isBasicFaculty,
    approved: true,
    autoApproved: true,
    autoApprovedAt: nowIso,
    migratedFromPendingAt: nowIso,
  };

  return {
    role: resolvedRole,
    accountStatus: 'ACTIVE',
    active: true,
    prn: row.prn ?? null,
    departmentId: row.departmentId ?? null,
    academicYear: row.academicYear ?? null,
    preferences: existingPrefs,
    needsBranchAssignment: false,
    isBasicFaculty,
  };
}

/**
 * Idempotent migration that activates legacy accounts stuck in PENDING_APPROVAL strictly
 * because of the superseded Google Sign-In approval rule. Keeps rejected/disabled/suspended
 * accounts blocked and never touches personal emails.
 */
export async function migratePendingGoogleAccounts(): Promise<{
  scanned: number;
  activatedStudents: number;
  activatedBasicFaculty: number;
}> {
  const pendingRows = await db
    .select()
    .from(users)
    .where(eq(users.accountStatus, 'PENDING_APPROVAL'));

  let activatedStudents = 0;
  let activatedBasicFaculty = 0;
  const nowIso = new Date().toISOString();

  for (const row of pendingRows) {
    const parsed = parseStudentInstitutionalEmail(row.email);
    const resolvedDeptId =
      parsed.matched && parsed.departmentCode
        ? await defaultRepo.findDepartmentIdByCode(parsed.departmentCode)
        : null;
    const patch = classifyPendingGoogleAccount(row, resolvedDeptId, nowIso);
    if (!patch) continue;

    const defaultPwdPatch = resolveDefaultPasswordPatchForRole({
      role: patch.role,
      existingPasswordHash: row.passwordHash,
    });
    const nextPrefs = defaultPwdPatch
      ? { ...patch.preferences, usingDefaultPassword: true }
      : patch.preferences;

    await db
      .update(users)
      .set({
        role: patch.role,
        accountStatus: patch.accountStatus,
        active: patch.active,
        prn: patch.prn,
        departmentId: patch.departmentId,
        academicYear: patch.academicYear,
        preferences: nextPrefs,
        ...(defaultPwdPatch || {}),
      })
      .where(eq(users.id, row.id));

    if (patch.role === 'FACULTY') activatedBasicFaculty += 1;
    else activatedStudents += 1;
  }

  return {
    scanned: pendingRows.length,
    activatedStudents,
    activatedBasicFaculty,
  };
}

/**
 * Idempotent startup backfill for DEFAULT_USER_PASSWORD on STUDENT, CR, and FACULTY accounts:
 * 1) Passwordless accounts receive the hashed default with NO expiry and mustResetPassword = false.
 * 2) Existing accounts still using DEFAULT_USER_PASSWORD (including previously expired or forced-reset ones)
 *    have their expiry and forced-reset flags cleared, while keeping their existing passwordHash untouched.
 * - Never overwrites any user-set password.
 * - Never clears expiry/reset on random one-time passwords or password reset links.
 * - Never touches Principal, Dean, HOD, College Admin, Dept Admin, or Non-Faculty accounts.
 * - Never logs the password value.
 */
export async function backfillDefaultPasswordsForExistingAccounts(
  envPassword: string | undefined = process.env.DEFAULT_USER_PASSWORD
): Promise<{
  configured: boolean;
  scanned: number;
  updated: number;
  clearedExpired: number;
}> {
  const configuredDefault = readConfiguredDefaultUserPassword(envPassword);
  if (!configuredDefault) {
    return { configured: false, scanned: 0, updated: 0, clearedExpired: 0 };
  }

  const eligiblePasswordlessRows = await db
    .select({
      id: users.id,
      role: users.role,
      passwordHash: users.passwordHash,
      preferences: users.preferences,
    })
    .from(users)
    .where(
      sql`${users.role} IN ('STUDENT', 'CR', 'FACULTY') AND (${users.passwordHash} IS NULL OR TRIM(${users.passwordHash}) = '')`
    );

  let updated = 0;
  for (const row of eligiblePasswordlessRows) {
    const patch = resolveDefaultPasswordPatchForRole({
      role: row.role,
      existingPasswordHash: row.passwordHash,
      envPassword,
    });
    if (!patch) continue;
    const prevPrefs =
      row.preferences && typeof row.preferences === 'object'
        ? { ...(row.preferences as Record<string, unknown>) }
        : {};
    prevPrefs.usingDefaultPassword = true;
    await db
      .update(users)
      .set({
        ...patch,
        preferences: prevPrefs,
      })
      .where(
        sql`${users.id} = ${row.id} AND (${users.passwordHash} IS NULL OR TRIM(${users.passwordHash}) = '')`
      );
    updated += 1;
  }

  // Also clear expiry & forced-reset on existing Student/CR/Faculty accounts still using the default password
  const flaggedRows = await db
    .select({
      id: users.id,
      role: users.role,
      passwordHash: users.passwordHash,
      mustResetPassword: users.mustResetPassword,
      tempPasswordExpiresAt: users.tempPasswordExpiresAt,
      preferences: users.preferences,
    })
    .from(users)
    .where(
      sql`${users.role} IN ('STUDENT', 'CR', 'FACULTY')
          AND ${users.passwordHash} IS NOT NULL
          AND TRIM(${users.passwordHash}) <> ''
          AND (${users.mustResetPassword} = true OR ${users.tempPasswordExpiresAt} IS NOT NULL)`
    );

  let clearedExpired = 0;
  for (const row of flaggedRows) {
    if (!verifyPassword(configuredDefault, row.passwordHash)) continue;
    const prevPrefs =
      row.preferences && typeof row.preferences === 'object'
        ? { ...(row.preferences as Record<string, unknown>) }
        : {};
    prevPrefs.usingDefaultPassword = true;
    await db
      .update(users)
      .set({
        mustResetPassword: false,
        tempPasswordExpiresAt: null,
        preferences: prevPrefs,
      })
      .where(eq(users.id, row.id));
    clearedExpired += 1;
  }

  return {
    configured: true,
    scanned: eligiblePasswordlessRows.length + flaggedRows.length,
    updated,
    clearedExpired,
  };
}

export async function listPasswordlessEligibleUserCount(): Promise<number> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(
      sql`${users.role} IN ('STUDENT', 'CR', 'FACULTY') AND (${users.passwordHash} IS NULL OR TRIM(${users.passwordHash}) = '')`
    );
  return rows.length;
}

/**
 * Resolves a server-verified Google identity against VVCE accounts:
 * - Any server-verified @vvce.ac.in Google account can sign in immediately.
 * - Personal emails (e.g. @gmail.com) are blocked unless an admin has approved & linked them.
 * - Matches existing account case-insensitively by email OR derived student PRN; never creates duplicates.
 * - Blocks login if the account is already linked to a different Google uid, or if email and PRN match two different records.
 * - Fills ONLY empty fields and NEVER overwrites admin corrections, password, role, or disabled/rejected/suspended status.
 * - Student-format emails become active STUDENT accounts (PRN = whole lowercase local part, joining year, branch).
 *   Unknown branch codes or missing department records still become active STUDENT with departmentId = null for admin assignment.
 * - Any other new @vvce.ac.in email becomes an active FACULTY account with BASIC unverified access only
 *   (preferences.facultyVerified = false, accessTier = 'BASIC_UNVERIFIED'). Never assigns HOD, Dean, Principal, or Admin.
 */
export async function resolveGoogleSignInAccount<TUser extends MinimalUserRecord = typeof users.$inferSelect>(
  params: {
    uid: string;
    email: string;
    fullName?: string | null;
    avatarUrl?: string | null;
    emailVerified?: boolean | null;
    envDefaultPassword?: string | undefined;
    currentAcademicPeriod?: AcademicPeriodLookup | null;
  },
  repo: GoogleAccountRepo<TUser> = defaultRepo as unknown as GoogleAccountRepo<TUser>
): Promise<ResolveGoogleAccountResult<TUser>> {
  if (!params.uid || !params.uid.trim()) {
    throw new GoogleAccountError('INVALID_GOOGLE_UID', 'Google sign-in did not return a valid identity ID.', 400);
  }
  if (params.emailVerified !== true) {
    throw new GoogleAccountError(
      'EMAIL_NOT_VERIFIED',
      'Your Google email address is not verified. Please verify it with Google before signing in.',
      403
    );
  }

  const normalizedEmail = normalizeEmailKey(params.email);
  const isCollegeEmail = isAllowedCollegeEmail(normalizedEmail);
  const cleanUid = params.uid.trim();
  const cleanGoogleName = typeof params.fullName === 'string' ? params.fullName.trim().slice(0, 120) : '';
  const cleanGooglePhoto =
    typeof params.avatarUrl === 'string' && params.avatarUrl.trim()
      ? params.avatarUrl.trim().slice(0, 500)
      : null;

  const parsed = isCollegeEmail ? parseStudentInstitutionalEmail(normalizedEmail) : null;

  const existingByEmail = await repo.findByEmailIgnoreCase(normalizedEmail);
  const existingByPrn =
    parsed?.isStudentPattern && parsed.prn
      ? await repo.findByPrnIgnoreCase(normalizeIdentifierKey(parsed.prn))
      : null;

  if (existingByEmail && existingByPrn && existingByEmail.id !== existingByPrn.id) {
    throw new GoogleAccountError(
      'EMAIL_PRN_CONFLICT',
      'This college email and derived PRN match two different existing accounts. Please contact VVCE Administration to review and resolve the conflict.',
      409
    );
  }

  // Rule 7: Personal emails (e.g. @gmail.com) cannot sign in unless an admin has approved and linked them.
  if (!isCollegeEmail) {
    const prefs =
      existingByEmail?.preferences && typeof existingByEmail.preferences === 'object'
        ? (existingByEmail.preferences as Record<string, unknown>)
        : {};
    const isAdminApprovedPersonal =
      Boolean(existingByEmail) &&
      existingByEmail!.active === true &&
      existingByEmail!.accountStatus === 'ACTIVE' &&
      (prefs.adminApprovedPersonalEmail === true || (Boolean(existingByEmail!.uid) && existingByEmail!.uid === cleanUid));

    if (!isAdminApprovedPersonal) {
      throw new GoogleAccountError('NON_VVCE_EMAIL', BLOCKED_PERSONAL_EMAIL_MESSAGE, 403);
    }
  }

  const existing = existingByEmail || existingByPrn;
  if (existing) {
    if (existing.uid && existing.uid !== cleanUid) {
      throw new GoogleAccountError(
        'GOOGLE_UID_MISMATCH',
        'This VVCE account is already linked to a different Google account. Please contact VVCE Administration to verify and resolve the account link.',
        409
      );
    }

    if (!existing.uid) {
      const existingByUid = await repo.findByUid(cleanUid);
      if (existingByUid && existingByUid.id !== existing.id) {
        throw new GoogleAccountError(
          'GOOGLE_UID_ALREADY_LINKED',
          'This Google identity is already linked to another VVCE account. Please contact VVCE Administration to review it.',
          409
        );
      }
    }

    const patch: Partial<{
      uid: string;
      fullName: string;
      avatarUrl: string | null;
      role: 'STUDENT' | 'CR' | 'FACULTY' | 'UNASSIGNED';
      prn: string | null;
      departmentId: number | null;
      joiningYear: number | null;
      yearOfStudy: number | null;
      semester: number | null;
      academicReviewStatus: string | null;
      academicYear: string | null;
      passwordHash: string | null;
      mustResetPassword: boolean;
      tempPasswordExpiresAt: Date | null;
      accountStatus: 'ACTIVE' | 'PENDING_APPROVAL';
      active: boolean;
      preferences: Record<string, unknown>;
    }> = {};
    const filledFields: string[] = [];
    let linkedNow = false;
    let autoApproved = false;
    let needsBranchAssignment = false;
    let isBasicFaculty = existing.role === 'FACULTY' && (existing.preferences as Record<string, unknown> | null)?.facultyVerified === false;

    if (!existing.uid) {
      patch.uid = cleanUid;
      linkedNow = true;
    }
    if ((!existing.fullName || !existing.fullName.trim()) && cleanGoogleName) {
      patch.fullName = cleanGoogleName;
      filledFields.push('fullName');
    }
    if ((!existing.avatarUrl || !existing.avatarUrl.trim()) && cleanGooglePhoto) {
      patch.avatarUrl = cleanGooglePhoto;
      filledFields.push('avatarUrl');
    }

    const existingPrefs =
      existing.preferences && typeof existing.preferences === 'object'
        ? { ...(existing.preferences as Record<string, unknown>) }
        : {};
    let prefsChanged = false;
    let resolvedDeptId: number | null = null;
    if (parsed?.matched && parsed.departmentCode) {
      resolvedDeptId = await repo.findDepartmentIdByCode(parsed.departmentCode);
    }

    // Fill server-derived student fields ONLY when empty and NOT previously edited by an admin
    if (parsed?.isStudentPattern && !hasAdminEditLock(existingPrefs)) {
      if ((!existing.prn || !existing.prn.trim()) && parsed.prn) {
        patch.prn = parsed.prn;
        filledFields.push('prn');
      }
      if (!existing.departmentId && resolvedDeptId !== null) {
        patch.departmentId = resolvedDeptId;
        filledFields.push('departmentId');
      }
      if ((!existing.academicYear || !existing.academicYear.trim()) && parsed.academicYear) {
        patch.academicYear = parsed.academicYear;
        filledFields.push('academicYear');
      }
      if (existingPrefs.joiningYear == null && parsed.joiningYear != null) {
        existingPrefs.joiningYear = parsed.joiningYear;
        prefsChanged = true;
        filledFields.push('joiningYear');
      }
    }

    // Rule 5: Auto-activate legacy PENDING_APPROVAL Google accounts using the exact same rules
    // (never touches DISABLED / REJECTED / SUSPENDED / TRANSFERRED_OUT / PASSED_OUT accounts).
    const migrationPatch = classifyPendingGoogleAccount(
      {
        email: existing.email,
        role: existing.role,
        prn: patch.prn ?? existing.prn,
        departmentId: patch.departmentId ?? existing.departmentId,
        academicYear: patch.academicYear ?? existing.academicYear,
        accountStatus: existing.accountStatus,
        active: existing.active,
        disabledReason: (existing as { disabledReason?: string | null }).disabledReason ?? null,
        preferences: existingPrefs,
      },
      resolvedDeptId
    );

    if (migrationPatch) {
      patch.role = migrationPatch.role;
      patch.accountStatus = migrationPatch.accountStatus;
      patch.active = migrationPatch.active;
      patch.prn = migrationPatch.prn;
      patch.departmentId = migrationPatch.departmentId;
      patch.academicYear = migrationPatch.academicYear;
      patch.preferences = migrationPatch.preferences;
      needsBranchAssignment = migrationPatch.needsBranchAssignment;
      isBasicFaculty = migrationPatch.isBasicFaculty;
      prefsChanged = false; // already assigned patch.preferences directly
      autoApproved = true;
    } else if (prefsChanged) {
      patch.preferences = existingPrefs;
    }

    // Backfill DEFAULT_USER_PASSWORD (no expiry, no forced change) ONLY if this existing
    // STUDENT/CR/FACULTY account has NO password set yet. NEVER overwrite an existing password!
    // If an existing STUDENT/CR/FACULTY account is still on the default with an old expiry/forced-reset
    // flag, clear those flags while leaving passwordHash untouched.
    const effectiveRole = patch.role || existing.role;
    const defaultPwdPatch = resolveDefaultPasswordPatchForRole({
      role: effectiveRole,
      existingPasswordHash: existing.passwordHash,
      envPassword: params.envDefaultPassword,
    });
    if (defaultPwdPatch) {
      patch.passwordHash = defaultPwdPatch.passwordHash;
      patch.mustResetPassword = false;
      patch.tempPasswordExpiresAt = null;
      const targetPrefs = patch.preferences ? { ...patch.preferences } : { ...existingPrefs };
      targetPrefs.usingDefaultPassword = true;
      patch.preferences = targetPrefs;
    } else if (
      existing.passwordHash &&
      isDefaultPasswordEligibleRole(effectiveRole) &&
      (existing.mustResetPassword || existing.tempPasswordExpiresAt)
    ) {
      const configuredDefault = readConfiguredDefaultUserPassword(params.envDefaultPassword);
      if (configuredDefault && verifyPassword(configuredDefault, existing.passwordHash)) {
        patch.mustResetPassword = false;
        patch.tempPasswordExpiresAt = null;
        const targetPrefs = patch.preferences ? { ...patch.preferences } : { ...existingPrefs };
        targetPrefs.usingDefaultPassword = true;
        patch.preferences = targetPrefs;
      }
    }

    const updated =
      Object.keys(patch).length > 0 ? await repo.updateUser(existing.id, patch) : existing;

    const updatedPrefs =
      updated.preferences && typeof updated.preferences === 'object'
        ? (updated.preferences as Record<string, unknown>)
        : {};
    const updatedPending =
      updatedPrefs.pendingOnboarding && typeof updatedPrefs.pendingOnboarding === 'object'
        ? (updatedPrefs.pendingOnboarding as Record<string, unknown>)
        : null;

    return {
      user: updated,
      isNew: false,
      linkedNow,
      autoApproved,
      needsAdminReview: autoApproved ? needsBranchAssignment || isBasicFaculty : Boolean(updatedPending?.needsAdminReview),
      needsBranchAssignment: needsBranchAssignment || Boolean(updatedPending?.needsBranchAssignment && !updated.departmentId),
      isBasicFaculty,
      filledFields,
      suggestion: parsed,
    };
  }

  // Prevent linking the same Google uid onto a second account row
  const existingByUid = await repo.findByUid(cleanUid);
  if (existingByUid) {
    throw new GoogleAccountError(
      'GOOGLE_UID_ALREADY_LINKED',
      'This Google identity is already linked to another VVCE account. Please contact VVCE Administration to review it.',
      409
    );
  }

  const displayName = cleanGoogleName || normalizedEmail.split('@')[0];
  const nowIso = new Date().toISOString();

  // Rule 3: New student-format @vvce.ac.in email -> ACTIVE STUDENT (even if branch is unknown or dept row missing)
  if (parsed && parsed.isStudentPattern) {
    const resolvedDeptId =
      parsed.matched && parsed.departmentCode
        ? await repo.findDepartmentIdByCode(parsed.departmentCode)
        : null;
    const needsBranchAssignment = resolvedDeptId === null;
    const reviewReason = needsBranchAssignment
      ? parsed.status === 'UNKNOWN_BRANCH'
        ? parsed.reason
        : `Department record "${parsed.departmentCode}" not found. Branch left blank for admin assignment.`
      : null;

    const period =
      params.currentAcademicPeriod !== undefined
        ? params.currentAcademicPeriod
        : repo.findCurrentAcademicPeriod
        ? await repo.findCurrentAcademicPeriod()
        : null;
    const yearEval = period?.startYear
      ? computeStudentAcademicAssignment({
          joiningYear: parsed.joiningYear,
          currentAcademicYearStart: period.startYear,
          currentTerm: period.term,
          parsedDepartmentId: resolvedDeptId,
          existingSectionId: null,
        })
      : null;

    const preferences: Record<string, unknown> = {
      joiningYear: parsed.joiningYear,
      ...(yearEval
        ? {
            academicAssignment: {
              manualOverride: false,
              lastAssignedAcademicYear: period?.label || null,
              lastAssignedTerm: period?.term || null,
              reviewReason: yearEval.reviewReason,
              updatedAt: nowIso,
            },
          }
        : {}),
      pendingOnboarding: {
        isStudentPattern: true,
        needsAdminReview: needsBranchAssignment || yearEval?.status === 'COMPLETION_REVIEW' || yearEval?.status === 'ADMIN_REVIEW',
        needsBranchAssignment,
        reviewReason: reviewReason || yearEval?.reviewReason || null,
        prn: parsed.prn,
        joiningYear: parsed.joiningYear,
        branchCode: parsed.branchCode,
        departmentCode: parsed.matched ? parsed.departmentCode : null,
        branchLabel: parsed.matched ? parsed.branchLabel : null,
        suggestedBatch: parsed.suggestedBatch,
        suggestedBranch: parsed.matched ? parsed.suggestedBranch : null,
        suggestedSerial: parsed.suggestedSerial,
        verified: !needsBranchAssignment,
        emailDerived: true,
        adminEdited: false,
        approved: true,
        autoApproved: true,
        autoApprovedAt: nowIso,
        source: 'GOOGLE_SIGNIN',
        createdAt: nowIso,
      },
    };

    const studentDefaultPwd = resolveDefaultPasswordPatchForRole({
      role: 'STUDENT',
      existingPasswordHash: null,
      envPassword: params.envDefaultPassword,
    });
    if (studentDefaultPwd) {
      preferences.usingDefaultPassword = true;
    }

    const created = await repo.createPendingUser({
      uid: cleanUid,
      email: normalizedEmail,
      fullName: displayName,
      avatarUrl: cleanGooglePhoto,
      role: 'STUDENT',
      prn: parsed.prn,
      employeeId: null,
      departmentId: resolvedDeptId,
      joiningYear: parsed.joiningYear,
      yearOfStudy: yearEval?.yearOfStudy ?? null,
      semester: yearEval?.semester ?? null,
      academicReviewStatus: yearEval?.status ?? null,
      academicYear: period?.label || parsed.academicYear,
      passwordHash: studentDefaultPwd ? studentDefaultPwd.passwordHash : null,
      tempPasswordExpiresAt: null,
      accountStatus: 'ACTIVE',
      active: true,
      mustResetPassword: false,
      preferences,
    });

    const filledFields = cleanGoogleName ? ['fullName'] : [];
    filledFields.push('prn', 'joiningYear');
    if (resolvedDeptId !== null) filledFields.push('departmentId');

    return {
      user: created,
      isNew: true,
      linkedNow: true,
      autoApproved: true,
      needsAdminReview: needsBranchAssignment,
      needsBranchAssignment,
      isBasicFaculty: false,
      filledFields,
      suggestion: parsed,
    };
  }

  // Rule 4: Any other new @vvce.ac.in email -> ACTIVE FACULTY with BASIC unverified access ONLY.
  // Never assigns HOD, Dean, Principal, or Admin automatically.
  const preferences: Record<string, unknown> = {
    facultyVerified: false,
    accessTier: 'BASIC_UNVERIFIED',
    pendingOnboarding: {
      isStudentPattern: false,
      needsAdminReview: true,
      needsBranchAssignment: false,
      reviewReason: 'Basic Faculty access only (profile, own timetable, public announcements) until admin verification.',
      prn: null,
      joiningYear: null,
      branchCode: null,
      departmentCode: null,
      branchLabel: null,
      verified: false,
      emailDerived: false,
      adminEdited: false,
      approved: true,
      autoApproved: true,
      autoApprovedAt: nowIso,
      source: 'GOOGLE_SIGNIN',
      createdAt: nowIso,
    },
  };

  const facultyDefaultPwd = resolveDefaultPasswordPatchForRole({
    role: 'FACULTY',
    existingPasswordHash: null,
    envPassword: params.envDefaultPassword,
  });
  if (facultyDefaultPwd) {
    preferences.usingDefaultPassword = true;
  }

  const created = await repo.createPendingUser({
    uid: cleanUid,
    email: normalizedEmail,
    fullName: displayName,
    avatarUrl: cleanGooglePhoto,
    role: 'FACULTY',
    prn: null,
    employeeId: null,
    departmentId: null,
    academicYear: null,
    passwordHash: facultyDefaultPwd ? facultyDefaultPwd.passwordHash : null,
    tempPasswordExpiresAt: null,
    accountStatus: 'ACTIVE',
    active: true,
    mustResetPassword: false,
    preferences,
  });

  return {
    user: created,
    isNew: true,
    linkedNow: true,
    autoApproved: true,
    needsAdminReview: true,
    needsBranchAssignment: false,
    isBasicFaculty: true,
    filledFields: cleanGoogleName ? ['fullName'] : [],
    suggestion: parsed,
  };
}

export interface DuplicateUserEntry {
  id: number;
  fullName: string;
  email: string;
  prn: string | null;
  employeeId: string | null;
  role: string;
  accountStatus: string;
  active: boolean;
  googleLinked: boolean;
}

export interface DuplicateGroup {
  key: string;
  count: number;
  users: DuplicateUserEntry[];
}

export interface DuplicateIdentifiersReport {
  emails: DuplicateGroup[];
  prns: DuplicateGroup[];
  employeeIds: DuplicateGroup[];
  totalDuplicateGroups: number;
}

/**
 * Pure detector for case-insensitive email, normalized PRN, and normalized Employee ID duplicates.
 * Never merges or deletes accounts automatically.
 */
export function detectDuplicateIdentifiers(
  rows: Array<{
    id: number;
    fullName: string;
    email: string;
    prn: string | null;
    employeeId: string | null;
    role: string;
    accountStatus: string;
    active: boolean;
    uid: string | null;
  }>
): DuplicateIdentifiersReport {
  const emailBuckets = new Map<string, DuplicateUserEntry[]>();
  const prnBuckets = new Map<string, DuplicateUserEntry[]>();
  const empBuckets = new Map<string, DuplicateUserEntry[]>();

  const pushBucket = (map: Map<string, DuplicateUserEntry[]>, key: string, item: DuplicateUserEntry) => {
    if (!key) return;
    const list = map.get(key) || [];
    list.push(item);
    map.set(key, list);
  };

  for (const r of rows) {
    const entry: DuplicateUserEntry = {
      id: r.id,
      fullName: r.fullName,
      email: r.email,
      prn: r.prn,
      employeeId: r.employeeId,
      role: r.role,
      accountStatus: r.accountStatus,
      active: r.active,
      googleLinked: Boolean(r.uid),
    };
    pushBucket(emailBuckets, normalizeEmailKey(r.email), entry);
    if (r.prn) pushBucket(prnBuckets, normalizeIdentifierKey(r.prn), entry);
    if (r.employeeId) pushBucket(empBuckets, normalizeIdentifierKey(r.employeeId), entry);
  }

  const toGroups = (map: Map<string, DuplicateUserEntry[]>): DuplicateGroup[] =>
    Array.from(map.entries())
      .filter(([, list]) => list.length > 1)
      .map(([key, list]) => ({ key, count: list.length, users: list }))
      .sort((a, b) => a.key.localeCompare(b.key));

  const emails = toGroups(emailBuckets);
  const prns = toGroups(prnBuckets);
  const employeeIds = toGroups(empBuckets);

  return {
    emails,
    prns,
    employeeIds,
    totalDuplicateGroups: emails.length + prns.length + employeeIds.length,
  };
}

export async function findDuplicateIdentifiers(): Promise<DuplicateIdentifiersReport> {
  const rows = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      prn: users.prn,
      employeeId: users.employeeId,
      role: users.role,
      accountStatus: users.accountStatus,
      active: users.active,
      uid: users.uid,
    })
    .from(users);
  return detectDuplicateIdentifiers(rows);
}
