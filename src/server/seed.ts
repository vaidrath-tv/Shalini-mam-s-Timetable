import { and, count, eq, sql } from 'drizzle-orm';
import { db, ensureLocalSchemaReady } from '../db/index.ts';
import {
  departments,
  academicYears,
  sections,
  users,
  subjects,
  facultyProfiles,
  facultyAssignments,
  rooms,
  timingConfigs,
  timetableVersions,
  timetableEntries,
  events,
  notifications,
  auditLogs,
  campusSettings,
  subjectModules,
  subjectAllotments,
  facultyRooms,
  facultyRoomAllocations,
} from '../db/schema.ts';
import {
  BLOCKED_PERSONAL_EMAIL_MESSAGE,
  DEAN_EMAIL,
  PRINCIPAL_EMAIL,
  hashPassword,
  isAllowedCollegeEmail,
  verifyPassword,
} from './auth.ts';
import { resolveLeadershipPasswordPatch, resolvePrincipalPasswordPatch } from './passwordService.ts';

export const DEFAULT_VVCE_LOGO_URL = '/assets/vvce-logo.png';
const LEGACY_GENERATED_LOGO_URL = '/src/assets/images/vvce_official_logo_1795737770589.jpg';
const LEGACY_AISTUDIO_LOGO_URL = '/assets/aistudio/image_8a9db344.png';

let seedPromise: Promise<void> | null = null;
let seeded = false;

export const DEFAULT_TIMING_GROUP_A_SLOTS = [
  { index: 0, label: 'Period 1', startTime: '08:00', endTime: '09:00' },
  { index: 1, label: 'Period 2', startTime: '09:00', endTime: '10:00' },
  { index: 2, label: 'Morning Break', startTime: '10:00', endTime: '10:30', isBreak: true, breakType: 'MORNING' as const },
  { index: 3, label: 'Period 3', startTime: '10:30', endTime: '11:30' },
  { index: 4, label: 'Period 4', startTime: '11:30', endTime: '12:30' },
  { index: 5, label: 'Lunch Break', startTime: '12:30', endTime: '13:30', isBreak: true, breakType: 'LUNCH' as const },
  { index: 6, label: 'Period 5', startTime: '13:30', endTime: '14:30' },
  { index: 7, label: 'Period 6', startTime: '14:30', endTime: '15:30' },
];

export const DEFAULT_TIMING_GROUP_B_SLOTS = [
  { index: 0, label: 'Period 1', startTime: '08:00', endTime: '09:00' },
  { index: 1, label: 'Period 2', startTime: '09:00', endTime: '10:00' },
  { index: 2, label: 'Period 3', startTime: '10:00', endTime: '11:00' },
  { index: 3, label: 'Morning Break', startTime: '11:00', endTime: '11:30', isBreak: true, breakType: 'MORNING' as const },
  { index: 4, label: 'Period 4', startTime: '11:30', endTime: '12:30' },
  { index: 5, label: 'Period 5', startTime: '12:30', endTime: '13:30' },
  { index: 6, label: 'Lunch Break', startTime: '13:30', endTime: '14:30', isBreak: true, breakType: 'LUNCH' as const },
  { index: 7, label: 'Period 6', startTime: '14:30', endTime: '15:30' },
  { index: 8, label: 'Period 7', startTime: '15:30', endTime: '16:30' },
];

export async function ensureSeeded(): Promise<void> {
  if (seeded) return;
  if (!seedPromise) {
    seedPromise = runSeed().finally(() => {
      seedPromise = null;
    });
  }
  await seedPromise;
}

