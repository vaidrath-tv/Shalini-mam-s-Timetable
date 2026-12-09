import { Router, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  departments,
  sections,
  subjects,
  facultyProfiles,
  facultyAssignments,
  rooms,
  timingConfigs,
  timetableVersions,
  timetableEntries,
  events,
  notifications,
  importJobs,
  auditLogs,
  academicCalendarBlocks,
  subjectModules,
  subjectAllotments,
  examSchedules,
  examSeatAssignments,
  roomBookings,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  STAFF_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  requireRoles,
  type AuthRequest,
  type UserRole,
} from './auth.ts';
import {
  allocateFacultyAutomatically,
  dateToDayCode,
  detectConflicts,
  generateConstrainedTimetable,
  isWorkloadViolationCode,
  timesOverlapMinutes,
  type AllocationRecommendation,
  type SchedulerEntry,
  type SchedulerFaculty,
  type SchedulerRoom,
  type SchedulerSubject,
  type TimingSlotDef,
} from './scheduler.ts';
import { getSchedulingBuildingSettings } from './improvementsRoutes.ts';
import {
  allocateExamRoomsAndSeats,
  checkExamSeatingAccess,
  computeBlockSummary,
  dispatchExamNotifications,
  getExamDeliveryLogs,
  getScopedExamsForUser,
  runExamReminderSweep,
} from './examService.ts';

const router = Router();

const BUILDER_ROLES: UserRole[] = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'];

function isDeptScopedRole(role: UserRole): boolean {
  return role === 'DEPT_ADMIN' || role === 'HOD';
}

function assertDepartmentScope(actor: AuthRequest['authUser'], targetDepartmentId: number | null | undefined): string | null {
  if (!actor) return 'Authentication required.';
  if (!isDeptScopedRole(actor.role)) return null;
  if (!actor.departmentId) return 'Your account is not assigned to a department.';
  if (!targetDepartmentId || Number(targetDepartmentId) !== actor.departmentId) {
    return 'Department Admins and HODs can only manage their own assigned department.';
  }
  return null;
}

async function writeBuilderAudit(params: {
  actor?: AuthRequest['authUser'];
  action: string;
  entityType: string;
  entityId?: string | number | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  summary: string;
}) {
  try {
    await db.insert(auditLogs).values({
      actorId: params.actor?.id ?? null,
      actorEmail: params.actor?.email ?? 'system',
      actorRole: params.actor?.role ?? 'SYSTEM',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : null,
      beforeState: params.beforeState ?? null,
      afterState: params.afterState ?? null,
      summary: params.summary,
    });
  } catch (e) {
    console.error('Builder audit write error:', e);
  }
}

function toMin(t: string): number {
  const [h, m] = String(t || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function fromMin(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getDayCodeFromDate(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3) return 'MON';
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return map[d.getDay()] || 'MON';
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

async function loadAllBuilderMaps() {
  const [allDepts, allSections, allSubjects, rawFaculty, allRooms, allTimings, allBlocks] = await Promise.all([
    db.select().from(departments),
    db.select().from(sections),
    db.select().from(subjects),
    db.select().from(facultyProfiles),
    db.select().from(rooms),
    db.select().from(timingConfigs),
    db.select().from(academicCalendarBlocks),
  ]);
  const allFaculty = rawFaculty.filter((f) => (f.status || 'ACTIVE').toUpperCase() !== 'INACTIVE');

  const slotsByGroup = new Map<string, TimingSlotDef[]>(
    allTimings.map((t) => [t.groupName, (t.slots || []) as TimingSlotDef[]])
  );

  const deptMap = new Map(allDepts.map((d) => [d.id, d]));

  return {
    allDepts,
    allSections,
    allSubjects,
    allFaculty,
    allRooms,
    allTimings,
    allBlocks,
    deptMap,
    sectionMap: new Map(allSections.map((s) => [s.id, s])),
    sectionGroupMap: new Map(allSections.map((s) => [s.id, s.timingGroup])),
    sectionSizeMap: new Map(allSections.map((s) => [s.id, s.studentCount])),
    sectionBatchCountMap: new Map(
      allSections.map((s) => [s.id, Array.isArray(s.labBatches) && s.labBatches.length > 0 ? s.labBatches.length : 2])
    ),
    sectionLabelMap: new Map(
      allSections.map((s) => [s.id, `${deptMap.get(s.departmentId)?.code || 'DEPT'} Sem ${s.semester}-${s.name}`])
    ),
    subjectMap: new Map(allSubjects.map((s) => [s.id, s])),
    facultyMap: new Map(allFaculty.map((f) => [f.id, f])),
    roomMap: new Map(allRooms.map((r) => [r.id, r])),
    slotsByGroup,
  };
}

// ============================================================================
// 1. SYLLABUS ALLOTMENTS & MODULE PLAN (CRUD + VALIDATE + IMPORT + COMPLETION)
// ============================================================================

router.get(
  '/syllabus/allotments',
  requireAuth,
  requireRoles(...STAFF_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const reqDeptId = req.query.departmentId ? Number(req.query.departmentId) : null;
      const reqSem = req.query.semester ? Number(req.query.semester) : null;

      let effectiveDeptId = reqDeptId;
      if (isDeptScopedRole(actor.role)) {
        effectiveDeptId = actor.departmentId ?? -1;
      }

      const [allAllotments, allModules, allDepts, allSubjects, allFaculty] = await Promise.all([
        db.select().from(subjectAllotments).orderBy(subjectAllotments.departmentId, subjectAllotments.semester, subjectAllotments.id),
        db.select().from(subjectModules).orderBy(subjectModules.subjectId, subjectModules.moduleNo),
        db.select().from(departments),
        db.select().from(subjects),
        db.select().from(facultyProfiles),
      ]);

      const deptMap = new Map(allDepts.map((d) => [d.id, d]));
      const subjMap = new Map(allSubjects.map((s) => [s.id, s]));
      const facMap = new Map(allFaculty.map((f) => [f.id, f]));

      // If actor is plain FACULTY, filter to their subjects or department
      let actorFacultyId: number | null = null;
      if (actor.role === 'FACULTY') {
        const matched = allFaculty.find((f) => f.userId === actor.id || f.email.toLowerCase() === actor.email.toLowerCase());
        actorFacultyId = matched?.id ?? null;
      }

      const modulesBySubject = new Map<number, typeof allModules>();
      for (const m of allModules) {
        if (!modulesBySubject.has(m.subjectId)) modulesBySubject.set(m.subjectId, []);
        modulesBySubject.get(m.subjectId)!.push(m);
      }

      let filteredAllotments = allAllotments;
      if (effectiveDeptId) {
        filteredAllotments = filteredAllotments.filter((a) => a.departmentId === effectiveDeptId);
      }
      if (reqSem) {
        filteredAllotments = filteredAllotments.filter((a) => a.semester === reqSem);
      }
      if (actor.role === 'FACULTY' && actorFacultyId) {
        const facultyModulesSubjIds = new Set(allModules.filter((m) => m.facultyId === actorFacultyId).map((m) => m.subjectId));
        filteredAllotments = filteredAllotments.filter(
          (a) => a.facultyId === actorFacultyId || facultyModulesSubjIds.has(a.subjectId) || a.departmentId === actor.departmentId
        );
      }

      const enrichedAllotments = filteredAllotments.map((a) => {
        const subj = subjMap.get(a.subjectId);
        const dept = deptMap.get(a.departmentId);
        const fac = a.facultyId ? facMap.get(a.facultyId) : null;
        const mods = (modulesBySubject.get(a.subjectId) || []).map((m) => {
          const mFac = m.facultyId ? facMap.get(m.facultyId) : fac;
          return {
            ...m,
            subjectCode: subj?.code ?? '',
            subjectName: subj?.name ?? '',
            departmentId: a.departmentId,
            departmentCode: dept?.code ?? '',
            semester: a.semester,
            facultyName: mFac?.fullName ?? null,
          };
        });
        const plannedModuleHours = mods.reduce((s, m) => s + m.hoursAllotted, 0);
        const completedHours = mods.reduce((s, m) => s + Math.min(m.hoursAllotted, m.hoursCompleted), 0);
        const totalRef = plannedModuleHours > 0 ? plannedModuleHours : a.totalHours;
        const completionPct = totalRef > 0 ? Math.min(100, Math.round((completedHours / totalRef) * 100)) : 0;

        return {
          ...a,
          subjectCode: subj?.code ?? '',
          subjectName: subj?.name ?? '',
          departmentCode: dept?.code ?? '',
          departmentName: dept?.name ?? '',
          facultyName: fac?.fullName ?? null,
          plannedModuleHours,
          completedHours,
          remainingHours: Math.max(0, totalRef - completedHours),
          completionPct,
          modules: mods,
        };
      });

      // Also include any standalone modules whose subject didn't have an allotment row yet
      const allotmentSubjIds = new Set(filteredAllotments.map((a) => a.subjectId));
      const standaloneModules = allModules
        .filter((m) => {
          if (allotmentSubjIds.has(m.subjectId)) return false;
          const subj = subjMap.get(m.subjectId);
          if (!subj) return false;
          if (effectiveDeptId && subj.departmentId !== effectiveDeptId) return false;
          if (reqSem && subj.semester !== reqSem) return false;
          return true;
        })
        .map((m) => {
          const subj = subjMap.get(m.subjectId);
          const dept = subj ? deptMap.get(subj.departmentId) : null;
          const mFac = m.facultyId ? facMap.get(m.facultyId) : null;
          return {
            ...m,
            subjectCode: subj?.code ?? '',
            subjectName: subj?.name ?? '',
            departmentId: subj?.departmentId ?? 0,
            departmentCode: dept?.code ?? '',
            semester: subj?.semester ?? 0,
            facultyName: mFac?.fullName ?? null,
          };
        });

      // Department & Semester Syllabus Completion Report summary
      const reportMap = new Map<
        string,
        {
          departmentId: number;
          departmentCode: string;
          departmentName: string;
          semester: number;
          subjectCount: number;
          moduleCount: number;
          completedModules: number;
          totalPlannedHours: number;
          totalCompletedHours: number;
          completionPct: number;
        }
      >();

      for (const a of enrichedAllotments) {
        const key = `${a.departmentId}-${a.semester}`;
        const existing = reportMap.get(key) || {
          departmentId: a.departmentId,
          departmentCode: a.departmentCode,
          departmentName: a.departmentName,
          semester: a.semester,
          subjectCount: 0,
          moduleCount: 0,
          completedModules: 0,
          totalPlannedHours: 0,
          totalCompletedHours: 0,
          completionPct: 0,
        };
        existing.subjectCount += 1;
        existing.moduleCount += a.modules.length;
        existing.completedModules += a.modules.filter((m) => m.hoursCompleted >= m.hoursAllotted).length;
        existing.totalPlannedHours += a.plannedModuleHours || a.totalHours;
        existing.totalCompletedHours += a.completedHours;
        existing.completionPct =
          existing.totalPlannedHours > 0
            ? Math.min(100, Math.round((existing.totalCompletedHours / existing.totalPlannedHours) * 100))
            : 0;
        reportMap.set(key, existing);
      }

      res.json({
        allotments: enrichedAllotments,
        standaloneModules,
        completionReport: Array.from(reportMap.values()),
      });
    } catch (err) {
      console.error('Fetch syllabus allotments error:', err);
      res.status(500).json({ error: 'Unable to load syllabus allotments.' });
    }
  }
);

interface RawModuleUploadRow {
  Department?: string;
  department?: string;
  Semester?: string | number;
  semester?: string | number;
  'Subject Code'?: string;
  subjectCode?: string;
  'Subject Name'?: string;
  subjectName?: string;
  Faculty?: string;
  faculty?: string;
  'Module No'?: string | number;
  moduleNo?: string | number;
  'Module Title'?: string;
  moduleTitle?: string;
  'Hours Allotted'?: string | number;
  hoursAllotted?: string | number;
  'Class Type'?: string;
  classType?: string;
}

interface RawConfigUploadRow {
  'Subject Code'?: string;
  subjectCode?: string;
  Department?: string;
  department?: string;
  Semester?: string | number;
  semester?: string | number;
  'Total Hours'?: string | number;
  totalHours?: string | number;
  'Hours per week'?: string | number;
  weeklyHours?: string | number;
  'Section(s)'?: string;
  sections?: string;
  'Lab batches'?: string;
  labBatches?: string;
  'Exam Windows'?: string;
  examWindows?: string;
}

async function validateSyllabusRows(
  actor: AuthRequest['authUser'],
  moduleRows: RawModuleUploadRow[],
  configRows: RawConfigUploadRow[] = []
) {
  const [allDepts, allSubjects, allFaculty] = await Promise.all([
    db.select().from(departments),
    db.select().from(subjects),
    db.select().from(facultyProfiles),
  ]);

  const deptByKey = new Map<string, typeof allDepts[number]>();
  for (const d of allDepts) {
    deptByKey.set(d.code.trim().toUpperCase(), d);
    deptByKey.set(d.name.trim().toUpperCase(), d);
  }
  const subjByCode = new Map(allSubjects.map((s) => [s.code.trim().toUpperCase(), s]));
  const facByKey = new Map<string, typeof allFaculty[number]>();
  for (const f of allFaculty) {
    facByKey.set(f.facultyCode.trim().toUpperCase(), f);
    facByKey.set(f.email.trim().toLowerCase(), f);
    facByKey.set(f.fullName.trim().toLowerCase(), f);
    facByKey.set(f.fullName.replace(/\s*\(demo\)\s*/i, '').trim().toLowerCase(), f);
  }

  const configBySubjCode = new Map<string, {
    totalHours: number | null;
    weeklyHours: number | null;
    sectionsList: string[];
    labBatches: string[];
    examWindows: Array<{ type: string; label: string; startDate: string; endDate: string }>;
  }>();

  for (const c of configRows || []) {
    const code = String(c['Subject Code'] ?? c.subjectCode ?? '').trim().toUpperCase();
    if (!code) continue;
    const totalHours = Number(c['Total Hours'] ?? c.totalHours);
    const weeklyHours = Number(c['Hours per week'] ?? c.weeklyHours);
    const secsStr = String(c['Section(s)'] ?? c.sections ?? '').trim();
    const batchStr = String(c['Lab batches'] ?? c.labBatches ?? '').trim();
    const winStr = String(c['Exam Windows'] ?? c.examWindows ?? '').trim();

    const examWindows: Array<{ type: string; label: string; startDate: string; endDate: string }> = [];
    if (winStr) {
      for (const token of winStr.split(';').map((x) => x.trim()).filter(Boolean)) {
        const [labelPart, rangePart] = token.split(':').map((x) => x.trim());
        const [startDate, endDate] = (rangePart || '').split('..').map((x) => x.trim());
        if (labelPart) {
          examWindows.push({
            type: /see/i.test(labelPart) ? 'SEE' : 'CIE',
            label: labelPart,
            startDate: startDate || '',
            endDate: endDate || startDate || '',
          });
        }
      }
    }

    configBySubjCode.set(code, {
      totalHours: Number.isFinite(totalHours) && totalHours > 0 ? totalHours : null,
      weeklyHours: Number.isFinite(weeklyHours) && weeklyHours > 0 ? weeklyHours : null,
      sectionsList: secsStr ? secsStr.split(/[,;]/).map((s) => s.trim().toUpperCase()).filter(Boolean) : ['A'],
      labBatches: batchStr ? batchStr.split(/[,;]/).map((s) => s.trim().toUpperCase()).filter(Boolean) : ['B1', 'B2'],
      examWindows,
    });
  }

  const errors: Array<{ row: number; field: string; message: string }> = [];
  const warnings: Array<{ row: number; field: string; message: string }> = [];
  const normalizedModules: Array<{
    rowNumber: number;
    departmentId: number;
    departmentCode: string;
    semester: number;
    subjectId: number;
    subjectCode: string;
    subjectName: string;
    facultyId: number | null;
    facultyName: string;
    moduleNo: number;
    title: string;
    hoursAllotted: number;
    classType: 'LECTURE' | 'LAB' | 'TUTORIAL';
  }> = [];

  const seenKey = new Set<string>();
  const sumBySubjCode = new Map<string, number>();

  moduleRows.forEach((raw, idx) => {
    const rowNo = idx + 2;
    const deptText = String(raw.Department ?? raw.department ?? '').trim();
    const semNum = Number(raw.Semester ?? raw.semester);
    const subjCode = String(raw['Subject Code'] ?? raw.subjectCode ?? '').trim().toUpperCase();
    const subjName = String(raw['Subject Name'] ?? raw.subjectName ?? '').trim();
    const facText = String(raw.Faculty ?? raw.faculty ?? '').trim();
    const modNo = Number(raw['Module No'] ?? raw.moduleNo);
    const modTitle = String(raw['Module Title'] ?? raw.moduleTitle ?? '').trim();
    const hours = Number(raw['Hours Allotted'] ?? raw.hoursAllotted);
    const rawClassType = String(raw['Class Type'] ?? raw.classType ?? 'LECTURE').trim().toUpperCase();
    const classType: 'LECTURE' | 'LAB' | 'TUTORIAL' =
      rawClassType.includes('LAB') ? 'LAB' : rawClassType.includes('TUT') ? 'TUTORIAL' : 'LECTURE';

    const dept = deptByKey.get(deptText.toUpperCase());
    if (!dept) {
      errors.push({ row: rowNo, field: 'Department', message: `Unknown department "${deptText || '(empty)'}".` });
      return;
    }

    const scopeErr = assertDepartmentScope(actor, dept.id);
    if (scopeErr) {
      errors.push({ row: rowNo, field: 'Department', message: scopeErr });
      return;
    }

    if (!Number.isFinite(semNum) || semNum < 1 || semNum > 8) {
      errors.push({ row: rowNo, field: 'Semester', message: `Invalid semester "${raw.Semester ?? raw.semester}". Must be 1–8.` });
      return;
    }

    const subj = subjByCode.get(subjCode);
    if (!subj) {
      errors.push({ row: rowNo, field: 'Subject Code', message: `Unknown subject code "${subjCode || '(empty)'}". Add subject first or check code.` });
      return;
    }

    if (!Number.isFinite(modNo) || modNo < 1) {
      errors.push({ row: rowNo, field: 'Module No', message: `Invalid Module No "${raw['Module No'] ?? raw.moduleNo}".` });
      return;
    }
    if (!modTitle) {
      errors.push({ row: rowNo, field: 'Module Title', message: 'Module Title is required.' });
      return;
    }
    if (!Number.isFinite(hours) || hours <= 0) {
      errors.push({ row: rowNo, field: 'Hours Allotted', message: `Missing or invalid Hours Allotted for Module ${modNo}.` });
      return;
    }

    let matchedFac: typeof allFaculty[number] | undefined;
    if (facText) {
      matchedFac =
        facByKey.get(facText.toUpperCase()) ||
        facByKey.get(facText.toLowerCase()) ||
        facByKey.get(facText.replace(/\s*\(demo\)\s*/i, '').trim().toLowerCase());
      if (!matchedFac) {
        errors.push({ row: rowNo, field: 'Faculty', message: `Unknown faculty "${facText}". Use faculty email, code, or exact name.` });
        return;
      }
    } else {
      warnings.push({ row: rowNo, field: 'Faculty', message: `No faculty specified for ${subjCode} Module ${modNo}; auto-allocator will assign.` });
    }

    const dupKey = `${subjCode}::${modNo}`;
    if (seenKey.has(dupKey)) {
      errors.push({ row: rowNo, field: 'Module No', message: `Duplicate entry for ${subjCode} Module ${modNo}.` });
      return;
    }
    seenKey.add(dupKey);

    sumBySubjCode.set(subjCode, (sumBySubjCode.get(subjCode) ?? 0) + hours);

    normalizedModules.push({
      rowNumber: rowNo,
      departmentId: dept.id,
      departmentCode: dept.code,
      semester: semNum,
      subjectId: subj.id,
      subjectCode: subj.code,
      subjectName: subjName || subj.name,
      facultyId: matchedFac?.id ?? null,
      facultyName: matchedFac?.fullName ?? 'Auto-Allocate',
      moduleNo: modNo,
      title: modTitle,
      hoursAllotted: hours,
      classType,
    });
  });

  // Validate sum of module hours against Sheet 2 Total Hours if provided
  for (const [subjCode, modSum] of sumBySubjCode.entries()) {
    const cfg = configBySubjCode.get(subjCode);
    if (cfg?.totalHours && cfg.totalHours !== modSum) {
      warnings.push({
        row: 0,
        field: 'Total Hours',
        message: `${subjCode}: Sum of module hours (${modSum} hrs) does not match configured Subject Total Hours (${cfg.totalHours} hrs).`,
      });
    }
  }

  // Group subject-level summaries
  const subjectsSummary = Array.from(sumBySubjCode.entries()).map(([code, modSum]) => {
    const first = normalizedModules.find((m) => m.subjectCode === code)!;
    const subj = subjByCode.get(code)!;
    const cfg = configBySubjCode.get(code);
    const lectureHrs = normalizedModules.filter((m) => m.subjectCode === code && m.classType === 'LECTURE').reduce((s, m) => s + m.hoursAllotted, 0);
    const labHrs = normalizedModules.filter((m) => m.subjectCode === code && m.classType === 'LAB').reduce((s, m) => s + m.hoursAllotted, 0);
    const tutHrs = normalizedModules.filter((m) => m.subjectCode === code && m.classType === 'TUTORIAL').reduce((s, m) => s + m.hoursAllotted, 0);
    const weeklyHours = cfg?.weeklyHours ?? Math.max(1, subj.weeklyTheoryHours + subj.weeklyLabHours + subj.weeklyTutorialHours);

    return {
      subjectId: first.subjectId,
      subjectCode: code,
      subjectName: first.subjectName,
      departmentId: first.departmentId,
      departmentCode: first.departmentCode,
      semester: first.semester,
      facultyId: first.facultyId,
      facultyName: first.facultyName,
      moduleCount: normalizedModules.filter((m) => m.subjectCode === code).length,
      moduleHoursSum: modSum,
      totalHours: cfg?.totalHours ?? modSum,
      weeklyHours,
      weeklyLectureHours: lectureHrs > 0 ? Math.max(1, subj.weeklyTheoryHours || Math.round((lectureHrs / Math.max(1, modSum)) * weeklyHours)) : 0,
      weeklyLabHours: labHrs > 0 ? Math.max(2, subj.weeklyLabHours || Math.round((labHrs / Math.max(1, modSum)) * weeklyHours)) : subj.weeklyLabHours,
      weeklyTutorialHours: tutHrs > 0 ? Math.max(1, subj.weeklyTutorialHours || 1) : subj.weeklyTutorialHours,
      sectionsList: cfg?.sectionsList ?? ['A'],
      labBatches: cfg?.labBatches ?? ['B1', 'B2'],
      examWindows: cfg?.examWindows ?? [],
      hoursMatch: !cfg?.totalHours || cfg.totalHours === modSum,
    };
  });

  return {
    valid: errors.length === 0 && normalizedModules.length > 0,
    totalRows: moduleRows.length,
    validRowCount: normalizedModules.length,
    errors,
    warnings,
    normalizedModules,
    subjectsSummary,
  };
}

router.post(
  '/syllabus/validate',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const { rows, configRows } = req.body || {};
      if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: 'Upload at least one syllabus module row to validate.' });
      }
      const result = await validateSyllabusRows(req.authUser, rows, Array.isArray(configRows) ? configRows : []);
      res.json(result);
    } catch (err) {
      console.error('Syllabus validate error:', err);
      res.status(500).json({ error: 'Unable to validate syllabus allotment rows.' });
    }
  }
);

