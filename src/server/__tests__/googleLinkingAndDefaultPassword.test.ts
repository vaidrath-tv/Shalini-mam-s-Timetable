import { describe, expect, it } from 'vitest';
import {
  GoogleAccountError,
  classifyPendingGoogleAccount,
  detectDuplicateIdentifiers,
  formatPrnForStorage,
  isGoogleEmailVerified,
  parseStudentInstitutionalEmail,
  resolveGoogleSignInAccount,
  type GoogleAccountRepo,
  type MinimalUserRecord,
} from '../googleAccountService.ts';
import {
  ONE_TIME_PASSWORD_TTL_MS,
  isDefaultPasswordEligibleRole,
  isOneTimePasswordExpired,
  isPasswordMatchingDefault,
  readConfiguredDefaultUserPassword,
  resolveDefaultPasswordPatchForRole,
  resolveInitialAccountPassword,
} from '../passwordService.ts';
import {
  isBasicFacultyAllowedRoute,
  isBasicUnverifiedFaculty,
  isPasswordResetExemptPath,
  hashPassword,
  verifyPassword,
} from '../auth.ts';

const DEFAULT_DEPTS: Record<string, number> = {
  CSE: 1,
  'CSE-AIML': 2,
  CV: 3,
  ECE: 4,
  EEE: 5,
  ME: 6,
};

function createMemoryRepo(
  initial: MinimalUserRecord[] = [],
  depts: Record<string, number> = DEFAULT_DEPTS
): {
  repo: GoogleAccountRepo<MinimalUserRecord>;
  rows: MinimalUserRecord[];
} {
  const rows = initial.map((r) => ({ ...r }));
  let nextId = rows.reduce((max, r) => Math.max(max, r.id), 0) + 1;

  const repo: GoogleAccountRepo<MinimalUserRecord> = {
    async findByEmailIgnoreCase(normalizedEmail) {
      return rows.find((r) => r.email.trim().toLowerCase() === normalizedEmail) || null;
    },
    async findByPrnIgnoreCase(normalizedPrnUpper) {
      return (
        rows.find((r) => (r.prn || '').trim().replace(/\s+/g, '').toUpperCase() === normalizedPrnUpper) ||
        null
      );
    },
    async findByUid(uid) {
      return rows.find((r) => r.uid === uid) || null;
    },
    async findDepartmentIdByCode(departmentCode) {
      const code = departmentCode.trim().toUpperCase();
      return Object.prototype.hasOwnProperty.call(depts, code) ? depts[code] : null;
    },
    async updateUser(id, patch) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx === -1) throw new Error('Not found');
      rows[idx] = { ...rows[idx], ...patch };
      return rows[idx];
    },
    async createPendingUser(data) {
      const created: MinimalUserRecord = {
        id: nextId++,
        uid: data.uid,
        prn: data.prn,
        employeeId: data.employeeId,
        email: data.email,
        fullName: data.fullName,
        role: data.role,
        departmentId: data.departmentId,
        joiningYear: data.joiningYear ?? null,
        yearOfStudy: data.yearOfStudy ?? null,
        semester: data.semester ?? null,
        academicReviewStatus: data.academicReviewStatus ?? null,
        academicYear: data.academicYear,
        avatarUrl: data.avatarUrl,
        passwordHash: data.passwordHash,
        tempPasswordExpiresAt: data.tempPasswordExpiresAt ?? null,
        accountStatus: data.accountStatus,
        active: data.active,
        mustResetPassword: data.mustResetPassword,
        preferences: data.preferences,
      };
      rows.push(created);
      return created;
    },
  };

  return { repo, rows };
}