async function syncExistingPilotUpgrades(): Promise<void> {
  // 1. Ensure official VVCE logo and official college name/address are applied
  const brandRows = await db.select().from(campusSettings).where(eq(campusSettings.key, 'branding')).limit(1);
  if (brandRows[0]?.value) {
    const val = brandRows[0].value as Record<string, unknown>;
    const currentLogo = typeof val.logoUrl === 'string' ? val.logoUrl.trim() : '';
    const currentInst = typeof val.institutionName === 'string' ? val.institutionName.trim() : '';
    const needsLogoFix =
      !currentLogo ||
      currentLogo === LEGACY_GENERATED_LOGO_URL ||
      currentLogo === LEGACY_AISTUDIO_LOGO_URL;
    const needsNameFix = !currentInst || /vivekananda/i.test(currentInst);
    if (needsLogoFix || needsNameFix) {
      await db
        .update(campusSettings)
        .set({
          value: {
            ...val,
            ...(needsLogoFix ? { logoUrl: DEFAULT_VVCE_LOGO_URL } : {}),
            ...(needsNameFix ? { institutionName: 'Vidyavardhaka College of Engineering' } : {}),
          },
          updatedAt: new Date(),
        })
        .where(eq(campusSettings.key, 'branding'));
    }
  }

  // 1a. In production, always strip any demo user accounts (never touch principal@vvce.ac.in or real accounts).
  // In development/testing, provision only the 6 authorized development demo accounts without touching real accounts.
  if (process.env.NODE_ENV === 'production') {
    await db
      .delete(users)
      .where(and(eq(users.isDemo, true), sql`LOWER(${users.email}) != ${PRINCIPAL_EMAIL}`))
      .catch((err) => console.error('Demo user cleanup warning:', err));
  }

  // 1c. Ensure the permanent Principal & Dean accounts exist (never hardcoded passwords)
  await ensurePermanentLeadershipAccounts();

  // 1d. Normalize any legacy PRNs containing internal whitespace into continuous PRNs
  const allUsersForPrn = await db.select({ id: users.id, prn: users.prn }).from(users);
  for (const u of allUsersForPrn) {
    if (u.prn && /\s/.test(u.prn)) {
      const normalized = u.prn.replace(/\s+/g, '');
      await db.update(users).set({ prn: normalized }).where(eq(users.id, u.id));
    }
  }

  // 2. Fix demo Thursday workshop room from AI-LAB-1 (cap 36) to SH-01 (cap 180) for zero warnings
  const allRooms = await db.select().from(rooms);
  const sh01 = allRooms.find((r) => r.roomNumber === 'SH-01');
  const aiLab1 = allRooms.find((r) => r.roomNumber === 'AI-LAB-1');
  if (sh01 && aiLab1) {
    const existingEntries = await db.select().from(timetableEntries);
    for (const e of existingEntries) {
      if (e.entryType === 'WORKSHOP' && e.roomId === aiLab1.id && !e.labBatch) {
        await db.update(timetableEntries).set({ roomId: sh01.id }).where(eq(timetableEntries.id, e.id));
      }
    }
  }

  // 3. Apply Official VVCE Department-to-Block Directory Mappings (idempotent; never overwrites admin-verified edits)
  const officialBlockMap: Record<string, { building: string; officeRoom?: string }> = {
    CSE: { building: 'M-Block', officeRoom: 'M-Block Department Office' },
    'CSE-AIML': { building: 'M-Block', officeRoom: 'M-Block AI & ML Office' },
    ECE: { building: 'C-Block', officeRoom: 'C-Block ECE Office' },
    EEE: { building: 'C-Block', officeRoom: 'C-Block EEE Office' },
    ME: { building: 'D-Block', officeRoom: 'D-Block Mechanical Office' },
    CV: { building: 'B-Block', officeRoom: 'B-Block Civil Office' },
    MBA: { building: 'A-Block', officeRoom: 'A-Block MBA Office' },
    'MTECH-CSE': { building: 'M-Block', officeRoom: 'M-Block PG Office' },
    'MTECH-ECE': { building: 'C-Block', officeRoom: 'C-Block PG Office' },
    'MTECH-CV': { building: 'B-Block', officeRoom: 'B-Block PG Office' },
  };

  let allDepts = await db.select().from(departments);
  const existingDeptCodes = new Set(allDepts.map((d) => d.code));

  // Idempotently ensure the 3 official M.Tech departments exist with their official VVCE blocks
  const missingMtech = [
    {
      code: 'MTECH-CSE',
      name: 'M.Tech Computer Science & Engineering',
      hodName: 'Dr. R. Srinivas (DEMO)',
      building: 'M-Block',
      officeRoom: 'M-Block PG Office',
      isBlockVerified: true,
      active: true,
      isDemo: true,
    },
    {
      code: 'MTECH-ECE',
      name: 'M.Tech Electronics & Communication Engineering',
      hodName: 'Dr. Meenakshi Nair (DEMO)',
      building: 'C-Block',
      officeRoom: 'C-Block PG Office',
      isBlockVerified: true,
      active: true,
      isDemo: true,
    },
    {
      code: 'MTECH-CV',
      name: 'M.Tech Civil Engineering',
      hodName: 'Dr. Shobha Murthy (DEMO)',
      building: 'B-Block',
      officeRoom: 'B-Block PG Office',
      isBlockVerified: true,
      active: true,
      isDemo: true,
    },
  ].filter((d) => !existingDeptCodes.has(d.code));

  if (missingMtech.length > 0) {
    await db.insert(departments).values(missingMtech).onConflictDoNothing();
    allDepts = await db.select().from(departments);
  }

  for (const dept of allDepts) {
    const mapped = officialBlockMap[dept.code];
    if (mapped && !dept.isBlockVerified) {
      await db
        .update(departments)
        .set({
          building: mapped.building,
          officeRoom: dept.officeRoom || mapped.officeRoom || '',
          isBlockVerified: true,
        })
        .where(eq(departments.id, dept.id));
    }
  }

  // 3b. Ensure ISE Sem 3, ECE Sem 1, CSE Sem 5/7, and AIML Sem 5 all have complete subject curricula & classrooms
  allDepts = await db.select().from(departments);
  const allSubjects = await db.select().from(subjects);
  const allFaculty = await db.select().from(facultyProfiles);
  const deptByCode = new Map(allDepts.map((d) => [d.code, d.id]));
  const existingCodes = new Set(allSubjects.map((s) => s.code));
  const existingRooms = new Set(allRooms.map((r) => r.roomNumber));

  const iseId = deptByCode.get('ISE');
  const eceId = deptByCode.get('ECE');
  const cseId = deptByCode.get('CSE');
  const aimlId = deptByCode.get('CSE-AIML');

  // Add department classrooms for ISE & ECE if missing
  const extraRooms = [
    iseId && !existingRooms.has('IS-201')
      ? { roomNumber: 'IS-201', building: 'CS & IT Block', floor: '2nd Floor', departmentId: iseId, roomType: 'CLASSROOM', capacity: 68, equipment: ['Smart Board', 'Projector'], isDemo: true }
      : null,
    iseId && !existingRooms.has('IS-LAB-1')
      ? { roomNumber: 'IS-LAB-1', building: 'CS & IT Block', floor: '2nd Floor', departmentId: iseId, roomType: 'COMPUTER_LAB', capacity: 36, equipment: ['36 Workstations', 'Linux & Web Stack'], labDesignation: 'Information Science Lab', isDemo: true }
      : null,
    eceId && !existingRooms.has('EC-201')
      ? { roomNumber: 'EC-201', building: 'Electronics Block', floor: '2nd Floor', departmentId: eceId, roomType: 'CLASSROOM', capacity: 68, equipment: ['Projector', 'Smart Board'], isDemo: true }
      : null,
    eceId && !existingRooms.has('EC-LAB-2')
      ? { roomNumber: 'EC-LAB-2', building: 'Electronics Block', floor: '1st Floor', departmentId: eceId, roomType: 'ELECTRONICS_LAB', capacity: 36, equipment: ['FPGA Kits', 'Signal Generators'], labDesignation: 'Digital Electronics Lab', isDemo: true }
      : null,
  ].filter(Boolean) as Array<typeof rooms.$inferInsert>;

  if (extraRooms.length > 0) {
    await db.insert(rooms).values(extraRooms).onConflictDoNothing();
  }

  // Add curriculum subjects for ISE Sem 3, ECE Sem 1, CSE Sem 5, CSE Sem 7, AIML Sem 5 if missing
  const extraSubjects: Array<typeof subjects.$inferInsert> = [
    // ISE Sem 3
    ...(iseId
      ? [
          { code: '24IS31', name: 'Discrete Mathematics & Graph Theory', departmentId: iseId, semester: 3, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 0, weeklyTutorialHours: 1, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24IS32', name: 'Data Structures & File Systems', departmentId: iseId, semester: 3, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
          { code: '24IS33', name: 'Computer Organization & Architecture', departmentId: iseId, semester: 3, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24IS34', name: 'Object-Oriented Java Programming', departmentId: iseId, semester: 3, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
          { code: '24IS35', name: 'Web & Cloud Foundations', departmentId: iseId, semester: 3, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
        ]
      : []),
    // ECE Sem 1
    ...(eceId
      ? [
          { code: '24EC11', name: 'Engineering Mathematics I', departmentId: eceId, semester: 1, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 0, weeklyTutorialHours: 1, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24EC12', name: 'Engineering Physics & Photonics', departmentId: eceId, semester: 1, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'PHYSICS_LAB', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
          { code: '24EC13', name: 'Basic Electronics & Circuit Analysis', departmentId: eceId, semester: 1, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'ELECTRONICS_LAB', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
          { code: '24EC14', name: 'Problem Solving with C Programming', departmentId: eceId, semester: 1, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24EC15', name: 'Digital Logic Fundamentals', departmentId: eceId, semester: 1, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
        ]
      : []),
    // Extra CSE Sem 5 & 7 subjects for rich full-week schedules
    ...(cseId
      ? [
          { code: '24CS53', name: 'Database Systems & Transactions', departmentId: cseId, semester: 5, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
          { code: '24CS54', name: 'Theory of Computation', departmentId: cseId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 1, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24CS55', name: 'Artificial Intelligence Principles', departmentId: cseId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24CS73', name: 'Machine Learning Operations (MLOps)', departmentId: cseId, semester: 7, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
          { code: '24CS74', name: 'Cyber Security & Cryptography', departmentId: cseId, semester: 7, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
        ]
      : []),
    // Extra AIML Sem 5 subjects
    ...(aimlId
      ? [
          { code: '24AIML54', name: 'Reinforcement Learning & Autonomous Agents', departmentId: aimlId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
          { code: '24AIML55', name: 'Big Data & Distributed Analytics', departmentId: aimlId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 1, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
        ]
      : []),
  ].filter((s) => !existingCodes.has(s.code));

  let newlyInsertedSubjects: Array<typeof subjects.$inferSelect> = [];
  if (extraSubjects.length > 0) {
    newlyInsertedSubjects = await db.insert(subjects).values(extraSubjects).returning();
  }

  // Add ISE & ECE faculty if missing so those departments have dedicated instructors
  const existingFacCodes = new Set(allFaculty.map((f) => f.facultyCode));
  const allSubjNow = [...allSubjects, ...newlyInsertedSubjects];
  const idsFor = (codes: string[]) =>
    codes.map((c) => allSubjNow.find((s) => s.code === c)?.id).filter(Boolean) as number[];

  const extraFaculty = [
    iseId && !existingFacCodes.has('VVCE-ISE-01')
      ? {
          facultyCode: 'VVCE-ISE-01',
          fullName: 'Dr. Vikram Hegde (DEMO)',
          email: 'vikram.hegde@vvce.ac.in',
          departmentId: iseId,
          designation: 'Professor & HOD',
          qualification: 'Ph.D. (Information Science)',
          eligibleSubjectIds: idsFor(['24IS31', '24IS32', '24IS33']),
          labCapabilities: ['COMPUTER_LAB'],
          maxWeeklyHours: 16,
          maxDailyHours: 4,
          maxSubjects: 3,
          crossDepartmentAllowed: true,
          availability: { MON: [0, 1, 2, 4, 5, 7, 8], TUE: [0, 1, 2, 4, 5, 7, 8], WED: [0, 1, 2, 4, 5, 7, 8], THU: [0, 1, 2, 4, 5, 7, 8], FRI: [0, 1, 2, 4, 5, 7, 8], SAT: [0, 1, 2, 4] },
          status: 'ACTIVE',
          isDemo: true,
        }
      : null,
    iseId && !existingFacCodes.has('VVCE-ISE-02')
      ? {
          facultyCode: 'VVCE-ISE-02',
          fullName: 'Prof. Nikhil Shetty (DEMO)',
          email: 'nikhil.shetty@vvce.ac.in',
          departmentId: iseId,
          designation: 'Assistant Professor',
          qualification: 'M.Tech (Software Systems)',
          eligibleSubjectIds: idsFor(['24IS34', '24IS35', '24IS32']),
          labCapabilities: ['COMPUTER_LAB'],
          maxWeeklyHours: 18,
          maxDailyHours: 4,
          maxSubjects: 3,
          crossDepartmentAllowed: true,
          availability: { MON: [0, 1, 2, 4, 5, 7, 8], TUE: [0, 1, 2, 4, 5, 7, 8], WED: [0, 1, 2, 4, 5, 7, 8], THU: [0, 1, 2, 4, 5, 7, 8], FRI: [0, 1, 2, 4, 5, 7, 8], SAT: [0, 1, 2, 4] },
          status: 'ACTIVE',
          isDemo: true,
        }
      : null,
    eceId && !existingFacCodes.has('VVCE-ECE-01')
      ? {
          facultyCode: 'VVCE-ECE-01',
          fullName: 'Dr. Meenakshi Nair (DEMO)',
          email: 'meenakshi.nair@vvce.ac.in',
          departmentId: eceId,
          designation: 'Professor & HOD',
          qualification: 'Ph.D. (VLSI & Embedded)',
          eligibleSubjectIds: idsFor(['24EC13', '24EC15', '24EC12']),
          labCapabilities: ['ELECTRONICS_LAB', 'PHYSICS_LAB'],
          maxWeeklyHours: 16,
          maxDailyHours: 4,
          maxSubjects: 3,
          crossDepartmentAllowed: true,
          availability: { MON: [0, 1, 3, 4, 6, 7], TUE: [0, 1, 3, 4, 6, 7], WED: [0, 1, 3, 4, 6, 7], THU: [0, 1, 3, 4, 6, 7], FRI: [0, 1, 3, 4, 6, 7], SAT: [0, 1, 3] },
          status: 'ACTIVE',
          isDemo: true,
        }
      : null,
    eceId && !existingFacCodes.has('VVCE-ECE-02')
      ? {
          facultyCode: 'VVCE-ECE-02',
          fullName: 'Prof. Kiran Deshmukh (DEMO)',
          email: 'kiran.deshmukh@vvce.ac.in',
          departmentId: eceId,
          designation: 'Assistant Professor',
          qualification: 'M.Tech (Signal Processing)',
          eligibleSubjectIds: idsFor(['24EC11', '24EC12', '24EC14', '24EC13']),
          labCapabilities: ['ELECTRONICS_LAB', 'PHYSICS_LAB', 'COMPUTER_LAB'],
          maxWeeklyHours: 18,
          maxDailyHours: 4,
          maxSubjects: 3,
          crossDepartmentAllowed: true,
          availability: { MON: [0, 1, 3, 4, 6, 7], TUE: [0, 1, 3, 4, 6, 7], WED: [0, 1, 3, 4, 6, 7], THU: [0, 1, 3, 4, 6, 7], FRI: [0, 1, 3, 4, 6, 7], SAT: [0, 1, 3] },
          status: 'ACTIVE',
          isDemo: true,
        }
      : null,
  ].filter(Boolean) as Array<typeof facultyProfiles.$inferInsert>;

  if (extraFaculty.length > 0) {
    await db.insert(facultyProfiles).values(extraFaculty).onConflictDoNothing();
  }

  // 4. Idempotent Syllabus Allotment & Module Plan seed for CSE-AIML Semester 3
  await ensureSyllabusAllotmentSeeded();

  // 5. Idempotent Onboarding Upgrades & Study Rooms
  await ensureOnboardingUpgradesSeeded();

  // 6. Development-only Demo Accounts & AIML Sem 1 Section C2 realistic dataset (NEVER in production)
  if (process.env.NODE_ENV !== 'production') {
    await ensureDevDemoAccountsAndData();
  }
}

async function ensureDevDemoAccountsAndData(): Promise<void> {
  if (process.env.NODE_ENV === 'production') return;

  const allDepts = await db.select().from(departments);
  const aimlDept = allDepts.find((d) => d.code === 'CSE-AIML') || allDepts[0];
  const bsDept = allDepts.find((d) => d.code === 'BS') || aimlDept;
  if (!aimlDept) return;

  // 1. Ensure AIML Semester 1 Section C2 exists (Timing Group A for Sem 1)
  const existingSections = await db
    .select()
    .from(sections)
    .where(and(eq(sections.departmentId, aimlDept.id), eq(sections.semester, 1), eq(sections.name, 'C2')))
    .limit(1);

  let aiml1C2 = existingSections[0];
  if (!aiml1C2) {
    const [createdSec] = await db
      .insert(sections)
      .values({
        departmentId: aimlDept.id,
        semester: 1,
        name: 'C2',
        timingGroup: 'A',
        studentCount: 60,
        labBatches: ['B1', 'B2'],
        academicYear: '2026-27',
        isDemo: true,
      })
      .returning();
    aiml1C2 = createdSec;
  }

  // 2. Ensure dedicated AIML Sem 1 classroom AI-101 exists
  const existingRoomRows = await db.select().from(rooms);
  let roomAI101 = existingRoomRows.find((r) => r.roomNumber === 'AI-101');
  if (!roomAI101) {
    const [insertedRoom] = await db
      .insert(rooms)
      .values({
        roomNumber: 'AI-101',
        building: 'Innovation & AI Block',
        floor: '1st Floor',
        departmentId: aimlDept.id,
        roomType: 'CLASSROOM',
        capacity: 68,
        equipment: ['Smart Board', 'Projector', 'Audio System'],
        active: true,
        isDemo: true,
      })
      .onConflictDoNothing()
      .returning();
    roomAI101 =
      insertedRoom ||
      (await db.select().from(rooms).where(eq(rooms.roomNumber, 'AI-101')).limit(1))[0];
  }
  const roomAILab1 = existingRoomRows.find((r) => r.roomNumber === 'AI-LAB-1') || roomAI101;
  const roomPhyLab = existingRoomRows.find((r) => r.roomNumber === 'BS-PHY-1') || roomAI101;

  // 3. Ensure AIML Semester 1 curriculum subjects exist
  const sem1SeedDefs = [
    { code: '24AIML11', name: 'Engineering Mathematics I', departmentId: aimlDept.id, semester: 1, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 0, weeklyTutorialHours: 1, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
    { code: '24AIML12', name: 'Python Programming for AI Foundations', departmentId: aimlDept.id, semester: 1, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'COMPUTER_LAB', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
    { code: '24AIML13', name: 'Applied Physics & Computational Modeling', departmentId: aimlDept.id, semester: 1, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'PHYSICS_LAB', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
    { code: '24AIML14', name: 'Digital Logic & Computer Systems', departmentId: aimlDept.id, semester: 1, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
    { code: '24AIML15', name: 'Introduction to AI & Data Ethics', departmentId: aimlDept.id, semester: 1, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
  ];
  const currentSubjects = await db.select().from(subjects);
  const existingSubjCodes = new Set(currentSubjects.map((s) => s.code));
  const missingSem1Subjects = sem1SeedDefs.filter((s) => !existingSubjCodes.has(s.code));
  if (missingSem1Subjects.length > 0) {
    await db.insert(subjects).values(missingSem1Subjects).onConflictDoNothing();
  }
  const allSubjs = await db.select().from(subjects);
  const subjByCode = new Map(allSubjs.map((s) => [s.code, s]));

  // 4. Provision the 6 development-only demo accounts idempotently (NEVER overwrite real non-demo accounts)
  const devDemoSpecs = [
    {
      email: 'admin.demo@vvce.ac.in',
      prn: null as string | null,
      employeeId: 'VVCE-ADM-DEMO',
      fullName: 'VVCE Demo Admin',
      role: 'SUPER_ADMIN',
      password: process.env.DEMO_ADMIN_PASSWORD || 'Admin@VVCE26',
      departmentId: null as number | null,
      semester: null as number | null,
      sectionId: null as number | null,
      labBatch: null as string | null,
      designation: 'Campus Administrator',
    },
    {
      email: 'dean.demo@vvce.ac.in',
      prn: null as string | null,
      employeeId: 'VVCE-DEAN-DEMO',
      fullName: 'Dr. Raghavendra Rao (Dean)',
      role: 'DEAN',
      password: process.env.DEMO_DEAN_PASSWORD || 'Dean@VVCE26',
      departmentId: null as number | null,
      semester: null as number | null,
      sectionId: null as number | null,
      labBatch: null as string | null,
      designation: 'Dean — Academics & Governance',
    },
    {
      email: 'hod.aiml@vvce.ac.in',
      prn: null as string | null,
      employeeId: 'VVCE-HOD-AIML',
      fullName: 'Dr. Ananya Deshpande',
      role: 'HOD',
      password: process.env.DEMO_HOD_PASSWORD || 'Hod@VVCE26',
      departmentId: aimlDept.id,
      semester: null as number | null,
      sectionId: null as number | null,
      labBatch: null as string | null,
      designation: 'Professor & HOD (CSE - AI & ML)',
    },
    {
      email: 'faculty.demo@vvce.ac.in',
      prn: null as string | null,
      employeeId: 'VVCE-FAC-DEMO',
      fullName: 'Prof. Siddharth Verma',
      role: 'FACULTY',
      password: process.env.DEMO_FACULTY_PASSWORD || 'Faculty@VVCE26',
      departmentId: aimlDept.id,
      semester: null as number | null,
      sectionId: null as number | null,
      labBatch: null as string | null,
      designation: 'Assistant Professor (CSE - AI & ML)',
    },
    {
      email: '26vvceaiml0198@vvce.ac.in',
      prn: '26VVCEAIML0198',
      employeeId: null as string | null,
      fullName: 'Aarav Kulkarni',
      role: 'STUDENT',
      password: process.env.DEMO_STUDENT_PASSWORD || 'Student@VVCE26',
      departmentId: aimlDept.id,
      semester: 1,
      sectionId: aiml1C2.id,
      labBatch: 'B1',
      designation: null as string | null,
    },
    {
      email: '26vvceaiml0104@vvce.ac.in',
      prn: '26VVCEAIML0104',
      employeeId: null as string | null,
      fullName: 'Ananya Sharma',
      role: 'CR',
      password: process.env.DEMO_CR_PASSWORD || 'CR@VVCE26',
      departmentId: aimlDept.id,
      semester: 1,
      sectionId: aiml1C2.id,
      labBatch: 'B1',
      designation: 'Class Representative — AIML Sem 1 C2',
    },
  ];

  const allowedDemoEmails = new Set(devDemoSpecs.map((d) => d.email.toLowerCase()));
  // Clean up any stale legacy demo user rows outside the 6 dev demo accounts (never touch real accounts)
  const existingUsers = await db.select().from(users);
  for (const u of existingUsers) {
    if (u.isDemo && u.email.toLowerCase() !== PRINCIPAL_EMAIL && !allowedDemoEmails.has(u.email.toLowerCase())) {
      await db.delete(users).where(eq(users.id, u.id)).catch(() => {});
    }
  }

  const demoUserByEmail = new Map<string, typeof users.$inferSelect>();
  for (const spec of devDemoSpecs) {
    const existingRow = await db
      .select()
      .from(users)
      .where(sql`LOWER(${users.email}) = ${spec.email.toLowerCase()}`)
      .limit(1);

    if (existingRow[0]) {
      const row = existingRow[0];
      // Never overwrite real non-demo institutional accounts
      if (!row.isDemo) {
        demoUserByEmail.set(spec.email.toLowerCase(), row);
        continue;
      }
      const patch: Partial<typeof users.$inferInsert> = {};
      if (row.role !== spec.role) patch.role = spec.role;
      if (row.departmentId !== spec.departmentId) patch.departmentId = spec.departmentId;
      if (row.semester !== spec.semester) patch.semester = spec.semester;
      if (row.sectionId !== spec.sectionId) patch.sectionId = spec.sectionId;
      if (row.prn !== spec.prn) patch.prn = spec.prn;
      if (row.employeeId !== spec.employeeId) patch.employeeId = spec.employeeId;
      if (!row.active) patch.active = true;
      if (row.accountStatus !== 'ACTIVE') patch.accountStatus = 'ACTIVE';
      if (row.mustResetPassword) patch.mustResetPassword = false;
      if (!verifyPassword(spec.password, row.passwordHash)) {
        patch.passwordHash = hashPassword(spec.password);
        patch.failedLoginAttempts = 0;
        patch.lockedUntil = null;
      }
      if (Object.keys(patch).length > 0) {
        const [updated] = await db.update(users).set(patch).where(eq(users.id, row.id)).returning();
        demoUserByEmail.set(spec.email.toLowerCase(), updated || row);
      } else {
        demoUserByEmail.set(spec.email.toLowerCase(), row);
      }
    } else {
      const [inserted] = await db
        .insert(users)
        .values({
          email: spec.email,
          prn: spec.prn,
          employeeId: spec.employeeId,
          fullName: spec.fullName,
          role: spec.role,
          departmentId: spec.departmentId,
          semester: spec.semester,
          sectionId: spec.sectionId,
          labBatch: spec.labBatch,
          academicYear: '2026-27',
          passwordHash: hashPassword(spec.password),
          mustResetPassword: false,
          active: true,
          accountStatus: 'ACTIVE',
          tokenVersion: 1,
          preferences: spec.designation ? { designation: spec.designation } : {},
          isDemo: true,
        })
        .returning();
      demoUserByEmail.set(spec.email.toLowerCase(), inserted);
    }
  }

  // 5. Ensure linked faculty_profiles exist for HOD (hod.aiml@vvce.ac.in) and Demo Faculty (faculty.demo@vvce.ac.in)
  const hodUser = demoUserByEmail.get('hod.aiml@vvce.ac.in');
  const facUser = demoUserByEmail.get('faculty.demo@vvce.ac.in');
  const adminDemoUser = demoUserByEmail.get('admin.demo@vvce.ac.in');

  const sMath1 = subjByCode.get('24AIML11');
  const sPy1 = subjByCode.get('24AIML12');
  const sPhy1 = subjByCode.get('24AIML13');
  const sDld1 = subjByCode.get('24AIML14');
  const sAi1 = subjByCode.get('24AIML15');

  const ensureLinkedFacultyProfile = async (opts: {
    user: typeof users.$inferSelect;
    code: string;
    designation: string;
    qualification: string;
    eligibleSubjectIds: number[];
    labCapabilities: string[];
    maxWeeklyHours: number;
  }) => {
    const found = await db
      .select()
      .from(facultyProfiles)
      .where(sql`LOWER(${facultyProfiles.email}) = ${opts.user.email.toLowerCase()}`)
      .limit(1);
    if (found[0]) {
      if (found[0].userId !== opts.user.id) {
        const [upd] = await db
          .update(facultyProfiles)
          .set({ userId: opts.user.id })
          .where(eq(facultyProfiles.id, found[0].id))
          .returning();
        return upd || found[0];
      }
      return found[0];
    }
    const [created] = await db
      .insert(facultyProfiles)
      .values({
        userId: opts.user.id,
        facultyCode: opts.code,
        fullName: opts.user.fullName,
        email: opts.user.email,
        departmentId: aimlDept.id,
        designation: opts.designation,
        qualification: opts.qualification,
        eligibleSubjectIds: opts.eligibleSubjectIds,
        labCapabilities: opts.labCapabilities,
        maxWeeklyHours: opts.maxWeeklyHours,
        maxDailyHours: 4,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: {
          MON: [0, 1, 3, 4, 6, 7],
          TUE: [0, 1, 3, 4, 6, 7],
          WED: [0, 1, 3, 4, 6, 7],
          THU: [0, 1, 3, 4, 6, 7],
          FRI: [0, 1, 3, 4, 6, 7],
          SAT: [0, 1, 3, 4],
        },
        status: 'ACTIVE',
        isDemo: true,
      })
      .returning();
    return created;
  };

  const hodFacProfile = hodUser
    ? await ensureLinkedFacultyProfile({
        user: hodUser,
        code: 'VVCE-HOD-AIML',
        designation: 'Professor & HOD',
        qualification: 'Ph.D. (Machine Learning)',
        eligibleSubjectIds: [sAi1?.id, sDld1?.id].filter(Boolean) as number[],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 12,
      })
    : null;

  const demoFacProfile = facUser
    ? await ensureLinkedFacultyProfile({
        user: facUser,
        code: 'VVCE-FAC-DEMO',
        designation: 'Assistant Professor',
        qualification: 'M.Tech (AI & Data Science)',
        eligibleSubjectIds: [sPy1?.id, sAi1?.id].filter(Boolean) as number[],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 16,
      })
    : null;

  // 6. Ensure Faculty Room Inventory & active allocations for HOD and Demo Faculty
  const facRoomSeeds = [
    {
      roomNumber: 'A101',
      building: 'Innovation & AI Block',
      floor: '1st Floor',
      departmentId: aimlDept.id,
      roomType: 'HOD_OFFICE',
      capacity: 1,
      facilities: ['Air Conditioning', 'Desktop PC', 'Printer', 'Visitor Seating', 'Wi-Fi'],
      status: 'AVAILABLE',
      notes: 'HOD Office — Dept. of CSE (AI & ML)',
      isDemo: true,
    },
    {
      roomNumber: 'A102',
      building: 'Innovation & AI Block',
      floor: '1st Floor',
      departmentId: aimlDept.id,
      roomType: 'FACULTY_CABIN',
      capacity: 1,
      facilities: ['Desktop PC', 'Bookshelf', 'Whiteboard', 'Wi-Fi'],
      status: 'AVAILABLE',
      notes: 'AIML Faculty Cabin',
      isDemo: true,
    },
    {
      roomNumber: 'A103',
      building: 'Innovation & AI Block',
      floor: '1st Floor',
      departmentId: aimlDept.id,
      roomType: 'FACULTY_CABIN',
      capacity: 1,
      facilities: ['Desktop PC', 'Whiteboard', 'Wi-Fi'],
      status: 'AVAILABLE',
      notes: 'Vacant AIML Faculty Cabin ready for automatic allocation',
      isDemo: true,
    },
  ];
  for (const fr of facRoomSeeds) {
    await db.insert(facultyRooms).values(fr).onConflictDoNothing();
  }
  const allFacRooms = await db.select().from(facultyRooms);
  const frA101 = allFacRooms.find((r) => r.roomNumber === 'A101');
  const frA102 = allFacRooms.find((r) => r.roomNumber === 'A102');
  const todayIso = new Date().toISOString().slice(0, 10);

  const ensureRoomAlloc = async (facultyId: number, roomId: number) => {
    const existing = await db
      .select()
      .from(facultyRoomAllocations)
      .where(and(eq(facultyRoomAllocations.facultyId, facultyId), eq(facultyRoomAllocations.status, 'ACTIVE')))
      .limit(1);
    if (existing[0]) return;
    const roomOccupied = await db
      .select()
      .from(facultyRoomAllocations)
      .where(and(eq(facultyRoomAllocations.roomId, roomId), eq(facultyRoomAllocations.status, 'ACTIVE')))
      .limit(1);
    if (roomOccupied[0]) return;
    await db.insert(facultyRoomAllocations).values({
      facultyId,
      roomId,
      allocationType: 'AUTOMATIC',
      allocationDate: todayIso,
      allocatedBy: adminDemoUser?.id ?? null,
      status: 'ACTIVE',
      reason: 'Initial departmental faculty room allocation',
    });
  };

  if (hodFacProfile && frA101) await ensureRoomAlloc(hodFacProfile.id, frA101.id);
  if (demoFacProfile && frA102) await ensureRoomAlloc(demoFacProfile.id, frA102.id);

  // 7. Ensure realistic conflict-free timetable entries exist for AIML Sem 1 Section C2 (Timing Group A)
  const existingC2Entries = await db
    .select({ total: count() })
    .from(timetableEntries)
    .where(eq(timetableEntries.sectionId, aiml1C2.id));

  if ((existingC2Entries[0]?.total ?? 0) === 0 && demoFacProfile && hodFacProfile && roomAI101 && sMath1 && sPy1 && sPhy1 && sDld1 && sAi1) {
    const [publishedVer] = await db
      .select()
      .from(timetableVersions)
      .where(eq(timetableVersions.status, 'PUBLISHED'))
      .limit(1);

    const versionId = publishedVer?.id ?? null;
    const allFacRows = await db.select().from(facultyProfiles);
    const bsFac = allFacRows.find((f) => f.departmentId === bsDept.id) || demoFacProfile;

    // Seed faculty assignments for AIML Sem 1 C2
    await db
      .insert(facultyAssignments)
      .values([
        { facultyId: demoFacProfile.id, subjectId: sPy1.id, sectionId: aiml1C2.id, assignedHours: 5, isLocked: true, assignedBy: adminDemoUser?.id ?? null },
        { facultyId: demoFacProfile.id, subjectId: sAi1.id, sectionId: aiml1C2.id, assignedHours: 3, isLocked: false, assignedBy: adminDemoUser?.id ?? null },
        { facultyId: hodFacProfile.id, subjectId: sDld1.id, sectionId: aiml1C2.id, assignedHours: 3, isLocked: false, assignedBy: adminDemoUser?.id ?? null },
        { facultyId: bsFac.id, subjectId: sMath1.id, sectionId: aiml1C2.id, assignedHours: 5, isLocked: false, assignedBy: adminDemoUser?.id ?? null },
      ])
      .onConflictDoNothing();

    // Group A slots: 0=08:00-09:00, 1=09:00-10:00, 2=Break, 3=10:30-11:30, 4=11:30-12:30, 5=Lunch, 6=13:30-14:30, 7=14:30-15:30
    await db.insert(timetableEntries).values([
      // MONDAY
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'MON', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sPy1.id, facultyId: demoFacProfile.id, roomId: roomAI101.id, title: sPy1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'MON', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDld1.id, facultyId: hodFacProfile.id, roomId: roomAI101.id, title: sDld1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'MON', slotIndex: 3, startTime: '10:30', endTime: '11:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sAi1.id, facultyId: demoFacProfile.id, roomId: roomAI101.id, title: sAi1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'MON', slotIndex: 4, startTime: '11:30', endTime: '12:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath1.id, facultyId: bsFac.id, roomId: roomAI101.id, title: sMath1.name, isDemo: true },
      // TUESDAY
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'TUE', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sAi1.id, facultyId: demoFacProfile.id, roomId: roomAI101.id, title: sAi1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'TUE', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sPhy1.id, facultyId: hodFacProfile.id, roomId: roomAI101.id, title: sPhy1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, labBatch: 'B1', dayOfWeek: 'TUE', slotIndex: 6, startTime: '13:30', endTime: '15:30', durationSlots: 2, entryType: 'LAB', subjectId: sPy1.id, facultyId: demoFacProfile.id, roomId: roomAILab1.id, title: 'Python for AI Lab (Batch B1)', isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, labBatch: 'B2', dayOfWeek: 'TUE', slotIndex: 6, startTime: '13:30', endTime: '15:30', durationSlots: 2, entryType: 'LAB', subjectId: sPhy1.id, facultyId: hodFacProfile.id, roomId: roomPhyLab.id, title: 'Applied Physics Lab (Batch B2)', isDemo: true },
      // WEDNESDAY
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'WED', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sPy1.id, facultyId: demoFacProfile.id, roomId: roomAI101.id, title: sPy1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'WED', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDld1.id, facultyId: hodFacProfile.id, roomId: roomAI101.id, title: sDld1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'WED', slotIndex: 4, startTime: '11:30', endTime: '12:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath1.id, facultyId: bsFac.id, roomId: roomAI101.id, title: sMath1.name, isDemo: true },
      // THURSDAY
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'THU', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sPy1.id, facultyId: demoFacProfile.id, roomId: roomAI101.id, title: sPy1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'THU', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sAi1.id, facultyId: demoFacProfile.id, roomId: roomAI101.id, title: sAi1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'THU', slotIndex: 3, startTime: '10:30', endTime: '11:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sPhy1.id, facultyId: hodFacProfile.id, roomId: roomAI101.id, title: sPhy1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, labBatch: 'B2', dayOfWeek: 'THU', slotIndex: 6, startTime: '13:30', endTime: '15:30', durationSlots: 2, entryType: 'LAB', subjectId: sPy1.id, facultyId: demoFacProfile.id, roomId: roomAILab1.id, title: 'Python for AI Lab (Batch B2)', isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, labBatch: 'B1', dayOfWeek: 'THU', slotIndex: 6, startTime: '13:30', endTime: '15:30', durationSlots: 2, entryType: 'LAB', subjectId: sPhy1.id, facultyId: hodFacProfile.id, roomId: roomPhyLab.id, title: 'Applied Physics Lab (Batch B1)', isDemo: true },
      // FRIDAY
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'FRI', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDld1.id, facultyId: hodFacProfile.id, roomId: roomAI101.id, title: sDld1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'FRI', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath1.id, facultyId: bsFac.id, roomId: roomAI101.id, title: sMath1.name, isDemo: true },
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'FRI', slotIndex: 3, startTime: '10:30', endTime: '11:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sPhy1.id, facultyId: hodFacProfile.id, roomId: roomAI101.id, title: sPhy1.name, isDemo: true },
      // SATURDAY
      { versionId, departmentId: aimlDept.id, semester: 1, sectionId: aiml1C2.id, dayOfWeek: 'SAT', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'TUTORIAL', subjectId: sMath1.id, facultyId: bsFac.id, roomId: roomAI101.id, title: 'Engineering Mathematics I Tutorial', isDemo: true },
    ]);
  }
}

export async function ensurePrincipalSuperAdmin(): Promise<typeof users.$inferSelect> {
  const existing = await db
    .select()
    .from(users)
    .where(sql`LOWER(${users.email}) = ${PRINCIPAL_EMAIL}`)
    .limit(1);

  const initialPassword = process.env.PRINCIPAL_INITIAL_PASSWORD;

  if (existing[0]) {
    const row = existing[0];
    const patch: Partial<typeof users.$inferInsert> = {};
    if (row.role !== 'SUPER_ADMIN') patch.role = 'SUPER_ADMIN';
    if (!row.active) patch.active = true;
    if (row.accountStatus !== 'ACTIVE') patch.accountStatus = 'ACTIVE';
    if (row.isDemo) patch.isDemo = false;
    if (!row.employeeId) patch.employeeId = 'VVCE-PRINCIPAL';

    const resolved = resolvePrincipalPasswordPatch(Boolean(row.passwordHash), initialPassword);
    if (resolved.error) {
      console.error(resolved.error);
    } else if (resolved.warning && !row.passwordHash) {
      console.warn(resolved.warning);
    }
    Object.assign(patch, resolved.patch);

    if (Object.keys(patch).length > 0) {
      const [updated] = await db.update(users).set(patch).where(eq(users.id, row.id)).returning();
      return updated || row;
    }
    return row;
  }

  const resolved = resolvePrincipalPasswordPatch(false, initialPassword);
  if (resolved.error) {
    console.error(resolved.error);
  } else if (resolved.warning) {
    console.warn(resolved.warning);
  }

  const [created] = await db
    .insert(users)
    .values({
      email: PRINCIPAL_EMAIL,
      employeeId: 'VVCE-PRINCIPAL',
      fullName: 'Principal, VVCE',
      role: 'SUPER_ADMIN',
      passwordHash: resolved.patch.passwordHash ?? null,
      tempPasswordExpiresAt: null,
      mustResetPassword: true,
      academicYear: '2026-27',
      accountStatus: 'ACTIVE',
      tokenVersion: 1,
      preferences: {
        designation: 'Principal, VVCE',
      },
      active: true,
      isDemo: false,
    })
    .returning();

  return created;
}

export async function ensurePermanentDean(): Promise<typeof users.$inferSelect> {
  const existing = await db
    .select()
    .from(users)
    .where(sql`LOWER(${users.email}) = ${DEAN_EMAIL}`)
    .limit(1);

  const initialPassword = process.env.DEAN_INITIAL_PASSWORD;

  if (existing[0]) {
    const row = existing[0];
    const patch: Partial<typeof users.$inferInsert> = {};
    if (row.role !== 'DEAN') patch.role = 'DEAN';
    if (!row.active) patch.active = true;
    if (row.accountStatus !== 'ACTIVE') patch.accountStatus = 'ACTIVE';
    if (row.isDemo) patch.isDemo = false;
    if (!row.employeeId) patch.employeeId = 'VVCE-DEAN';

    const resolved = resolveLeadershipPasswordPatch(
      Boolean(row.passwordHash),
      initialPassword,
      'DEAN_INITIAL_PASSWORD',
      'Permanent Dean'
    );
    if (resolved.error) {
      console.error(resolved.error);
    } else if (resolved.warning && !row.passwordHash) {
      console.warn(resolved.warning);
    }
    Object.assign(patch, resolved.patch);

    if (Object.keys(patch).length > 0) {
      const [updated] = await db.update(users).set(patch).where(eq(users.id, row.id)).returning();
      return updated || row;
    }
    return row;
  }

  const resolved = resolveLeadershipPasswordPatch(
    false,
    initialPassword,
    'DEAN_INITIAL_PASSWORD',
    'Permanent Dean'
  );
  if (resolved.error) {
    console.error(resolved.error);
  } else if (resolved.warning) {
    console.warn(resolved.warning);
  }

  const [created] = await db
    .insert(users)
    .values({
      email: DEAN_EMAIL,
      employeeId: 'VVCE-DEAN',
      fullName: 'Dean, VVCE',
      role: 'DEAN',
      passwordHash: resolved.patch.passwordHash ?? null,
      tempPasswordExpiresAt: null,
      mustResetPassword: true,
      academicYear: '2026-27',
      accountStatus: 'ACTIVE',
      tokenVersion: 1,
      preferences: {
        designation: 'Dean, VVCE',
      },
      active: true,
      isDemo: false,
    })
    .returning();

  return created;
}

export async function ensurePermanentLeadershipAccounts(): Promise<{
  principal: typeof users.$inferSelect;
  dean: typeof users.$inferSelect;
}> {
  const principal = await ensurePrincipalSuperAdmin();
  const dean = await ensurePermanentDean();
  return { principal, dean };
}

async function ensureOnboardingUpgradesSeeded(): Promise<void> {
  await ensureImprovementsSeeded();
}

async function ensureImprovementsSeeded(): Promise<void> {
  const [allDepts, allRooms] = await Promise.all([
    db.select().from(departments),
    db.select().from(rooms),
  ]);

  const aimlDept = allDepts.find((d) => d.code === 'CSE-AIML') || allDepts[0];
  const cseDept = allDepts.find((d) => d.code === 'CSE') || allDepts[0];

  // Seed dedicated STUDY_ROOM reference rooms if none exist
  const hasStudyRooms = allRooms.some((r) => r.roomType === 'STUDY_ROOM');
  if (!hasStudyRooms) {
    await db
      .insert(rooms)
      .values([
        {
          roomNumber: 'SR-101',
          building: 'Innovation & AI Block',
          floor: '1st Floor',
          roomType: 'STUDY_ROOM',
          capacity: 18,
          departmentId: aimlDept?.id ?? null,
          equipment: ['Quiet Study Pods', 'Whiteboard', 'Power Outlets', 'High-Speed Wi-Fi'],
          active: true,
          isDemo: false,
        },
        {
          roomNumber: 'SR-201',
          building: 'CS & IT Block',
          floor: '2nd Floor',
          roomType: 'STUDY_ROOM',
          capacity: 24,
          departmentId: cseDept?.id ?? null,
          equipment: ['Group Discussion Tables', 'Glass Board', 'AC', 'Charging Stations'],
          active: true,
          isDemo: false,
        },
        {
          roomNumber: 'SR-L02',
          building: 'Main Academic Block',
          floor: 'Ground Floor (Library Wing)',
          roomType: 'STUDY_ROOM',
          capacity: 30,
          departmentId: null,
          equipment: ['Silent Reading Hall', 'Individual Study Carrels', 'Wi-Fi', 'Reference Books'],
          active: true,
          isDemo: false,
        },
      ])
      .onConflictDoNothing();
  }
}

async function ensureSyllabusAllotmentSeeded(): Promise<void> {
  const existing = await db.select({ total: count() }).from(subjectAllotments);
  if ((existing[0]?.total ?? 0) > 0) return;

  const allDepts = await db.select().from(departments);
  const aimlDept = allDepts.find((d) => d.code === 'CSE-AIML');
  if (!aimlDept) return;

  const aimlSubjs = await db.select().from(subjects).where(eq(subjects.departmentId, aimlDept.id));
  const sem3Subjs = aimlSubjs.filter((s) => s.semester === 3);
  if (sem3Subjs.length === 0) return;

  const aimlFac = await db.select().from(facultyProfiles).where(eq(facultyProfiles.departmentId, aimlDept.id));
  const aimlSecs = await db.select().from(sections).where(eq(sections.departmentId, aimlDept.id));
  const sem3SecNames = aimlSecs.filter((s) => s.semester === 3).map((s) => s.name);
  const sectionList = sem3SecNames.length > 0 ? sem3SecNames : ['A', 'B'];

  const moduleBlueprints: Record<
    string,
    Array<{ title: string; hours: number; completed: number; classType: 'LECTURE' | 'LAB' | 'TUTORIAL' }>
  > = {
    '24AIML31': [
      { title: 'Linear Algebra, Eigenvalues & Matrix Decompositions', hours: 10, completed: 10, classType: 'LECTURE' },
      { title: 'Vector Spaces, Orthogonality & Singular Value Decomposition', hours: 10, completed: 10, classType: 'LECTURE' },
      { title: 'Probability Distributions & Bayesian Inference', hours: 10, completed: 6, classType: 'LECTURE' },
      { title: 'Multivariate Calculus & Gradient Optimization', hours: 10, completed: 0, classType: 'LECTURE' },
      { title: 'Statistical Hypothesis Testing & Problem Tutorials', hours: 10, completed: 0, classType: 'TUTORIAL' },
    ],
    '24AIML32': [
      { title: 'Arrays, Linked Lists, Stacks & Queues', hours: 10, completed: 10, classType: 'LECTURE' },
      { title: 'Trees, BSTs, AVL Balancing & Heaps', hours: 10, completed: 8, classType: 'LECTURE' },
      { title: 'Graphs, Traversals & Shortest Path Algorithms', hours: 10, completed: 0, classType: 'LECTURE' },
      { title: 'Hashing, Tries & Dynamic Programming Fundamentals', hours: 10, completed: 0, classType: 'LECTURE' },
      { title: 'Hands-On DSA Lab Implementations (Python / C++)', hours: 10, completed: 4, classType: 'LAB' },
    ],
    '24AIML33': [
      { title: 'Intelligent Agents & Uninformed Search Strategies', hours: 8, completed: 8, classType: 'LECTURE' },
      { title: 'Heuristic Search, A* & Adversarial Game Playing', hours: 8, completed: 8, classType: 'LECTURE' },
      { title: 'Propositional & First-Order Logic Reasoning', hours: 8, completed: 4, classType: 'LECTURE' },
      { title: 'Probabilistic Reasoning & Markov Decision Processes', hours: 8, completed: 0, classType: 'LECTURE' },
      { title: 'Supervised & Unsupervised ML Foundations', hours: 8, completed: 0, classType: 'LECTURE' },
    ],
    '24AIML34': [
      { title: 'Relational Algebra, ER Modeling & Normalization', hours: 10, completed: 10, classType: 'LECTURE' },
      { title: 'Advanced SQL, Indexing & Query Optimization', hours: 10, completed: 6, classType: 'LECTURE' },
      { title: 'Transactions, Concurrency Control & Recovery', hours: 10, completed: 0, classType: 'LECTURE' },
      { title: 'NoSQL Document Stores & Distributed Databases', hours: 10, completed: 0, classType: 'LECTURE' },
      { title: 'SQL & Schema Design Practical Lab Exercises', hours: 10, completed: 4, classType: 'LAB' },
    ],
    '24AIML35': [
      { title: 'Boolean Algebra, K-Maps & Combinational Circuits', hours: 8, completed: 8, classType: 'LECTURE' },
      { title: 'Sequential Logic, Flip-Flops & Finite State Machines', hours: 8, completed: 4, classType: 'LECTURE' },
      { title: 'Processor Organization, Pipelining & Instruction Sets', hours: 8, completed: 0, classType: 'LECTURE' },
      { title: 'Memory Hierarchy, Cache Design & I/O Interfacing', hours: 8, completed: 0, classType: 'LECTURE' },
      { title: 'Digital Circuit Simulation & Architecture Tutorials', hours: 8, completed: 0, classType: 'TUTORIAL' },
    ],
  };

  for (let idx = 0; idx < sem3Subjs.length; idx++) {
    const subj = sem3Subjs[idx];
    const matchedFac =
      aimlFac.find((f) => (f.eligibleSubjectIds || []).includes(subj.id)) || aimlFac[idx % Math.max(1, aimlFac.length)] || null;

    const weeklyLecture = subj.weeklyTheoryHours;
    const weeklyLab = subj.weeklyLabHours;
    const weeklyTut = subj.weeklyTutorialHours;
    const weeklyTotal = Math.max(1, weeklyLecture + weeklyLab + weeklyTut);

    const blueprint =
      moduleBlueprints[subj.code] || [
        { title: `${subj.name} — Unit 1: Core Foundations`, hours: Math.max(4, weeklyTotal * 2), completed: Math.max(4, weeklyTotal * 2), classType: weeklyLab > 0 && weeklyLecture === 0 ? 'LAB' : 'LECTURE' },
        { title: `${subj.name} — Unit 2: Methods & Design`, hours: Math.max(4, weeklyTotal * 2), completed: Math.max(2, weeklyTotal), classType: weeklyLab > 0 && weeklyLecture === 0 ? 'LAB' : 'LECTURE' },
        { title: `${subj.name} — Unit 3: Applied Engineering`, hours: Math.max(4, weeklyTotal * 2), completed: 0, classType: weeklyLab > 0 && weeklyLecture === 0 ? 'LAB' : 'LECTURE' },
        { title: `${subj.name} — Unit 4: Systems Integration & Evaluation`, hours: Math.max(4, weeklyTotal * 2), completed: 0, classType: weeklyLab > 0 ? 'LAB' : 'LECTURE' },
      ];

    const totalHours = blueprint.reduce((acc, m) => acc + m.hours, 0);

    await db.insert(subjectAllotments).values({
      subjectId: subj.id,
      departmentId: aimlDept.id,
      semester: 3,
      academicYear: '2026-27',
      facultyId: matchedFac?.id ?? null,
      totalHours,
      weeklyHours: weeklyTotal,
      weeklyLectureHours: weeklyLecture,
      weeklyLabHours: weeklyLab,
      weeklyTutorialHours: weeklyTut,
      sectionsList: sectionList,
      labBatches: ['B1', 'B2'],
      examWindows: [
        { type: 'CIE', label: 'CIE-1', startDate: '2026-09-14', endDate: '2026-09-19' },
        { type: 'CIE', label: 'CIE-2', startDate: '2026-10-26', endDate: '2026-10-31' },
        { type: 'SEE', label: 'SEE Odd 2026-27', startDate: '2026-12-07', endDate: '2026-12-19' },
      ],
    });

    await db.insert(subjectModules).values(
      blueprint.map((m, mIdx) => ({
        subjectId: subj.id,
        moduleNo: mIdx + 1,
        title: m.title,
        hoursAllotted: m.hours,
        hoursCompleted: m.completed,
        classType: m.classType,
        facultyId: matchedFac?.id ?? null,
        completedAt: m.completed >= m.hours ? new Date() : null,
      }))
    );
  }
}

async function runSeed(): Promise<void> {
  await ensureLocalSchemaReady();
  const existingDepts = await db.select({ total: count() }).from(departments);
  if ((existingDepts[0]?.total ?? 0) > 0) {
    await syncExistingPilotUpgrades();
    seeded = true;
    return;
  }

  console.log('Seeding initial VVCE SmartCampus DEMO pilot dataset...');

  // 1. Academic Year
  await db
    .insert(academicYears)
    .values({
      label: '2026-27',
      startDate: '2026-08-03',
      endDate: '2027-05-31',
      isCurrent: true,
    })
    .onConflictDoNothing();

  // 2. Official VVCE Departments with Verified Campus Block Mapping
  const deptSeed = [
    { code: 'CSE', name: 'Computer Science & Engineering', hodName: 'Dr. R. Srinivas (DEMO)', building: 'M-Block', officeRoom: 'M-Block Department Office', isBlockVerified: true },
    { code: 'CSE-AIML', name: 'CSE (Artificial Intelligence & Machine Learning)', hodName: 'Dr. Ananya Deshpande (DEMO)', building: 'M-Block', officeRoom: 'M-Block AI & ML Office', isBlockVerified: true },
    { code: 'ISE', name: 'Information Science & Engineering', hodName: 'Dr. Vikram Hegde (DEMO)', building: 'CS & IT Block', officeRoom: '', isBlockVerified: false },
    { code: 'ECE', name: 'Electronics & Communication Engineering', hodName: 'Dr. Meenakshi Nair (DEMO)', building: 'C-Block', officeRoom: 'C-Block ECE Office', isBlockVerified: true },
    { code: 'EEE', name: 'Electrical & Electronics Engineering', hodName: 'Prof. Raghavendra Joshi (DEMO)', building: 'C-Block', officeRoom: 'C-Block EEE Office', isBlockVerified: true },
    { code: 'ME', name: 'Mechanical Engineering', hodName: 'Dr. Harish Gowda (DEMO)', building: 'D-Block', officeRoom: 'D-Block Mechanical Office', isBlockVerified: true },
    { code: 'CV', name: 'Civil Engineering', hodName: 'Dr. Shobha Murthy (DEMO)', building: 'B-Block', officeRoom: 'B-Block Civil Office', isBlockVerified: true },
    { code: 'MTECH-CSE', name: 'M.Tech Computer Science & Engineering', hodName: 'Dr. R. Srinivas (DEMO)', building: 'M-Block', officeRoom: 'M-Block PG Office', isBlockVerified: true },
    { code: 'MTECH-ECE', name: 'M.Tech Electronics & Communication Engineering', hodName: 'Dr. Meenakshi Nair (DEMO)', building: 'C-Block', officeRoom: 'C-Block PG Office', isBlockVerified: true },
    { code: 'MTECH-CV', name: 'M.Tech Civil Engineering', hodName: 'Dr. Shobha Murthy (DEMO)', building: 'B-Block', officeRoom: 'B-Block PG Office', isBlockVerified: true },
    { code: 'MCA', name: 'Master of Computer Applications', hodName: 'Prof. Deepak Shetty (DEMO)', building: 'PG Studies Block', officeRoom: '', isBlockVerified: false },
    { code: 'MBA', name: 'Master of Business Administration', hodName: 'Dr. Padma Kulkarni (DEMO)', building: 'A-Block', officeRoom: 'A-Block MBA Office', isBlockVerified: true },
    { code: 'BS', name: 'Basic Sciences & Humanities', hodName: 'Dr. N. Chandrashekar (DEMO)', building: 'First Year Block', officeRoom: '', isBlockVerified: false },
  ];

  const insertedDepts = await db
    .insert(departments)
    .values(deptSeed.map((d) => ({ ...d, active: true, isDemo: true })))
    .returning();

  const deptByCode = new Map(insertedDepts.map((d) => [d.code, d]));
  const aimlId = deptByCode.get('CSE-AIML')!.id;
  const cseId = deptByCode.get('CSE')!.id;
  const iseId = deptByCode.get('ISE')!.id;
  const eceId = deptByCode.get('ECE')!.id;
  const bsId = deptByCode.get('BS')!.id;

  // 3. VVCE College Timing Configurations (Group A & Group B)
  await db
    .insert(timingConfigs)
    .values([
      {
        groupName: 'A',
        label: 'Timing Group A (Semesters 1, 2, 7 & 8)',
        applicableSemesters: [1, 2, 7, 8],
        startTime: '08:00',
        endTime: '15:30',
        morningBreakStart: '10:00',
        morningBreakEnd: '10:30',
        lunchStart: '12:30',
        lunchEnd: '13:30',
        periodDurationMinutes: 60,
        workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
        saturdayEnabled: false,
        saturdayEndTime: '12:30',
        allowBreakOverride: false,
        slots: DEFAULT_TIMING_GROUP_A_SLOTS,
      },
      {
        groupName: 'B',
        label: 'Timing Group B (Semesters 3, 4, 5 & 6)',
        applicableSemesters: [3, 4, 5, 6],
        startTime: '08:00',
        endTime: '16:30',
        morningBreakStart: '11:00',
        morningBreakEnd: '11:30',
        lunchStart: '13:30',
        lunchEnd: '14:30',
        periodDurationMinutes: 60,
        workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
        saturdayEnabled: false,
        saturdayEndTime: '13:30',
        allowBreakOverride: false,
        slots: DEFAULT_TIMING_GROUP_B_SLOTS,
      },
    ])
    .onConflictDoNothing();

  // 4. Sections
  const insertedSections = await db
    .insert(sections)
    .values([
      { departmentId: aimlId, semester: 3, name: 'A', timingGroup: 'B', studentCount: 62, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
      { departmentId: aimlId, semester: 3, name: 'B', timingGroup: 'B', studentCount: 60, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
      { departmentId: aimlId, semester: 5, name: 'A', timingGroup: 'B', studentCount: 58, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
      { departmentId: cseId, semester: 5, name: 'A', timingGroup: 'B', studentCount: 64, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
      { departmentId: cseId, semester: 7, name: 'A', timingGroup: 'A', studentCount: 60, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
      { departmentId: iseId, semester: 3, name: 'A', timingGroup: 'B', studentCount: 58, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
      { departmentId: eceId, semester: 1, name: 'A', timingGroup: 'A', studentCount: 60, labBatches: ['B1', 'B2'], academicYear: '2026-27', isDemo: true },
    ])
    .returning();

  const aiml3A = insertedSections[0];
  const aiml3B = insertedSections[1];
  const aiml5A = insertedSections[2];
  const cse5A = insertedSections[3];
  const cse7A = insertedSections[4];

  // 5. Rooms & Labs
  const insertedRooms = await db
    .insert(rooms)
    .values([
      { roomNumber: 'AI-201', building: 'Innovation & AI Block', floor: '2nd Floor', departmentId: aimlId, roomType: 'CLASSROOM', capacity: 70, equipment: ['Smart Board', 'Projector', 'Lecture Capture'], isDemo: true },
      { roomNumber: 'AI-202', building: 'Innovation & AI Block', floor: '2nd Floor', departmentId: aimlId, roomType: 'CLASSROOM', capacity: 68, equipment: ['Projector', 'Whiteboard'], isDemo: true },
      { roomNumber: 'AI-LAB-1', building: 'Innovation & AI Block', floor: '3rd Floor', departmentId: aimlId, roomType: 'COMPUTER_LAB', capacity: 36, equipment: ['36 GPU Workstations', 'CUDA Suite', 'Smart Display'], labDesignation: 'Deep Learning & AI Lab', isDemo: true },
      { roomNumber: 'AI-LAB-2', building: 'Innovation & AI Block', floor: '3rd Floor', departmentId: aimlId, roomType: 'COMPUTER_LAB', capacity: 36, equipment: ['36 Linux Workstations', 'Python & Data Science Stack'], labDesignation: 'Data Structures & Algorithms Lab', isDemo: true },
      { roomNumber: 'CS-104', building: 'CS & IT Block', floor: '1st Floor', departmentId: cseId, roomType: 'CLASSROOM', capacity: 72, equipment: ['Projector', 'Audio System'], isDemo: true },
      { roomNumber: 'CS-301', building: 'CS & IT Block', floor: '3rd Floor', departmentId: cseId, roomType: 'CLASSROOM', capacity: 66, equipment: ['Smart Board', 'Projector'], isDemo: true },
      { roomNumber: 'CS-LAB-2', building: 'CS & IT Block', floor: '2nd Floor', departmentId: cseId, roomType: 'COMPUTER_LAB', capacity: 40, equipment: ['40 Workstations', 'Cloud Sandbox'], labDesignation: 'Systems & Networks Lab', isDemo: true },
      { roomNumber: 'EC-102', building: 'Electronics Block', floor: '1st Floor', departmentId: eceId, roomType: 'ELECTRONICS_LAB', capacity: 36, equipment: ['Oscilloscopes', 'ARM Kits', 'Soldering Stations'], labDesignation: 'Embedded & VLSI Lab', isDemo: true },
      { roomNumber: 'BS-PHY-1', building: 'First Year Block', floor: 'Ground Floor', departmentId: bsId, roomType: 'PHYSICS_LAB', capacity: 40, equipment: ['Optics Benches', 'Laser Kits'], labDesignation: 'Engineering Physics Lab', isDemo: true },
      { roomNumber: 'SH-01', building: 'Main Academic Block', floor: '2nd Floor', departmentId: null, roomType: 'SEMINAR_HALL', capacity: 180, equipment: ['4K Laser Projector', 'Stage Audio', 'Live Stream'], isDemo: true },
      { roomNumber: 'AUD-MAIN', building: 'VVCE Auditorium Complex', floor: 'Ground Floor', departmentId: null, roomType: 'AUDITORIUM', capacity: 650, equipment: ['Concert PA', 'LED Wall', 'Dual Projectors'], isDemo: true },
      { roomNumber: 'SPT-COURT', building: 'Campus Sports Ground', floor: 'Outdoor', departmentId: null, roomType: 'SPORTS_FACILITY', capacity: 300, equipment: ['Floodlights', 'Scoreboard'], isDemo: true },
    ])
    .returning();

  const roomByNum = new Map(insertedRooms.map((r) => [r.roomNumber, r]));

  // 6. Subjects
  const insertedSubjects = await db
    .insert(subjects)
    .values([
      // CSE (AI & ML) Semester 3
      { code: '24AIML31', name: 'Linear Algebra & Probability for AI', departmentId: aimlId, semester: 3, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 0, weeklyTutorialHours: 1, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
      { code: '24AIML32', name: 'Data Structures & Algorithmic Thinking', departmentId: aimlId, semester: 3, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
      { code: '24AIML33', name: 'Operating Systems & Architecture', departmentId: aimlId, semester: 3, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
      { code: '24AIML34', name: 'Foundations of Artificial Intelligence', departmentId: aimlId, semester: 3, credits: 4, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
      { code: '24AIML35', name: 'Database Management Systems', departmentId: aimlId, semester: 3, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
      { code: '24AIML36L', name: 'Python & Applied ML Lab', departmentId: aimlId, semester: 3, credits: 2, weeklyTheoryHours: 0, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'COMPUTER_LAB', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
      // CSE (AI & ML) Semester 5
      { code: '24AIML51', name: 'Deep Learning & Neural Architectures', departmentId: aimlId, semester: 5, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
      { code: '24AIML52', name: 'Natural Language Processing', departmentId: aimlId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
      { code: '24AIML53', name: 'Computer Vision Systems', departmentId: aimlId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
      // CSE Semester 5 & 7
      { code: '24CS51', name: 'Computer Networks & Security', departmentId: cseId, semester: 5, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 2, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 2, labBatchSplit: true, isDemo: true },
      { code: '24CS52', name: 'Software Engineering & Agile Systems', departmentId: cseId, semester: 5, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
      { code: '24CS71', name: 'Distributed Cloud Computing', departmentId: cseId, semester: 7, credits: 4, weeklyTheoryHours: 4, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
      { code: '24CS72', name: 'Compiler Design & Formal Languages', departmentId: cseId, semester: 7, credits: 3, weeklyTheoryHours: 3, weeklyLabHours: 0, weeklyTutorialHours: 0, requiredRoomType: 'CLASSROOM', consecutivePeriods: 1, labBatchSplit: false, isDemo: true },
    ])
    .returning();

  const subjByCode = new Map(insertedSubjects.map((s) => [s.code, s]));

  // 7. Permanent Principal Super Admin account ONLY (zero demo user accounts)
  const principalUser = await ensurePrincipalSuperAdmin();

  // 8. Reference Faculty Directory (Academic scheduling reference only; no demo login accounts)
  const insertedFaculty = await db
    .insert(facultyProfiles)
    .values([
      {
        userId: null,
        facultyCode: 'VVCE-AIML-01',
        fullName: 'Dr. Kavitha Rao',
        email: 'kavitha.rao@vvce.ac.in',
        departmentId: aimlId,
        designation: 'Associate Professor',
        qualification: 'Ph.D. (AI Systems)',
        eligibleSubjectIds: [subjByCode.get('24AIML34')!.id, subjByCode.get('24AIML51')!.id, subjByCode.get('24AIML36L')!.id],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 16,
        maxDailyHours: 4,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: { MON: [0, 1, 2, 4, 5, 7, 8], TUE: [0, 1, 2, 4, 5, 7, 8], WED: [0, 1, 2, 4, 5, 7, 8], THU: [0, 1, 2, 4, 5, 7, 8], FRI: [0, 1, 2, 4, 5, 7, 8], SAT: [0, 1, 2, 4] },
        status: 'ACTIVE',
        isDemo: true,
      },
      {
        facultyCode: 'VVCE-AIML-02',
        fullName: 'Prof. Mahesh Kulkarni (DEMO)',
        email: 'mahesh.kulkarni@vvce.ac.in',
        departmentId: aimlId,
        designation: 'Assistant Professor',
        qualification: 'M.Tech (CSE)',
        eligibleSubjectIds: [subjByCode.get('24AIML32')!.id, subjByCode.get('24AIML36L')!.id, subjByCode.get('24AIML53')!.id],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 18,
        maxDailyHours: 4,
        maxSubjects: 2,
        crossDepartmentAllowed: false,
        availability: { MON: [0, 1, 2, 4, 5, 7, 8], TUE: [0, 1, 2, 4, 5, 7, 8], WED: [0, 1, 2, 4, 5, 7, 8], THU: [0, 1, 2, 4, 5, 7, 8], FRI: [0, 1, 2, 4, 5, 7, 8], SAT: [0, 1, 2, 4] },
        status: 'ACTIVE',
        isDemo: true,
      },
      {
        facultyCode: 'VVCE-AIML-03',
        fullName: 'Prof. Divya Menon (DEMO)',
        email: 'divya.menon@vvce.ac.in',
        departmentId: aimlId,
        designation: 'Assistant Professor',
        qualification: 'M.Tech (Data Science)',
        eligibleSubjectIds: [subjByCode.get('24AIML35')!.id, subjByCode.get('24AIML52')!.id, subjByCode.get('24AIML36L')!.id],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 16,
        maxDailyHours: 4,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: { MON: [0, 1, 2, 4, 5, 7, 8], TUE: [0, 1, 2, 4, 5, 7, 8], WED: [0, 1, 2, 4, 5, 7, 8], THU: [0, 1, 2, 4, 5, 7, 8], FRI: [0, 1, 2, 4, 5, 7, 8], SAT: [0, 1, 2, 4] },
        status: 'ACTIVE',
        isDemo: true,
      },
      {
        facultyCode: 'VVCE-AIML-04',
        fullName: 'Dr. Naveen Prasad (DEMO)',
        email: 'naveen.prasad@vvce.ac.in',
        departmentId: aimlId,
        designation: 'Professor',
        qualification: 'Ph.D. (Systems)',
        eligibleSubjectIds: [subjByCode.get('24AIML33')!.id, subjByCode.get('24CS51')!.id, subjByCode.get('24CS71')!.id],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 14,
        maxDailyHours: 3,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: { MON: [0, 1, 2, 4, 5, 7], TUE: [0, 1, 2, 4, 5, 7], WED: [0, 1, 2, 4, 5, 7], THU: [0, 1, 2, 4, 5, 7], FRI: [0, 1, 2, 4, 5, 7], SAT: [0, 1, 2] },
        status: 'ACTIVE',
        isDemo: true,
      },
      {
        facultyCode: 'VVCE-BS-01',
        fullName: 'Dr. N. Chandrashekar (DEMO)',
        email: 'chandrashekar.bs@vvce.ac.in',
        departmentId: bsId,
        designation: 'Professor & HOD',
        qualification: 'Ph.D. (Applied Mathematics)',
        eligibleSubjectIds: [subjByCode.get('24AIML31')!.id],
        labCapabilities: [],
        maxWeeklyHours: 14,
        maxDailyHours: 3,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: { MON: [0, 1, 2, 4, 5, 7], TUE: [0, 1, 2, 4, 5, 7], WED: [0, 1, 2, 4, 5, 7], THU: [0, 1, 2, 4, 5, 7], FRI: [0, 1, 2, 4, 5, 7], SAT: [0, 1, 2] },
        status: 'ACTIVE',
        isDemo: true,
      },
      {
        facultyCode: 'VVCE-CSE-01',
        fullName: 'Dr. R. Srinivas (DEMO)',
        email: 'srinivas.cse@vvce.ac.in',
        departmentId: cseId,
        designation: 'Professor & HOD',
        qualification: 'Ph.D. (Distributed Systems)',
        eligibleSubjectIds: [subjByCode.get('24CS71')!.id, subjByCode.get('24CS72')!.id, subjByCode.get('24CS52')!.id],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 14,
        maxDailyHours: 3,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: { MON: [0, 1, 3, 4, 6, 7], TUE: [0, 1, 3, 4, 6, 7], WED: [0, 1, 3, 4, 6, 7], THU: [0, 1, 3, 4, 6, 7], FRI: [0, 1, 3, 4, 6, 7], SAT: [0, 1, 3] },
        status: 'ACTIVE',
        isDemo: true,
      },
      {
        facultyCode: 'VVCE-CSE-02',
        fullName: 'Prof. Shruti Gowda (DEMO)',
        email: 'shruti.gowda@vvce.ac.in',
        departmentId: cseId,
        designation: 'Assistant Professor',
        qualification: 'M.Tech (Software Engg)',
        eligibleSubjectIds: [subjByCode.get('24CS52')!.id, subjByCode.get('24CS51')!.id, subjByCode.get('24AIML35')!.id],
        labCapabilities: ['COMPUTER_LAB'],
        maxWeeklyHours: 16,
        maxDailyHours: 4,
        maxSubjects: 2,
        crossDepartmentAllowed: true,
        availability: { MON: [0, 1, 2, 4, 5, 7, 8], TUE: [0, 1, 2, 4, 5, 7, 8], WED: [0, 1, 2, 4, 5, 7, 8], THU: [0, 1, 2, 4, 5, 7, 8], FRI: [0, 1, 2, 4, 5, 7, 8], SAT: [0, 1, 2, 4] },
        status: 'ACTIVE',
        isDemo: true,
      },
    ])
    .returning();

  const facByCode = new Map(insertedFaculty.map((f) => [f.facultyCode, f]));

  // 9. Faculty Assignments for AI&ML Sem 3 Sec A
  await db.insert(facultyAssignments).values([
    { facultyId: facByCode.get('VVCE-BS-01')!.id, subjectId: subjByCode.get('24AIML31')!.id, sectionId: aiml3A.id, assignedHours: 5, isLocked: true, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-AIML-02')!.id, subjectId: subjByCode.get('24AIML32')!.id, sectionId: aiml3A.id, assignedHours: 5, isLocked: true, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-AIML-04')!.id, subjectId: subjByCode.get('24AIML33')!.id, sectionId: aiml3A.id, assignedHours: 3, isLocked: false, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-AIML-01')!.id, subjectId: subjByCode.get('24AIML34')!.id, sectionId: aiml3A.id, assignedHours: 5, isLocked: true, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-AIML-03')!.id, subjectId: subjByCode.get('24AIML35')!.id, sectionId: aiml3A.id, assignedHours: 3, isLocked: false, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-AIML-01')!.id, subjectId: subjByCode.get('24AIML36L')!.id, sectionId: aiml3A.id, labBatch: 'B1', assignedHours: 2, isLocked: false, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-AIML-02')!.id, subjectId: subjByCode.get('24AIML36L')!.id, sectionId: aiml3A.id, labBatch: 'B2', assignedHours: 2, isLocked: false, assignedBy: principalUser.id },
    // CSE 7A
    { facultyId: facByCode.get('VVCE-CSE-01')!.id, subjectId: subjByCode.get('24CS71')!.id, sectionId: cse7A.id, assignedHours: 4, isLocked: true, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-CSE-01')!.id, subjectId: subjByCode.get('24CS72')!.id, sectionId: cse7A.id, assignedHours: 3, isLocked: false, assignedBy: principalUser.id },
    // CSE 5A
    { facultyId: facByCode.get('VVCE-AIML-04')!.id, subjectId: subjByCode.get('24CS51')!.id, sectionId: cse5A.id, assignedHours: 4, isLocked: false, assignedBy: principalUser.id },
    { facultyId: facByCode.get('VVCE-CSE-02')!.id, subjectId: subjByCode.get('24CS52')!.id, sectionId: cse5A.id, assignedHours: 3, isLocked: false, assignedBy: principalUser.id },
  ]);

  // 10. Timetable Version 1 (Published)
  const [v1] = await db
    .insert(timetableVersions)
    .values({
      versionNumber: 1,
      label: 'Autumn 2026-27 Baseline Timetable',
      departmentId: aimlId,
      semester: 3,
      sectionId: aiml3A.id,
      status: 'PUBLISHED',
      qualityScore: 96,
      summary: 'Initial conflict-free baseline timetable honoring VVCE Timing Group A & Group B breaks and consecutive 2-hour lab sessions.',
      createdBy: principalUser.id,
      publishedAt: new Date(),
    })
    .returning();

  // 11. Timetable Entries (Group B slots for AIML 3A: 0=8-9, 1=9-10, 2=10-11, 3=Break, 4=11:30-12:30, 5=12:30-13:30, 6=Lunch, 7=14:30-15:30, 8=15:30-16:30)
  const r201 = roomByNum.get('AI-201')!.id;
  const r202 = roomByNum.get('AI-202')!.id;
  const rLab1 = roomByNum.get('AI-LAB-1')!.id;
  const rLab2 = roomByNum.get('AI-LAB-2')!.id;
  const rCS104 = roomByNum.get('CS-104')!.id;
  const rCS301 = roomByNum.get('CS-301')!.id;
  const rSH01 = roomByNum.get('SH-01')!.id;

  const fKavitha = facByCode.get('VVCE-AIML-01')!.id;
  const fMahesh = facByCode.get('VVCE-AIML-02')!.id;
  const fDivya = facByCode.get('VVCE-AIML-03')!.id;
  const fNaveen = facByCode.get('VVCE-AIML-04')!.id;
  const fChandra = facByCode.get('VVCE-BS-01')!.id;
  const fSrinivas = facByCode.get('VVCE-CSE-01')!.id;
  const fShruti = facByCode.get('VVCE-CSE-02')!.id;

  const sMath = subjByCode.get('24AIML31')!;
  const sDSA = subjByCode.get('24AIML32')!;
  const sOS = subjByCode.get('24AIML33')!;
  const sAI = subjByCode.get('24AIML34')!;
  const sDBMS = subjByCode.get('24AIML35')!;
  const sLab = subjByCode.get('24AIML36L')!;
  const sCloud = subjByCode.get('24CS71')!;
  const sComp = subjByCode.get('24CS72')!;
  const sNet = subjByCode.get('24CS51')!;
  const sSE = subjByCode.get('24CS52')!;

  await db.insert(timetableEntries).values([
    // MONDAY - AIML 3A (Group B)
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'MON', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath.id, facultyId: fChandra, roomId: r201, title: sMath.name, isLocked: true, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'MON', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sAI.id, facultyId: fKavitha, roomId: r201, title: sAI.name, isLocked: true, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'MON', slotIndex: 2, startTime: '10:00', endTime: '11:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDSA.id, facultyId: fMahesh, roomId: r201, title: sDSA.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'MON', slotIndex: 4, startTime: '11:30', endTime: '12:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sDBMS.id, facultyId: fDivya, roomId: r201, title: sDBMS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'MON', slotIndex: 5, startTime: '12:30', endTime: '13:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sOS.id, facultyId: fNaveen, roomId: r201, title: sOS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, labBatch: 'B1', dayOfWeek: 'MON', slotIndex: 7, startTime: '14:30', endTime: '16:30', durationSlots: 2, entryType: 'LAB', subjectId: sLab.id, facultyId: fKavitha, roomId: rLab1, title: `${sLab.name} (Batch B1)`, isLocked: true, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, labBatch: 'B2', dayOfWeek: 'MON', slotIndex: 7, startTime: '14:30', endTime: '16:30', durationSlots: 2, entryType: 'LAB', subjectId: sDSA.id, facultyId: fMahesh, roomId: rLab2, title: 'DSA Lab (Batch B2)', isLocked: true, isDemo: true },

    // TUESDAY - AIML 3A
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'TUE', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDSA.id, facultyId: fMahesh, roomId: r201, title: sDSA.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'TUE', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath.id, facultyId: fChandra, roomId: r201, title: sMath.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'TUE', slotIndex: 2, startTime: '10:00', endTime: '11:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sOS.id, facultyId: fNaveen, roomId: r201, title: sOS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'TUE', slotIndex: 4, startTime: '11:30', endTime: '12:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sAI.id, facultyId: fKavitha, roomId: r201, title: sAI.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'TUE', slotIndex: 5, startTime: '12:30', endTime: '13:30', durationSlots: 1, entryType: 'TUTORIAL', subjectId: sMath.id, facultyId: fChandra, roomId: r201, title: 'Linear Algebra Problem-Solving Tutorial', isDemo: true },

    // WEDNESDAY - AIML 3A
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'WED', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDBMS.id, facultyId: fDivya, roomId: r201, title: sDBMS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'WED', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sAI.id, facultyId: fKavitha, roomId: r201, title: sAI.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'WED', slotIndex: 2, startTime: '10:00', endTime: '11:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath.id, facultyId: fChandra, roomId: r201, title: sMath.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, labBatch: 'B1', dayOfWeek: 'WED', slotIndex: 4, startTime: '11:30', endTime: '13:30', durationSlots: 2, entryType: 'LAB', subjectId: sDSA.id, facultyId: fMahesh, roomId: rLab2, title: 'DSA Lab (Batch B1)', isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, labBatch: 'B2', dayOfWeek: 'WED', slotIndex: 4, startTime: '11:30', endTime: '13:30', durationSlots: 2, entryType: 'LAB', subjectId: sLab.id, facultyId: fKavitha, roomId: rLab1, title: `${sLab.name} (Batch B2)`, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'WED', slotIndex: 7, startTime: '14:30', endTime: '15:30', durationSlots: 1, entryType: 'SEMINAR', subjectId: null, facultyId: fKavitha, roomId: rSH01, title: 'AI Research & Ethics Colloquium', notes: 'Mandatory for AI & ML Sem 3', isDemo: true },

    // THURSDAY - AIML 3A
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'THU', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sOS.id, facultyId: fNaveen, roomId: r201, title: sOS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'THU', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDSA.id, facultyId: fMahesh, roomId: r201, title: sDSA.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'THU', slotIndex: 2, startTime: '10:00', endTime: '11:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sDBMS.id, facultyId: fDivya, roomId: r201, title: sDBMS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'THU', slotIndex: 4, startTime: '11:30', endTime: '12:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sMath.id, facultyId: fChandra, roomId: r201, title: sMath.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'THU', slotIndex: 7, startTime: '14:30', endTime: '16:30', durationSlots: 2, entryType: 'WORKSHOP', subjectId: null, facultyId: fDivya, roomId: rSH01, title: 'Hands-on Prompt Engineering & Vector Search', notes: 'Department Technical Series', isDemo: true },

    // FRIDAY - AIML 3A
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'FRI', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sAI.id, facultyId: fKavitha, roomId: r201, title: sAI.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'FRI', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sOS.id, facultyId: fNaveen, roomId: r201, title: sOS.name, isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'FRI', slotIndex: 2, startTime: '10:00', endTime: '11:00', durationSlots: 1, entryType: 'SUBSTITUTION', subjectId: sDBMS.id, facultyId: fShruti, roomId: r202, title: `${sDBMS.name} (Room Shift)`, substitutionReason: 'Prof. Divya attending AICTE review; Prof. Shruti covering in AI-202', isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'FRI', slotIndex: 4, startTime: '11:30', endTime: '12:30', durationSlots: 1, entryType: 'EXAM', subjectId: sDSA.id, facultyId: fMahesh, roomId: r201, title: 'CIE-1 Quiz: Data Structures', notes: 'Closed-book 30 min assessment', isDemo: true },

    // SATURDAY - AIML 3A (Half day until 13:30)
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'SAT', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'SPECIAL_CLASS', subjectId: sMath.id, facultyId: fChandra, roomId: r201, title: 'Linear Algebra Doubt Clearing', isDemo: true },
    { versionId: v1.id, departmentId: aimlId, semester: 3, sectionId: aiml3A.id, dayOfWeek: 'SAT', slotIndex: 1, startTime: '09:00', endTime: '11:00', durationSlots: 2, entryType: 'HACKATHON', subjectId: null, facultyId: fKavitha, roomId: rSH01, title: 'VVCE HackFest Team Pitch & Mentorship', isDemo: true },

    // CSE 7A (Group A timings: 0=8-9, 1=9-10, 2=Break, 3=10:30-11:30, 4=11:30-12:30, 5=Lunch, 6=13:30-14:30)
    { versionId: v1.id, departmentId: cseId, semester: 7, sectionId: cse7A.id, dayOfWeek: 'MON', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sCloud.id, facultyId: fSrinivas, roomId: rCS301, title: sCloud.name, isDemo: true },
    { versionId: v1.id, departmentId: cseId, semester: 7, sectionId: cse7A.id, dayOfWeek: 'MON', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sComp.id, facultyId: fSrinivas, roomId: rCS301, title: sComp.name, isDemo: true },
    { versionId: v1.id, departmentId: cseId, semester: 7, sectionId: cse7A.id, dayOfWeek: 'WED', slotIndex: 3, startTime: '10:30', endTime: '11:30', durationSlots: 1, entryType: 'LECTURE', subjectId: sCloud.id, facultyId: fSrinivas, roomId: rCS301, title: sCloud.name, isDemo: true },

    // CSE 5A (Group B)
    { versionId: v1.id, departmentId: cseId, semester: 5, sectionId: cse5A.id, dayOfWeek: 'TUE', slotIndex: 0, startTime: '08:00', endTime: '09:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sNet.id, facultyId: fNaveen, roomId: rCS104, title: sNet.name, isDemo: true },
    { versionId: v1.id, departmentId: cseId, semester: 5, sectionId: cse5A.id, dayOfWeek: 'TUE', slotIndex: 1, startTime: '09:00', endTime: '10:00', durationSlots: 1, entryType: 'LECTURE', subjectId: sSE.id, facultyId: fShruti, roomId: rCS104, title: sSE.name, isDemo: true },
  ]);

  // 12. Campus Events & Academic Calendar
  const addDays = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  };

  await db.insert(events).values([
    {
      title: 'VVCE HackFest 2026 — 24-Hour Smart Campus Hackathon (DEMO)',
      description: 'Build production solutions for Mysuru smart mobility, campus sustainability, and applied AI. Open to inter-disciplinary teams of 2–4 students across all VVCE departments with ₹1,25,000 in prizes.',
      organizer: 'VVCE Innovation Council & Dept. of CSE (AI & ML)',
      category: 'HACKATHON',
      eventDate: addDays(4),
      startTime: '09:00',
      endTime: '18:00',
      venue: 'Innovation & AI Block — Seminar Hall SH-01',
      registrationDeadline: addDays(2),
      registrationUrl: 'https://www.vvce.ac.in',
      eligibility: 'All UG & PG Engineering Students (Teams of 2–4)',
      targetAudience: 'COLLEGE_WIDE',
      departmentId: aimlId,
      bannerUrl: '/src/assets/images/event_hackathon_1795715627813.jpg',
      contactInfo: 'hackfest@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: true,
      showOnTimetable: true,
      isDemo: true,
      createdBy: principalUser.id,
    },
    {
      title: 'Edge AI & Embedded Robotics Intensive Workshop',
      description: 'Hands-on 1-day laboratory workshop covering microcontroller deployment, TensorFlow Lite Micro, sensor fusion, and real-time inference on ARM Cortex boards.',
      organizer: 'IEEE VVCE Student Branch & Dept. of ECE',
      category: 'WORKSHOP',
      eventDate: addDays(6),
      startTime: '10:00',
      endTime: '16:00',
      venue: 'Embedded & VLSI Lab (EC-102)',
      registrationDeadline: addDays(4),
      eligibility: 'Semesters 3, 5 & 7 — CSE, AI&ML, ISE, ECE, EEE',
      targetAudience: 'COLLEGE_WIDE',
      departmentId: eceId,
      bannerUrl: '/src/assets/images/event_workshop_1795715629317.jpg',
      contactInfo: 'ieee.branch@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: true,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
    {
      title: 'VVCE Inter-Department Basketball & Athletics Championship',
      description: 'Annual Mysuru collegiate outdoor tournament featuring men’s and women’s 5v5 basketball, 4x100m relay, and track finals at the Campus Sports Complex.',
      organizer: 'VVCE Department of Physical Education & Sports',
      category: 'SPORTS',
      eventDate: addDays(9),
      startTime: '15:30',
      endTime: '18:30',
      venue: 'Campus Sports Ground (SPT-COURT)',
      registrationDeadline: addDays(6),
      eligibility: 'All VVCE Departments',
      targetAudience: 'COLLEGE_WIDE',
      bannerUrl: '/src/assets/images/event_sports_1795715627753.jpg',
      contactInfo: 'sports@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: true,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
    {
      title: 'Continuous Internal Evaluation (CIE-1) Examination Window',
      description: 'Scheduled first internal assessment across all odd-semester undergraduate courses. Seating charts will be published 48 hours prior.',
      organizer: 'Office of Controller of Examinations, VVCE',
      category: 'EXAM',
      eventDate: addDays(12),
      startTime: '09:00',
      endTime: '12:30',
      venue: 'Assigned Department Classrooms',
      eligibility: 'All Odd Semester Students',
      targetAudience: 'COLLEGE_WIDE',
      contactInfo: 'coe@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: false,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
    {
      title: 'Industry Guest Lecture: Scalable Cloud Systems in Production',
      description: 'Distinguished engineering talk on resilient distributed architectures, observability, and career readiness for final and pre-final year students.',
      organizer: 'Dept. of CSE & Training & Placement Cell',
      category: 'GUEST_LECTURE',
      eventDate: addDays(3),
      startTime: '14:30',
      endTime: '16:00',
      venue: 'VVCE Main Auditorium (AUD-MAIN)',
      eligibility: 'CSE, CSE (AI & ML), ISE, MCA',
      targetAudience: 'DEPARTMENT',
      departmentId: cseId,
      contactInfo: 'placements@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: false,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
    {
      title: 'DSA Lab Assignment 2 & GitHub Submission Deadline',
      description: 'Submit tree traversal & graph shortest-path benchmarks before 11:59 PM.',
      organizer: 'Dept. of CSE (AI & ML)',
      category: 'DEADLINE',
      eventDate: addDays(2),
      startTime: '17:00',
      endTime: '23:59',
      venue: 'Online Portal / AI-LAB-2',
      eligibility: 'Sem 3 — CSE (AI & ML)',
      targetAudience: 'SEMESTER',
      departmentId: aimlId,
      semester: 3,
      contactInfo: 'mahesh.kulkarni@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: false,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
    {
      title: 'Vidyuth — Annual Cultural & Technical Fest Kickoff',
      description: 'Campus-wide cultural showcase, robotics arena, music nights, and department stalls.',
      organizer: 'VVCE Student Cultural Council',
      category: 'FEST',
      eventDate: addDays(18),
      startTime: '10:00',
      endTime: '20:00',
      venue: 'VVCE Main Auditorium & Central Courtyard',
      eligibility: 'All VVCE Students & Faculty',
      targetAudience: 'COLLEGE_WIDE',
      contactInfo: 'cultural@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: false,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
    {
      title: 'Kannada Rajyotsava & Campus Institutional Holiday',
      description: 'Official institutional holiday; regular classes suspended. Flag hoisting ceremony at 8:30 AM.',
      organizer: 'Principal’s Office, VVCE Mysuru',
      category: 'HOLIDAY',
      eventDate: addDays(15),
      startTime: '08:30',
      endTime: '10:00',
      venue: 'VVCE Administrative Quadrangle',
      eligibility: 'College-Wide',
      targetAudience: 'COLLEGE_WIDE',
      contactInfo: 'office@vvce.ac.in',
      status: 'UPCOMING',
      isFeatured: false,
      showOnTimetable: true,
      isDemo: false,
      createdBy: principalUser.id,
    },
  ]);

  // 13. Initial Notifications
  await db.insert(notifications).values([
    {
      category: 'OFFICIAL_NOTICE',
      priority: 'NORMAL',
      title: 'VVCE Odd Semester Timing Groups Confirmed',
      message: 'Semesters 1, 2, 7 & 8 follow Timing Group A (8:00 AM–3:30 PM); Semesters 3, 4, 5 & 6 follow Timing Group B (8:00 AM–4:30 PM).',
      isDemo: false,
      createdBy: principalUser.id,
    },
  ]);

  // 17. Default Branding Settings (Replaceable VVCE Logo)
  await db
    .insert(campusSettings)
    .values({
      key: 'branding',
      value: {
        institutionName: 'Vidyavardhaka College of Engineering',
        shortName: 'VVCE',
        city: 'Mysuru, Karnataka',
        productName: 'VVCE SmartCampus',
        logoUrl: DEFAULT_VVCE_LOGO_URL,
        pilotBannerText: '',
      },
      updatedBy: principalUser.id,
    })
    .onConflictDoNothing();

  // 18. Initial Audit Log
  await db.insert(auditLogs).values({
    actorId: principalUser.id,
    actorEmail: principalUser.email,
    actorRole: 'SUPER_ADMIN',
    action: 'TIMETABLE_PUBLISHED',
    entityType: 'timetable_version',
    entityId: String(v1.id),
    summary: 'Initialized VVCE SmartCampus reference data and baseline timetable.',
  });

  await syncExistingPilotUpgrades();
  seeded = true;
}

// Strict Google Sign-In lookup: ONLY existing @vvce.ac.in accounts are permitted
export async function syncGoogleUser(uid: string, email: string, _fullName: string, avatarUrl?: string | null) {
  await ensureSeeded();
  const normalizedEmail = email.trim().toLowerCase();

  if (!isAllowedCollegeEmail(normalizedEmail)) {
    throw new Error(BLOCKED_PERSONAL_EMAIL_MESSAGE);
  }

  const existingByEmail = await db
    .select()
    .from(users)
    .where(sql`LOWER(${users.email}) = ${normalizedEmail}`)
    .limit(1);

  if (!existingByEmail[0]) {
    const err = new Error('Account not found.') as Error & { code?: string };
    err.code = 'ACCOUNT_NOT_FOUND';
    throw err;
  }

  const [updated] = await db
    .update(users)
    .set({
      uid,
      avatarUrl: avatarUrl || existingByEmail[0].avatarUrl,
    })
    .where(eq(users.id, existingByEmail[0].id))
    .returning();

  return updated || existingByEmail[0];
}