router.post(
  '/syllabus/import',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const { rows, configRows, fileName } = req.body || {};
      if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: 'No syllabus rows provided for import.' });
      }

      const validation = await validateSyllabusRows(req.authUser, rows, Array.isArray(configRows) ? configRows : []);
      if (validation.normalizedModules.length === 0) {
        return res.status(400).json({
          error: 'No valid rows found to import. Please fix the validation errors.',
          ...validation,
        });
      }

      const importedSubjectIds = new Set<number>();

      // Upsert subject_allotments and replace/upsert modules per subject
      for (const summary of validation.subjectsSummary) {
        importedSubjectIds.add(summary.subjectId);
        const existingAllot = await db
          .select()
          .from(subjectAllotments)
          .where(eq(subjectAllotments.subjectId, summary.subjectId))
          .limit(1);

        if (existingAllot[0]) {
          await db
            .update(subjectAllotments)
            .set({
              departmentId: summary.departmentId,
              semester: summary.semester,
              facultyId: summary.facultyId,
              totalHours: summary.totalHours,
              weeklyHours: summary.weeklyHours,
              weeklyLectureHours: summary.weeklyLectureHours,
              weeklyLabHours: summary.weeklyLabHours,
              weeklyTutorialHours: summary.weeklyTutorialHours,
              sectionsList: summary.sectionsList,
              labBatches: summary.labBatches,
              examWindows: summary.examWindows,
              updatedAt: new Date(),
            })
            .where(eq(subjectAllotments.id, existingAllot[0].id));
        } else {
          await db.insert(subjectAllotments).values({
            subjectId: summary.subjectId,
            departmentId: summary.departmentId,
            semester: summary.semester,
            academicYear: '2026-27',
            facultyId: summary.facultyId,
            totalHours: summary.totalHours,
            weeklyHours: summary.weeklyHours,
            weeklyLectureHours: summary.weeklyLectureHours,
            weeklyLabHours: summary.weeklyLabHours,
            weeklyTutorialHours: summary.weeklyTutorialHours,
            sectionsList: summary.sectionsList,
            labBatches: summary.labBatches,
            examWindows: summary.examWindows,
            createdBy: req.authUser!.id,
          });
        }

        // Upsert modules for this subject by (subjectId, moduleNo)
        const existingMods = await db
          .select()
          .from(subjectModules)
          .where(eq(subjectModules.subjectId, summary.subjectId));
        const modByNo = new Map(existingMods.map((m) => [m.moduleNo, m]));

        const subjMods = validation.normalizedModules.filter((m) => m.subjectId === summary.subjectId);
        for (const m of subjMods) {
          const prev = modByNo.get(m.moduleNo);
          if (prev) {
            await db
              .update(subjectModules)
              .set({
                title: m.title,
                hoursAllotted: m.hoursAllotted,
                classType: m.classType,
                facultyId: m.facultyId,
                updatedAt: new Date(),
              })
              .where(eq(subjectModules.id, prev.id));
          } else {
            await db.insert(subjectModules).values({
              subjectId: m.subjectId,
              moduleNo: m.moduleNo,
              title: m.title,
              hoursAllotted: m.hoursAllotted,
              hoursCompleted: 0,
              classType: m.classType,
              facultyId: m.facultyId,
            });
          }
        }
      }

      await db.insert(importJobs).values({
        moduleType: 'SYLLABUS_ALLOTMENT',
        fileName: String(fileName || 'syllabus_allotment.xlsx').slice(0, 120),
        totalRows: validation.totalRows,
        importedRows: validation.validRowCount,
        skippedRows: validation.totalRows - validation.validRowCount,
        warnings: validation.warnings.map((w) => w.message),
        errors: validation.errors.map((e) => `Row ${e.row} (${e.field}): ${e.message}`),
        status: 'COMPLETED',
        importedBy: req.authUser!.id,
      });

      await writeBuilderAudit({
        actor: req.authUser,
        action: 'SYLLABUS_ALLOTMENT_IMPORTED',
        entityType: 'subject_allotment',
        entityId: Array.from(importedSubjectIds).join(','),
        summary: `Imported ${validation.validRowCount} syllabus module row(s) across ${validation.subjectsSummary.length} subject(s) from ${fileName || 'upload'}.`,
      });

      res.json({
        imported: true,
        importedRows: validation.validRowCount,
        subjectCount: validation.subjectsSummary.length,
        warnings: validation.warnings,
        errors: validation.errors,
      });
    } catch (err) {
      console.error('Syllabus import error:', err);
      res.status(500).json({ error: 'Unable to import syllabus allotment.' });
    }
  }
);

router.post(
  '/syllabus/allotments',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        subjectId,
        facultyId,
        totalHours,
        weeklyHours,
        weeklyLectureHours,
        weeklyLabHours,
        weeklyTutorialHours,
        sectionsList,
        labBatches,
        examWindows,
        overrideReason,
      } = req.body || {};

      const [subj] = await db.select().from(subjects).where(eq(subjects.id, Number(subjectId))).limit(1);
      if (!subj) return res.status(404).json({ error: 'Subject not found.' });

      const scopeErr = assertDepartmentScope(req.authUser, subj.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const payload = {
        subjectId: subj.id,
        departmentId: subj.departmentId,
        semester: subj.semester,
        academicYear: subj.academicYear || '2026-27',
        facultyId: facultyId ? Number(facultyId) : null,
        totalHours: Math.max(1, Number(totalHours) || 40),
        weeklyHours: Math.max(1, Number(weeklyHours) || (subj.weeklyTheoryHours + subj.weeklyLabHours + subj.weeklyTutorialHours) || 4),
        weeklyLectureHours: Math.max(0, Number(weeklyLectureHours ?? subj.weeklyTheoryHours) || 0),
        weeklyLabHours: Math.max(0, Number(weeklyLabHours ?? subj.weeklyLabHours) || 0),
        weeklyTutorialHours: Math.max(0, Number(weeklyTutorialHours ?? subj.weeklyTutorialHours) || 0),
        sectionsList: Array.isArray(sectionsList) && sectionsList.length > 0 ? sectionsList.map(String) : ['A'],
        labBatches: Array.isArray(labBatches) && labBatches.length > 0 ? labBatches.map(String) : ['B1', 'B2'],
        examWindows: Array.isArray(examWindows) ? examWindows : [],
      };

      // Enforce hard maxSubjects & maxWeeklyHours when assigning a faculty in Syllabus Allotment
      let usedOverride = false;
      const cleanOverrideReason = typeof overrideReason === 'string' ? overrideReason.trim() : '';
      if (payload.facultyId) {
        const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, payload.facultyId)).limit(1);
        if (!fac) return res.status(404).json({ error: 'Selected faculty member not found.' });
        const [schedSettings, allAssign, allAllot, allTt] = await Promise.all([
          getSchedulingBuildingSettings(),
          db.select().from(facultyAssignments),
          db.select().from(subjectAllotments),
          db.select().from(timetableEntries),
        ]);
        const subjectSet = new Set<number>();
        for (const a of allAssign) {
          if (a.facultyId === fac.id) subjectSet.add(a.subjectId);
        }
        for (const al of allAllot) {
          if (al.facultyId === fac.id && al.subjectId !== subj.id) subjectSet.add(al.subjectId);
        }
        for (const e of allTt) {
          if (!e.isCancelled && !e.specificDate && e.facultyId === fac.id && e.subjectId) {
            subjectSet.add(e.subjectId);
          }
        }
        const maxSubj = Math.max(1, fac.maxSubjects || schedSettings.defaultMaxSubjects || 2);
        const projectedSubjCount = subjectSet.has(subj.id) ? subjectSet.size : subjectSet.size + 1;
        const limitViolations: string[] = [];
        if (projectedSubjCount > maxSubj) {
          limitViolations.push(
            `${fac.fullName} already teaches ${subjectSet.size}/${maxSubj} distinct subject(s). Adding ${subj.code} exceeds their maxSubjects limit (${maxSubj}).`
          );
        }
        const currentHours = allTt
          .filter((e) => !e.isCancelled && !e.specificDate && e.facultyId === fac.id && e.subjectId !== subj.id)
          .reduce((sum, e) => sum + (e.durationSlots || 1), 0);
        if (currentHours + payload.weeklyHours > fac.maxWeeklyHours) {
          limitViolations.push(
            `${fac.fullName} would reach ${currentHours + payload.weeklyHours} hrs/week (limit: ${fac.maxWeeklyHours} hrs/week).`
          );
        }
        if (limitViolations.length > 0) {
          if (cleanOverrideReason.length < 5) {
            return res.status(409).json({
              error: limitViolations[0],
              violations: limitViolations,
              requiresOverride: true,
              overridable: true,
            });
          }
          usedOverride = true;
        }
      }

      const existing = await db.select().from(subjectAllotments).where(eq(subjectAllotments.subjectId, subj.id)).limit(1);
      let saved;
      if (existing[0]) {
        [saved] = await db
          .update(subjectAllotments)
          .set({ ...payload, updatedAt: new Date() })
          .where(eq(subjectAllotments.id, existing[0].id))
          .returning();
      } else {
        [saved] = await db
          .insert(subjectAllotments)
          .values({ ...payload, createdBy: req.authUser!.id })
          .returning();
      }

      await writeBuilderAudit({
        actor: req.authUser,
        action: usedOverride ? 'FACULTY_LIMIT_OVERRIDE' : 'UPSERT_SUBJECT_ALLOTMENT',
        entityType: 'subject_allotment',
        entityId: saved.id,
        afterState: { ...payload, isOverride: usedOverride, overrideReason: usedOverride ? cleanOverrideReason : null },
        summary: usedOverride
          ? `Admin override on syllabus allotment for ${subj.code} ${subj.name}: ${cleanOverrideReason}`
          : `Saved syllabus allotment configuration for ${subj.code} ${subj.name} (${payload.totalHours} total hrs, ${payload.weeklyHours} hrs/wk).`,
      });

      res.json({ ...saved, isOverride: usedOverride, overrideReason: usedOverride ? cleanOverrideReason : null });
    } catch (err) {
      console.error('Upsert subject allotment error:', err);
      res.status(500).json({ error: 'Unable to save subject allotment.' });
    }
  }
);