describe('Google Sign-In verification & strict student email parsing', () => {
  it('accepts only Google tokens with email_verified === true', () => {
    expect(isGoogleEmailVerified({ email: 'student@vvce.ac.in', email_verified: true })).toBe(true);
    expect(isGoogleEmailVerified({ email: 'student@vvce.ac.in', email_verified: false })).toBe(false);
    expect(isGoogleEmailVerified({ email: 'student@vvce.ac.in' })).toBe(false);
    expect(isGoogleEmailVerified({ email: '', email_verified: true })).toBe(false);
  });

  it('matches all 6 exact student branch codes and never reads cseaiml as cse', () => {
    const cases: Array<{
      email: string;
      prn: string;
      joiningYear: number;
      academicYear: string;
      branchCode: string;
      departmentCode: string;
      branchLabel: string;
    }> = [
      {
        email: '26vvcecseaiml0198@vvce.ac.in',
        prn: '26vvcecseaiml0198',
        joiningYear: 2026,
        academicYear: '2026-27',
        branchCode: 'cseaiml',
        departmentCode: 'CSE-AIML',
        branchLabel: 'CSE (AI & ML)',
      },
      {
        email: '25vvcecse0042@vvce.ac.in',
        prn: '25vvcecse0042',
        joiningYear: 2025,
        academicYear: '2025-26',
        branchCode: 'cse',
        departmentCode: 'CSE',
        branchLabel: 'Computer Science & Engineering',
      },
      {
        email: '24vvcecv0105@vvce.ac.in',
        prn: '24vvcecv0105',
        joiningYear: 2024,
        academicYear: '2024-25',
        branchCode: 'cv',
        departmentCode: 'CV',
        branchLabel: 'Civil Engineering',
      },
      {
        email: '26vvceec0011@vvce.ac.in',
        prn: '26vvceec0011',
        joiningYear: 2026,
        academicYear: '2026-27',
        branchCode: 'ec',
        departmentCode: 'ECE',
        branchLabel: 'Electronics & Communication',
      },
      {
        email: '23vvceeee0077@vvce.ac.in',
        prn: '23vvceeee0077',
        joiningYear: 2023,
        academicYear: '2023-24',
        branchCode: 'eee',
        departmentCode: 'EEE',
        branchLabel: 'Electrical & Electronics',
      },
      {
        email: '22vvceME0009@VVCE.AC.IN',
        prn: '22vvceme0009',
        joiningYear: 2022,
        academicYear: '2022-23',
        branchCode: 'me',
        departmentCode: 'ME',
        branchLabel: 'Mechanical Engineering',
      },
    ];

    for (const tc of cases) {
      const parsed = parseStudentInstitutionalEmail(tc.email);
      expect(parsed.matched).toBe(true);
      expect(parsed.status).toBe('MATCHED');
      expect(parsed.prn).toBe(tc.prn);
      expect(parsed.joiningYear).toBe(tc.joiningYear);
      expect(parsed.academicYear).toBe(tc.academicYear);
      expect(parsed.branchCode).toBe(tc.branchCode);
      expect(parsed.departmentCode).toBe(tc.departmentCode);
      expect(parsed.branchLabel).toBe(tc.branchLabel);
      expect(parsed.verified).toBe(true);
    }

    // Explicitly verify uppercase email ignores capital letters & cseaiml is NOT cse
    const upperAiml = parseStudentInstitutionalEmail('26VVCECSEAIML0198@VVCE.AC.IN');
    expect(upperAiml.prn).toBe('26vvcecseaiml0198');
    expect(upperAiml.branchCode).toBe('cseaiml');
    expect(upperAiml.departmentCode).toBe('CSE-AIML');
    expect(upperAiml.departmentCode).not.toBe('CSE');
  });

  it('keeps student-format unknown branch codes as unverified with derived PRN/year and blank branch', () => {
    for (const email of [
      '26vvceise0198@vvce.ac.in',
      '26vvceaiml0198@vvce.ac.in',
      '26vvcecs0198@vvce.ac.in',
      '26vvceece0198@vvce.ac.in',
      '26vvceee0198@vvce.ac.in',
      '26vvcecivil0198@vvce.ac.in',
      '26vvcebiotech0001@vvce.ac.in',
    ]) {
      const parsed = parseStudentInstitutionalEmail(email);
      expect(parsed.matched).toBe(false);
      expect(parsed.isStudentPattern).toBe(true);
      expect(parsed.status).toBe('UNKNOWN_BRANCH');
      expect(parsed.prn).toBe(email.split('@')[0].toLowerCase());
      expect(parsed.joiningYear).toBe(2026);
      expect(parsed.academicYear).toBe('2026-27');
      expect(parsed.departmentCode).toBeNull();
      expect(parsed.verified).toBe(false);
      expect(parsed.reason).toContain('Unknown branch code');
    }
  });

  it('rejects non-student and malformed email formats from student auto-parsing', () => {
    for (const email of [
      '26vvcecse019@vvce.ac.in', // 3 digits
      '26vvcecse01989@vvce.ac.in', // 5 digits
      '26vvcecse0198a@vvce.ac.in', // trailing letter
      '2026vvcecse0198@vvce.ac.in', // 4-digit year
      'vvcecse0198@vvce.ac.in', // missing year
      '26vvce1234@vvce.ac.in', // missing branch
      '26abcse0198@vvce.ac.in', // missing vvce
      'hod.cse@vvce.ac.in',
      'anita.sharma@vvce.ac.in',
      '26vvcecse0198@gmail.com',
      '',
    ]) {
      const parsed = parseStudentInstitutionalEmail(email);
      expect(parsed.matched).toBe(false);
      expect(parsed.isStudentPattern).toBe(false);
      expect(parsed.status).toBe('NON_STUDENT_FORMAT');
      expect(parsed.prn).toBeNull();
      expect(parsed.joiningYear).toBeNull();
      expect(parsed.departmentCode).toBeNull();
      expect(parsed.verified).toBe(false);
    }
  });

  it('preserves lowercase for student-email PRNs and uppercase for legacy USNs', () => {
    expect(formatPrnForStorage('26VVCECSEAIML0198')).toBe('26vvcecseaiml0198');
    expect(formatPrnForStorage(' 26vvceEC0012 ')).toBe('26vvceec0012');
    expect(formatPrnForStorage('4vv24ci012')).toBe('4VV24CI012');
  });

  it('blocks unverified emails, missing emailVerified flag, and non-@vvce.ac.in domains', async () => {
    const { repo, rows } = createMemoryRepo();
    await expect(
      resolveGoogleSignInAccount(
        { uid: 'g-1', email: '26vvcecseaiml0198@vvce.ac.in', emailVerified: false },
        repo
      )
    ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED', statusCode: 403 });

    await expect(
      resolveGoogleSignInAccount(
        { uid: 'g-1b', email: '26vvcecseaiml0198@vvce.ac.in' },
        repo
      )
    ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED', statusCode: 403 });

    await expect(
      resolveGoogleSignInAccount(
        { uid: 'g-2', email: 'outsider@gmail.com', emailVerified: true },
        repo
      )
    ).rejects.toMatchObject({ code: 'NON_VVCE_EMAIL', statusCode: 403 });

    expect(rows).toHaveLength(0);
  });

  it('auto-approves new valid student Google sign-in as ACTIVE with server-derived PRN, joining year, and dept link', async () => {
    const { repo, rows } = createMemoryRepo();
    const res = await resolveGoogleSignInAccount(
      {
        uid: 'g-new-student',
        email: '26VVCECSEAIML0198@VVCE.AC.IN',
        fullName: 'Rohan Kulkarni',
        avatarUrl: 'https://lh3.googleusercontent.com/photo.png',
        emailVerified: true,
      },
      repo
    );

    expect(res.isNew).toBe(true);
    expect(res.autoApproved).toBe(true);
    expect(res.needsAdminReview).toBe(false);
    expect(res.user.role).toBe('STUDENT');
    expect(res.user.accountStatus).toBe('ACTIVE');
    expect(res.user.active).toBe(true);
    expect(res.user.prn).toBe('26vvcecseaiml0198');
    expect(res.user.departmentId).toBe(DEFAULT_DEPTS['CSE-AIML']);
    expect(res.user.academicYear).toBe('2026-27');
    expect(res.user.passwordHash).toBeNull();
    const prefs = res.user.preferences as Record<string, unknown>;
    expect(prefs.joiningYear).toBe(2026);
    expect(prefs.pendingOnboarding).toMatchObject({
      isStudentPattern: true,
      needsAdminReview: false,
      prn: '26vvcecseaiml0198',
      joiningYear: 2026,
      branchCode: 'cseaiml',
      departmentCode: 'CSE-AIML',
      verified: true,
      emailDerived: true,
      approved: true,
      autoApproved: true,
      source: 'GOOGLE_SIGNIN',
    });
    expect(rows).toHaveLength(1);
  });

  it('auto-approves a previously pending student Google account on next sign-in without activating disabled accounts', async () => {
    const { repo } = createMemoryRepo([
      {
        id: 55,
        uid: 'g-pending-student',
        prn: '26vvcecse0015',
        employeeId: null,
        email: '26vvcecse0015@vvce.ac.in',
        fullName: 'Previously Pending Student',
        role: 'STUDENT',
        departmentId: DEFAULT_DEPTS.CSE,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'PENDING_APPROVAL',
        active: false,
        mustResetPassword: false,
        preferences: {
          joiningYear: 2026,
          pendingOnboarding: { source: 'GOOGLE_SIGNIN', needsAdminReview: false, approved: false },
        },
      },
      {
        id: 56,
        uid: 'g-disabled-student',
        prn: '26vvcecse0016',
        employeeId: null,
        email: '26vvcecse0016@vvce.ac.in',
        fullName: 'Disabled Student',
        role: 'STUDENT',
        departmentId: DEFAULT_DEPTS.CSE,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'DISABLED',
        active: false,
        mustResetPassword: false,
        preferences: {},
      },
    ]);

    const approved = await resolveGoogleSignInAccount(
      { uid: 'g-pending-student', email: '26vvcecse0015@vvce.ac.in', emailVerified: true },
      repo
    );
    expect(approved.autoApproved).toBe(true);
    expect(approved.user.accountStatus).toBe('ACTIVE');
    expect(approved.user.active).toBe(true);

    const disabled = await resolveGoogleSignInAccount(
      { uid: 'g-disabled-student', email: '26vvcecse0016@vvce.ac.in', emailVerified: true },
      repo
    );
    expect(disabled.autoApproved).toBe(false);
    expect(disabled.user.accountStatus).toBe('DISABLED');
    expect(disabled.user.active).toBe(false);
  });

  it('creates active Student with blank branch for unknown branch codes or missing department records', async () => {
    const { repo } = createMemoryRepo();
    const unknownBranch = await resolveGoogleSignInAccount(
      {
        uid: 'g-unknown-branch',
        email: '26vvcebiotech0001@vvce.ac.in',
        fullName: 'Unknown Branch Student',
        emailVerified: true,
      },
      repo
    );
    expect(unknownBranch.autoApproved).toBe(true);
    expect(unknownBranch.needsBranchAssignment).toBe(true);
    expect(unknownBranch.user.role).toBe('STUDENT');
    expect(unknownBranch.user.prn).toBe('26vvcebiotech0001');
    expect(unknownBranch.user.academicYear).toBe('2026-27');
    expect(unknownBranch.user.departmentId).toBeNull();
    expect(unknownBranch.user.accountStatus).toBe('ACTIVE');
    expect(unknownBranch.user.active).toBe(true);

    // Known branch code but department missing from DB
    const { repo: emptyDeptRepo } = createMemoryRepo([], {});
    const missingDept = await resolveGoogleSignInAccount(
      {
        uid: 'g-missing-dept',
        email: '26vvcecv0010@vvce.ac.in',
        fullName: 'Civil Student',
        emailVerified: true,
      },
      emptyDeptRepo
    );
    expect(missingDept.autoApproved).toBe(true);
    expect(missingDept.needsBranchAssignment).toBe(true);
    expect(missingDept.user.role).toBe('STUDENT');
    expect(missingDept.user.prn).toBe('26vvcecv0010');
    expect(missingDept.user.departmentId).toBeNull();
    expect(missingDept.user.accountStatus).toBe('ACTIVE');
    expect(missingDept.user.active).toBe(true);
  });

  it('creates active basic unverified FACULTY for non-student @vvce.ac.in emails and never assigns HOD/Dean/Principal/Admin', async () => {
    const { repo } = createMemoryRepo();
    const res = await resolveGoogleSignInAccount(
      {
        uid: 'g-hod-attempt',
        email: 'hod.cse@vvce.ac.in',
        fullName: 'New Staff Member',
        emailVerified: true,
      },
      repo
    );
    expect(res.autoApproved).toBe(true);
    expect(res.isBasicFaculty).toBe(true);
    expect(res.user.role).toBe('FACULTY');
    expect(res.user.prn).toBeNull();
    expect(res.user.departmentId).toBeNull();
    expect(res.user.accountStatus).toBe('ACTIVE');
    expect(res.user.active).toBe(true);
    expect(res.user.preferences).toMatchObject({
      facultyVerified: false,
      accessTier: 'BASIC_UNVERIFIED',
    });
  });

  it('allows personal @gmail.com sign-in ONLY when an admin has approved and linked it', async () => {
    const { repo } = createMemoryRepo([
      {
        id: 201,
        uid: 'linked-gmail-uid',
        prn: null,
        employeeId: 'EMP-901',
        email: 'visiting.prof@gmail.com',
        fullName: 'Visiting Professor',
        role: 'FACULTY',
        departmentId: 1,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: { adminApprovedPersonalEmail: true },
      },
      {
        id: 202,
        uid: null,
        prn: null,
        employeeId: null,
        email: 'unapproved@gmail.com',
        fullName: 'Random Gmail',
        role: 'STUDENT',
        departmentId: null,
        academicYear: null,
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
    ]);

    const approved = await resolveGoogleSignInAccount(
      { uid: 'linked-gmail-uid', email: 'visiting.prof@gmail.com', emailVerified: true },
      repo
    );
    expect(approved.user.id).toBe(201);
    expect(approved.user.accountStatus).toBe('ACTIVE');

    await expect(
      resolveGoogleSignInAccount(
        { uid: 'some-uid', email: 'unapproved@gmail.com', emailVerified: true },
        repo
      )
    ).rejects.toMatchObject({ code: 'NON_VVCE_EMAIL', statusCode: 403 });

    await expect(
      resolveGoogleSignInAccount(
        { uid: 'other-uid', email: 'visiting.prof@gmail.com', emailVerified: true },
        repo
      )
    ).rejects.toMatchObject({ code: 'GOOGLE_UID_MISMATCH', statusCode: 409 });
  });

  it('migrates legacy PENDING_APPROVAL Google accounts using exact rules and keeps disabled/rejected blocked', () => {
    const knownStudentPatch = classifyPendingGoogleAccount(
      {
        email: '26vvcecseaiml0198@vvce.ac.in',
        role: 'UNASSIGNED',
        prn: null,
        departmentId: null,
        academicYear: null,
        accountStatus: 'PENDING_APPROVAL',
        active: false,
        preferences: { pendingOnboarding: { source: 'GOOGLE_SIGNIN' } },
      },
      2
    );
    expect(knownStudentPatch).toMatchObject({
      role: 'STUDENT',
      accountStatus: 'ACTIVE',
      active: true,
      prn: '26vvcecseaiml0198',
      departmentId: 2,
      needsBranchAssignment: false,
    });

    const unknownBranchPatch = classifyPendingGoogleAccount(
      {
        email: '26vvcebiotech0002@vvce.ac.in',
        role: 'UNASSIGNED',
        prn: null,
        departmentId: null,
        academicYear: null,
        accountStatus: 'PENDING_APPROVAL',
        active: false,
        preferences: { pendingOnboarding: { source: 'GOOGLE_SIGNIN' } },
      },
      null
    );
    expect(unknownBranchPatch).toMatchObject({
      role: 'STUDENT',
      accountStatus: 'ACTIVE',
      active: true,
      prn: '26vvcebiotech0002',
      departmentId: null,
      needsBranchAssignment: true,
    });

    const facultyPatch = classifyPendingGoogleAccount(
      {
        email: 'anita.sharma@vvce.ac.in',
        role: 'UNASSIGNED',
        prn: null,
        departmentId: null,
        academicYear: null,
        accountStatus: 'PENDING_APPROVAL',
        active: false,
        preferences: { pendingOnboarding: { source: 'GOOGLE_SIGNIN' } },
      },
      null
    );
    expect(facultyPatch).toMatchObject({
      role: 'FACULTY',
      accountStatus: 'ACTIVE',
      active: true,
      isBasicFaculty: true,
      preferences: { facultyVerified: false, accessTier: 'BASIC_UNVERIFIED' },
    });

    // Disabled / rejected accounts are NEVER migrated
    expect(
      classifyPendingGoogleAccount(
        {
          email: '26vvcecse0001@vvce.ac.in',
          role: 'UNASSIGNED',
          prn: null,
          departmentId: null,
          academicYear: null,
          accountStatus: 'DISABLED',
          active: false,
          disabledReason: 'Rejected during review',
          preferences: { pendingOnboarding: { source: 'GOOGLE_SIGNIN' } },
        },
        1
      )
    ).toBeNull();
  });
});

describe('Basic unverified faculty server-side permission gate', () => {
  it('identifies only unverified FACULTY accounts as restricted', () => {
    expect(isBasicUnverifiedFaculty({ role: 'FACULTY', facultyVerified: false })).toBe(true);
    expect(isBasicUnverifiedFaculty({ role: 'FACULTY', preferences: { facultyVerified: false } })).toBe(true);
    expect(isBasicUnverifiedFaculty({ role: 'FACULTY', facultyVerified: true })).toBe(false);
    expect(isBasicUnverifiedFaculty({ role: 'FACULTY', preferences: {} })).toBe(false);
    expect(isBasicUnverifiedFaculty({ role: 'STUDENT', facultyVerified: false })).toBe(false);
    expect(isBasicUnverifiedFaculty({ role: 'HOD', facultyVerified: false })).toBe(false);
  });

  it('allows only own profile, own timetable, public announcements, and auth security routes', () => {
    // Allowed
    expect(isBasicFacultyAllowedRoute('GET', '/auth/me')).toBe(true);
    expect(isBasicFacultyAllowedRoute('GET', '/auth/profile')).toBe(true);
    expect(isBasicFacultyAllowedRoute('PATCH', '/auth/profile')).toBe(true);
    expect(isBasicFacultyAllowedRoute('GET', '/timetable')).toBe(true);
    expect(isBasicFacultyAllowedRoute('GET', '/events')).toBe(true);
    expect(isBasicFacultyAllowedRoute('GET', '/notifications')).toBe(true);
    expect(isBasicFacultyAllowedRoute('PATCH', '/notifications/42/read')).toBe(true);
    expect(isBasicFacultyAllowedRoute('POST', '/auth/set-password-google')).toBe(true);
    expect(isBasicFacultyAllowedRoute('POST', '/auth/change-password')).toBe(true);
    expect(isBasicFacultyAllowedRoute('POST', '/auth/logout')).toBe(true);

    // Blocked (student records, marks, approvals, edits)
    expect(isBasicFacultyAllowedRoute('GET', '/faculty/my-students')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/faculty/my-students/export')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/users')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/students/5/academic-history')).toBe(false);
    expect(isBasicFacultyAllowedRoute('PUT', '/admin/students/5/academic-record')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/issues')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/mentors/assignments')).toBe(false);
    expect(isBasicFacultyAllowedRoute('POST', '/events')).toBe(false);
    expect(isBasicFacultyAllowedRoute('PATCH', '/events/1')).toBe(false);
    expect(isBasicFacultyAllowedRoute('DELETE', '/events/1')).toBe(false);
    expect(isBasicFacultyAllowedRoute('POST', '/timetable/entries')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/change-requests')).toBe(false);
    expect(isBasicFacultyAllowedRoute('PATCH', '/change-requests/1')).toBe(false);
    expect(isBasicFacultyAllowedRoute('POST', '/users/1/approve')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/builder/exams')).toBe(false);
    expect(isBasicFacultyAllowedRoute('GET', '/reports')).toBe(false);
  });
});

describe('Account linking & duplicate identifier checks', () => {
  it('links Google uid case-insensitively by email to existing password account and preserves password/role/status', async () => {
    const existingHash = hashPassword('Existing!Pass99');
    const { repo, rows } = createMemoryRepo([
      {
        id: 42,
        uid: null,
        prn: '4VV24CI012',
        employeeId: null,
        email: 'Student.One@VVCE.ac.in',
        fullName: '',
        role: 'CR',
        departmentId: 2,
        academicYear: '2024-25',
        avatarUrl: null,
        passwordHash: existingHash,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
    ]);

    const res = await resolveGoogleSignInAccount(
      {
        uid: 'google-uid-42',
        email: 'student.one@vvce.ac.in',
        fullName: 'Asha Rao',
        avatarUrl: 'https://lh3.googleusercontent.com/asha.png',
        emailVerified: true,
      },
      repo
    );

    expect(res.user.id).toBe(42);
    expect(res.isNew).toBe(false);
    expect(res.linkedNow).toBe(true);
    expect(res.user.uid).toBe('google-uid-42');
    expect(res.user.fullName).toBe('Asha Rao');
    expect(res.user.avatarUrl).toBe('https://lh3.googleusercontent.com/asha.png');
    expect(res.filledFields).toEqual(['fullName', 'avatarUrl']);
    expect(res.user.passwordHash).toBe(existingHash);
    expect(verifyPassword('Existing!Pass99', res.user.passwordHash)).toBe(true);
    expect(res.user.role).toBe('CR');
    expect(res.user.accountStatus).toBe('ACTIVE');
    expect(rows).toHaveLength(1);
  });

  it('links Google sign-in to an existing account matching derived student PRN (case-insensitive) without creating duplicates', async () => {
    const { repo, rows } = createMemoryRepo([
      {
        id: 88,
        uid: null,
        prn: '26VVCECSEAIML0198',
        employeeId: null,
        email: 'legacy.alias@vvce.ac.in',
        fullName: 'Admin Created Student',
        role: 'STUDENT',
        departmentId: 2,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: hashPassword('Pass!1234'),
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: { adminEdited: true },
      },
    ]);

    const res = await resolveGoogleSignInAccount(
      {
        uid: 'google-uid-88',
        email: '26vvcecseaiml0198@vvce.ac.in',
        fullName: 'Google Name',
        emailVerified: true,
      },
      repo
    );

    expect(res.user.id).toBe(88);
    expect(res.isNew).toBe(false);
    expect(res.linkedNow).toBe(true);
    expect(res.user.uid).toBe('google-uid-88');
    // Preserves admin-created fields
    expect(res.user.fullName).toBe('Admin Created Student');
    expect(res.user.prn).toBe('26VVCECSEAIML0198');
    expect(res.user.email).toBe('legacy.alias@vvce.ac.in');
    expect(rows).toHaveLength(1);
  });

  it('never overwrites admin corrections even if a field is empty when adminEdited lock is set', async () => {
    const { repo } = createMemoryRepo([
      {
        id: 91,
        uid: null,
        prn: null,
        employeeId: null,
        email: '26vvcecse0050@vvce.ac.in',
        fullName: 'Corrected Name',
        role: 'STUDENT',
        departmentId: null,
        academicYear: null,
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: { adminEdited: true },
      },
    ]);

    const res = await resolveGoogleSignInAccount(
      {
        uid: 'google-uid-91',
        email: '26vvcecse0050@vvce.ac.in',
        fullName: 'Different Name',
        emailVerified: true,
      },
      repo
    );

    expect(res.user.id).toBe(91);
    expect(res.user.prn).toBeNull();
    expect(res.user.departmentId).toBeNull();
    expect(res.user.academicYear).toBeNull();
    expect(res.user.fullName).toBe('Corrected Name');
  });

  it('blocks login with 409 conflict if email and derived PRN match two different existing accounts', async () => {
    const { repo } = createMemoryRepo([
      {
        id: 1,
        uid: null,
        prn: '4VV26CI001',
        employeeId: null,
        email: '26vvcecseaiml0198@vvce.ac.in',
        fullName: 'User A',
        role: 'STUDENT',
        departmentId: 2,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
      {
        id: 2,
        uid: null,
        prn: '26vvcecseaiml0198',
        employeeId: null,
        email: 'other@vvce.ac.in',
        fullName: 'User B',
        role: 'STUDENT',
        departmentId: 2,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
    ]);

    await expect(
      resolveGoogleSignInAccount(
        {
          uid: 'google-conflict',
          email: '26vvcecseaiml0198@vvce.ac.in',
          emailVerified: true,
        },
        repo
      )
    ).rejects.toMatchObject({ code: 'EMAIL_PRN_CONFLICT', statusCode: 409 });
  });

  it('does not overwrite already-populated name or photo when linking Google', async () => {
    const { repo } = createMemoryRepo([
      {
        id: 7,
        uid: null,
        prn: '4VV24CI007',
        employeeId: null,
        email: 'kiran@vvce.ac.in',
        fullName: 'Official VVCE Name',
        role: 'STUDENT',
        departmentId: 1,
        academicYear: '2024-25',
        avatarUrl: 'https://existing.example/avatar.png',
        passwordHash: hashPassword('Secret!123'),
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
    ]);

    const res = await resolveGoogleSignInAccount(
      {
        uid: 'google-uid-7',
        email: 'kiran@vvce.ac.in',
        fullName: 'Different Google Nickname',
        avatarUrl: 'https://lh3.googleusercontent.com/other.png',
        emailVerified: true,
      },
      repo
    );

    expect(res.user.id).toBe(7);
    expect(res.user.fullName).toBe('Official VVCE Name');
    expect(res.user.avatarUrl).toBe('https://existing.example/avatar.png');
    expect(res.filledFields).toEqual([]);
  });

  it('blocks Google sign-in if the account is already linked to a different Google uid', async () => {
    const { repo } = createMemoryRepo([
      {
        id: 19,
        uid: 'original-uid',
        prn: '4VV24CI019',
        employeeId: null,
        email: 'linked@vvce.ac.in',
        fullName: 'Linked Student',
        role: 'STUDENT',
        departmentId: 1,
        academicYear: '2024-25',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
    ]);

    let caught: unknown;
    try {
      await resolveGoogleSignInAccount(
        {
          uid: 'different-uid',
          email: 'linked@vvce.ac.in',
          emailVerified: true,
        },
        repo
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(GoogleAccountError);
    expect((caught as GoogleAccountError).code).toBe('GOOGLE_UID_MISMATCH');
    expect((caught as GoogleAccountError).statusCode).toBe(409);
  });

  it('reports duplicate emails (case-insensitive), PRNs, and Employee IDs without merging or deleting', () => {
    const input = [
      { id: 1, fullName: 'A', email: 'Dup@vvce.ac.in', prn: '4VV24CI001', employeeId: null, role: 'STUDENT', accountStatus: 'ACTIVE', active: true, uid: 'u1' },
      { id: 2, fullName: 'B', email: 'dup@vvce.ac.in', prn: '4vv24ci001', employeeId: null, role: 'STUDENT', accountStatus: 'PENDING_APPROVAL', active: false, uid: null },
      { id: 3, fullName: 'C', email: 'fac1@vvce.ac.in', prn: null, employeeId: 'EMP 10', role: 'FACULTY', accountStatus: 'ACTIVE', active: true, uid: null },
      { id: 4, fullName: 'D', email: 'fac2@vvce.ac.in', prn: null, employeeId: 'EMP10', role: 'FACULTY', accountStatus: 'ACTIVE', active: true, uid: null },
    ];
    const report = detectDuplicateIdentifiers(input);
    expect(report.emails).toHaveLength(1);
    expect(report.emails[0].count).toBe(2);
    expect(report.prns).toHaveLength(1);
    expect(report.employeeIds).toHaveLength(1);
    expect(report.totalDuplicateGroups).toBe(3);
    expect(input).toHaveLength(4);
  });
});

describe('DEFAULT_USER_PASSWORD & forced password reset gate', () => {
  const MOCK_ENV_SECRET = 'TempInit!Test2026';

  it('applies DEFAULT_USER_PASSWORD ONLY to STUDENT, CR, and FACULTY roles and keeps 72h forced reset for all others', () => {
    expect(isDefaultPasswordEligibleRole('STUDENT')).toBe(true);
    expect(isDefaultPasswordEligibleRole('CR')).toBe(true);
    expect(isDefaultPasswordEligibleRole('FACULTY')).toBe(true);

    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    for (const role of ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD', 'NON_FACULTY']) {
      expect(isDefaultPasswordEligibleRole(role)).toBe(false);
      const res = resolveInitialAccountPassword({ role, envPassword: MOCK_ENV_SECRET, nowMs: now });
      expect(res.usedDefaultPassword).toBe(false);
      expect(res.passwordMode).toBe('GENERATED');
      expect(res.password).not.toBe(MOCK_ENV_SECRET);
      expect(res.mustResetPassword).toBe(true);
      expect(res.expiresAt).not.toBeNull();
      expect(res.expiresAt!.getTime() - now).toBe(ONE_TIME_PASSWORD_TTL_MS);
    }
  });

  it('never expires and does not force reset when DEFAULT_USER_PASSWORD is set for eligible roles', () => {
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    for (const role of ['STUDENT', 'CR', 'FACULTY']) {
      const res = resolveInitialAccountPassword({
        role,
        envPassword: MOCK_ENV_SECRET,
        nowMs: now,
      });
      expect(res.usedDefaultPassword).toBe(true);
      expect(res.passwordMode).toBe('DEFAULT');
      expect(res.mustResetPassword).toBe(false);
      expect(res.expiresAt).toBeNull();
    }
  });

  it('keeps 72-hour expiry and forced reset on random one-time passwords when DEFAULT_USER_PASSWORD is unset', () => {
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const a = resolveInitialAccountPassword({ role: 'STUDENT', envPassword: '', nowMs: now });
    const b = resolveInitialAccountPassword({ role: 'STUDENT', envPassword: undefined, nowMs: now });
    expect(a.usedDefaultPassword).toBe(false);
    expect(a.passwordMode).toBe('GENERATED');
    expect(b.passwordMode).toBe('GENERATED');
    expect(a.mustResetPassword).toBe(true);
    expect(a.expiresAt).not.toBeNull();
    expect(a.expiresAt!.getTime() - now).toBe(ONE_TIME_PASSWORD_TTL_MS);
    expect(isOneTimePasswordExpired(a.expiresAt, now + ONE_TIME_PASSWORD_TTL_MS - 1000)).toBe(false);
    expect(isOneTimePasswordExpired(a.expiresAt, now + ONE_TIME_PASSWORD_TTL_MS + 1000)).toBe(true);
    expect(a.password).not.toBe(b.password);
    expect(a.password.length).toBeGreaterThanOrEqual(14);
  });

  it('detects reuse of DEFAULT_USER_PASSWORD in constant time', () => {
    expect(isPasswordMatchingDefault(MOCK_ENV_SECRET, MOCK_ENV_SECRET)).toBe(true);
    expect(isPasswordMatchingDefault('Different!Pass99', MOCK_ENV_SECRET)).toBe(false);
    expect(isPasswordMatchingDefault(MOCK_ENV_SECRET, '')).toBe(false);
  });

  it('exempts only /auth/me, /auth/change-password, /auth/set-password-google, and /auth/logout from forced password reset gate', () => {
    expect(isPasswordResetExemptPath('/auth/me')).toBe(true);
    expect(isPasswordResetExemptPath('/auth/change-password')).toBe(true);
    expect(isPasswordResetExemptPath('/auth/set-password-google')).toBe(true);
    expect(isPasswordResetExemptPath('/auth/logout')).toBe(true);
    expect(isPasswordResetExemptPath('/auth/logout/')).toBe(true);

    expect(isPasswordResetExemptPath('/reference')).toBe(false);
    expect(isPasswordResetExemptPath('/timetable')).toBe(false);
    expect(isPasswordResetExemptPath('/users')).toBe(false);
    expect(isPasswordResetExemptPath('/auth/profile')).toBe(false);
  });

  it('matches DEFAULT_USER_PASSWORD strictly verbatim and case-sensitively', () => {
    expect(readConfiguredDefaultUserPassword('MockEnv!26')).toBe('MockEnv!26');
    expect(readConfiguredDefaultUserPassword('   ')).toBeNull();
    expect(readConfiguredDefaultUserPassword('')).toBeNull();
    expect(readConfiguredDefaultUserPassword(undefined)).toBeNull();

    expect(isPasswordMatchingDefault('MockEnv!26', 'MockEnv!26')).toBe(true);
    expect(isPasswordMatchingDefault('mockenv!26', 'MockEnv!26')).toBe(false);
    expect(isPasswordMatchingDefault('MockEnv!26 ', 'MockEnv!26')).toBe(false);
    expect(isPasswordMatchingDefault(' MockEnv!26', 'MockEnv!26')).toBe(false);
  });

  it('resolveDefaultPasswordPatchForRole applies only to passwordless STUDENT, CR, and FACULTY with no expiry and no forced reset', () => {
    for (const role of ['STUDENT', 'CR', 'FACULTY']) {
      const patch = resolveDefaultPasswordPatchForRole({
        role,
        existingPasswordHash: null,
        envPassword: MOCK_ENV_SECRET,
      });
      expect(patch).not.toBeNull();
      expect(patch!.mustResetPassword).toBe(false);
      expect(patch!.tempPasswordExpiresAt).toBeNull();
      expect(verifyPassword(MOCK_ENV_SECRET, patch!.passwordHash)).toBe(true);
      expect(verifyPassword(MOCK_ENV_SECRET.toLowerCase(), patch!.passwordHash)).toBe(false);

      // Never overwrites an already-set password
      expect(
        resolveDefaultPasswordPatchForRole({
          role,
          existingPasswordHash: hashPassword('UserCustom!99'),
          envPassword: MOCK_ENV_SECRET,
        })
      ).toBeNull();
    }

    for (const role of ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD', 'NON_FACULTY']) {
      expect(
        resolveDefaultPasswordPatchForRole({
          role,
          existingPasswordHash: null,
          envPassword: MOCK_ENV_SECRET,
        })
      ).toBeNull();
    }

    // Returns null when env var is unset
    expect(
      resolveDefaultPasswordPatchForRole({
        role: 'STUDENT',
        existingPasswordHash: null,
        envPassword: '',
      })
    ).toBeNull();
  });

  it('provisions hashed DEFAULT_USER_PASSWORD (no expiry, no forced reset) on new Google Student and Faculty accounts and derives year/semester without guessing section', async () => {
    const { repo, rows } = createMemoryRepo();

    const studentRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-student-default-pw',
        email: '25vvcecseaiml0042@vvce.ac.in',
        fullName: 'Meera Nair',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
        currentAcademicPeriod: { label: '2026-27', startYear: 2026, term: 'EVEN' },
      },
      repo
    );

    expect(studentRes.isNew).toBe(true);
    expect(studentRes.user.role).toBe('STUDENT');
    expect(studentRes.user.prn).toBe('25vvcecseaiml0042');
    expect(studentRes.user.joiningYear).toBe(2025);
    expect(studentRes.user.yearOfStudy).toBe(2);
    expect(studentRes.user.semester).toBe(4);
    expect(studentRes.user.sectionId ?? null).toBeNull(); // never guessed
    expect(studentRes.user.academicReviewStatus).toBe('VALID');
    expect(studentRes.user.academicYear).toBe('2026-27');
    expect(studentRes.user.mustResetPassword).toBe(false);
    expect(studentRes.user.tempPasswordExpiresAt).toBeNull();
    expect((studentRes.user.preferences as Record<string, unknown>).usingDefaultPassword).toBe(true);
    expect(verifyPassword(MOCK_ENV_SECRET, studentRes.user.passwordHash)).toBe(true);
    expect(verifyPassword(MOCK_ENV_SECRET.toUpperCase(), studentRes.user.passwordHash)).toBe(false);

    // Same user record is found by PRN + password lookup
    const byPrn = rows.find((r) => r.prn === '25vvcecseaiml0042');
    expect(byPrn?.id).toBe(studentRes.user.id);

    const facultyRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-faculty-default-pw',
        email: 'new.faculty@vvce.ac.in',
        fullName: 'Dr. Ravi Kumar',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
      },
      repo
    );

    expect(facultyRes.isNew).toBe(true);
    expect(facultyRes.user.role).toBe('FACULTY');
    expect(facultyRes.user.mustResetPassword).toBe(false);
    expect(facultyRes.user.tempPasswordExpiresAt).toBeNull();
    expect((facultyRes.user.preferences as Record<string, unknown>).usingDefaultPassword).toBe(true);
    expect(verifyPassword(MOCK_ENV_SECRET, facultyRes.user.passwordHash)).toBe(true);
  });

  it('backfills default password on passwordless accounts, clears expiry/forced reset on accounts still on the default, keeps random OTP expiry intact, never overwrites user passwords, and never touches leadership/admin roles', async () => {
    const customHash = hashPassword('MyPersonal!Pass88');
    const expiredDefaultHash = hashPassword(MOCK_ENV_SECRET);
    const randomOtpHash = hashPassword('RandomOtp!72hr');
    const pastExpiry = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const { repo } = createMemoryRepo([
      {
        id: 301,
        uid: 'g-existing-pwless',
        prn: '26vvcecse0091',
        employeeId: null,
        email: '26vvcecse0091@vvce.ac.in',
        fullName: 'Legacy Google Student',
        role: 'STUDENT',
        departmentId: 1,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
      {
        id: 302,
        uid: 'g-existing-haspw',
        prn: '26vvcecse0092',
        employeeId: null,
        email: '26vvcecse0092@vvce.ac.in',
        fullName: 'Student With Own Password',
        role: 'STUDENT',
        departmentId: 1,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: customHash,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
      {
        id: 303,
        uid: 'g-existing-hod',
        prn: null,
        employeeId: 'HOD-01',
        email: 'hod.mech@vvce.ac.in',
        fullName: 'HOD Mechanical',
        role: 'HOD',
        departmentId: 6,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: null,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: false,
        preferences: {},
      },
      {
        id: 304,
        uid: 'g-existing-expired-default',
        prn: '26vvcecse0094',
        employeeId: null,
        email: '26vvcecse0094@vvce.ac.in',
        fullName: 'Expired Default Student',
        role: 'STUDENT',
        departmentId: 1,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: expiredDefaultHash,
        tempPasswordExpiresAt: pastExpiry,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: true,
        preferences: {},
      },
      {
        id: 305,
        uid: 'g-existing-random-otp',
        prn: '26vvcecse0095',
        employeeId: null,
        email: '26vvcecse0095@vvce.ac.in',
        fullName: 'Random OTP Student',
        role: 'STUDENT',
        departmentId: 1,
        academicYear: '2026-27',
        avatarUrl: null,
        passwordHash: randomOtpHash,
        tempPasswordExpiresAt: pastExpiry,
        accountStatus: 'ACTIVE',
        active: true,
        mustResetPassword: true,
        preferences: {},
      },
    ]);

    const pwlessRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-existing-pwless',
        email: '26vvcecse0091@vvce.ac.in',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
      },
      repo
    );
    expect(pwlessRes.user.id).toBe(301);
    expect(pwlessRes.user.mustResetPassword).toBe(false);
    expect(pwlessRes.user.tempPasswordExpiresAt).toBeNull();
    expect((pwlessRes.user.preferences as Record<string, unknown>).usingDefaultPassword).toBe(true);
    expect(verifyPassword(MOCK_ENV_SECRET, pwlessRes.user.passwordHash)).toBe(true);

    const hasPwRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-existing-haspw',
        email: '26vvcecse0092@vvce.ac.in',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
      },
      repo
    );
    expect(hasPwRes.user.id).toBe(302);
    expect(hasPwRes.user.passwordHash).toBe(customHash);
    expect(hasPwRes.user.mustResetPassword).toBe(false);
    expect(verifyPassword('MyPersonal!Pass88', hasPwRes.user.passwordHash)).toBe(true);

    const hodRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-existing-hod',
        email: 'hod.mech@vvce.ac.in',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
      },
      repo
    );
    expect(hodRes.user.id).toBe(303);
    expect(hodRes.user.passwordHash).toBeNull();
    expect(hodRes.user.mustResetPassword).toBe(false);

    // Existing expired default account has expiry & forced-reset cleared while keeping passwordHash
    const expiredDefaultRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-existing-expired-default',
        email: '26vvcecse0094@vvce.ac.in',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
      },
      repo
    );
    expect(expiredDefaultRes.user.id).toBe(304);
    expect(expiredDefaultRes.user.passwordHash).toBe(expiredDefaultHash);
    expect(expiredDefaultRes.user.mustResetPassword).toBe(false);
    expect(expiredDefaultRes.user.tempPasswordExpiresAt).toBeNull();
    expect((expiredDefaultRes.user.preferences as Record<string, unknown>).usingDefaultPassword).toBe(true);

    // Existing random OTP account KEEPS its expiry & forced reset!
    const randomOtpRes = await resolveGoogleSignInAccount(
      {
        uid: 'g-existing-random-otp',
        email: '26vvcecse0095@vvce.ac.in',
        emailVerified: true,
        envDefaultPassword: MOCK_ENV_SECRET,
      },
      repo
    );
    expect(randomOtpRes.user.id).toBe(305);
    expect(randomOtpRes.user.passwordHash).toBe(randomOtpHash);
    expect(randomOtpRes.user.mustResetPassword).toBe(true);
    expect(randomOtpRes.user.tempPasswordExpiresAt).toEqual(pastExpiry);
  });
});
