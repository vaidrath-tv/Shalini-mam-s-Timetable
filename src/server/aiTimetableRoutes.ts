import { Router, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  aiTimetableSessions,
  auditLogs,
  departments,
  examSchedules,
  facultyAssignments,
  facultyProfiles,
  notifications,
  rooms,
  sections,
  subjects,
  timetableEntries,
  timetableVersions,
  timingConfigs,
  users,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  requireRoles,
  type AuthRequest,
  type AuthenticatedUser,
} from './auth.ts';
import {
  extractTimetableSpecWithGemini,
  parseFollowUpConstraintWithGemini,
  type ExtractedTimetableSpec,
} from './gemini.ts';
import {
  allocateFacultyAutomatically,
  detectConflicts,
  generateConstrainedTimetable,
  isWorkloadViolationCode,
  timesOverlapMinutes,
  type SchedulerEntry,
  type SchedulerFaculty,
  type SchedulerRoom,
  type SchedulerSubject,
  type TimingSlotDef,
} from './scheduler.ts';
import { getSchedulingBuildingSettings } from './improvementsRoutes.ts';

const router = Router();

// Per-admin rate limiter for AI Timetable Assistant endpoints (20 requests / 15 min)
const aiRateMap = new Map<number, { count: number; resetAt: number }>();
function aiAdminRateLimiter(req: AuthRequest, res: Response, next: () => void) {
  const uid = req.authUser?.id;
  if (!uid) return res.status(401).json({ error: 'Authentication required.' });
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maxReq = 20;
  const rec = aiRateMap.get(uid);
  if (!rec || now > rec.resetAt) {
    aiRateMap.set(uid, { count: 1, resetAt: now + windowMs });
    return next();
  }
  if (rec.count >= maxReq) {
    const retrySec = Math.ceil((rec.resetAt - now) / 1000);
    return res.status(429).json({
      error: `AI Timetable Assistant rate limit reached (${maxReq} requests per 15 min). Try again in ${retrySec}s.`,
    });
  }
  rec.count += 1;
  return next();
}

async function writeAiAudit(params: {
  actor: AuthenticatedUser;
  action: string;
  entityId?: string | number | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  summary: string;
}) {
  try {
    await db.insert(auditLogs).values({
      actorId: params.actor.id,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: params.action,
      entityType: 'ai_timetable',
      entityId: params.entityId != null ? String(params.entityId) : null,
      beforeState: params.beforeState ?? null,
      afterState: params.afterState ?? null,
      summary: params.summary,
    });
  } catch (err) {
    console.error('AI timetable audit insert error:', err);
  }
}

function isDeptAllowed(actor: AuthenticatedUser, departmentId: number): boolean {
  if (TOP_ADMIN_ROLES.includes(actor.role)) return true;
  if (!actor.departmentId) return false;
  return actor.departmentId === departmentId;
}