router.post(
  '/syllabus/modules',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const { subjectId, moduleNo, title, hoursAllotted, classType, facultyId } = req.body || {};
      const [subj] = await db.select().from(subjects).where(eq(subjects.id, Number(subjectId))).limit(1);
      if (!subj) return res.status(404).json({ error: 'Subject not found.' });

      const scopeErr = assertDepartmentScope(req.authUser, subj.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      if (!title || !String(title).trim()) {
        return res.status(400).json({ error: 'Module title is required.' });
      }
      const hours = Math.max(1, Number(hoursAllotted) || 8);
      const num = Math.max(1, Number(moduleNo) || 1);
      const normType = ['LECTURE', 'LAB', 'TUTORIAL'].includes(String(classType || '').toUpperCase())
        ? String(classType).toUpperCase()
        : 'LECTURE';

      const [created] = await db
        .insert(subjectModules)
        .values({
          subjectId: subj.id,
          moduleNo: num,
          title: String(title).trim().slice(0, 200),
          hoursAllotted: hours,
          hoursCompleted: 0,
          classType: normType,
          facultyId: facultyId ? Number(facultyId) : null,
        })
        .returning();

      // Ensure an allotment row exists for this subject
      const existingAllot = await db.select().from(subjectAllotments).where(eq(subjectAllotments.subjectId, subj.id)).limit(1);
      if (!existingAllot[0]) {
        await db.insert(subjectAllotments).values({
          subjectId: subj.id,
          departmentId: subj.departmentId,
          semester: subj.semester,
          academicYear: subj.academicYear || '2026-27',
          facultyId: facultyId ? Number(facultyId) : null,
          totalHours: hours,
          weeklyHours: Math.max(1, subj.weeklyTheoryHours + subj.weeklyLabHours + subj.weeklyTutorialHours),
          weeklyLectureHours: subj.weeklyTheoryHours,
          weeklyLabHours: subj.weeklyLabHours,
          weeklyTutorialHours: subj.weeklyTutorialHours,
          sectionsList: ['A'],
          labBatches: ['B1', 'B2'],
          createdBy: req.authUser!.id,
        });
      }

      await writeBuilderAudit({
        actor: req.authUser,
        action: 'CREATE_SUBJECT_MODULE',
        entityType: 'subject_module',
        entityId: created.id,
        summary: `Added Module ${num} "${created.title}" (${hours} hrs, ${normType}) to ${subj.code}.`,
      });

      res.status(201).json(created);
    } catch (err) {
      console.error('Create module error:', err);
      res.status(500).json({ error: 'Unable to create syllabus module.' });
    }
  }
);

