import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { departments, users } from '../db/schema.ts';
import {
  BLOCKED_PERSONAL_EMAIL_MESSAGE,
  isAllowedCollegeEmail,
} from './auth.ts';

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

  if (!branchMapping) {
    return {
      matched: false,
      isStudentPattern: false,
      status: 'UNKNOWN_BRANCH',
      reason: `Unknown branch code "${rawBranch}". Sent for admin review.`,
      prn: null,
      joiningYear: null,
      academicYear: null,
      branchCode: rawBranch,
      departmentCode: null,
      branchLabel: null,
      suggestedBatch: null,
      suggestedBranch: null,
      suggestedSerial: null,
      verified: false,
    };
  }

  const yy = Number(yyStr);
  const joiningYear = yy <= 49 ? 2000 + yy : 1900 + yy;
  const academicYear = `${joiningYear}-${String(joiningYear + 1).slice(-2)}`;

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
  academicYear: string | null;
  avatarUrl: string | null;
  passwordHash: string | null;
  accountStatus: string;
  active: boolean;
  mustResetPassword: boolean;
  preferences: unknown;
};

export interface GoogleAccountRepo<TUser extends MinimalUserRecord = MinimalUserRecord> {
  findByEmailIgnoreCase: (normalizedEmail: string) => Promise<TUser | null>;
  findByPrnIgnoreCase: (normalizedPrnUpper: string) => Promise<TUser | null>;
  findByUid: (uid: string) => Promise<TUser | null>;
  findDepartmentIdByCode: (departmentCode: string) => Promise<number | null>;
  updateUser: (
    id: number,
    patch: Partial<{
      uid: string;
      fullName: string;
      avatarUrl: string | null;
      prn: string | null;
      departmentId: number | null;
      academicYear: string | null;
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
    role: 'STUDENT' | 'UNASSIGNED';
    prn: string | null;
    employeeId: null;
    departmentId: number | null;
    academicYear: string | null;
    passwordHash: null;
    accountStatus: 'ACTIVE' | 'PENDING_APPROVAL';
    active: boolean;
    mustResetPassword: false;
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
        passwordHash: null,
        accountStatus: data.accountStatus,
        active: data.active,
        mustResetPassword: false,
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
  filledFields: string[];
  suggestion: StudentEmailSuggestion | null;
}

/**
 * Resolves a server-verified Google identity against VVCE accounts:
 * - Only allows verified @vvce.ac.in institutional emails.
 * - Matches existing account case-insensitively by email OR derived student PRN; never creates duplicates.
 * - Blocks login if the account is already linked to a different Google uid, or if email and PRN match two different records.
 * - Fills ONLY empty fields and NEVER overwrites admin corrections, password, role, or disabled/suspended status.
 * - Valid student format + known 6-branch code + existing department is auto-approved (ACTIVE, active: true) immediately.
 * - Unknown branch codes, missing department rows, or non-student email formats remain PENDING_APPROVAL with role UNASSIGNED for admin review.
 */
export async function resolveGoogleSignInAccount<TUser extends MinimalUserRecord = typeof users.$inferSelect>(
  params: {
    uid: string;
    email: string;
    fullName?: string | null;
    avatarUrl?: string | null;
    emailVerified?: boolean | null;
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
  if (!isAllowedCollegeEmail(normalizedEmail)) {
    throw new GoogleAccountError('NON_VVCE_EMAIL', BLOCKED_PERSONAL_EMAIL_MESSAGE, 403);
  }

  const cleanUid = params.uid.trim();
  const cleanGoogleName = typeof params.fullName === 'string' ? params.fullName.trim().slice(0, 120) : '';
  const cleanGooglePhoto =
    typeof params.avatarUrl === 'string' && params.avatarUrl.trim()
      ? params.avatarUrl.trim().slice(0, 500)
      : null;

  const parsed = parseStudentInstitutionalEmail(normalizedEmail);

  const existingByEmail = await repo.findByEmailIgnoreCase(normalizedEmail);
  const existingByPrn =
    parsed.matched && parsed.prn ? await repo.findByPrnIgnoreCase(normalizeIdentifierKey(parsed.prn)) : null;

  if (existingByEmail && existingByPrn && existingByEmail.id !== existingByPrn.id) {
    throw new GoogleAccountError(
      'EMAIL_PRN_CONFLICT',
      'This college email and derived PRN match two different existing accounts. Please contact VVCE Administration to review and resolve the conflict.',
      409
    );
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
      prn: string | null;
      departmentId: number | null;
      academicYear: string | null;
      accountStatus: 'ACTIVE' | 'PENDING_APPROVAL';
      active: boolean;
      preferences: Record<string, unknown>;
    }> = {};
    const filledFields: string[] = [];
    let linkedNow = false;
    let autoApproved = false;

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

    // Fill server-derived student fields ONLY when empty and NOT previously edited by an admin
    const existingPrefs =
      existing.preferences && typeof existing.preferences === 'object'
        ? { ...(existing.preferences as Record<string, unknown>) }
        : {};
    let prefsChanged = false;
    if (parsed.matched && !hasAdminEditLock(existingPrefs)) {
      if ((!existing.prn || !existing.prn.trim()) && parsed.prn) {
        patch.prn = parsed.prn;
        filledFields.push('prn');
      }
      if (!existing.departmentId && parsed.departmentCode) {
        const resolvedDeptId = await repo.findDepartmentIdByCode(parsed.departmentCode);
        if (resolvedDeptId !== null) {
          patch.departmentId = resolvedDeptId;
          filledFields.push('departmentId');
        }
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

    const existingPending =
      existingPrefs.pendingOnboarding && typeof existingPrefs.pendingOnboarding === 'object'
        ? (existingPrefs.pendingOnboarding as Record<string, unknown>)
        : null;

    // Auto-approve previously pending Google student accounts so students are not stuck behind approval
    // (never touches DISABLED/SUSPENDED/REJECTED accounts or UNASSIGNED/admin-review accounts).
    const canAutoApprovePendingStudent =
      existing.accountStatus === 'PENDING_APPROVAL' &&
      existing.role === 'STUDENT' &&
      existingPending?.source === 'GOOGLE_SIGNIN' &&
      existingPending?.needsAdminReview !== true &&
      parsed.matched &&
      Boolean(existing.prn || patch.prn) &&
      Boolean(existing.departmentId || patch.departmentId);

    if (canAutoApprovePendingStudent) {
      patch.accountStatus = 'ACTIVE';
      patch.active = true;
      existingPrefs.pendingOnboarding = {
        ...existingPending,
        needsAdminReview: false,
        verified: true,
        approved: true,
        autoApproved: true,
        autoApprovedAt: new Date().toISOString(),
      };
      prefsChanged = true;
      autoApproved = true;
    }

    if (prefsChanged) {
      patch.preferences = existingPrefs;
    }

    const updated =
      Object.keys(patch).length > 0 ? await repo.updateUser(existing.id, patch) : existing;

    return {
      user: updated,
      isNew: false,
      linkedNow,
      autoApproved,
      needsAdminReview: autoApproved ? false : Boolean(existingPending?.needsAdminReview),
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
  const resolvedDeptId =
    parsed.matched && parsed.departmentCode
      ? await repo.findDepartmentIdByCode(parsed.departmentCode)
      : null;

  const isAutoDerivedStudent = parsed.matched && resolvedDeptId !== null;
  const reviewReason = !parsed.matched
    ? parsed.reason
    : resolvedDeptId === null
    ? `Department record "${parsed.departmentCode}" not found. Admin review required.`
    : null;

  const nowIso = new Date().toISOString();
  const pendingOnboarding = {
    isStudentPattern: isAutoDerivedStudent,
    needsAdminReview: !isAutoDerivedStudent,
    reviewReason,
    prn: isAutoDerivedStudent ? parsed.prn : null,
    joiningYear: isAutoDerivedStudent ? parsed.joiningYear : null,
    branchCode: parsed.branchCode,
    departmentCode: isAutoDerivedStudent ? parsed.departmentCode : null,
    branchLabel: isAutoDerivedStudent ? parsed.branchLabel : null,
    suggestedBatch: isAutoDerivedStudent ? parsed.suggestedBatch : null,
    suggestedBranch: isAutoDerivedStudent ? parsed.suggestedBranch : null,
    suggestedSerial: isAutoDerivedStudent ? parsed.suggestedSerial : null,
    verified: isAutoDerivedStudent,
    emailDerived: isAutoDerivedStudent,
    adminEdited: false,
    approved: isAutoDerivedStudent,
    autoApproved: isAutoDerivedStudent,
    ...(isAutoDerivedStudent ? { autoApprovedAt: nowIso } : {}),
    source: 'GOOGLE_SIGNIN',
    createdAt: nowIso,
  };

  const preferences: Record<string, unknown> = {
    pendingOnboarding,
    ...(isAutoDerivedStudent && parsed.joiningYear != null ? { joiningYear: parsed.joiningYear } : {}),
  };

  const created = await repo.createPendingUser({
    uid: cleanUid,
    email: normalizedEmail,
    fullName: displayName,
    avatarUrl: cleanGooglePhoto,
    role: isAutoDerivedStudent ? 'STUDENT' : 'UNASSIGNED',
    prn: isAutoDerivedStudent ? parsed.prn : null,
    employeeId: null,
    departmentId: isAutoDerivedStudent ? resolvedDeptId : null,
    academicYear: isAutoDerivedStudent ? parsed.academicYear : null,
    passwordHash: null,
    accountStatus: isAutoDerivedStudent ? 'ACTIVE' : 'PENDING_APPROVAL',
    active: isAutoDerivedStudent,
    mustResetPassword: false,
    preferences,
  });

  const filledFields = cleanGoogleName ? ['fullName'] : [];
  if (isAutoDerivedStudent) {
    filledFields.push('prn', 'joiningYear', 'departmentId');
  }

  return {
    user: created,
    isNew: true,
    linkedNow: true,
    autoApproved: isAutoDerivedStudent,
    needsAdminReview: !isAutoDerivedStudent,
    filledFields,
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