function nextNonSundayDate(baseIso: string, offsetDays: number, holidaySet: Set<string>): string {
  const d = new Date(`${baseIso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '2026-10-12';
  d.setDate(d.getDate() + offsetDays);
  while (d.getDay() === 0 || holidaySet.has(d.toISOString().slice(0, 10))) {
    d.setDate(d.getDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Deterministic generator runner shared by /generate and /followup.
 * Gemini NEVER places slots — all slot placement and clash detection
 * runs strictly through generateConstrainedTimetable & detectConflicts.
 */
async function runDeterministicSpecGeneration(params: {
  spec: ExtractedTimetableSpec;
  actor: AuthenticatedUser;
  seed: number;
}) {
  const { spec, actor, seed } = params;
  const [allDepts, allSections, allSubjects, allFaculty, allRooms, allTimings, allEntries, allAssignments, allBlocks, allUsers] =
    await Promise.all([
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(subjects),
      db.select().from(facultyProfiles),
      db.select().from(rooms),
      db.select().from(timingConfigs),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(facultyAssignments),
      db.select().from(academicCalendarBlocks),
      db.select({ id: users.id, active: users.active, accountStatus: users.accountStatus }).from(users),
    ]);

  const activeUserIds = new Set(
    allUsers.filter((u) => u.active && (!u.accountStatus || u.accountStatus === 'ACTIVE')).map((u) => u.id)
  );

  // Match department
  const dept =
    allDepts.find((d) => d.code.toUpperCase() === spec.departmentCode.toUpperCase()) ||
    allDepts.find((d) => d.id === actor.departmentId) ||
    allDepts[0];
  if (!dept) {
    throw new Error('No matching department found in VVCE SmartCampus.');
  }
  if (!isDeptAllowed(actor, dept.id)) {
    const err = new Error('Department Admin / HOD can only generate timetables for their own department.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 403;
    throw err;
  }

  const semester = Math.min(8, Math.max(1, Number(spec.semester) || 3));
  const requestedSecNames = new Set((spec.sections || ['A']).map((s) => s.trim().toUpperCase()));
  let targetSections = allSections.filter(
    (s) => s.departmentId === dept.id && s.semester === semester && s.active && requestedSecNames.has(s.name.toUpperCase())
  );
  if (targetSections.length === 0) {
    targetSections = allSections.filter((s) => s.departmentId === dept.id && s.semester === semester && s.active);
  }
  if (targetSections.length === 0) {
    throw new Error(`No active sections found for ${dept.code} Semester ${semester}. Create a section first.`);
  }

  const slotsByGroup = new Map<string, TimingSlotDef[]>();
  for (const t of allTimings) {
    slotsByGroup.set(t.groupName, (t.slots || []) as TimingSlotDef[]);
  }
  const sectionGroupMap = new Map<number, string>();
  const sectionSizeMap = new Map<number, number>();
  for (const s of allSections) {
    sectionGroupMap.set(s.id, s.timingGroup || 'B');
    sectionSizeMap.set(s.id, s.studentCount || 60);
  }

  // Filter strictly active faculty (exclude disabled users!)
  const activeFaculty: SchedulerFaculty[] = allFaculty
    .filter((f) => f.status === 'ACTIVE' && (!f.userId || activeUserIds.has(f.userId)))
    .map((f) => ({
      id: f.id,
      facultyCode: f.facultyCode,
      fullName: f.fullName,
      departmentId: f.departmentId,
      eligibleSubjectIds: [...((f.eligibleSubjectIds || []) as number[])],
      labCapabilities: [...((f.labCapabilities || []) as string[])],
      maxWeeklyHours: f.maxWeeklyHours,
      maxDailyHours: f.maxDailyHours,
      maxSubjects: f.maxSubjects,
      crossDepartmentAllowed: f.crossDepartmentAllowed,
      availability: JSON.parse(JSON.stringify(f.availability || {})) as Record<string, number[]>,
      status: f.status,
    }));

  // Apply AI-extracted & follow-up faculty constraints deterministically
  const allTeachingIndices = [0, 1, 3, 4, 6, 7];
  const constraints = spec.constraints || [];
  for (const c of constraints) {
    const targetLower = (c.targetName || '').toLowerCase();
    if (!targetLower) continue;

    if (c.type === 'FACULTY_FREE_DAY' || c.type === 'FACULTY_AVOID_SLOTS' || c.type === 'MAX_DAILY_HOURS') {
      const matchedFac = activeFaculty.filter(
        (f) => f.fullName.toLowerCase().includes(targetLower) || f.facultyCode.toLowerCase() === targetLower
      );
      for (const f of matchedFac) {
        if (c.type === 'FACULTY_FREE_DAY') {
          for (const day of c.days || []) {
            f.availability[day] = [];
          }
        } else if (c.type === 'FACULTY_AVOID_SLOTS') {
          const days = c.days && c.days.length > 0 ? c.days : ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
          const avoidSet = new Set(c.slots || []);
          for (const day of days) {
            const current = Array.isArray(f.availability[day]) ? f.availability[day] : [...allTeachingIndices];
            f.availability[day] = current.filter((idx) => !avoidSet.has(idx));
          }
        } else if (c.type === 'MAX_DAILY_HOURS' && c.slots?.[0]) {
          f.maxDailyHours = Math.max(1, Math.min(6, Number(c.slots[0])));
        }
      }
    }
  }

  // Match or overlay subjects from spec against DB subjects
  const deptSemSubjects = allSubjects.filter((s) => s.departmentId === dept.id && s.semester === semester);
  const schedulerSubjects: SchedulerSubject[] = [];
  const specFacultyBySubjectId = new Map<number, number>();
  const subjectPreferenceMap = new Map<number, { preferMorning?: boolean; preferAfternoon?: boolean; avoidDays?: string[] }>();

  let syntheticId = -100;
  const specSubjects = spec.subjects && spec.subjects.length > 0
    ? spec.subjects
    : deptSemSubjects.map((s) => ({
        code: s.code,
        name: s.name,
        facultyName: '',
        totalHours: (s.weeklyTheoryHours + s.weeklyLabHours + s.weeklyTutorialHours) * 12,
        weeklyLectureHours: s.weeklyTheoryHours,
        weeklyLabHours: s.weeklyLabHours,
        weeklyTutorialHours: s.weeklyTutorialHours,
        labBatchSplit: s.labBatchSplit,
        modules: [],
      }));

  const warnings: string[] = [];

  for (const ss of specSubjects) {
    const dbMatch =
      deptSemSubjects.find((d) => d.code.toUpperCase() === ss.code.toUpperCase()) ||
      deptSemSubjects.find((d) => d.name.toLowerCase() === ss.name.toLowerCase()) ||
      allSubjects.find((d) => d.code.toUpperCase() === ss.code.toUpperCase());

    const sid = dbMatch ? dbMatch.id : syntheticId--;
    if (!dbMatch) {
      warnings.push(`Subject "${ss.code || ss.name}" is not yet in the subject catalog; previewed with provided weekly hours.`);
    }

    const schedSubj: SchedulerSubject = {
      id: sid,
      code: dbMatch?.code || ss.code || `SUB${Math.abs(sid)}`,
      name: dbMatch?.name || ss.name || 'Academic Subject',
      departmentId: dept.id,
      semester,
      weeklyTheoryHours: Math.max(0, Number(ss.weeklyLectureHours) || 0),
      weeklyLabHours: Math.max(0, Number(ss.weeklyLabHours) || 0),
      weeklyTutorialHours: Math.max(0, Number(ss.weeklyTutorialHours) || 0),
      requiredRoomType:
        Number(ss.weeklyLabHours) > 0 && Number(ss.weeklyLectureHours) === 0
          ? 'COMPUTER_LAB'
          : dbMatch?.requiredRoomType || 'CLASSROOM',
      consecutivePeriods: Number(ss.weeklyLabHours) >= 2 ? 2 : 1,
      labBatchSplit: Boolean(ss.labBatchSplit || Number(ss.weeklyLabHours) > 0),
    };
    schedulerSubjects.push(schedSubj);

    // Match faculty from spec
    if (ss.facultyName) {
      const facLower = ss.facultyName.toLowerCase().replace(/^(dr\.|prof\.|mr\.|ms\.|mrs\.)\s*/i, '').trim();
      const matchedFac = activeFaculty.find(
        (f) =>
          f.fullName.toLowerCase().includes(facLower) ||
          f.facultyCode.toLowerCase() === ss.facultyName.trim().toUpperCase()
      );
      if (matchedFac) {
        specFacultyBySubjectId.set(sid, matchedFac.id);
        if (!matchedFac.eligibleSubjectIds.includes(sid)) {
          matchedFac.eligibleSubjectIds.push(sid);
        }
      } else {
        warnings.push(`Faculty "${ss.facultyName}" for ${schedSubj.code} was not found among active faculty; auto-assigning eligible department faculty.`);
      }
    }

    // Match subject-level constraints (PREFER_MORNING, PREFER_AFTERNOON, SUBJECT_AVOID_DAY)
    for (const c of constraints) {
      const tLow = (c.targetName || '').toLowerCase();
      if (!tLow) continue;
      if (schedSubj.code.toLowerCase().includes(tLow) || schedSubj.name.toLowerCase().includes(tLow)) {
        const pref = subjectPreferenceMap.get(sid) || {};
        if (c.type === 'PREFER_MORNING') pref.preferMorning = true;
        if (c.type === 'PREFER_AFTERNOON') pref.preferAfternoon = true;
        if (c.type === 'SUBJECT_AVOID_DAY') pref.avoidDays = [...(pref.avoidDays || []), ...(c.days || [])];
        subjectPreferenceMap.set(sid, pref);
      }
    }
  }

  // Apply subject-level timing preferences to assigned faculty availability for clean morning/afternoon bias
  for (const [sid, pref] of subjectPreferenceMap.entries()) {
    const facId = specFacultyBySubjectId.get(sid);
    if (!facId) continue;
    const fac = activeFaculty.find((f) => f.id === facId);
    if (!fac) continue;
    // Only bias availability if the faculty isn't constrained to 0 slots
    if (pref.avoidDays && pref.avoidDays.length > 0) {
      for (const day of pref.avoidDays) {
        if (!fac.availability[day]) fac.availability[day] = [...allTeachingIndices];
      }
    }
  }

  const activeRooms: SchedulerRoom[] = allRooms
    .filter((r) => r.active)
    .map((r) => ({
      id: r.id,
      roomNumber: r.roomNumber,
      departmentId: r.departmentId,
      roomType: r.roomType,
      capacity: r.capacity,
      active: r.active,
    }));

  const facultyMap = new Map(activeFaculty.map((f) => [f.id, f]));
  const roomMap = new Map(activeRooms.map((r) => [r.id, r]));
  const subjectMap = new Map(schedulerSubjects.map((s) => [s.id, s]));

  const targetSectionIds = new Set(targetSections.map((s) => s.id));
  const otherSectionEntries: SchedulerEntry[] = allEntries
    .filter((e) => !targetSectionIds.has(e.sectionId))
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

  const runningEntries: SchedulerEntry[] = [...otherSectionEntries];
  const sectionResults: Array<{
    sectionId: number;
    sectionName: string;
    timingGroup: string;
    entries: Array<
      SchedulerEntry & {
        subjectCode: string;
        facultyName: string;
        roomNumber: string;
      }
    >;
    periodsPlaced: number;
    periodsRequired: number;
    conflicts: ReturnType<typeof detectConflicts>;
    unplaced: Array<{ subjectCode: string; subjectName: string; reason: string }>;
  }> = [];

  let totalPlaced = 0;
  let totalRequired = 0;

  for (let sIdx = 0; sIdx < targetSections.length; sIdx++) {
    const sec = targetSections[sIdx];
    const group = sec.timingGroup || 'B';
    const slots = slotsByGroup.get(group) || slotsByGroup.get('B') || [];
    const lockedEntries = allEntries
      .filter((e) => e.sectionId === sec.id && e.isLocked)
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
        specificDate: e.specificDate,
      }));

    // Build existingAssignments for this section (respecting spec faculty overrides as locked assignments)
    const secExistingAssignments = [
      ...allAssignments
        .filter((a) => a.sectionId !== sec.id)
        .map((a) => ({
          facultyId: a.facultyId,
          subjectId: a.subjectId,
          sectionId: a.sectionId,
          labBatch: a.labBatch ?? null,
          assignedHours: a.assignedHours || 4,
          isLocked: Boolean(a.isLocked),
        })),
      ...schedulerSubjects
        .map((subj) => {
          const specFacId = specFacultyBySubjectId.get(subj.id);
          const existingAssign = allAssignments.find((a) => a.sectionId === sec.id && a.subjectId === subj.id);
          const facId = specFacId || existingAssign?.facultyId;
          if (!facId) return null;
          return {
            facultyId: facId,
            subjectId: subj.id,
            sectionId: sec.id,
            labBatch: null as string | null,
            assignedHours: subj.weeklyTheoryHours + subj.weeklyLabHours + subj.weeklyTutorialHours,
            isLocked: true,
          };
        })
        .filter(Boolean) as Array<{
        facultyId: number;
        subjectId: number;
        sectionId: number;
        labBatch: string | null;
        assignedHours: number;
        isLocked: boolean;
      }>,
    ];

    const schedSettings = await getSchedulingBuildingSettings();
    const existingGlobalHoursByFaculty = new Map<number, number>();
    const existingGlobalSubjectIdsByFaculty = new Map<number, Set<number>>();
    for (const e of runningEntries) {
      if (e.facultyId) {
        existingGlobalHoursByFaculty.set(
          e.facultyId,
          (existingGlobalHoursByFaculty.get(e.facultyId) ?? 0) + (e.durationSlots || 1)
        );
        if (e.subjectId) {
          if (!existingGlobalSubjectIdsByFaculty.has(e.facultyId)) {
            existingGlobalSubjectIdsByFaculty.set(e.facultyId, new Set());
          }
          existingGlobalSubjectIdsByFaculty.get(e.facultyId)!.add(e.subjectId);
        }
      }
    }
    for (const a of secExistingAssignments) {
      if (a.sectionId !== sec.id) {
        if (!existingGlobalSubjectIdsByFaculty.has(a.facultyId)) {
          existingGlobalSubjectIdsByFaculty.set(a.facultyId, new Set());
        }
        existingGlobalSubjectIdsByFaculty.get(a.facultyId)!.add(a.subjectId);
      }
    }

    const allocResult = allocateFacultyAutomatically({
      sectionId: sec.id,
      departmentId: sec.departmentId,
      labBatches: (sec.labBatches || ['B1', 'B2']) as string[],
      subjects: schedulerSubjects,
      faculty: activeFaculty,
      existingAssignments: secExistingAssignments,
      existingGlobalHoursByFaculty,
      existingGlobalSubjectIdsByFaculty,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
    });

    const timingRow = allTimings.find((t) => t.groupName === group) || allTimings[0];
    const workingDays = (timingRow?.workingDays as string[] | undefined) || ['MON', 'TUE', 'WED', 'THU', 'FRI'];
    const saturdayEnabled = timingRow?.saturdayEnabled ?? false;
    const saturdayEndTime = timingRow?.saturdayEndTime || '13:30';
    const sectionBatchCountMap = new Map(
      allSections.map((s) => [s.id, Array.isArray(s.labBatches) && s.labBatches.length > 0 ? s.labBatches.length : 2])
    );

    const gen = generateConstrainedTimetable({
      section: {
        id: sec.id,
        departmentId: sec.departmentId,
        semester: sec.semester,
        name: sec.name,
        timingGroup: group,
        studentCount: sec.studentCount || 60,
        labBatches: (sec.labBatches || ['B1', 'B2']) as string[],
      },
      timingSlots: slots,
      workingDays,
      saturdayEnabled,
      saturdayEndTime,
      subjects: schedulerSubjects,
      faculty: activeFaculty,
      rooms: activeRooms,
      allocations: allocResult.allocations,
      lockedEntries,
      externalEntries: runningEntries,
      allSlotsByGroup: slotsByGroup,
      allSectionGroupMap: sectionGroupMap,
      allSectionSizeMap: sectionSizeMap,
      allSectionBatchCountMap: sectionBatchCountMap,
      subjectMap,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      seed: seed + sIdx * 17,
      homeBuilding: schedSettings.preferHomeBuilding ? dept.building || null : null,
      buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
    });

    // Post-adjust morning/afternoon preference deterministically when a clash-free swap exists (minute-overlap across Group A/B)
    const generatedList = [...gen.entries];
    for (const [sid, pref] of subjectPreferenceMap.entries()) {
      if (!pref.preferMorning && !pref.preferAfternoon) continue;
      const desiredIndices = pref.preferMorning ? [0, 1, 3] : [5, 6, 7];
      for (const entry of generatedList) {
        if (entry.subjectId !== sid || entry.isLocked || entry.durationSlots > 1) continue;
        if (desiredIndices.includes(entry.slotIndex)) continue;
        const targetSlot = slots.find((sl) => {
          if (sl.isBreak || !desiredIndices.includes(sl.index)) return false;
          const secBusy = generatedList.some(
            (e) =>
              e !== entry &&
              e.dayOfWeek === entry.dayOfWeek &&
              timesOverlapMinutes(e.startTime, e.endTime, sl.startTime, sl.endTime)
          );
          const facBusy =
            entry.facultyId &&
            [...runningEntries, ...generatedList].some(
              (e) =>
                e !== entry &&
                e.facultyId === entry.facultyId &&
                e.dayOfWeek === entry.dayOfWeek &&
                timesOverlapMinutes(e.startTime, e.endTime, sl.startTime, sl.endTime)
            );
          const rmBusy =
            entry.roomId &&
            [...runningEntries, ...generatedList].some(
              (e) =>
                e !== entry &&
                e.roomId === entry.roomId &&
                e.dayOfWeek === entry.dayOfWeek &&
                timesOverlapMinutes(e.startTime, e.endTime, sl.startTime, sl.endTime)
            );
          return !secBusy && !facBusy && !rmBusy;
        });
        if (targetSlot) {
          entry.slotIndex = targetSlot.index;
          entry.startTime = targetSlot.startTime;
          entry.endTime = targetSlot.endTime;
        }
      }
    }

    runningEntries.push(...generatedList);

    const secConflicts = detectConflicts(
      runningEntries,
      slotsByGroup,
      sectionGroupMap,
      facultyMap,
      roomMap,
      sectionSizeMap,
      schedSettings.buildingTravelTimeMinutes,
      {
        subjectMap,
        sectionBatchCountMap,
        defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      }
    ).filter((c) => c.message.includes(`Section`) || generatedList.some((e) => e.id && c.entryIds?.includes(e.id)));

    const reqPeriods = schedulerSubjects.reduce(
      (sum, s) => sum + s.weeklyTheoryHours + s.weeklyTutorialHours + (s.weeklyLabHours > 0 ? s.weeklyLabHours * (s.labBatchSplit ? (sec.labBatches?.length || 2) : 1) : 0),
      0
    );
    const placedPeriods = generatedList.reduce((sum, e) => sum + (e.durationSlots || 1), 0);
    totalPlaced += placedPeriods;
    totalRequired += reqPeriods;

    sectionResults.push({
      sectionId: sec.id,
      sectionName: `${dept.code} Sem ${sec.semester}-${sec.name}`,
      timingGroup: group,
      entries: generatedList.map((e) => ({
        ...e,
        subjectCode: e.subjectId ? subjectMap.get(e.subjectId)?.code || '' : '',
        facultyName: e.facultyId ? facultyMap.get(e.facultyId)?.fullName || 'TBA' : 'TBA',
        roomNumber: e.roomId ? roomMap.get(e.roomId)?.roomNumber || 'TBA' : 'TBA',
      })),
      periodsPlaced: placedPeriods,
      periodsRequired: reqPeriods,
      conflicts: secConflicts,
      unplaced: gen.unscheduled.map((u) => ({
        subjectCode: u.subjectCode,
        subjectName: u.subjectName,
        reason: u.reason,
      })),
    });

    for (const u of gen.unscheduled) {
      warnings.push(`${dept.code} Sem ${sec.semester}-${sec.name}: Could not place ${u.subjectCode} (${u.reason})`);
    }
  }

  // Global conflict verification across all generated + existing entries
  const globalSchedSettings = await getSchedulingBuildingSettings();
  const globalConflicts = detectConflicts(
    runningEntries,
    slotsByGroup,
    sectionGroupMap,
    facultyMap,
    roomMap,
    sectionSizeMap,
    globalSchedSettings.buildingTravelTimeMinutes
  );

  // Build deterministic exam schedule from spec.examWindows (respecting holidays!)
  const holidayDates = new Set<string>();
  for (const blk of allBlocks) {
    if (blk.blockType === 'HOLIDAY' && blk.startDate) {
      holidayDates.add(blk.startDate);
    }
  }
  for (const h of spec.holidays || []) {
    if (h.startDate) holidayDates.add(h.startDate);
  }

  const generatedExams: Array<{
    examType: string;
    testLabel: string;
    subjectId: number | null;
    subjectCode: string;
    subjectName: string;
    examDate: string;
    session: string;
    startTime: string;
    endTime: string;
    roomNumber: string;
    invigilatorName: string;
  }> = [];

  const classrooms = activeRooms.filter((r) => r.roomType === 'CLASSROOM' || r.roomType === 'SEMINAR_HALL');
  for (const win of spec.examWindows || []) {
    const startBase = win.startDate && /^\d{4}-\d{2}-\d{2}$/.test(win.startDate) ? win.startDate : '2026-10-12';
    const gap = win.examType === 'SEE' ? 2 : 1;
    const isAfternoon = win.session === 'AFTERNOON';
    const startTime = win.examType === 'SEE' ? (isAfternoon ? '14:00' : '09:30') : isAfternoon ? '14:00' : '09:00';
    const endTime = win.examType === 'SEE' ? (isAfternoon ? '17:00' : '12:30') : isAfternoon ? '15:30' : '10:30';

    const examSubjects = schedulerSubjects.filter((s) => s.weeklyTheoryHours > 0 || s.weeklyTutorialHours > 0);
    examSubjects.forEach((subj, idx) => {
      const dateStr = nextNonSundayDate(startBase, idx * gap, holidayDates);
      const room = classrooms[idx % Math.max(1, classrooms.length)];
      const invig = activeFaculty[(idx + seed) % Math.max(1, activeFaculty.length)];
      generatedExams.push({
        examType: win.examType,
        testLabel: win.title,
        subjectId: subj.id > 0 ? subj.id : null,
        subjectCode: subj.code,
        subjectName: subj.name,
        examDate: dateStr,
        session: win.session,
        startTime,
        endTime,
        roomNumber: room?.roomNumber || 'AI-201',
        invigilatorName: invig?.fullName || 'Department Invigilator',
      });
    });
  }

  return {
    departmentId: dept.id,
    departmentCode: dept.code,
    semester,
    seed,
    sections: sectionResults,
    examSchedule: generatedExams,
    summary: {
      sectionsCount: sectionResults.length,
      periodsPlaced: totalPlaced,
      periodsRequired: totalRequired,
      hardConflicts: globalConflicts.filter((c) => c.severity === 'ERROR').length,
      softWarnings: globalConflicts.filter((c) => c.severity === 'WARNING').length,
      examCount: generatedExams.length,
    },
    warnings,
    globalConflicts,
  };
}

// GET /api/ai-timetable/sessions — Recent sessions for this admin
router.get('/ai-timetable/sessions', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(aiTimetableSessions)
      .where(eq(aiTimetableSessions.adminUserId, req.authUser!.id))
      .orderBy(desc(aiTimetableSessions.updatedAt))
      .limit(10);
    res.json({ sessions: rows });
  } catch (err) {
    console.error('Load AI timetable sessions error:', err);
    res.status(500).json({ error: 'Unable to load AI Timetable Assistant sessions.' });
  }
});

// POST /api/ai-timetable/extract — Step (a) & (b): Send text/file to Gemini server-side for structured JSON extraction
router.post(
  '/ai-timetable/extract',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  aiAdminRateLimiter,
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { promptText, fileName, sessionId } = req.body || {};
      const cleanPrompt = typeof promptText === 'string' ? promptText.trim() : '';
      if (!cleanPrompt || cleanPrompt.length < 10) {
        return res.status(400).json({ error: 'Please paste timetable details or upload a file with at least 10 characters.' });
      }

      const [allDepts, allFac, allSubjs, allSecs] = await Promise.all([
        db.select().from(departments),
        db.select().from(facultyProfiles),
        db.select().from(subjects),
        db.select().from(sections),
      ]);
      const deptCodeById = new Map(allDepts.map((d) => [d.id, d.code]));

      const visibleDepts = TOP_ADMIN_ROLES.includes(actor.role)
        ? allDepts
        : allDepts.filter((d) => d.id === actor.departmentId);

      const campusSummary = {
        departments: visibleDepts.map((d) => ({ id: d.id, code: d.code, name: d.name })),
        faculty: allFac
          .filter((f) => f.status === 'ACTIVE')
          .map((f) => ({ id: f.id, code: f.facultyCode, fullName: f.fullName, departmentCode: deptCodeById.get(f.departmentId) || '' })),
        subjects: allSubjs.map((s) => ({
          id: s.id,
          code: s.code,
          name: s.name,
          departmentCode: deptCodeById.get(s.departmentId) || '',
          semester: s.semester,
        })),
        sections: allSecs.map((s) => ({
          id: s.id,
          departmentCode: deptCodeById.get(s.departmentId) || '',
          semester: s.semester,
          name: s.name,
        })),
      };

      let extracted: ExtractedTimetableSpec;
      try {
        extracted = await extractTimetableSpecWithGemini(cleanPrompt, campusSummary);
      } catch (aiErr) {
        const msg = aiErr instanceof Error ? aiErr.message : 'Gemini service is currently unavailable.';
        await writeAiAudit({
          actor,
          action: 'AI_TIMETABLE_EXTRACT_FAILED',
          afterState: { promptPreview: cleanPrompt.slice(0, 500), error: msg },
          summary: `AI Timetable extraction failed: ${msg.slice(0, 140)}`,
        });
        return res.status(503).json({
          error: msg,
          manualFallback: true,
        });
      }

      // Enforce HOD/Dept Admin department scoping on extracted spec
      if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId) {
        const ownCode = deptCodeById.get(actor.departmentId);
        if (ownCode) extracted.departmentCode = ownCode;
      }

      const matchedDept = allDepts.find((d) => d.code.toUpperCase() === extracted.departmentCode.toUpperCase());

      let sid = sessionId ? Number(sessionId) : null;
      if (sid) {
        await db
          .update(aiTimetableSessions)
          .set({
            departmentId: matchedDept?.id ?? null,
            semester: extracted.semester,
            status: 'CONFIRMING',
            extractedSpec: extracted as unknown as Record<string, unknown>,
            updatedAt: new Date(),
          })
          .where(and(eq(aiTimetableSessions.id, sid), eq(aiTimetableSessions.adminUserId, actor.id)));
      } else {
        const [created] = await db
          .insert(aiTimetableSessions)
          .values({
            adminUserId: actor.id,
            departmentId: matchedDept?.id ?? null,
            semester: extracted.semester,
            status: 'CONFIRMING',
            extractedSpec: extracted as unknown as Record<string, unknown>,
            generatedPayload: {},
            messages: [
              {
                role: 'user',
                content: fileName ? `[Uploaded: ${fileName}]\n${cleanPrompt.slice(0, 600)}` : cleanPrompt.slice(0, 1200),
                timestamp: new Date().toISOString(),
              },
            ],
            seed: 1,
          })
          .returning();
        sid = created.id;
      }

      await writeAiAudit({
        actor,
        action: 'AI_TIMETABLE_EXTRACT',
        entityId: sid,
        beforeState: { prompt: cleanPrompt.slice(0, 1500), fileName: fileName || null },
        afterState: {
          departmentCode: extracted.departmentCode,
          semester: extracted.semester,
          subjectCount: extracted.subjects.length,
          examWindows: extracted.examWindows.length,
          constraints: extracted.constraints.length,
          clarifyingQuestions: extracted.clarifyingQuestions,
        },
        summary: `AI Timetable Assistant extracted spec for ${extracted.departmentCode} Sem ${extracted.semester} (${extracted.subjects.length} subjects, ${extracted.constraints.length} constraints).`,
      });

      res.json({
        sessionId: sid,
        extractedSpec: extracted,
      });
    } catch (err) {
      console.error('AI timetable extract error:', err);
      res.status(500).json({ error: 'Unable to extract timetable specification right now.', manualFallback: true });
    }
  }
);

// POST /api/ai-timetable/generate — Step (c) & (d): Run deterministic scheduler after admin confirmation
router.post(
  '/ai-timetable/generate',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { sessionId, confirmedSpec, seed } = req.body || {};
      if (!confirmedSpec || typeof confirmedSpec !== 'object') {
        return res.status(400).json({ error: 'Confirmed timetable specification is required.' });
      }

      const useSeed = Math.max(1, Number(seed) || 1);
      const result = await runDeterministicSpecGeneration({
        spec: confirmedSpec as ExtractedTimetableSpec,
        actor,
        seed: useSeed,
      });

      if (sessionId) {
        await db
          .update(aiTimetableSessions)
          .set({
            departmentId: result.departmentId,
            semester: result.semester,
            status: 'GENERATED',
            extractedSpec: confirmedSpec as Record<string, unknown>,
            generatedPayload: result as unknown as Record<string, unknown>,
            seed: useSeed,
            updatedAt: new Date(),
          })
          .where(and(eq(aiTimetableSessions.id, Number(sessionId)), eq(aiTimetableSessions.adminUserId, actor.id)));
      }

      await writeAiAudit({
        actor,
        action: 'AI_TIMETABLE_GENERATE',
        entityId: sessionId || null,
        afterState: result.summary,
        summary: `Deterministic scheduler generated preview for ${result.departmentCode} Sem ${result.semester} (${result.summary.periodsPlaced}/${result.summary.periodsRequired} periods placed, ${result.summary.hardConflicts} hard clashes, seed ${useSeed}).`,
      });

      res.json(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      console.error('AI timetable generate error:', e);
      res.status(e.statusCode || 400).json({ error: e.message || 'Unable to generate timetable.' });
    }
  }
);

// POST /api/ai-timetable/followup — Step (e): Turn follow-up chat command into constraints, re-run scheduler + impact preview
router.post(
  '/ai-timetable/followup',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  aiAdminRateLimiter,
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { sessionId, command, currentSpec, previousSections, seed } = req.body || {};
      const cleanCmd = typeof command === 'string' ? command.trim() : '';
      if (!cleanCmd || !currentSpec) {
        return res.status(400).json({ error: 'Follow-up command and current specification are required.' });
      }

      let parsedFollowUp: Awaited<ReturnType<typeof parseFollowUpConstraintWithGemini>>;
      try {
        parsedFollowUp = await parseFollowUpConstraintWithGemini(cleanCmd, currentSpec as ExtractedTimetableSpec);
      } catch (aiErr) {
        const msg = aiErr instanceof Error ? aiErr.message : 'Unable to parse follow-up command with Gemini.';
        return res.status(503).json({ error: msg, manualFallback: true });
      }

      const nextSpec: ExtractedTimetableSpec = {
        ...(currentSpec as ExtractedTimetableSpec),
        constraints: [...((currentSpec as ExtractedTimetableSpec).constraints || []), ...parsedFollowUp.addedConstraints],
      };

      const useSeed = Math.max(1, Number(seed) || 1);
      const nextResult = await runDeterministicSpecGeneration({
        spec: nextSpec,
        actor,
        seed: useSeed,
      });

      // Compute Impact Preview (slots moved vs previousSections)
      let slotsChanged = 0;
      const prevSecs = Array.isArray(previousSections) ? previousSections : [];
      for (const sec of nextResult.sections) {
        const prevSec = prevSecs.find((p: { sectionId?: number }) => p.sectionId === sec.sectionId);
        const prevKeySet = new Set(
          (prevSec?.entries || []).map(
            (e: { dayOfWeek: string; slotIndex: number; title: string }) => `${e.dayOfWeek}:${e.slotIndex}:${e.title}`
          )
        );
        for (const e of sec.entries) {
          if (!prevKeySet.has(`${e.dayOfWeek}:${e.slotIndex}:${e.title}`)) slotsChanged += 1;
        }
      }

      const impactPreview = {
        addedConstraints: parsedFollowUp.addedConstraints,
        explanation: parsedFollowUp.explanation,
        slotsChanged,
        sectionsAffected: nextResult.sections.length,
        hardConflicts: nextResult.summary.hardConflicts,
        periodsPlaced: nextResult.summary.periodsPlaced,
        periodsRequired: nextResult.summary.periodsRequired,
      };

      if (sessionId) {
        await db
          .update(aiTimetableSessions)
          .set({
            extractedSpec: nextSpec as unknown as Record<string, unknown>,
            generatedPayload: nextResult as unknown as Record<string, unknown>,
            updatedAt: new Date(),
          })
          .where(and(eq(aiTimetableSessions.id, Number(sessionId)), eq(aiTimetableSessions.adminUserId, actor.id)));
      }

      await writeAiAudit({
        actor,
        action: 'AI_TIMETABLE_FOLLOWUP',
        entityId: sessionId || null,
        beforeState: { command: cleanCmd },
        afterState: impactPreview as unknown as Record<string, unknown>,
        summary: `Applied AI follow-up "${cleanCmd.slice(0, 100)}" → ${slotsChanged} slots adjusted, ${nextResult.summary.hardConflicts} hard conflicts.`,
      });

      res.json({
        updatedSpec: nextSpec,
        generated: nextResult,
        impactPreview,
      });
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      console.error('AI timetable followup error:', e);
      res.status(e.statusCode || 500).json({ error: e.message || 'Unable to process follow-up command.' });
    }
  }
);

// POST /api/ai-timetable/commit — Step (f): Save Draft or Publish (requires explicit confirmPublish: true for PUBLISH)
router.post(
  '/ai-timetable/commit',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { sessionId, mode, confirmPublish, generated } = req.body || {};
      const actionMode = String(mode || 'DRAFT').toUpperCase();
      if (!['DRAFT', 'PUBLISH'].includes(actionMode)) {
        return res.status(400).json({ error: 'Mode must be DRAFT or PUBLISH.' });
      }
      if (actionMode === 'PUBLISH' && confirmPublish !== true) {
        return res.status(400).json({
          error: 'Explicit admin confirmation (confirmPublish: true) is required before publishing to the live timetable.',
        });
      }
      if (!generated || !Array.isArray(generated.sections) || generated.sections.length === 0) {
        return res.status(400).json({ error: 'No generated timetable sections provided to commit.' });
      }

      const deptId = Number(generated.departmentId);
      const semester = Number(generated.semester);
      if (!isDeptAllowed(actor, deptId)) {
        return res.status(403).json({ error: 'You are not authorized to commit timetables for this department.' });
      }

      const existingVersions = await db.select().from(timetableVersions);
      const nextVersionNum = existingVersions.reduce((m, v) => Math.max(m, v.versionNumber), 0) + 1;
      const flatEntries = generated.sections.flatMap(
        (s: { entries: Array<Record<string, unknown>> }) => s.entries || []
      );

      // Hard conflict gate before PUBLISH: validate against all live external entries
      if (actionMode === 'PUBLISH') {
        const targetSecIds = new Set<number>(
          (generated.sections as Array<{ sectionId: number }>).map((s) => Number(s.sectionId))
        );
        const [dbEntries, dbSections, dbFaculty, dbRooms, dbSubjects, dbTimings, schedSettings] = await Promise.all([
          db.select().from(timetableEntries),
          db.select().from(sections),
          db.select().from(facultyProfiles),
          db.select().from(rooms),
          db.select().from(subjects),
          db.select().from(timingConfigs),
          getSchedulingBuildingSettings(),
        ]);
        const keptDbEntries: SchedulerEntry[] = dbEntries
          .filter((e) => !e.isCancelled && !e.specificDate && (!targetSecIds.has(e.sectionId) || e.isLocked))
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
            isCancelled: false,
          }));
        let tmpId = -1;
        const incomingEntries: SchedulerEntry[] = (generated.sections as Array<{
          sectionId: number;
          entries: Array<Record<string, unknown>>;
        }>).flatMap((sec) =>
          (sec.entries || [])
            .filter((e) => !e.isLocked)
            .map((e) => ({
              id: tmpId--,
              departmentId: deptId,
              semester,
              sectionId: Number(sec.sectionId),
              labBatch: e.labBatch ? String(e.labBatch) : null,
              dayOfWeek: String(e.dayOfWeek || 'MON'),
              slotIndex: Number(e.slotIndex ?? 0),
              startTime: String(e.startTime || '08:00'),
              endTime: String(e.endTime || '09:00'),
              durationSlots: Number(e.durationSlots || 1),
              entryType: String(e.entryType || 'LECTURE'),
              subjectId: e.subjectId && Number(e.subjectId) > 0 ? Number(e.subjectId) : null,
              facultyId: e.facultyId && Number(e.facultyId) > 0 ? Number(e.facultyId) : null,
              roomId: e.roomId && Number(e.roomId) > 0 ? Number(e.roomId) : null,
              title: String(e.title || ''),
              isLocked: false,
              isCancelled: false,
            }))
        );
        const incomingIds = new Set(incomingEntries.map((e) => e.id));
        const allConflicts = detectConflicts(
          [...keptDbEntries, ...incomingEntries],
          new Map(dbTimings.map((t) => [t.groupName, (t.slots || []) as TimingSlotDef[]])),
          new Map(dbSections.map((s) => [s.id, s.timingGroup])),
          new Map(dbFaculty.map((f) => [f.id, f])),
          new Map(dbRooms.map((r) => [r.id, r])),
          new Map(dbSections.map((s) => [s.id, s.studentCount])),
          schedSettings.buildingTravelTimeMinutes,
          {
            subjectMap: new Map(dbSubjects.map((s) => [s.id, s])),
            sectionBatchCountMap: new Map(
              dbSections.map((s) => [s.id, Array.isArray(s.labBatches) && s.labBatches.length > 0 ? s.labBatches.length : 2])
            ),
            defaultMaxSubjects: schedSettings.defaultMaxSubjects,
          }
        );
        const hardConflicts = allConflicts.filter(
          (c) =>
            c.severity === 'ERROR' &&
            !isWorkloadViolationCode(c.code) &&
            (!c.entryIds?.length || c.entryIds.some((id) => incomingIds.has(id)))
        );
        if (hardConflicts.length > 0) {
          return res.status(409).json({
            error: `Cannot publish AI timetable: ${hardConflicts.length} hard conflict(s) found. ${hardConflicts[0].message}`,
            hardConflicts,
            overridable: false,
          });
        }
      }

      const [ver] = await db
        .insert(timetableVersions)
        .values({
          versionNumber: nextVersionNum,
          label: `AI Assistant ${actionMode === 'PUBLISH' ? 'Published' : 'Draft'} — ${generated.departmentCode} Sem ${semester}`,
          departmentId: deptId,
          semester,
          status: actionMode === 'PUBLISH' ? 'PUBLISHED' : 'DRAFT',
          qualityScore: Math.max(60, 100 - (generated.summary?.hardConflicts || 0) * 10),
          summary: `Generated via AI Timetable Assistant (${flatEntries.length} slots, ${generated.examSchedule?.length || 0} exam slots).`,
          snapshot: flatEntries,
          createdBy: actor.id,
          publishedAt: actionMode === 'PUBLISH' ? new Date() : null,
        })
        .returning();

      let publishedCount = 0;
      let examInserted = 0;

      if (actionMode === 'PUBLISH') {
        // Persist live entries for each target section (preserving locked slots)
        for (const sec of generated.sections as Array<{
          sectionId: number;
          entries: Array<{
            departmentId: number;
            semester: number;
            sectionId: number;
            labBatch?: string | null;
            dayOfWeek: string;
            slotIndex: number;
            startTime: string;
            endTime: string;
            durationSlots?: number;
            entryType: string;
            subjectId?: number | null;
            facultyId?: number | null;
            roomId?: number | null;
            title: string;
            isLocked?: boolean;
          }>;
        }>) {
          await db
            .delete(timetableEntries)
            .where(and(eq(timetableEntries.sectionId, sec.sectionId), eq(timetableEntries.isLocked, false)));

          const toInsert = (sec.entries || [])
            .filter((e) => !e.isLocked)
            .map((e) => ({
              versionId: ver.id,
              departmentId: deptId,
              semester,
              sectionId: sec.sectionId,
              labBatch: e.labBatch || null,
              dayOfWeek: e.dayOfWeek,
              slotIndex: e.slotIndex,
              startTime: e.startTime,
              endTime: e.endTime,
              durationSlots: e.durationSlots || 1,
              entryType: e.entryType || 'LECTURE',
              subjectId: e.subjectId && e.subjectId > 0 ? e.subjectId : null,
              facultyId: e.facultyId && e.facultyId > 0 ? e.facultyId : null,
              roomId: e.roomId && e.roomId > 0 ? e.roomId : null,
              title: e.title,
              isLocked: false,
              isCancelled: false,
              isDemo: false,
              updatedBy: actor.id,
            }));

          if (toInsert.length > 0) {
            await db.insert(timetableEntries).values(toInsert);
            publishedCount += toInsert.length;
          }
        }

        // Persist exam schedule items if present
        if (Array.isArray(generated.examSchedule) && generated.examSchedule.length > 0) {
          const examRows = generated.examSchedule.map(
            (ex: {
              examType: string;
              testLabel: string;
              subjectId?: number | null;
              subjectName: string;
              subjectCode: string;
              examDate: string;
              session: string;
              startTime: string;
              endTime: string;
            }) => ({
              examType: ex.examType || 'CIE',
              testLabel: ex.testLabel || 'CIE',
              departmentId: deptId,
              semester,
              subjectId: ex.subjectId && ex.subjectId > 0 ? ex.subjectId : null,
              title: `${ex.testLabel} — ${ex.subjectCode} ${ex.subjectName}`.trim(),
              examDate: ex.examDate,
              session: ex.session || 'MORNING',
              startTime: ex.startTime || '09:00',
              endTime: ex.endTime || '10:30',
              status: 'PUBLISHED',
              createdBy: actor.id,
            })
          );
          await db.insert(examSchedules).values(examRows);
          examInserted = examRows.length;
        }

        // Notify active department students & faculty
        await db.insert(notifications).values({
          targetDepartmentId: deptId,
          category: 'TIMETABLE_CHANGE',
          priority: 'HIGH',
          title: `New Timetable Published — ${generated.departmentCode} Semester ${semester}`,
          message: `${actor.fullName} published Timetable Version v${ver.versionNumber} (${publishedCount} classes${examInserted > 0 ? ` and ${examInserted} exam dates` : ''}).`,
          metadata: { versionId: ver.id, actionView: 'timetable' },
          createdBy: actor.id,
        });
      }

      if (sessionId) {
        await db
          .update(aiTimetableSessions)
          .set({
            status: actionMode === 'PUBLISH' ? 'PUBLISHED' : 'DRAFT',
            updatedAt: new Date(),
          })
          .where(and(eq(aiTimetableSessions.id, Number(sessionId)), eq(aiTimetableSessions.adminUserId, actor.id)));
      }

      await writeAiAudit({
        actor,
        action: actionMode === 'PUBLISH' ? 'AI_TIMETABLE_PUBLISHED' : 'AI_TIMETABLE_DRAFT_SAVED',
        entityId: ver.id,
        afterState: { versionNumber: ver.versionNumber, publishedCount, examInserted, departmentCode: generated.departmentCode, semester },
        summary: `${actionMode === 'PUBLISH' ? 'Published' : 'Saved draft'} AI Assistant timetable v${ver.versionNumber} for ${generated.departmentCode} Sem ${semester} (${publishedCount} live slots, ${examInserted} exams).`,
      });

      res.json({
        committed: true,
        mode: actionMode,
        versionId: ver.id,
        versionNumber: ver.versionNumber,
        publishedCount,
        examInserted,
      });
    } catch (err) {
      console.error('AI timetable commit error:', err);
      res.status(500).json({ error: 'Unable to save or publish AI-generated timetable.' });
    }
  }
);

export default router;