router.put(
  '/syllabus/modules/:id',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const [existing] = await db.select().from(subjectModules).where(eq(subjectModules.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Module not found.' });

      const [subj] = await db.select().from(subjects).where(eq(subjects.id, existing.subjectId)).limit(1);
      const scopeErr = assertDepartmentScope(req.authUser, subj?.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const { moduleNo, title, hoursAllotted, hoursCompleted, classType, facultyId } = req.body || {};
      const nextAllotted = Math.max(1, Number(hoursAllotted ?? existing.hoursAllotted));
      const nextCompleted = Math.max(0, Math.min(nextAllotted, Number(hoursCompleted ?? existing.hoursCompleted)));

      const [updated] = await db
        .update(subjectModules)
        .set({
          moduleNo: moduleNo != null ? Math.max(1, Number(moduleNo)) : existing.moduleNo,
          title: title ? String(title).trim().slice(0, 200) : existing.title,
          hoursAllotted: nextAllotted,
          hoursCompleted: nextCompleted,
          classType: classType ? String(classType).toUpperCase() : existing.classType,
          facultyId: facultyId !== undefined ? (facultyId ? Number(facultyId) : null) : existing.facultyId,
          completedAt: nextCompleted >= nextAllotted ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(subjectModules.id, id))
        .returning();

      await writeBuilderAudit({
        actor: req.authUser,
        action: 'UPDATE_SUBJECT_MODULE',
        entityType: 'subject_module',
        entityId: id,
        summary: `Updated Module ${updated.moduleNo} "${updated.title}" for ${subj?.code || existing.subjectId}.`,
      });

      res.json(updated);
    } catch (err) {
      console.error('Update module error:', err);
      res.status(500).json({ error: 'Unable to update syllabus module.' });
    }
  }
);

router.delete(
  '/syllabus/modules/:id',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const [existing] = await db.select().from(subjectModules).where(eq(subjectModules.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Module not found.' });

      const [subj] = await db.select().from(subjects).where(eq(subjects.id, existing.subjectId)).limit(1);
      const scopeErr = assertDepartmentScope(req.authUser, subj?.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      await db.delete(subjectModules).where(eq(subjectModules.id, id));
      await writeBuilderAudit({
        actor: req.authUser,
        action: 'DELETE_SUBJECT_MODULE',
        entityType: 'subject_module',
        entityId: id,
        summary: `Deleted Module ${existing.moduleNo} "${existing.title}" from ${subj?.code || existing.subjectId}.`,
      });
      res.json({ deleted: true, id });
    } catch (err) {
      console.error('Delete module error:', err);
      res.status(500).json({ error: 'Unable to delete syllabus module.' });
    }
  }
);

router.patch(
  '/syllabus/modules/:id/progress',
  requireAuth,
  requireRoles(...STAFF_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const [existing] = await db.select().from(subjectModules).where(eq(subjectModules.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Module not found.' });

      const [subj] = await db.select().from(subjects).where(eq(subjects.id, existing.subjectId)).limit(1);
      if (isDeptScopedRole(req.authUser!.role)) {
        const scopeErr = assertDepartmentScope(req.authUser, subj?.departmentId);
        if (scopeErr) return res.status(403).json({ error: scopeErr });
      }

      const { completed, hoursCompleted } = req.body || {};
      const nextHours =
        typeof completed === 'boolean'
          ? completed
            ? existing.hoursAllotted
            : 0
          : Math.max(0, Math.min(existing.hoursAllotted, Number(hoursCompleted ?? existing.hoursAllotted)));

      const [updated] = await db
        .update(subjectModules)
        .set({
          hoursCompleted: nextHours,
          completedBy: nextHours >= existing.hoursAllotted ? req.authUser!.id : null,
          completedAt: nextHours >= existing.hoursAllotted ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(subjectModules.id, id))
        .returning();

      await writeBuilderAudit({
        actor: req.authUser,
        action: 'UPDATE_SYLLABUS_PROGRESS',
        entityType: 'subject_module',
        entityId: id,
        summary: `Updated syllabus completion for ${subj?.code || 'Subject'} Module ${existing.moduleNo} to ${nextHours}/${existing.hoursAllotted} hrs.`,
      });

      res.json(updated);
    } catch (err) {
      console.error('Module progress update error:', err);
      res.status(500).json({ error: 'Unable to update module progress.' });
    }
  }
);

// ============================================================================
// 2. AUTO-ASSIGN TO ALL STUDENTS OF SEMESTER (MULTI-SECTION GENERATOR)
// ============================================================================

router.post(
  '/builder/generate-semester',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        departmentId,
        allDepartments = false,
        semester,
        seed = 0,
        mode = 'PREVIEW', // PREVIEW | DRAFT | PUBLISH
        preserveLocked = true,
        customSummary,
      } = req.body || {};

      const semNum = Number(semester);
      if (!Number.isFinite(semNum) || semNum < 1 || semNum > 8) {
        return res.status(400).json({ error: 'Please select a valid semester (1–8).' });
      }

      if (allDepartments && isDeptScopedRole(actor.role)) {
        return res.status(403).json({ error: 'Only Top Admins/Dean can generate timetables across all departments.' });
      }

      let targetDeptIds: number[] = [];
      const maps = await loadAllBuilderMaps();

      if (allDepartments) {
        targetDeptIds = maps.allDepts.filter((d) => d.active).map((d) => d.id);
      } else {
        const deptIdNum = Number(departmentId || actor.departmentId);
        const scopeErr = assertDepartmentScope(actor, deptIdNum);
        if (scopeErr) return res.status(403).json({ error: scopeErr });
        if (!maps.deptMap.has(deptIdNum)) {
          return res.status(404).json({ error: 'Department not found.' });
        }
        targetDeptIds = [deptIdNum];
      }

      const targetSections = maps.allSections.filter(
        (s) => s.active && targetDeptIds.includes(s.departmentId) && s.semester === semNum
      );

      if (targetSections.length === 0) {
        return res.status(400).json({
          error: `No active sections found for Semester ${semNum} in the selected department(s).`,
        });
      }

      const targetSectionIds = new Set(targetSections.map((s) => s.id));
      const [allEntriesDb, allAssignmentsDb, allAllotmentsDb] = await Promise.all([
        db.select().from(timetableEntries),
        db.select().from(facultyAssignments),
        db.select().from(subjectAllotments),
      ]);

      const allotBySubjectId = new Map(allAllotmentsDb.map((a) => [a.subjectId, a]));

      // Entries outside the target sections stay fixed as external constraints
      const externalBaseEntries: SchedulerEntry[] = allEntriesDb
        .filter((e) => !targetSectionIds.has(e.sectionId) && !e.isCancelled && !e.specificDate)
        .map((e) => ({
          id: e.id,
          departmentId: e.departmentId,
          semester: e.semester,
          sectionId: e.sectionId,
          labBatch: e.labBatch,
          dayOfWeek: e.dayOfWeek,
          slotIndex: e.slotIndex,
          startTime: e.startTime,
          endTime: e.endTime,
          durationSlots: e.durationSlots,
          entryType: e.entryType,
          subjectId: e.subjectId,
          facultyId: e.facultyId,
          roomId: e.roomId,
          title: e.title,
          isLocked: e.isLocked,
          isCancelled: e.isCancelled,
          specificDate: e.specificDate,
        }));

      // Track global faculty hours AND distinct subject IDs from external sections & assignments
      const schedSettings = await getSchedulingBuildingSettings();
      const globalHoursByFaculty = new Map<number, number>();
      const globalSubjectIdsByFaculty = new Map<number, Set<number>>();
      for (const e of externalBaseEntries) {
        if (e.facultyId) {
          globalHoursByFaculty.set(e.facultyId, (globalHoursByFaculty.get(e.facultyId) ?? 0) + e.durationSlots);
          if (e.subjectId) {
            if (!globalSubjectIdsByFaculty.has(e.facultyId)) globalSubjectIdsByFaculty.set(e.facultyId, new Set());
            globalSubjectIdsByFaculty.get(e.facultyId)!.add(e.subjectId);
          }
        }
      }
      for (const a of allAssignmentsDb) {
        if (!targetSectionIds.has(a.sectionId)) {
          if (!globalSubjectIdsByFaculty.has(a.facultyId)) globalSubjectIdsByFaculty.set(a.facultyId, new Set());
          globalSubjectIdsByFaculty.get(a.facultyId)!.add(a.subjectId);
        }
      }

      const schedulerFaculty: SchedulerFaculty[] = maps.allFaculty.map((f) => ({
        id: f.id,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        departmentId: f.departmentId,
        eligibleSubjectIds: f.eligibleSubjectIds || [],
        labCapabilities: f.labCapabilities || [],
        maxWeeklyHours: f.maxWeeklyHours,
        maxDailyHours: f.maxDailyHours,
        maxSubjects: f.maxSubjects || schedSettings.defaultMaxSubjects,
        crossDepartmentAllowed: f.crossDepartmentAllowed,
        availability: f.availability || {},
        status: f.status,
      }));

      const schedulerRooms: SchedulerRoom[] = maps.allRooms.map((r) => ({
        id: r.id,
        roomNumber: r.roomNumber,
        building: r.building,
        departmentId: r.departmentId,
        roomType: r.roomType,
        capacity: r.capacity,
        active: r.active,
      }));

      // Active holiday / exam week warnings from Academic Calendar
      const relevantCalendarBlocks = maps.allBlocks.filter(
        (b) => b.affectsAll || (b.departmentId && targetDeptIds.includes(b.departmentId))
      );

      const cumulativeEntries: SchedulerEntry[] = [...externalBaseEntries];
      const generatedBySection: Array<{
        sectionId: number;
        sectionLabel: string;
        departmentId: number;
        departmentCode: string;
        semester: number;
        timingGroup: string;
        studentCount: number;
        qualityScore: number;
        requiredHours: number;
        scheduledHours: number;
        unplacedCount: number;
        conflictCount: number;
        entries: Array<
          SchedulerEntry & {
            subjectCode: string | null;
            facultyName: string;
            roomNumber: string;
          }
        >;
        unscheduled: Array<{ subjectCode: string; subjectName: string; kind: string; remainingHours: number; reason: string }>;
        unassignedSubjects: ReturnType<typeof allocateFacultyAutomatically>['unassignedSubjects'];
        conflicts: ReturnType<typeof detectConflicts>;
        allocations: AllocationRecommendation[];
      }> = [];

      const allGeneratedEntries: SchedulerEntry[] = [];

      for (let secIdx = 0; secIdx < targetSections.length; secIdx++) {
        const sec = targetSections[secIdx];
        const dept = maps.deptMap.get(sec.departmentId);
        const timingCfg = maps.allTimings.find((t) => t.groupName === sec.timingGroup) || maps.allTimings[0];
        const timingSlots = (timingCfg?.slots || []) as TimingSlotDef[];

        // Build subject specs prioritizing syllabus allotments if available
        const secSubjects: SchedulerSubject[] = maps.allSubjects
          .filter((s) => s.departmentId === sec.departmentId && s.semester === sec.semester)
          .map((s) => {
            const allot = allotBySubjectId.get(s.id);
            const theoryHrs = allot ? allot.weeklyLectureHours : s.weeklyTheoryHours;
            const labHrs = allot ? allot.weeklyLabHours : s.weeklyLabHours;
            const tutHrs = allot ? allot.weeklyTutorialHours : s.weeklyTutorialHours;
            return {
              id: s.id,
              code: s.code,
              name: s.name,
              departmentId: s.departmentId,
              semester: s.semester,
              weeklyTheoryHours: theoryHrs,
              weeklyLabHours: labHrs,
              weeklyTutorialHours: tutHrs,
              requiredRoomType: s.requiredRoomType,
              consecutivePeriods: labHrs > 0 ? Math.max(2, s.consecutivePeriods) : s.consecutivePeriods,
              labBatchSplit: s.labBatchSplit,
            };
          });

        // Pre-seed locked faculty assignments from subject_allotments if facultyId is defined
        const existingAssignmentsForSec = allAssignmentsDb.map((a) => ({
          facultyId: a.facultyId,
          subjectId: a.subjectId,
          sectionId: a.sectionId,
          labBatch: a.labBatch,
          assignedHours: a.assignedHours,
          isLocked: a.isLocked,
          isOverride: a.isOverride,
          overrideReason: a.overrideReason,
        }));

        for (const s of secSubjects) {
          const allot = allotBySubjectId.get(s.id);
          if (allot?.facultyId) {
            const already = existingAssignmentsForSec.some((a) => a.sectionId === sec.id && a.subjectId === s.id);
            if (!already) {
              existingAssignmentsForSec.push({
                facultyId: allot.facultyId,
                subjectId: s.id,
                sectionId: sec.id,
                labBatch: null,
                assignedHours: s.weeklyTheoryHours + s.weeklyLabHours + s.weeklyTutorialHours,
                isLocked: false,
                isOverride: false,
                overrideReason: null,
              });
            }
          }
        }

        const allocResult = allocateFacultyAutomatically({
          sectionId: sec.id,
          departmentId: sec.departmentId,
          labBatches: sec.labBatches || ['B1', 'B2'],
          subjects: secSubjects,
          faculty: schedulerFaculty,
          existingAssignments: existingAssignmentsForSec,
          existingGlobalHoursByFaculty: globalHoursByFaculty,
          existingGlobalSubjectIdsByFaculty: globalSubjectIdsByFaculty,
          defaultMaxSubjects: schedSettings.defaultMaxSubjects,
        });

        // Update cumulative distinct subjects per faculty across sections
        for (const rec of allocResult.allocations) {
          if (rec.assignedFacultyId) {
            if (!globalSubjectIdsByFaculty.has(rec.assignedFacultyId)) {
              globalSubjectIdsByFaculty.set(rec.assignedFacultyId, new Set());
            }
            globalSubjectIdsByFaculty.get(rec.assignedFacultyId)!.add(rec.subjectId);
          }
          if (rec.secondaryFacultyId) {
            if (!globalSubjectIdsByFaculty.has(rec.secondaryFacultyId)) {
              globalSubjectIdsByFaculty.set(rec.secondaryFacultyId, new Set());
            }
            globalSubjectIdsByFaculty.get(rec.secondaryFacultyId)!.add(rec.subjectId);
          }
        }

        const lockedEntries: SchedulerEntry[] = preserveLocked
          ? allEntriesDb
              .filter((e) => e.sectionId === sec.id && e.isLocked && !e.isCancelled && !e.specificDate)
              .map((e) => ({
                id: e.id,
                departmentId: e.departmentId,
                semester: e.semester,
                sectionId: e.sectionId,
                labBatch: e.labBatch,
                dayOfWeek: e.dayOfWeek,
                slotIndex: e.slotIndex,
                startTime: e.startTime,
                endTime: e.endTime,
                durationSlots: e.durationSlots,
                entryType: e.entryType,
                subjectId: e.subjectId,
                facultyId: e.facultyId,
                roomId: e.roomId,
                title: e.title,
                isLocked: true,
                isCancelled: false,
              }))
          : [];

        const secDept = maps.deptMap.get(sec.departmentId);
        const secSeed = Number(seed) > 0 ? Number(seed) + secIdx * 7 : secIdx;
        const result = generateConstrainedTimetable({
          section: {
            id: sec.id,
            departmentId: sec.departmentId,
            semester: sec.semester,
            name: sec.name,
            timingGroup: sec.timingGroup,
            studentCount: sec.studentCount,
            labBatches: sec.labBatches || ['B1', 'B2'],
            homeRoomId: sec.homeRoomId ?? null,
          },
          timingSlots,
          workingDays: (timingCfg?.workingDays || ['MON', 'TUE', 'WED', 'THU', 'FRI']) as string[],
          saturdayEnabled: timingCfg?.saturdayEnabled ?? false,
          saturdayEndTime: timingCfg?.saturdayEndTime ?? '13:30',
          subjects: secSubjects,
          faculty: schedulerFaculty,
          rooms: schedulerRooms,
          allocations: allocResult.allocations,
          lockedEntries,
          externalEntries: cumulativeEntries,
          allSlotsByGroup: maps.slotsByGroup,
          allSectionGroupMap: maps.sectionGroupMap,
          allSectionSizeMap: maps.sectionSizeMap,
          allSectionBatchCountMap: maps.sectionBatchCountMap,
          allSectionLabelMap: maps.sectionLabelMap,
          subjectMap: maps.subjectMap,
          defaultMaxSubjects: schedSettings.defaultMaxSubjects,
          seed: secSeed,
          homeBuilding: schedSettings.preferHomeBuilding ? secDept?.building || null : null,
          buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
        });

        // Add newly placed entries to cumulative constraints so subsequent sections avoid clashes
        cumulativeEntries.push(...result.entries);
        allGeneratedEntries.push(...result.entries);
        for (const e of result.entries) {
          if (e.facultyId) {
            globalHoursByFaculty.set(e.facultyId, (globalHoursByFaculty.get(e.facultyId) ?? 0) + e.durationSlots);
            if (e.subjectId) {
              if (!globalSubjectIdsByFaculty.has(e.facultyId)) globalSubjectIdsByFaculty.set(e.facultyId, new Set());
              globalSubjectIdsByFaculty.get(e.facultyId)!.add(e.subjectId);
            }
          }
        }

        const enrichedSecEntries = result.entries.map((e) => {
          const subj = e.subjectId ? maps.subjectMap.get(e.subjectId) : null;
          const fac = e.facultyId ? maps.facultyMap.get(e.facultyId) : null;
          const rm = e.roomId ? maps.roomMap.get(e.roomId) : null;
          return {
            ...e,
            subjectCode: subj?.code ?? null,
            facultyName: fac?.fullName ?? 'TBA',
            roomNumber: rm?.roomNumber ?? 'TBA',
          };
        });

        generatedBySection.push({
          sectionId: sec.id,
          sectionLabel: `${dept?.code || 'DEPT'} Sem ${sec.semester}-${sec.name}`,
          departmentId: sec.departmentId,
          departmentCode: dept?.code || '',
          semester: sec.semester,
          timingGroup: sec.timingGroup,
          studentCount: sec.studentCount,
          qualityScore: result.qualityScore,
          requiredHours: result.metrics.totalRequiredHours,
          scheduledHours: result.metrics.scheduledHours,
          unplacedCount: result.unscheduled.length,
          conflictCount: result.conflicts.filter((c) => c.severity === 'ERROR').length,
          entries: enrichedSecEntries,
          unscheduled: result.unscheduled,
          unassignedSubjects: allocResult.unassignedSubjects,
          conflicts: result.conflicts,
          allocations: allocResult.allocations,
        });
      }

      const avgQuality = Math.round(
        generatedBySection.reduce((s, g) => s + g.qualityScore, 0) / Math.max(1, generatedBySection.length)
      );
      const totalRequired = generatedBySection.reduce((s, g) => s + g.requiredHours, 0);
      const totalScheduled = generatedBySection.reduce((s, g) => s + g.scheduledHours, 0);
      const totalUnplaced = generatedBySection.reduce((s, g) => s + g.unplacedCount, 0);
      const totalClashes = generatedBySection.reduce((s, g) => s + g.conflictCount, 0);
      const hardConflicts = generatedBySection.flatMap((g) =>
        g.conflicts.filter((c) => c.severity === 'ERROR' && !isWorkloadViolationCode(c.code))
      );

      if (mode === 'PUBLISH' && hardConflicts.length > 0) {
        return res.status(409).json({
          error: `Cannot publish timetable: ${hardConflicts.length} hard conflict(s) detected. ${hardConflicts[0].message}`,
          hardConflicts,
          overridable: false,
          sections: generatedBySection,
        });
      }

      let savedVersion: typeof timetableVersions.$inferSelect | null = null;

      if (mode === 'DRAFT' || mode === 'PUBLISH') {
        const existingVersions = await db.select().from(timetableVersions).orderBy(desc(timetableVersions.versionNumber)).limit(1);
        const nextVersionNum = (existingVersions[0]?.versionNumber ?? 0) + 1;
        const scopeLabel = allDepartments
          ? `All Departments Sem ${semNum}`
          : `${maps.deptMap.get(targetDeptIds[0])?.code || 'Dept'} Sem ${semNum}`;

        // Snapshot current entries of target sections BEFORE overwriting (for clean rollback)
        const snapshotEntries = allGeneratedEntries.map((e) => ({
          departmentId: e.departmentId,
          semester: e.semester,
          sectionId: e.sectionId,
          labBatch: e.labBatch ?? null,
          dayOfWeek: e.dayOfWeek,
          slotIndex: e.slotIndex,
          startTime: e.startTime,
          endTime: e.endTime,
          durationSlots: e.durationSlots,
          entryType: e.entryType,
          subjectId: e.subjectId ?? null,
          facultyId: e.facultyId ?? null,
          roomId: e.roomId ?? null,
          title: e.title,
          isLocked: Boolean(e.isLocked),
          isCancelled: false,
        }));

        const [createdVersion] = await db
          .insert(timetableVersions)
          .values({
            versionNumber: nextVersionNum,
            label: `v${nextVersionNum} — ${scopeLabel} (${mode === 'PUBLISH' ? 'Published' : 'Draft'})`,
            departmentId: allDepartments ? null : targetDeptIds[0],
            semester: semNum,
            sectionId: targetSections.length === 1 ? targetSections[0].id : null,
            status: mode === 'PUBLISH' ? 'PUBLISHED' : 'DRAFT',
            qualityScore: avgQuality,
            summary:
              customSummary ||
              `Generated from Syllabus Allotment across ${targetSections.length} section(s) (${totalScheduled}/${totalRequired} hrs placed, ${totalClashes} clash(es), seed #${seed}).`,
            snapshot: snapshotEntries,
            createdBy: actor.id,
            publishedAt: mode === 'PUBLISH' ? new Date() : null,
          })
          .returning();

        savedVersion = createdVersion;

        if (mode === 'PUBLISH') {
          // Replace recurring (non-dated) entries for each target section while preserving dated exam/event overrides
          for (const sec of targetSections) {
            const existingForSec = allEntriesDb.filter((e) => e.sectionId === sec.id && !e.specificDate);
            if (existingForSec.length > 0) {
              await db.delete(timetableEntries).where(inArray(timetableEntries.id, existingForSec.map((e) => e.id)));
            }
          }

          if (allGeneratedEntries.length > 0) {
            await db.insert(timetableEntries).values(
              allGeneratedEntries.map((e) => ({
                versionId: createdVersion.id,
                departmentId: e.departmentId,
                semester: e.semester,
                sectionId: e.sectionId,
                labBatch: e.labBatch ?? null,
                dayOfWeek: e.dayOfWeek,
                slotIndex: e.slotIndex,
                startTime: e.startTime,
                endTime: e.endTime,
                durationSlots: e.durationSlots,
                entryType: e.entryType,
                subjectId: e.subjectId ?? null,
                facultyId: e.facultyId ?? null,
                roomId: e.roomId ?? null,
                title: e.title,
                isLocked: Boolean(e.isLocked),
                isCancelled: false,
                updatedBy: actor.id,
              }))
            );
          }

          // Notify affected sections & faculty
          for (const sec of targetSections) {
            const dept = maps.deptMap.get(sec.departmentId);
            await db.insert(notifications).values({
              targetDepartmentId: sec.departmentId,
              targetSectionId: sec.id,
              category: 'TIMETABLE_CHANGE',
              priority: 'HIGH',
              title: `New Timetable Published — ${dept?.code || ''} Sem ${sec.semester}-${sec.name}`,
              message: `Timetable version v${nextVersionNum} has been published from the Syllabus Allotment Planner by ${actor.fullName}. Please review your updated weekly classes and lab batches.`,
              createdBy: actor.id,
            });
          }

          const involvedFacultyIds = new Set(allGeneratedEntries.map((e) => e.facultyId).filter(Boolean) as number[]);
          for (const facId of involvedFacultyIds) {
            const fac = maps.facultyMap.get(facId);
            if (fac?.userId) {
              await db.insert(notifications).values({
                userId: fac.userId,
                category: 'TIMETABLE_CHANGE',
                priority: 'NORMAL',
                title: `Updated Teaching Schedule (${scopeLabel})`,
                message: `Timetable v${nextVersionNum} was published for ${scopeLabel}. Your assigned periods and lab sessions are live.`,
                createdBy: actor.id,
              });
            }
          }
        }

        await writeBuilderAudit({
          actor,
          action: mode === 'PUBLISH' ? 'BUILDER_TIMETABLE_PUBLISHED' : 'BUILDER_TIMETABLE_DRAFT_SAVED',
          entityType: 'timetable_version',
          entityId: createdVersion.id,
          summary: `${mode === 'PUBLISH' ? 'Published' : 'Saved Draft'} timetable v${nextVersionNum} for ${scopeLabel} across ${targetSections.length} section(s).`,
        });
      }

      res.json({
        mode,
        seed: Number(seed),
        version: savedVersion,
        summary: {
          sectionsCount: generatedBySection.length,
          avgQualityScore: avgQuality,
          totalRequiredHours: totalRequired,
          totalScheduledHours: totalScheduled,
          totalUnplaced,
          totalClashes,
          calendarBlocksCount: relevantCalendarBlocks.length,
        },
        calendarBlocks: relevantCalendarBlocks,
        sections: generatedBySection,
      });
    } catch (err) {
      console.error('Generate semester timetable error:', err);
      res.status(500).json({ error: 'Unable to generate semester timetable.' });
    }
  }
);

// ============================================================================
// 3. 5-LEVEL POST-GENERATION CUSTOM EDITOR & TIMING RE-FLOW
// ============================================================================

router.post(
  '/builder/edit-slot',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        entryId,
        dayOfWeek,
        slotIndex,
        roomId,
        facultyId,
        subjectId,
        title,
        isLocked,
        isCancelled,
        scope = 'SECTION', // SECTION | SEMESTER | ALL_DEPARTMENTS
        dryRun = false,
        overrideReason,
      } = req.body || {};

      const [existing] = await db.select().from(timetableEntries).where(eq(timetableEntries.id, Number(entryId))).limit(1);
      if (!existing) return res.status(404).json({ error: 'Timetable entry not found.' });

      const scopeErr = assertDepartmentScope(actor, existing.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });
      if (scope === 'ALL_DEPARTMENTS' && isDeptScopedRole(actor.role)) {
        return res.status(403).json({ error: 'Only Top Admins/Dean can apply edits across all departments.' });
      }

      const maps = await loadAllBuilderMaps();
      const [allEntries, allAssignments] = await Promise.all([
        db.select().from(timetableEntries),
        db.select().from(facultyAssignments),
      ]);

      // Identify affected target entries based on Apply-to-Scope
      let targetEntries = [existing];
      if (scope === 'SEMESTER') {
        targetEntries = allEntries.filter(
          (e) =>
            !e.specificDate &&
            e.departmentId === existing.departmentId &&
            e.semester === existing.semester &&
            e.dayOfWeek === existing.dayOfWeek &&
            e.slotIndex === existing.slotIndex &&
            (!existing.subjectId || e.subjectId === existing.subjectId)
        );
      } else if (scope === 'ALL_DEPARTMENTS') {
        targetEntries = allEntries.filter(
          (e) =>
            !e.specificDate &&
            e.dayOfWeek === existing.dayOfWeek &&
            e.slotIndex === existing.slotIndex &&
            e.entryType === existing.entryType
        );
      }

      const proposedById = new Map<number, typeof existing>();
      for (const t of targetEntries) {
        const sec = maps.sectionMap.get(t.sectionId);
        const slots = maps.slotsByGroup.get(sec?.timingGroup || 'B') || [];
        const nextSlotIdx = slotIndex !== undefined ? Number(slotIndex) : t.slotIndex;
        const startSlot = slots.find((s) => s.index === nextSlotIdx);
        const endSlot = slots.find((s) => s.index === nextSlotIdx + (t.durationSlots || 1) - 1) || startSlot;

        const nextSubjId = subjectId !== undefined ? (subjectId ? Number(subjectId) : null) : t.subjectId;
        const subjObj = nextSubjId ? maps.subjectMap.get(nextSubjId) : null;

        proposedById.set(t.id, {
          ...t,
          dayOfWeek: dayOfWeek ? String(dayOfWeek).toUpperCase() : t.dayOfWeek,
          slotIndex: nextSlotIdx,
          startTime: startSlot?.startTime || t.startTime,
          endTime: endSlot?.endTime || t.endTime,
          roomId: roomId !== undefined ? (roomId ? Number(roomId) : null) : t.roomId,
          facultyId: facultyId !== undefined ? (facultyId ? Number(facultyId) : null) : t.facultyId,
          subjectId: nextSubjId,
          title: title ? String(title).trim() : subjObj ? subjObj.name : t.title,
          isLocked: typeof isLocked === 'boolean' ? isLocked : t.isLocked,
          isCancelled: typeof isCancelled === 'boolean' ? isCancelled : t.isCancelled,
        });
      }

      const simulatedEntries: SchedulerEntry[] = allEntries.map((e) => {
        const next = proposedById.get(e.id) || e;
        return {
          id: next.id,
          departmentId: next.departmentId,
          semester: next.semester,
          sectionId: next.sectionId,
          labBatch: next.labBatch,
          dayOfWeek: next.dayOfWeek,
          slotIndex: next.slotIndex,
          startTime: next.startTime,
          endTime: next.endTime,
          durationSlots: next.durationSlots,
          entryType: next.entryType,
          subjectId: next.subjectId,
          facultyId: next.facultyId,
          roomId: next.roomId,
          title: next.title,
          isLocked: next.isLocked,
          isCancelled: next.isCancelled,
          specificDate: next.specificDate,
        };
      });

      const existingFacultyAssignmentSubjects = new Map<number, Set<number>>();
      for (const a of allAssignments) {
        if (!existingFacultyAssignmentSubjects.has(a.facultyId)) {
          existingFacultyAssignmentSubjects.set(a.facultyId, new Set());
        }
        existingFacultyAssignmentSubjects.get(a.facultyId)!.add(a.subjectId);
      }

      const schedSettings = await getSchedulingBuildingSettings();
      const affectedIds = new Set(targetEntries.map((t) => t.id));
      const affectedFacultyIds = new Set(
        Array.from(proposedById.values())
          .map((p) => p.facultyId)
          .filter((id): id is number => Boolean(id))
      );

      const conflicts = detectConflicts(
        simulatedEntries,
        maps.slotsByGroup,
        maps.sectionGroupMap,
        maps.facultyMap,
        maps.roomMap,
        maps.sectionSizeMap,
        schedSettings.buildingTravelTimeMinutes,
        {
          subjectMap: maps.subjectMap,
          sectionBatchCountMap: maps.sectionBatchCountMap,
          sectionLabelMap: maps.sectionLabelMap,
          existingFacultyAssignmentSubjects,
          defaultMaxSubjects: schedSettings.defaultMaxSubjects,
        }
      ).filter(
        (c) =>
          (c.entryIds && c.entryIds.some((id) => affectedIds.has(id))) ||
          (isWorkloadViolationCode(c.code) && c.facultyId && affectedFacultyIds.has(c.facultyId))
      );

      const hardConflicts = conflicts.filter((c) => c.severity === 'ERROR' && !isWorkloadViolationCode(c.code));
      const workloadViolations = conflicts.filter((c) => c.severity === 'ERROR' && isWorkloadViolationCode(c.code));

      if (dryRun) {
        return res.json({
          dryRun: true,
          scope,
          affectedCount: targetEntries.length,
          conflicts,
          hardConflicts,
          workloadViolations,
          hasBlockingErrors: hardConflicts.length > 0,
          requiresOverride: hardConflicts.length === 0 && workloadViolations.length > 0,
        });
      }

      if (hardConflicts.length > 0) {
        return res.status(409).json({
          error: hardConflicts[0].message,
          hardConflicts,
          workloadViolations,
          conflicts,
          overridable: false,
        });
      }

      const cleanOverrideReason = typeof overrideReason === 'string' ? overrideReason.trim() : '';
      if (workloadViolations.length > 0 && cleanOverrideReason.length < 5) {
        return res.status(409).json({
          error: `${workloadViolations[0].message} Provide an admin override reason (min 5 characters) to proceed.`,
          hardConflicts: [],
          workloadViolations,
          conflicts,
          requiresOverride: true,
          overridable: true,
        });
      }

      const updatedRows = [];
      for (const t of targetEntries) {
        const next = proposedById.get(t.id)!;
        const [saved] = await db
          .update(timetableEntries)
          .set({
            dayOfWeek: next.dayOfWeek,
            slotIndex: next.slotIndex,
            startTime: next.startTime,
            endTime: next.endTime,
            roomId: next.roomId,
            facultyId: next.facultyId,
            subjectId: next.subjectId,
            title: next.title,
            isLocked: next.isLocked,
            isCancelled: next.isCancelled,
            updatedBy: actor.id,
            updatedAt: new Date(),
          })
          .where(eq(timetableEntries.id, t.id))
          .returning();
        updatedRows.push(saved);
      }

      await writeBuilderAudit({
        actor,
        action: workloadViolations.length > 0 ? 'TIMETABLE_WORKLOAD_OVERRIDE' : 'BUILDER_SLOT_EDITED',
        entityType: 'timetable_entry',
        entityId: existing.id,
        beforeState: {
          dayOfWeek: existing.dayOfWeek,
          slotIndex: existing.slotIndex,
          roomId: existing.roomId,
          facultyId: existing.facultyId,
          isLocked: existing.isLocked,
        },
        afterState: {
          scope,
          affectedCount: updatedRows.length,
          dayOfWeek: updatedRows[0]?.dayOfWeek,
          slotIndex: updatedRows[0]?.slotIndex,
          roomId: updatedRows[0]?.roomId,
          facultyId: updatedRows[0]?.facultyId,
          isLocked: updatedRows[0]?.isLocked,
          overrideReason: workloadViolations.length > 0 ? cleanOverrideReason : null,
        },
        summary:
          workloadViolations.length > 0
            ? `Admin override on slot "${existing.title}": ${cleanOverrideReason} (${workloadViolations.map((v) => v.code).join(', ')})`
            : `Edited timetable slot "${existing.title}" (${scope} scope, ${updatedRows.length} entry updated).`,
      });

      res.json({
        updated: true,
        scope,
        affectedCount: updatedRows.length,
        entries: updatedRows,
        conflicts,
        hardConflicts: [],
        workloadViolations,
        overrideLogged: workloadViolations.length > 0,
      });
    } catch (err) {
      console.error('Builder edit slot error:', err);
      res.status(500).json({ error: 'Unable to update timetable slot.' });
    }
  }
);

router.post(
  '/builder/reflow-timings',
  requireAuth,
  requireRoles(...TOP_ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        groupName = 'B',
        startTime = '08:00',
        periodDurationMinutes = 60,
        periodsCount = 7,
        morningBreakAfterPeriod = 3,
        morningBreakMinutes = 30,
        lunchAfterPeriod = 5,
        lunchMinutes = 60,
        workingDays = ['MON', 'TUE', 'WED', 'THU', 'FRI'],
        saturdayEnabled = false,
        saturdayEndTime = '13:30',
        dryRun = true,
      } = req.body || {};

      const group = String(groupName).toUpperCase() === 'A' ? 'A' : 'B';
      const dur = Math.max(30, Math.min(90, Number(periodDurationMinutes) || 60));
      const count = Math.max(4, Math.min(9, Number(periodsCount) || 7));
      const mbAfter = Math.max(1, Math.min(count - 1, Number(morningBreakAfterPeriod) || 2));
      const mbDur = Math.max(10, Math.min(60, Number(morningBreakMinutes) || 30));
      const lunchAfter = Math.max(mbAfter + 1, Math.min(count, Number(lunchAfterPeriod) || 4));
      const lunchDur = Math.max(30, Math.min(90, Number(lunchMinutes) || 60));

      const slots: TimingSlotDef[] = [];
      let cursor = toMin(startTime);
      let idx = 0;
      let morningBreakStart = '';
      let morningBreakEnd = '';
      let lunchStart = '';
      let lunchEnd = '';

      for (let p = 1; p <= count; p++) {
        const s = fromMin(cursor);
        const e = fromMin(cursor + dur);
        slots.push({ index: idx++, label: `Period ${p}`, startTime: s, endTime: e });
        cursor += dur;

        if (p === mbAfter) {
          morningBreakStart = fromMin(cursor);
          morningBreakEnd = fromMin(cursor + mbDur);
          slots.push({
            index: idx++,
            label: 'Morning Break',
            startTime: morningBreakStart,
            endTime: morningBreakEnd,
            isBreak: true,
            breakType: 'MORNING',
          });
          cursor += mbDur;
        }
        if (p === lunchAfter) {
          lunchStart = fromMin(cursor);
          lunchEnd = fromMin(cursor + lunchDur);
          slots.push({
            index: idx++,
            label: 'Lunch Break',
            startTime: lunchStart,
            endTime: lunchEnd,
            isBreak: true,
            breakType: 'LUNCH',
          });
          cursor += lunchDur;
        }
      }

      const endTime = fromMin(cursor);
      const teachableSlots = slots.filter((s) => !s.isBreak);
      const validWorkingDays = Array.isArray(workingDays) && workingDays.length > 0 ? workingDays.map((d) => String(d).toUpperCase()) : ['MON', 'TUE', 'WED', 'THU', 'FRI'];

      const allSecs = await db.select().from(sections);
      const affectedSections = allSecs.filter((s) => s.timingGroup === group);
      const affectedSecIds = new Set(affectedSections.map((s) => s.id));
      const allEntries = await db.select().from(timetableEntries);
      const affectedEntries = allEntries.filter((e) => affectedSecIds.has(e.sectionId) && !e.specificDate);

      // Compute reflow mapping: map existing slot ordinal to new teachable slot index
      const oldCfg = (await db.select().from(timingConfigs).where(eq(timingConfigs.groupName, group)).limit(1))[0];
      const oldSlots = ((oldCfg?.slots || []) as TimingSlotDef[]).filter((s) => !s.isBreak);
      const oldSlotRank = new Map(oldSlots.map((s, r) => [s.index, r]));

      let displacedCount = 0;
      const reflowPlan: Array<{ id: number; newSlotIndex: number; newStartTime: string; newEndTime: string; dropped: boolean }> = [];

      for (const e of affectedEntries) {
        const dayDisabled = !validWorkingDays.includes(e.dayOfWeek) || (!saturdayEnabled && e.dayOfWeek === 'SAT');
        const rank = oldSlotRank.get(e.slotIndex) ?? 0;
        const targetStart = teachableSlots[rank];
        const targetEnd = teachableSlots[rank + Math.max(0, (e.durationSlots || 1) - 1)] || targetStart;

        if (dayDisabled || !targetStart) {
          displacedCount += 1;
          reflowPlan.push({
            id: e.id,
            newSlotIndex: e.slotIndex,
            newStartTime: e.startTime,
            newEndTime: e.endTime,
            dropped: true,
          });
        } else {
          reflowPlan.push({
            id: e.id,
            newSlotIndex: targetStart.index,
            newStartTime: targetStart.startTime,
            newEndTime: targetEnd.endTime,
            dropped: false,
          });
        }
      }

      const studentsAffected = affectedSections.reduce((s, sec) => s + sec.studentCount, 0);
      const impact = {
        groupName: group,
        sectionsAffected: affectedSections.length,
        studentsAffected,
        entriesReflowed: reflowPlan.filter((p) => !p.dropped).length,
        displacedEntries: displacedCount,
        newSlots: slots,
        startTime,
        endTime,
        morningBreakStart,
        morningBreakEnd,
        lunchStart,
        lunchEnd,
        workingDays: validWorkingDays,
        saturdayEnabled: Boolean(saturdayEnabled),
        saturdayEndTime,
      };

      if (dryRun) {
        return res.json({ dryRun: true, impact });
      }

      await db
        .update(timingConfigs)
        .set({
          startTime,
          endTime,
          morningBreakStart: morningBreakStart || '10:30',
          morningBreakEnd: morningBreakEnd || '11:00',
          lunchStart: lunchStart || '13:00',
          lunchEnd: lunchEnd || '14:00',
          periodDurationMinutes: dur,
          workingDays: validWorkingDays,
          saturdayEnabled: Boolean(saturdayEnabled),
          saturdayEndTime: String(saturdayEndTime),
          slots,
          updatedAt: new Date(),
        })
        .where(eq(timingConfigs.groupName, group));

      for (const item of reflowPlan) {
        if (!item.dropped) {
          await db
            .update(timetableEntries)
            .set({
              slotIndex: item.newSlotIndex,
              startTime: item.newStartTime,
              endTime: item.newEndTime,
              updatedBy: req.authUser!.id,
              updatedAt: new Date(),
            })
            .where(eq(timetableEntries.id, item.id));
        }
      }

      await writeBuilderAudit({
        actor: req.authUser,
        action: 'TIMING_REFLOW_APPLIED',
        entityType: 'timing_config',
        entityId: group,
        afterState: { startTime, endTime, periodDurationMinutes: dur, periodsCount: count, entriesReflowed: impact.entriesReflowed },
        summary: `Updated Timing Group ${group} (${startTime}–${endTime}, ${count} periods) and re-flowed ${impact.entriesReflowed} timetable slot(s).`,
      });

      res.json({ applied: true, impact });
    } catch (err) {
      console.error('Timing reflow error:', err);
      res.status(500).json({ error: 'Unable to re-flow class timings.' });
    }
  }
);

// ============================================================================
// 4. EXAMS & EVENTS SCHEDULER (CIE/CCE, SEE DATE SHEET + HALL SEATING, EVENTS)
// ============================================================================

router.get('/builder/exams', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const reqDeptId = req.query.departmentId ? Number(req.query.departmentId) : null;
    const reqSem = req.query.semester ? Number(req.query.semester) : null;
    const reqType = req.query.examType ? String(req.query.examType).toUpperCase() : null;

    const exams = await getScopedExamsForUser(req.authUser!, {
      departmentId: reqDeptId,
      semester: reqSem,
      examType: reqType,
    });

    res.json({ exams });
  } catch (err) {
    console.error('Fetch exam schedules error:', err);
    res.status(500).json({ error: 'Unable to load exam schedules.' });
  }
});

// Admin delivery log (in-app & email) — placed before :id routes
router.get(
  '/builder/exams/delivery-logs',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const data = await getExamDeliveryLogs({
        examScheduleId: req.query.examScheduleId ? Number(req.query.examScheduleId) : null,
        status: req.query.status ? String(req.query.status) : null,
        channel: req.query.channel ? String(req.query.channel) : null,
        search: req.query.search ? String(req.query.search) : null,
      });
      res.json(data);
    } catch (err) {
      console.error('Fetch exam delivery logs error:', err);
      res.status(500).json({ error: 'Unable to load exam notification delivery logs.' });
    }
  }
);

// Admin manual trigger for 1-day-before and morning-of exam reminders
router.post(
  '/builder/exams/send-reminders',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const result = await runExamReminderSweep(req.authUser!);
      res.json({ triggered: true, ...result });
    } catch (err) {
      console.error('Trigger exam reminders error:', err);
      res.status(500).json({ error: 'Unable to run exam reminder sweep.' });
    }
  }
);

// Auto-fill preview for CCE/CIE/SEE room & seat allocation
router.post(
  '/builder/exams/autofill-preview',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        departmentId,
        semester,
        examType = 'CIE',
        examDate,
        startTime = '09:00',
        endTime,
        durationMinutes = 90,
        subjectId = null,
        blockPriority = [],
        roomIds = [],
        roomSeatOverrides = {},
        seatsPerHallCap,
        minSeatsPerRoom,
        maxSeatsPerRoom,
        invigilatorsPerRoom,
        includeLabs,
        avoidSameSubjectAdjacent = false,
      } = req.body || {};

      const deptId = Number(departmentId || actor.departmentId);
      const scopeErr = assertDepartmentScope(actor, deptId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const semNum = Number(semester);
      if (!semNum || !examDate) {
        return res.status(400).json({ error: 'Department, Semester, and Exam Date are required for auto-fill.' });
      }

      const maps = await loadAllBuilderMaps();
      const subj = subjectId ? maps.subjectMap.get(Number(subjectId)) : null;
      const computedEndTime =
        endTime ||
        (String(examType).toUpperCase() === 'SEE'
          ? startTime === '14:00'
            ? '17:00'
            : '12:30'
          : fromMin(toMin(startTime) + Math.max(30, Number(durationMinutes) || 90)));

      const cleanOverrides: Record<string, number> = {};
      if (roomSeatOverrides && typeof roomSeatOverrides === 'object') {
        for (const [k, v] of Object.entries(roomSeatOverrides)) {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) cleanOverrides[String(k)] = Math.floor(num);
        }
      }

      const preview = await allocateExamRoomsAndSeats({
        departmentId: deptId,
        semester: semNum,
        examType: String(examType).toUpperCase(),
        examDate: String(examDate),
        startTime: String(startTime),
        endTime: computedEndTime,
        subjectId: subj?.id ?? null,
        subjectCode: subj?.code ?? '',
        subjectName: subj?.name ?? '',
        blockPriority: Array.isArray(blockPriority) ? blockPriority.map(String) : [],
        roomIds: Array.isArray(roomIds) ? roomIds.map(Number).filter(Boolean) : [],
        roomSeatOverrides: cleanOverrides,
        defaultSeatsPerHall: seatsPerHallCap ? Number(seatsPerHallCap) : undefined,
        minSeatsPerRoom: minSeatsPerRoom ? Number(minSeatsPerRoom) : undefined,
        maxSeatsPerRoom: maxSeatsPerRoom ? Number(maxSeatsPerRoom) : undefined,
        invigilatorsPerRoom: invigilatorsPerRoom ? Number(invigilatorsPerRoom) : undefined,
        includeLabs: includeLabs !== undefined ? Boolean(includeLabs) : undefined,
        avoidSameSubjectAdjacent: Boolean(avoidSameSubjectAdjacent),
      });

      res.json(preview);
    } catch (err) {
      console.error('Exam autofill preview error:', err);
      res.status(500).json({ error: 'Unable to compute exam seating auto-fill preview.' });
    }
  }
);

// Seating plan & student seat slips — STRICTLY Admins and Assigned Invigilator(s) ONLY (403 to students & other faculty)
router.get('/builder/exams/:id/seating', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid exam ID.' });

    const access = await checkExamSeatingAccess(req.authUser!, id);
    if (!access.found || !access.exam) {
      return res.status(404).json({ error: 'Exam schedule not found.' });
    }
    if (!access.allowed) {
      return res.status(403).json({
        error: 'Seating plans and student PRN lists are restricted to administrators and assigned invigilators only.',
      });
    }

    const [seatRows, maps] = await Promise.all([
      db
        .select()
        .from(examSeatAssignments)
        .where(eq(examSeatAssignments.examScheduleId, id))
        .orderBy(examSeatAssignments.roomNumber, examSeatAssignments.seatIndex),
      loadAllBuilderMaps(),
    ]);

    const exam = access.exam;
    const dept = exam.departmentId ? maps.deptMap.get(exam.departmentId) : null;
    const subj = exam.subjectId ? maps.subjectMap.get(exam.subjectId) : null;
    const blockSummary =
      Array.isArray(exam.blockSummary) && exam.blockSummary.length > 0
        ? exam.blockSummary
        : computeBlockSummary(exam.seatAllocations || []);

    // Strictly return NO student email or phone numbers
    const seatSlips = seatRows.map((s) => {
      const rm = s.roomId ? maps.roomMap.get(s.roomId) : undefined;
      return {
        id: s.id,
        examScheduleId: s.examScheduleId,
        studentUserId: s.studentUserId,
        studentName: s.studentName,
        prn: s.prn,
        sectionId: s.sectionId,
        sectionName: s.sectionName || '',
        subjectCode: s.subjectCode || subj?.code || '',
        subjectName: s.subjectName || subj?.name || '',
        building: s.building,
        floor: s.floor || rm?.floor || undefined,
        roomId: s.roomId,
        roomNumber: s.roomNumber,
        seatNumber: s.seatNumber,
        seatIndex: s.seatIndex,
        invigilatorFacultyId: s.invigilatorFacultyId,
        invigilatorName: s.invigilatorName || 'TBA',
      };
    });

    res.json({
      exam: {
        ...exam,
        departmentCode: dept?.code ?? null,
        subjectCode: subj?.code ?? null,
        subjectName: subj?.name ?? null,
        blockSummary,
      },
      blockSummary,
      seatAllocations: exam.seatAllocations || [],
      seatSlips,
    });
  } catch (err) {
    console.error('Fetch exam seating plan error:', err);
    res.status(500).json({ error: 'Unable to load exam seating plan.' });
  }
});

// Edit an exam (Admin only) — notifies affected semester students & assigned invigilators with "What changed" summary
router.patch(
  '/builder/exams/:id',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      const [existing] = await db.select().from(examSchedules).where(eq(examSchedules.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Exam schedule not found.' });

      const scopeErr = assertDepartmentScope(actor, existing.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const b = req.body || {};
      const maps = await loadAllBuilderMaps();

      const nextTitle = b.title !== undefined ? String(b.title).trim().slice(0, 140) : existing.title;
      const nextDate = b.examDate !== undefined ? String(b.examDate).trim() : existing.examDate;
      const nextSession = b.session !== undefined ? String(b.session).toUpperCase() : existing.session;
      const nextStartTime = b.startTime !== undefined ? String(b.startTime).trim() : existing.startTime;
      const nextEndTime = b.endTime !== undefined ? String(b.endTime).trim() : existing.endTime;
      const nextRoomId = b.roomId !== undefined ? (b.roomId ? Number(b.roomId) : null) : existing.roomId;
      const nextInvId =
        b.invigilatorFacultyId !== undefined
          ? b.invigilatorFacultyId
            ? Number(b.invigilatorFacultyId)
            : null
          : existing.invigilatorFacultyId;
      const nextInstructions =
        b.instructions !== undefined ? String(b.instructions || '').slice(0, 1000) : existing.instructions || '';
      const nextNotes = b.notes !== undefined ? String(b.notes || '').slice(0, 1000) : existing.notes || '';
      const nextStatus =
        b.status !== undefined && ['PUBLISHED', 'DRAFT', 'CANCELLED'].includes(String(b.status).toUpperCase())
          ? String(b.status).toUpperCase()
          : existing.status;

      if (nextEndTime <= nextStartTime) {
        return res.status(400).json({ error: 'Exam end time must be after start time.' });
      }

      // Hard time-conflict enforcement on exam edits: never double-book room or invigilator
      if (nextStatus !== 'CANCELLED' && (nextRoomId || nextInvId)) {
        const [sameDateExams, sameDateEvents, sameDateBookings, allTt] = await Promise.all([
          db.select().from(examSchedules).where(eq(examSchedules.examDate, nextDate)),
          db.select().from(events).where(eq(events.eventDate, nextDate)),
          db.select().from(roomBookings).where(eq(roomBookings.bookingDate, nextDate)),
          db.select().from(timetableEntries),
        ]);
        const examDayCode = dateToDayCode(nextDate);

        if (nextRoomId) {
          const rmObj = maps.roomMap.get(nextRoomId);
          const rmLabel = rmObj ? `${rmObj.building} ${rmObj.roomNumber}` : `Room #${nextRoomId}`;
          const examClash = sameDateExams.find(
            (ex) =>
              ex.id !== id &&
              ex.status !== 'CANCELLED' &&
              timesOverlapMinutes(ex.startTime, ex.endTime, nextStartTime, nextEndTime) &&
              (ex.roomId === nextRoomId || (ex.seatAllocations || []).some((a) => a.roomId === nextRoomId))
          );
          if (examClash) {
            return res.status(409).json({
              error: `Room conflict: ${rmLabel} is already assigned to "${examClash.title}" (${examClash.startTime}–${examClash.endTime}) on ${nextDate}.`,
              overridable: false,
            });
          }
          const bookingClash = sameDateBookings.find(
            (bk) =>
              bk.roomId === nextRoomId &&
              bk.status === 'APPROVED' &&
              timesOverlapMinutes(bk.startTime, bk.endTime, nextStartTime, nextEndTime)
          );
          if (bookingClash) {
            return res.status(409).json({
              error: `Room conflict: ${rmLabel} has an approved booking "${bookingClash.title}" (${bookingClash.startTime}–${bookingClash.endTime}) on ${nextDate}.`,
              overridable: false,
            });
          }
          if (rmObj) {
            const eventClash = sameDateEvents.find(
              (ev) =>
                ev.status !== 'CANCELLED' &&
                timesOverlapMinutes(ev.startTime, ev.endTime, nextStartTime, nextEndTime) &&
                ev.venue.toLowerCase().includes(rmObj.roomNumber.toLowerCase())
            );
            if (eventClash) {
              return res.status(409).json({
                error: `Room conflict: ${rmLabel} is booked for event "${eventClash.title}" (${eventClash.startTime}–${eventClash.endTime}) on ${nextDate}.`,
                overridable: false,
              });
            }
          }
        }

        if (nextInvId) {
          const invObj = maps.facultyMap.get(nextInvId);
          const invName = invObj?.fullName || `Faculty #${nextInvId}`;
          const invExamClash = sameDateExams.find(
            (ex) =>
              ex.id !== id &&
              ex.status !== 'CANCELLED' &&
              timesOverlapMinutes(ex.startTime, ex.endTime, nextStartTime, nextEndTime) &&
              (ex.invigilatorFacultyId === nextInvId || (ex.seatAllocations || []).some((a) => a.invigilatorId === nextInvId))
          );
          if (invExamClash) {
            return res.status(409).json({
              error: `Invigilator clash: ${invName} is already assigned to "${invExamClash.title}" (${invExamClash.startTime}–${invExamClash.endTime}) on ${nextDate}.`,
              overridable: false,
            });
          }
          const invClassClash = allTt.find(
            (e) =>
              !e.isCancelled &&
              !e.specificDate &&
              e.facultyId === nextInvId &&
              e.dayOfWeek === examDayCode &&
              timesOverlapMinutes(e.startTime, e.endTime, nextStartTime, nextEndTime)
          );
          if (invClassClash) {
            return res.status(409).json({
              error: `Invigilator clash: ${invName} has a regular class "${invClassClash.title}" (${invClassClash.startTime}–${invClassClash.endTime}) on ${examDayCode} (${nextDate}).`,
              overridable: false,
            });
          }
        }
      }

      const whatChanged: string[] = [];
      if (nextTitle !== existing.title) whatChanged.push(`Title: "${existing.title}" → "${nextTitle}"`);
      if (nextDate !== existing.examDate) whatChanged.push(`Date: ${existing.examDate} → ${nextDate}`);
      if (nextSession !== existing.session) whatChanged.push(`Session: ${existing.session} → ${nextSession}`);
      if (nextStartTime !== existing.startTime || nextEndTime !== existing.endTime) {
        whatChanged.push(`Time: ${existing.startTime}–${existing.endTime} → ${nextStartTime}–${nextEndTime}`);
      }
      if (nextRoomId !== existing.roomId) {
        const oldRm = existing.roomId ? maps.roomMap.get(existing.roomId) : null;
        const newRm = nextRoomId ? maps.roomMap.get(nextRoomId) : null;
        whatChanged.push(
          `Room: ${oldRm ? `${oldRm.building} ${oldRm.roomNumber}` : 'TBA'} → ${newRm ? `${newRm.building} ${newRm.roomNumber}` : 'TBA'}`
        );
      }
      if (nextInvId !== existing.invigilatorFacultyId) {
        const oldInv = existing.invigilatorFacultyId ? maps.facultyMap.get(existing.invigilatorFacultyId) : null;
        const newInv = nextInvId ? maps.facultyMap.get(nextInvId) : null;
        whatChanged.push(`Invigilator: ${oldInv?.fullName || 'TBA'} → ${newInv?.fullName || 'TBA'}`);
      }
      if (nextInstructions !== (existing.instructions || '')) {
        whatChanged.push('Exam instructions updated');
      }
      if (nextStatus !== existing.status) {
        whatChanged.push(`Status: ${existing.status} → ${nextStatus}`);
      }

      // If primary room or invigilator changed and there is a single room allocation, keep seatAllocations & seat assignments in sync
      let nextSeatAllocations = existing.seatAllocations || [];
      let nextBlockSummary = existing.blockSummary || [];
      if (nextRoomId && nextRoomId !== existing.roomId) {
        const newRm = maps.roomMap.get(nextRoomId);
        if (newRm && nextSeatAllocations.length === 1) {
          nextSeatAllocations = [
            {
              ...nextSeatAllocations[0],
              roomId: newRm.id,
              roomNumber: newRm.roomNumber,
              building: newRm.building,
              roomCapacity: newRm.capacity,
            },
          ];
          nextBlockSummary = computeBlockSummary(nextSeatAllocations);
          await db
            .update(examSeatAssignments)
            .set({ roomId: newRm.id, roomNumber: newRm.roomNumber, building: newRm.building })
            .where(eq(examSeatAssignments.examScheduleId, id));
        }
      }
      if (nextInvId && nextInvId !== existing.invigilatorFacultyId) {
        const newInv = maps.facultyMap.get(nextInvId);
        if (newInv && nextSeatAllocations.length === 1) {
          nextSeatAllocations = [
            {
              ...nextSeatAllocations[0],
              invigilatorId: newInv.id,
              invigilatorName: newInv.fullName,
            },
          ];
          await db
            .update(examSeatAssignments)
            .set({ invigilatorFacultyId: newInv.id, invigilatorName: newInv.fullName })
            .where(eq(examSeatAssignments.examScheduleId, id));
        }
      }

      const resetReminders = nextDate !== existing.examDate ? { reminder1dSentAt: null, reminderMorningSentAt: null } : {};

      const [updated] = await db
        .update(examSchedules)
        .set({
          title: nextTitle,
          examDate: nextDate,
          session: nextSession,
          startTime: nextStartTime,
          endTime: nextEndTime,
          roomId: nextRoomId,
          invigilatorFacultyId: nextInvId,
          seatAllocations: nextSeatAllocations,
          blockSummary: nextBlockSummary,
          instructions: nextInstructions,
          notes: nextNotes,
          status: nextStatus,
          ...resetReminders,
        })
        .where(eq(examSchedules.id, id))
        .returning();

      // Sync dated timetableEntries overrides
      const matchingTimetable = await db
        .select()
        .from(timetableEntries)
        .where(and(eq(timetableEntries.specificDate, existing.examDate), eq(timetableEntries.entryType, existing.examType)));
      const timetableIdsToUpdate = matchingTimetable
        .filter(
          (e) =>
            (!existing.departmentId || e.departmentId === existing.departmentId) &&
            (!existing.subjectId || e.subjectId === existing.subjectId)
        )
        .map((e) => e.id);
      if (timetableIdsToUpdate.length > 0) {
        await db
          .update(timetableEntries)
          .set({
            specificDate: nextDate,
            dayOfWeek: getDayCodeFromDate(nextDate),
            startTime: nextStartTime,
            endTime: nextEndTime,
            roomId: nextRoomId,
            facultyId: nextInvId,
            isCancelled: nextStatus === 'CANCELLED',
            updatedBy: actor.id,
          })
          .where(inArray(timetableEntries.id, timetableIdsToUpdate));
      }

      // Sync mirrored Academic Calendar EXAM event if present
      const matchingEvents = await db
        .select()
        .from(events)
        .where(and(eq(events.category, 'EXAM'), eq(events.eventDate, existing.examDate)));
      const eventIdsToUpdate = matchingEvents
        .filter(
          (ev) =>
            ev.departmentId === existing.departmentId &&
            ev.semester === existing.semester &&
            (ev.title === existing.title || ev.title.includes(existing.testLabel))
        )
        .map((ev) => ev.id);
      if (eventIdsToUpdate.length > 0) {
        const newRm = nextRoomId ? maps.roomMap.get(nextRoomId) : null;
        await db
          .update(events)
          .set({
            title: nextTitle,
            eventDate: nextDate,
            startTime: nextStartTime,
            endTime: nextEndTime,
            ...(newRm ? { venue: `${newRm.building} · Room ${newRm.roomNumber}` } : {}),
            ...(nextStatus === 'CANCELLED' ? { status: 'CANCELLED', cancelReason: 'Exam schedule cancelled' } : {}),
          })
          .where(inArray(events.id, eventIdsToUpdate));
      }

      await writeBuilderAudit({
        actor,
        action: 'UPDATE_EXAM_SCHEDULE',
        entityType: 'exam_schedule',
        entityId: id,
        summary: `Updated ${existing.examType} exam "${nextTitle}". ${whatChanged.length > 0 ? whatChanged.join('; ') : 'Metadata saved.'}`,
      });

      let deliverySummary = null;
      if (whatChanged.length > 0 && nextStatus !== 'DRAFT') {
        deliverySummary = await dispatchExamNotifications({
          exam: updated,
          eventKind: nextStatus === 'CANCELLED' ? 'CANCELLED' : 'UPDATED',
          whatChanged,
          actor,
        });
      }

      res.json({ updated: true, exam: updated, whatChanged, deliverySummary });
    } catch (err) {
      console.error('Update exam schedule error:', err);
      res.status(500).json({ error: 'Unable to update exam schedule.' });
    }
  }
);

router.post(
  '/builder/exams/generate-cie',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        departmentId,
        semester,
        examType = 'CIE', // CIE | CCE | CLASS_TEST
        testLabel = 'CIE-1',
        subjectIds = [],
        startDate,
        endDate,
        session = 'MORNING',
        startTime = '09:00',
        durationMinutes = 90,
        gapDays = 0,
        roomIds = [],
        blockPriority = [],
        roomSeatOverrides = {},
        avoidSameSubjectAdjacent = false,
        instructions = '',
        dryRun = false,
      } = req.body || {};

      const deptId = Number(departmentId || actor.departmentId);
      const scopeErr = assertDepartmentScope(actor, deptId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const semNum = Number(semester);
      if (!semNum || !startDate) {
        return res.status(400).json({ error: 'Department, Semester, and Start Date are required.' });
      }

      const maps = await loadAllBuilderMaps();
      const dept = maps.deptMap.get(deptId);
      if (!dept) return res.status(404).json({ error: 'Department not found.' });

      const semSections = maps.allSections.filter((s) => s.departmentId === deptId && s.semester === semNum && s.active);
      if (semSections.length === 0) {
        return res.status(400).json({ error: `No active sections found for ${dept.code} Semester ${semNum}.` });
      }

      const candidateSubjects = maps.allSubjects.filter(
        (s) =>
          s.departmentId === deptId &&
          s.semester === semNum &&
          (Array.isArray(subjectIds) && subjectIds.length > 0 ? subjectIds.map(Number).includes(s.id) : true)
      );

      if (candidateSubjects.length === 0) {
        return res.status(400).json({ error: 'No matching subjects selected for this semester.' });
      }

      const endTime = fromMin(toMin(startTime) + Math.max(30, Number(durationMinutes) || 90));
      const holidayBlocks = maps.allBlocks.filter((b) => b.blockType === 'HOLIDAY');
      const isHoliday = (iso: string) => holidayBlocks.some((b) => iso >= b.startDate && iso <= b.endDate);

      const normType = ['CIE', 'CCE', 'CLASS_TEST'].includes(String(examType).toUpperCase())
        ? String(examType).toUpperCase()
        : 'CIE';

      const cleanOverrides: Record<string, number> = {};
      if (roomSeatOverrides && typeof roomSeatOverrides === 'object') {
        for (const [k, v] of Object.entries(roomSeatOverrides)) {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) cleanOverrides[String(k)] = Math.floor(num);
        }
      }
      const cleanBlockPriority = Array.isArray(blockPriority) ? blockPriority.map(String).filter(Boolean) : [];
      const cleanRoomIds = Array.isArray(roomIds) ? roomIds.map(Number).filter(Boolean) : [];

      const invigilatorDutyCount = new Map<number, number>();
      let cursorDate = String(startDate);
      const step = Math.max(0, Number(gapDays) || 0) + 1;

      const planned: Array<{
        subjectId: number;
        subjectCode: string;
        subjectName: string;
        examDate: string;
        dayOfWeek: string;
        startTime: string;
        endTime: string;
        session: string;
        totalStudents: number;
        totalAllocated: number;
        shortfall: number;
        warning: string | null;
        blockSummary: ReturnType<typeof computeBlockSummary>;
        seatAllocations: Awaited<ReturnType<typeof allocateExamRoomsAndSeats>>['seatAllocations'];
        seatSlips: Awaited<ReturnType<typeof allocateExamRoomsAndSeats>>['seatSlips'];
        roomsAssigned: Array<{ roomId: number; roomNumber: string; sectionName: string; sectionId: number; invigilatorId: number | null; invigilatorName: string }>;
      }> = [];

      for (const subj of candidateSubjects) {
        let guard = 0;
        while ((getDayCodeFromDate(cursorDate) === 'SUN' || isHoliday(cursorDate)) && guard < 30) {
          cursorDate = addDaysIso(cursorDate, 1);
          guard++;
        }
        if (endDate && cursorDate > String(endDate)) break;

        const allocation = await allocateExamRoomsAndSeats({
          departmentId: deptId,
          semester: semNum,
          examType: normType,
          examDate: cursorDate,
          startTime,
          endTime,
          subjectId: subj.id,
          subjectCode: subj.code,
          subjectName: subj.name,
          blockPriority: cleanBlockPriority,
          roomIds: cleanRoomIds,
          roomSeatOverrides: cleanOverrides,
          avoidSameSubjectAdjacent: Boolean(avoidSameSubjectAdjacent),
          invigilatorDutyCount,
        });

        const roomsAssigned = semSections.map((sec, idx) => {
          const secToken = `Sem ${semNum}-${sec.name}`;
          const matched =
            allocation.seatAllocations.find((sa) => sa.sections.some((s) => s.includes(secToken))) ||
            allocation.seatAllocations[idx % Math.max(1, allocation.seatAllocations.length)];
          return {
            roomId: matched?.roomId ?? 0,
            roomNumber: matched?.roomNumber ?? 'TBA',
            sectionId: sec.id,
            sectionName: sec.name,
            invigilatorId: matched?.invigilatorId ?? null,
            invigilatorName: matched?.invigilatorName ?? 'TBA',
          };
        });

        planned.push({
          subjectId: subj.id,
          subjectCode: subj.code,
          subjectName: subj.name,
          examDate: cursorDate,
          dayOfWeek: getDayCodeFromDate(cursorDate),
          startTime,
          endTime,
          session: String(session).toUpperCase(),
          totalStudents: allocation.totalStudents,
          totalAllocated: allocation.totalAllocated,
          shortfall: allocation.shortfall,
          warning: allocation.warning,
          blockSummary: allocation.blockSummary,
          seatAllocations: allocation.seatAllocations,
          seatSlips: allocation.seatSlips,
          roomsAssigned,
        });

        cursorDate = addDaysIso(cursorDate, step);
      }

      if (dryRun) {
        return res.json({
          dryRun: true,
          examType: normType,
          testLabel,
          departmentCode: dept.code,
          semester: semNum,
          sectionsCovered: semSections.map((s) => s.name),
          warnings: planned.map((p) => p.warning).filter(Boolean),
          schedule: planned,
        });
      }

      const createdExams = [];
      let totalInApp = 0;
      let totalEmailSent = 0;
      let totalEmailSkipped = 0;

      for (const item of planned) {
        const [exRow] = await db
          .insert(examSchedules)
          .values({
            examType: normType,
            testLabel: String(testLabel).slice(0, 60),
            departmentId: deptId,
            semester: semNum,
            subjectId: item.subjectId,
            title: `${testLabel}: ${item.subjectCode} ${item.subjectName}`,
            examDate: item.examDate,
            session: item.session,
            startTime: item.startTime,
            endTime: item.endTime,
            roomId: item.seatAllocations[0]?.roomId || null,
            invigilatorFacultyId: item.seatAllocations[0]?.invigilatorId || null,
            seatAllocations: item.seatAllocations,
            instructions: String(instructions || '').slice(0, 1000),
            blockPriority: cleanBlockPriority,
            roomSeatOverrides: cleanOverrides,
            avoidSameSubjectAdjacent: Boolean(avoidSameSubjectAdjacent),
            blockSummary: item.blockSummary,
            notes: `${normType} · ${item.totalAllocated}/${item.totalStudents} students seated across ${item.seatAllocations.length} room(s) (${item.blockSummary.map((b) => `${b.building}: ${b.roomRange}`).join('; ')}).`,
            status: 'PUBLISHED',
            createdBy: actor.id,
          })
          .returning();
        createdExams.push(exRow);

        if (item.seatSlips.length > 0) {
          await db.insert(examSeatAssignments).values(
            item.seatSlips.map((slip) => ({
              examScheduleId: exRow.id,
              studentUserId: slip.studentUserId,
              studentName: slip.studentName,
              prn: slip.prn,
              sectionId: slip.sectionId,
              sectionName: slip.sectionName,
              subjectCode: item.subjectCode,
              subjectName: item.subjectName,
              building: slip.building,
              floor: slip.floor || '',
              roomId: slip.roomId,
              roomNumber: slip.roomNumber,
              seatNumber: slip.seatNumber,
              seatIndex: slip.seatIndex,
              invigilatorFacultyId: slip.invigilatorFacultyId,
              invigilatorName: slip.invigilatorName,
            }))
          );
        }

        for (const ra of item.roomsAssigned) {
          const sec = maps.sectionMap.get(ra.sectionId);
          const slots = maps.slotsByGroup.get(sec?.timingGroup || 'B') || [];
          const matchSlot = slots.find((s) => !s.isBreak && toMin(s.startTime) >= toMin(item.startTime)) || slots[0];
          await db.insert(timetableEntries).values({
            departmentId: deptId,
            semester: semNum,
            sectionId: ra.sectionId,
            dayOfWeek: item.dayOfWeek,
            slotIndex: matchSlot?.index ?? 1,
            startTime: item.startTime,
            endTime: item.endTime,
            durationSlots: Math.max(1, Math.round((toMin(item.endTime) - toMin(item.startTime)) / 60)),
            entryType: normType,
            subjectId: item.subjectId,
            facultyId: ra.invigilatorId,
            roomId: ra.roomId || null,
            title: `${testLabel} — ${item.subjectName}`,
            notes: `Exam Override (${item.examDate}) · Hall ${ra.roomNumber} · Invigilator: ${ra.invigilatorName}`,
            isLocked: true,
            specificDate: item.examDate,
            updatedBy: actor.id,
          });
        }

        await db.insert(events).values({
          title: `${testLabel}: ${item.subjectCode} ${item.subjectName}`,
          description: `${normType} examination for ${dept.code} Semester ${semNum} (Sections ${semSections.map((s) => s.name).join(', ')}). ${item.blockSummary.map((b) => `${b.building}: ${b.roomRange}`).join(' | ')}`,
          organizer: `${dept.code} Examination Cell`,
          category: 'EXAM',
          eventDate: item.examDate,
          startTime: item.startTime,
          endTime: item.endTime,
          venue: item.seatAllocations.map((r) => `${r.building} · ${r.roomNumber}`).join(', ') || 'Exam Halls',
          targetAudience: 'SEMESTER',
          departmentId: deptId,
          semester: semNum,
          showOnTimetable: true,
          createdBy: actor.id,
        });

        const delivery = await dispatchExamNotifications({
          exam: exRow,
          eventKind: 'PUBLISHED',
          actor,
        });
        totalInApp += delivery.inAppSent;
        totalEmailSent += delivery.emailSent;
        totalEmailSkipped += delivery.emailSkipped;
      }

      await writeBuilderAudit({
        actor,
        action: 'CIE_SCHEDULE_GENERATED',
        entityType: 'exam_schedule',
        entityId: createdExams.map((e) => e.id).join(','),
        summary: `Generated ${normType} (${testLabel}) schedule with ${planned.length} paper(s) for ${dept.code} Sem ${semNum}. Notified ${totalInApp} in-app (${totalEmailSent} email sent, ${totalEmailSkipped} skipped).`,
      });

      res.status(201).json({
        created: true,
        count: createdExams.length,
        exams: createdExams,
        schedule: planned,
        deliverySummary: { inAppSent: totalInApp, emailSent: totalEmailSent, emailSkipped: totalEmailSkipped },
      });
    } catch (err) {
      console.error('Generate CIE schedule error:', err);
      res.status(500).json({ error: 'Unable to generate CIE/Test schedule.' });
    }
  }
);

router.post(
  '/builder/exams/generate-see',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        departmentId,
        semester,
        testLabel = 'SEE Odd 2026-27',
        subjectIds = [],
        startDate,
        session = 'MORNING', // MORNING (09:30-12:30) | AFTERNOON (14:00-17:00)
        gapDays = 1,
        seatsPerHallCap = 36,
        blockPriority = [],
        roomIds = [],
        roomSeatOverrides = {},
        avoidSameSubjectAdjacent = false,
        instructions = '',
        dryRun = false,
      } = req.body || {};

      const deptId = Number(departmentId || actor.departmentId);
      const scopeErr = assertDepartmentScope(actor, deptId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const semNum = Number(semester);
      if (!semNum || !startDate) {
        return res.status(400).json({ error: 'Department, Semester, and Start Date are required for SEE date sheet.' });
      }

      const maps = await loadAllBuilderMaps();
      const dept = maps.deptMap.get(deptId);
      if (!dept) return res.status(404).json({ error: 'Department not found.' });

      const semSections = maps.allSections.filter((s) => s.departmentId === deptId && s.semester === semNum && s.active);
      const candidateSubjects = maps.allSubjects.filter(
        (s) =>
          s.departmentId === deptId &&
          s.semester === semNum &&
          (Array.isArray(subjectIds) && subjectIds.length > 0 ? subjectIds.map(Number).includes(s.id) : true)
      );
      if (candidateSubjects.length === 0) {
        return res.status(400).json({ error: 'No subjects found to schedule for SEE.' });
      }

      const normSession = String(session).toUpperCase() === 'AFTERNOON' ? 'AFTERNOON' : 'MORNING';
      const startTime = normSession === 'MORNING' ? '09:30' : '14:00';
      const endTime = normSession === 'MORNING' ? '12:30' : '17:00';

      const holidayBlocks = maps.allBlocks.filter((b) => b.blockType === 'HOLIDAY');
      const isHoliday = (iso: string) => holidayBlocks.some((b) => iso >= b.startDate && iso <= b.endDate);

      const cleanOverrides: Record<string, number> = {};
      if (roomSeatOverrides && typeof roomSeatOverrides === 'object') {
        for (const [k, v] of Object.entries(roomSeatOverrides)) {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) cleanOverrides[String(k)] = Math.floor(num);
        }
      }
      const cleanBlockPriority = Array.isArray(blockPriority) ? blockPriority.map(String).filter(Boolean) : [];
      const cleanRoomIds = Array.isArray(roomIds) ? roomIds.map(Number).filter(Boolean) : [];

      const step = Math.max(0, Number(gapDays) || 1) + 1;
      let cursorDate = String(startDate);
      const invigilatorDutyCount = new Map<number, number>();

      const dateSheet: Array<{
        subjectId: number;
        subjectCode: string;
        subjectName: string;
        examDate: string;
        dayOfWeek: string;
        session: string;
        startTime: string;
        endTime: string;
        totalStudents: number;
        totalAllocated: number;
        shortfall: number;
        warning: string | null;
        blockSummary: ReturnType<typeof computeBlockSummary>;
        seatAllocations: Awaited<ReturnType<typeof allocateExamRoomsAndSeats>>['seatAllocations'];
        seatSlips: Awaited<ReturnType<typeof allocateExamRoomsAndSeats>>['seatSlips'];
      }> = [];

      for (const subj of candidateSubjects) {
        let guard = 0;
        while ((getDayCodeFromDate(cursorDate) === 'SUN' || isHoliday(cursorDate)) && guard < 30) {
          cursorDate = addDaysIso(cursorDate, 1);
          guard++;
        }

        const allocation = await allocateExamRoomsAndSeats({
          departmentId: deptId,
          semester: semNum,
          examType: 'SEE',
          examDate: cursorDate,
          startTime,
          endTime,
          subjectId: subj.id,
          subjectCode: subj.code,
          subjectName: subj.name,
          blockPriority: cleanBlockPriority,
          roomIds: cleanRoomIds,
          roomSeatOverrides: cleanOverrides,
          defaultSeatsPerHall: Number(seatsPerHallCap) || 36,
          avoidSameSubjectAdjacent: Boolean(avoidSameSubjectAdjacent),
          invigilatorDutyCount,
        });

        dateSheet.push({
          subjectId: subj.id,
          subjectCode: subj.code,
          subjectName: subj.name,
          examDate: cursorDate,
          dayOfWeek: getDayCodeFromDate(cursorDate),
          session: normSession,
          startTime,
          endTime,
          totalStudents: allocation.totalStudents,
          totalAllocated: allocation.totalAllocated,
          shortfall: allocation.shortfall,
          warning: allocation.warning,
          blockSummary: allocation.blockSummary,
          seatAllocations: allocation.seatAllocations,
          seatSlips: allocation.seatSlips,
        });

        cursorDate = addDaysIso(cursorDate, step);
      }

      if (dryRun) {
        return res.json({
          dryRun: true,
          testLabel,
          departmentCode: dept.code,
          semester: semNum,
          totalStudents: dateSheet[0]?.totalStudents ?? 0,
          warnings: dateSheet.map((d) => d.warning).filter(Boolean),
          dateSheet,
        });
      }

      const created = [];
      let totalInApp = 0;
      let totalEmailSent = 0;
      let totalEmailSkipped = 0;

      for (const item of dateSheet) {
        const [ex] = await db
          .insert(examSchedules)
          .values({
            examType: 'SEE',
            testLabel: String(testLabel).slice(0, 80),
            departmentId: deptId,
            semester: semNum,
            subjectId: item.subjectId,
            title: `${testLabel}: ${item.subjectCode} ${item.subjectName}`,
            examDate: item.examDate,
            session: item.session,
            startTime: item.startTime,
            endTime: item.endTime,
            roomId: item.seatAllocations[0]?.roomId ?? null,
            invigilatorFacultyId: item.seatAllocations[0]?.invigilatorId ?? null,
            seatAllocations: item.seatAllocations,
            instructions: String(instructions || '').slice(0, 1000),
            blockPriority: cleanBlockPriority,
            roomSeatOverrides: cleanOverrides,
            avoidSameSubjectAdjacent: Boolean(avoidSameSubjectAdjacent),
            blockSummary: item.blockSummary,
            notes: `SEE Date Sheet · ${item.totalAllocated}/${item.totalStudents} candidates across ${item.seatAllocations.length} hall(s) (${item.blockSummary.map((b) => `${b.building}: ${b.roomRange}`).join('; ')}).`,
            status: 'PUBLISHED',
            createdBy: actor.id,
          })
          .returning();
        created.push(ex);

        if (item.seatSlips.length > 0) {
          await db.insert(examSeatAssignments).values(
            item.seatSlips.map((slip) => ({
              examScheduleId: ex.id,
              studentUserId: slip.studentUserId,
              studentName: slip.studentName,
              prn: slip.prn,
              sectionId: slip.sectionId,
              sectionName: slip.sectionName,
              subjectCode: item.subjectCode,
              subjectName: item.subjectName,
              building: slip.building,
              floor: slip.floor || '',
              roomId: slip.roomId,
              roomNumber: slip.roomNumber,
              seatNumber: slip.seatNumber,
              seatIndex: slip.seatIndex,
              invigilatorFacultyId: slip.invigilatorFacultyId,
              invigilatorName: slip.invigilatorName,
            }))
          );
        }

        for (const sec of semSections) {
          await db.insert(timetableEntries).values({
            departmentId: deptId,
            semester: semNum,
            sectionId: sec.id,
            dayOfWeek: item.dayOfWeek,
            slotIndex: normSession === 'MORNING' ? 1 : 6,
            startTime: item.startTime,
            endTime: item.endTime,
            durationSlots: 3,
            entryType: 'SEE',
            subjectId: item.subjectId,
            facultyId: item.seatAllocations[0]?.invigilatorId ?? null,
            roomId: item.seatAllocations[0]?.roomId ?? null,
            title: `SEE — ${item.subjectCode} ${item.subjectName}`,
            notes: `${testLabel} (${item.examDate} ${item.session}) · Halls: ${item.seatAllocations.map((h) => h.roomNumber).join(', ')}`,
            isLocked: true,
            specificDate: item.examDate,
            updatedBy: actor.id,
          });
        }

        await db.insert(events).values({
          title: `SEE: ${item.subjectCode} ${item.subjectName}`,
          description: `${testLabel} (${item.session} Session, ${item.startTime}–${item.endTime}) for ${dept.code} Semester ${semNum}. ${item.blockSummary.map((b) => `${b.building}: ${b.roomRange}`).join(' | ')}`,
          organizer: 'VVCE Controller of Examinations',
          category: 'EXAM',
          eventDate: item.examDate,
          startTime: item.startTime,
          endTime: item.endTime,
          venue: item.seatAllocations.map((h) => `${h.building} · ${h.roomNumber}`).join(', ') || 'Exam Halls',
          targetAudience: 'SEMESTER',
          departmentId: deptId,
          semester: semNum,
          showOnTimetable: true,
          createdBy: actor.id,
        });

        const delivery = await dispatchExamNotifications({
          exam: ex,
          eventKind: 'PUBLISHED',
          actor,
        });
        totalInApp += delivery.inAppSent;
        totalEmailSent += delivery.emailSent;
        totalEmailSkipped += delivery.emailSkipped;
      }

      await writeBuilderAudit({
        actor,
        action: 'SEE_DATESHEET_GENERATED',
        entityType: 'exam_schedule',
        entityId: created.map((c) => c.id).join(','),
        summary: `Generated SEE Date Sheet "${testLabel}" (${dateSheet.length} papers, ${dateSheet[0]?.totalStudents ?? 0} students) for ${dept.code} Sem ${semNum}. Notified ${totalInApp} in-app (${totalEmailSent} email sent, ${totalEmailSkipped} skipped).`,
      });

      res.status(201).json({
        created: true,
        count: created.length,
        exams: created,
        dateSheet,
        deliverySummary: { inAppSent: totalInApp, emailSent: totalEmailSent, emailSkipped: totalEmailSkipped },
      });
    } catch (err) {
      console.error('Generate SEE date sheet error:', err);
      res.status(500).json({ error: 'Unable to generate SEE date sheet.' });
    }
  }
);

router.post(
  '/builder/events/schedule',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        title,
        description = '',
        category = 'COLLEGE_EVENT',
        eventDate,
        startTime = '10:30',
        endTime = '12:30',
        departmentId,
        sectionIds = [],
        roomId,
        dryRun = true,
        autoReschedule = false,
      } = req.body || {};

      if (!title || !eventDate) {
        return res.status(400).json({ error: 'Event title and date are required.' });
      }

      const maps = await loadAllBuilderMaps();
      const targetDeptId = departmentId ? Number(departmentId) : actor.departmentId || null;
      if (isDeptScopedRole(actor.role)) {
        const scopeErr = assertDepartmentScope(actor, targetDeptId);
        if (scopeErr) return res.status(403).json({ error: scopeErr });
      }

      const dayCode = getDayCodeFromDate(String(eventDate));
      const allEntries = await db.select().from(timetableEntries);
      const selectedSecIds: number[] =
        Array.isArray(sectionIds) && sectionIds.length > 0
          ? sectionIds.map(Number)
          : targetDeptId
          ? maps.allSections.filter((s) => s.departmentId === targetDeptId && s.active).map((s) => s.id)
          : maps.allSections.filter((s) => s.active).map((s) => s.id);

      const evStart = toMin(startTime);
      const evEnd = toMin(endTime);
      const targetRoomId = roomId ? Number(roomId) : null;

      // Hard venue/room clash check against exams, other events, and approved room bookings on eventDate
      let roomConflictMessage: string | null = null;
      if (targetRoomId) {
        const rmObj = maps.roomMap.get(targetRoomId);
        const rmLabel = rmObj ? `${rmObj.building} ${rmObj.roomNumber}` : `Room #${targetRoomId}`;
        const [sameDateExams, sameDateEvents, sameDateBookings] = await Promise.all([
          db.select().from(examSchedules).where(eq(examSchedules.examDate, String(eventDate))),
          db.select().from(events).where(eq(events.eventDate, String(eventDate))),
          db.select().from(roomBookings).where(eq(roomBookings.bookingDate, String(eventDate))),
        ]);
        const examClash = sameDateExams.find(
          (ex) =>
            ex.status !== 'CANCELLED' &&
            timesOverlapMinutes(ex.startTime, ex.endTime, String(startTime), String(endTime)) &&
            (ex.roomId === targetRoomId || (ex.seatAllocations || []).some((a) => a.roomId === targetRoomId))
        );
        if (examClash) {
          roomConflictMessage = `Room conflict: ${rmLabel} is already reserved for exam "${examClash.title}" (${examClash.startTime}–${examClash.endTime}) on ${eventDate}.`;
        }
        if (!roomConflictMessage && rmObj) {
          const evClash = sameDateEvents.find(
            (ev) =>
              ev.status !== 'CANCELLED' &&
              timesOverlapMinutes(ev.startTime, ev.endTime, String(startTime), String(endTime)) &&
              ev.venue.toLowerCase().includes(rmObj.roomNumber.toLowerCase())
          );
          if (evClash) {
            roomConflictMessage = `Room conflict: ${rmLabel} is already booked for event "${evClash.title}" (${evClash.startTime}–${evClash.endTime}) on ${eventDate}.`;
          }
        }
        if (!roomConflictMessage) {
          const bkClash = sameDateBookings.find(
            (bk) =>
              bk.roomId === targetRoomId &&
              bk.status === 'APPROVED' &&
              timesOverlapMinutes(bk.startTime, bk.endTime, String(startTime), String(endTime))
          );
          if (bkClash) {
            roomConflictMessage = `Room conflict: ${rmLabel} has an approved booking "${bkClash.title}" (${bkClash.startTime}–${bkClash.endTime}) on ${eventDate}.`;
          }
        }
        if (roomConflictMessage && !dryRun) {
          return res.status(409).json({ error: roomConflictMessage, overridable: false });
        }
      }

      // Detect all regular classes affected on that day/time for chosen sections OR room
      const affectedEntries = allEntries.filter(
        (e) =>
          !e.isCancelled &&
          !e.specificDate &&
          e.dayOfWeek === dayCode &&
          toMin(e.startTime) < evEnd &&
          evStart < toMin(e.endTime) &&
          (selectedSecIds.includes(e.sectionId) || (targetRoomId && e.roomId === targetRoomId))
      );

      // Compute automatic rescheduling suggestions without colliding makeup slots or exceeding daily limits
      const reservedMakeup: Array<{
        dayOfWeek: string;
        startTime: string;
        endTime: string;
        sectionId: number;
        facultyId: number | null;
        roomId: number | null;
      }> = [];

      const rescheduleSuggestions = affectedEntries.map((entry) => {
        const sec = maps.sectionMap.get(entry.sectionId);
        const dept = maps.deptMap.get(entry.departmentId);
        const fac = entry.facultyId ? maps.facultyMap.get(entry.facultyId) : null;
        const rm = entry.roomId ? maps.roomMap.get(entry.roomId) : null;
        const slots = (maps.slotsByGroup.get(sec?.timingGroup || 'B') || []).filter((s) => !s.isBreak);

        let suggestion: { dayOfWeek: string; slotIndex: number; startTime: string; endTime: string; roomNumber: string } | null = null;
        for (const candDay of ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']) {
          if (candDay === dayCode) continue;
          // Check faculty daily hour limit on candidate day
          if (fac && entry.facultyId) {
            const facDayHours =
              allEntries
                .filter((o) => !o.isCancelled && !o.specificDate && o.facultyId === entry.facultyId && o.dayOfWeek === candDay)
                .reduce((s, o) => s + (o.durationSlots || 1), 0) +
              reservedMakeup.filter((r) => r.facultyId === entry.facultyId && r.dayOfWeek === candDay).length;
            if (facDayHours + (entry.durationSlots || 1) > fac.maxDailyHours) continue;
          }
          for (const sl of slots) {
            const busyExisting = allEntries.some(
              (other) =>
                !other.isCancelled &&
                !other.specificDate &&
                other.dayOfWeek === candDay &&
                timesOverlapMinutes(other.startTime, other.endTime, sl.startTime, sl.endTime) &&
                (other.sectionId === entry.sectionId ||
                  (entry.facultyId && other.facultyId === entry.facultyId) ||
                  (entry.roomId && other.roomId === entry.roomId))
            );
            const busyMakeup = reservedMakeup.some(
              (other) =>
                other.dayOfWeek === candDay &&
                timesOverlapMinutes(other.startTime, other.endTime, sl.startTime, sl.endTime) &&
                (other.sectionId === entry.sectionId ||
                  (entry.facultyId && other.facultyId === entry.facultyId) ||
                  (entry.roomId && other.roomId === entry.roomId))
            );
            if (!busyExisting && !busyMakeup) {
              suggestion = {
                dayOfWeek: candDay,
                slotIndex: sl.index,
                startTime: sl.startTime,
                endTime: sl.endTime,
                roomNumber: rm?.roomNumber ?? 'TBA',
              };
              reservedMakeup.push({
                dayOfWeek: candDay,
                startTime: sl.startTime,
                endTime: sl.endTime,
                sectionId: entry.sectionId,
                facultyId: entry.facultyId,
                roomId: entry.roomId,
              });
              break;
            }
          }
          if (suggestion) break;
        }

        return {
          entryId: entry.id,
          sectionId: entry.sectionId,
          sectionLabel: `${dept?.code || ''} Sem ${entry.semester}-${sec?.name || ''}`,
          title: entry.title,
          facultyName: fac?.fullName ?? 'TBA',
          roomNumber: rm?.roomNumber ?? 'TBA',
          originalSlot: `${entry.dayOfWeek} ${entry.startTime}–${entry.endTime}`,
          suggestion,
        };
      });

      if (dryRun) {
        return res.json({
          dryRun: true,
          eventDate,
          dayOfWeek: dayCode,
          roomConflict: roomConflictMessage,
          hasBlockingErrors: Boolean(roomConflictMessage),
          affectedCount: affectedEntries.length,
          affectedClasses: rescheduleSuggestions,
        });
      }

      const roomObj = targetRoomId ? maps.roomMap.get(targetRoomId) : null;
      const [createdEvent] = await db
        .insert(events)
        .values({
          title: String(title).trim().slice(0, 140),
          description: String(description || `Campus event scheduled on timetable for ${eventDate}.`),
          organizer: actor.fullName,
          category: String(category || 'COLLEGE_EVENT').toUpperCase(),
          eventDate: String(eventDate),
          startTime: String(startTime),
          endTime: String(endTime),
          venue: roomObj ? `${roomObj.roomNumber} (${roomObj.building})` : 'VVCE Campus',
          targetAudience: targetDeptId ? 'DEPARTMENT' : 'COLLEGE_WIDE',
          departmentId: targetDeptId,
          showOnTimetable: true,
          createdBy: actor.id,
        })
        .returning();

      const [createdExamRecord] = await db
        .insert(examSchedules)
        .values({
          examType: 'EVENT',
          testLabel: String(category || 'EVENT').toUpperCase(),
          departmentId: targetDeptId,
          title: String(title).trim(),
          examDate: String(eventDate),
          session: 'CUSTOM',
          startTime: String(startTime),
          endTime: String(endTime),
          roomId: targetRoomId,
          notes: `Blocked ${selectedSecIds.length} section(s). ${affectedEntries.length} regular class(es) affected.`,
          status: 'PUBLISHED',
          createdBy: actor.id,
        })
        .returning();

      // Place dated EVENT block on selected sections
      for (const secId of selectedSecIds) {
        const sec = maps.sectionMap.get(secId);
        if (!sec) continue;
        const slots = maps.slotsByGroup.get(sec.timingGroup || 'B') || [];
        const matchSlot = slots.find((s) => !s.isBreak && toMin(s.startTime) >= evStart) || slots[0];
        await db.insert(timetableEntries).values({
          departmentId: sec.departmentId,
          semester: sec.semester,
          sectionId: sec.id,
          dayOfWeek: dayCode,
          slotIndex: matchSlot?.index ?? 2,
          startTime: String(startTime),
          endTime: String(endTime),
          durationSlots: Math.max(1, Math.round((evEnd - evStart) / 60)),
          entryType: 'EVENT',
          roomId: targetRoomId,
          title: String(title).trim(),
          notes: `Event Override (${eventDate}) · Venue: ${roomObj?.roomNumber ?? 'Campus'}`,
          isLocked: true,
          specificDate: String(eventDate),
          updatedBy: actor.id,
        });
      }

      // Optional auto-reschedule: create compensatory dated makeup slots on the suggested day
      let rescheduledCount = 0;
      if (autoReschedule) {
        for (const item of rescheduleSuggestions) {
          if (!item.suggestion) continue;
          const orig = affectedEntries.find((e) => e.id === item.entryId);
          if (!orig) continue;
          await db.insert(timetableEntries).values({
            departmentId: orig.departmentId,
            semester: orig.semester,
            sectionId: orig.sectionId,
            dayOfWeek: item.suggestion.dayOfWeek,
            slotIndex: item.suggestion.slotIndex,
            startTime: item.suggestion.startTime,
            endTime: item.suggestion.endTime,
            durationSlots: orig.durationSlots,
            entryType: orig.entryType,
            subjectId: orig.subjectId,
            facultyId: orig.facultyId,
            roomId: orig.roomId,
            title: `${orig.title} (Makeup)`,
            notes: `Auto-rescheduled due to "${title}" on ${eventDate}.`,
            specificDate: addDaysIso(String(eventDate), 1),
            updatedBy: actor.id,
          });
          rescheduledCount += 1;
        }
      }

      await db.insert(notifications).values({
        targetDepartmentId: targetDeptId,
        category: 'EVENT',
        priority: 'HIGH',
        title: `Event Scheduled on Timetable: ${title}`,
        message: `${title} is scheduled on ${eventDate} (${startTime}–${endTime}). ${affectedEntries.length} class(es) overridden for this date${rescheduledCount > 0 ? `, ${rescheduledCount} makeup class(es) auto-scheduled` : ''}.`,
        createdBy: actor.id,
      });

      await writeBuilderAudit({
        actor,
        action: 'EVENT_BLOCKED_ON_TIMETABLE',
        entityType: 'exam_schedule',
        entityId: createdExamRecord.id,
        summary: `Scheduled event "${title}" on ${eventDate} (${startTime}–${endTime}), affecting ${affectedEntries.length} class(es).`,
      });

      res.status(201).json({
        created: true,
        event: createdEvent,
        scheduleRecord: createdExamRecord,
        affectedCount: affectedEntries.length,
        rescheduledCount,
        affectedClasses: rescheduleSuggestions,
      });
    } catch (err) {
      console.error('Schedule timetable event error:', err);
      res.status(500).json({ error: 'Unable to schedule event on timetable.' });
    }
  }
);

router.delete(
  '/builder/exams/:id',
  requireAuth,
  requireRoles(...BUILDER_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const [existing] = await db.select().from(examSchedules).where(eq(examSchedules.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Exam/Event schedule not found.' });

      const scopeErr = assertDepartmentScope(req.authUser, existing.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      await db.delete(examSchedules).where(eq(examSchedules.id, id));

      // Remove matching dated timetable override entries
      const datedEntries = await db
        .select()
        .from(timetableEntries)
        .where(and(eq(timetableEntries.specificDate, existing.examDate), eq(timetableEntries.entryType, existing.examType)));
      const matchingIds = datedEntries
        .filter((e) => (!existing.departmentId || e.departmentId === existing.departmentId) && (!existing.subjectId || e.subjectId === existing.subjectId))
        .map((e) => e.id);
      if (matchingIds.length > 0) {
        await db.delete(timetableEntries).where(inArray(timetableEntries.id, matchingIds));
      }

      await writeBuilderAudit({
        actor: req.authUser,
        action: 'DELETE_EXAM_SCHEDULE',
        entityType: 'exam_schedule',
        entityId: id,
        summary: `Removed ${existing.examType} schedule "${existing.title}" on ${existing.examDate}.`,
      });

      res.json({ deleted: true, id, removedTimetableEntries: matchingIds.length });
    } catch (err) {
      console.error('Delete exam schedule error:', err);
      res.status(500).json({ error: 'Unable to delete exam schedule.' });
    }
  }
);

export default router;
