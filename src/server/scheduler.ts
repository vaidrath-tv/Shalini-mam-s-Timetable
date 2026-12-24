import {
  getSpaceTypeLabel,
  isAutoSchedulableRoomType,
  isLabSpaceType,
  isRoomAutoSchedulable,
} from '../lib/roomTypes.ts';

export interface TimingSlotDef {
  index: number;
  label: string;
  startTime: string;
  endTime: string;
  isBreak?: boolean;
  breakType?: 'MORNING' | 'LUNCH';
}

export interface SchedulerSubject {
  id: number;
  code: string;
  name: string;
  departmentId: number;
  semester: number;
  weeklyTheoryHours: number;
  weeklyLabHours: number;
  weeklyTutorialHours: number;
  requiredRoomType: string;
  consecutivePeriods: number;
  labBatchSplit: boolean;
}

export interface SchedulerFaculty {
  id: number;
  facultyCode: string;
  fullName: string;
  departmentId: number;
  eligibleSubjectIds: number[];
  labCapabilities: string[];
  maxWeeklyHours: number;
  maxDailyHours: number;
  maxSubjects: number;
  crossDepartmentAllowed: boolean;
  availability: Record<string, number[]>;
  status: string;
}

export interface SchedulerRoom {
  id: number;
  roomNumber: string;
  building?: string;
  departmentId: number | null;
  roomType: string;
  capacity: number;
  status?: string;
  active: boolean;
}

export interface SchedulerEntry {
  id?: number;
  departmentId: number;
  semester: number;
  sectionId: number;
  labBatch?: string | null;
  dayOfWeek: string;
  slotIndex: number;
  startTime: string;
  endTime: string;
  durationSlots: number;
  entryType: string;
  subjectId?: number | null;
  facultyId?: number | null;
  roomId?: number | null;
  title: string;
  isLocked?: boolean;
  isCancelled?: boolean;
  specificDate?: string | null;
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
  overridable?: boolean;
}

export interface OverrideCandidate {
  facultyId: number;
  facultyName: string;
  facultyCode: string;
  departmentId: number;
  currentSubjects: number;
  maxSubjects: number;
  currentWeeklyHours: number;
  maxWeeklyHours: number;
  maxDailyHours: number;
  breaches: string[];
}

export interface AllocationRecommendation {
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  sectionId: number;
  labBatch: string | null;
  requiredHours: number;
  assignedFacultyId: number | null;
  assignedFacultyName: string | null;
  secondaryFacultyId?: number | null;
  secondaryFacultyName?: string | null;
  isLocked: boolean;
  isOverride?: boolean;
  overrideReason?: string | null;
  status: 'ASSIGNED' | 'LOCKED' | 'UNASSIGNED';
  reason?: string;
  suggestions?: string[];
  candidateOverrides?: OverrideCandidate[];
}

export interface AdminAllocationOverrideInput {
  subjectId: number;
  sectionId?: number;
  facultyId: number;
  overrideReason: string;
  isSecondary?: boolean;
}

export const HARD_CONFLICT_CODES = new Set([
  'BREAK_OVERLAP',
  'FACULTY_CLASH',
  'ROOM_CLASH',
  'SECTION_CLASH',
  'ROOM_TYPE_MISMATCH',
  'ROOM_CAPACITY',
  'EXAM_CLASH',
  'EVENT_CLASH',
]);

export const WORKLOAD_VIOLATION_CODES = new Set([
  'FACULTY_MAX_SUBJECTS',
  'FACULTY_OVERLOAD',
  'FACULTY_DAILY_LIMIT',
]);

export function isHardConflictCode(code: string): boolean {
  return HARD_CONFLICT_CODES.has(code);
}

export function isWorkloadViolationCode(code: string): boolean {
  return WORKLOAD_VIOLATION_CODES.has(code);
}

export function toMin(t: string): number {
  const [h, m] = String(t || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function timesOverlapMinutes(s1: string, e1: string, s2: string, e2: string): boolean {
  return toMin(s1) < toMin(e2) && toMin(s2) < toMin(e1);
}

export function dateToDayCode(isoDate: string): string {
  const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || '').trim())) return '';
  const [y, m, d] = isoDate.trim().split('-').map(Number);
  return days[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || '';
}

export function getRequiredRoomCapacity(
  sectionStudentCount: number,
  labBatch?: string | null,
  labBatchCountOrList?: number | string[] | null
): number {
  const total = Math.max(1, Number(sectionStudentCount) || 60);
  if (!labBatch || !String(labBatch).trim()) return total;
  const batchCount = Array.isArray(labBatchCountOrList)
    ? Math.max(2, labBatchCountOrList.length)
    : Math.max(2, Number(labBatchCountOrList) || 2);
  return Math.ceil(total / batchCount);
}

export function isRoomTypeCompatible(
  entryType: string,
  requiredRoomType: string | null | undefined,
  roomType: string
): { ok: boolean; expectedLabel: string; reason?: string } {
  const et = String(entryType || 'LECTURE').toUpperCase();
  const req = String(requiredRoomType || 'CLASSROOM').toUpperCase();
  const rt = String(roomType || '').toUpperCase();
  const label = getSpaceTypeLabel(rt);

  if (!isAutoSchedulableRoomType(rt)) {
    return {
      ok: false,
      expectedLabel: et === 'LAB' ? 'Lab' : 'Classroom / Seminar Hall',
      reason: `Room type "${label}" cannot be picked for timetables. Only Classrooms, Labs, and Seminar Halls can be scheduled.`,
    };
  }

  if (et === 'LAB') {
    if (!isLabSpaceType(rt)) {
      const expected = isLabSpaceType(req) ? getSpaceTypeLabel(req) : 'Lab';
      return {
        ok: false,
        expectedLabel: expected,
        reason: `Lab session requires a laboratory room (${expected}), not ${label}.`,
      };
    }
    return { ok: true, expectedLabel: isLabSpaceType(req) ? getSpaceTypeLabel(req) : 'Lab' };
  }

  if (et === 'LECTURE' || et === 'TUTORIAL') {
    if (isLabSpaceType(rt)) {
      return {
        ok: false,
        expectedLabel: 'Classroom / Seminar Hall',
        reason: `${et === 'TUTORIAL' ? 'Tutorial' : 'Theory lecture'} cannot be placed in a laboratory (${label}); choose a Classroom or Seminar Hall.`,
      };
    }
    return { ok: true, expectedLabel: 'Classroom / Seminar Hall' };
  }

  return { ok: true, expectedLabel: getSpaceTypeLabel(req) };
}

export function allocateFacultyAutomatically(params: {
  sectionId: number;
  departmentId: number;
  labBatches: string[];
  subjects: SchedulerSubject[];
  faculty: SchedulerFaculty[];
  existingAssignments: Array<{
    facultyId: number;
    subjectId: number;
    sectionId: number;
    labBatch: string | null;
    assignedHours: number;
    isLocked: boolean;
    isOverride?: boolean;
    overrideReason?: string | null;
  }>;
  existingGlobalHoursByFaculty: Map<number, number>;
  existingGlobalSubjectIdsByFaculty?: Map<number, Set<number>>;
  defaultMaxSubjects?: number;
  adminOverrides?: AdminAllocationOverrideInput[];
}): {
  allocations: AllocationRecommendation[];
  unassignedSubjects: Array<{
    subjectId: number;
    subjectCode: string;
    subjectName: string;
    sectionId: number;
    requiredHours: number;
    reason: string;
    suggestions: string[];
    candidateOverrides: OverrideCandidate[];
  }>;
  workloadWarnings: string[];
} {
  const {
    sectionId,
    departmentId,
    subjects,
    faculty,
    existingAssignments,
    existingGlobalHoursByFaculty,
    existingGlobalSubjectIdsByFaculty,
    defaultMaxSubjects = 2,
    adminOverrides = [],
  } = params;

  const activeFaculty = faculty.filter((f) => f.status === 'ACTIVE');
  const getFacMaxSubjects = (f: SchedulerFaculty) =>
    Number.isFinite(f.maxSubjects) && f.maxSubjects > 0 ? f.maxSubjects : defaultMaxSubjects;
  const getFacMaxWeekly = (f: SchedulerFaculty) =>
    Number.isFinite(f.maxWeeklyHours) && f.maxWeeklyHours > 0 ? f.maxWeeklyHours : 16;
  const getFacMaxDaily = (f: SchedulerFaculty) =>
    Number.isFinite(f.maxDailyHours) && f.maxDailyHours > 0 ? f.maxDailyHours : 4;

  // Track global hours and distinct subjects across ALL sections, semesters, and departments
  const facHours = new Map<number, number>(existingGlobalHoursByFaculty);
  const facSubjects = new Map<number, Set<number>>();
  if (existingGlobalSubjectIdsByFaculty) {
    existingGlobalSubjectIdsByFaculty.forEach((set, fid) => {
      facSubjects.set(fid, new Set(set));
    });
  }
  for (const a of existingAssignments) {
    if (a.sectionId !== sectionId || a.isLocked) {
      if (!facSubjects.has(a.facultyId)) facSubjects.set(a.facultyId, new Set());
      facSubjects.get(a.facultyId)!.add(a.subjectId);
    }
  }

  const getMinRequiredDailyBlock = (subj: SchedulerSubject, isLabOnly = false): number => {
    if (isLabOnly && subj.weeklyLabHours > 0) {
      return Math.min(subj.weeklyLabHours, Math.max(2, subj.consecutivePeriods || 2));
    }
    if (subj.weeklyLabHours > 0) {
      return Math.min(subj.weeklyLabHours, Math.max(2, subj.consecutivePeriods || 2));
    }
    return 1;
  };

  const evaluateCandidateBreaches = (
    f: SchedulerFaculty,
    subj: SchedulerSubject,
    hoursNeeded: number,
    isLabOnly = false
  ): string[] => {
    const breaches: string[] = [];
    const maxSubj = getFacMaxSubjects(f);
    const maxWeekly = getFacMaxWeekly(f);
    const maxDaily = getFacMaxDaily(f);
    const distinctSet = facSubjects.get(f.id) ?? new Set<number>();
    const currentHours = facHours.get(f.id) ?? 0;

    if (!distinctSet.has(subj.id) && distinctSet.size >= maxSubj) {
      breaches.push(`Subject limit (${distinctSet.size}/${maxSubj} subjects)`);
    }
    if (currentHours + hoursNeeded > maxWeekly) {
      breaches.push(`Weekly hour limit (${currentHours + hoursNeeded}/${maxWeekly} hrs)`);
    }
    const minBlock = getMinRequiredDailyBlock(subj, isLabOnly);
    if (minBlock > maxDaily || currentHours + hoursNeeded > maxDaily * 6) {
      breaches.push(`Daily hour limit (max ${maxDaily} hrs/day)`);
    }
    return breaches;
  };

  const buildOverrideCandidates = (
    subj: SchedulerSubject,
    hoursNeeded: number,
    excludeIds: Set<number> = new Set(),
    isLabOnly = false
  ): OverrideCandidate[] => {
    const pool = activeFaculty.filter(
      (f) => !excludeIds.has(f.id) && (f.departmentId === departmentId || f.crossDepartmentAllowed || (f.eligibleSubjectIds || []).includes(subj.id))
    );
    return pool
      .map((f) => {
        const distinctSet = facSubjects.get(f.id) ?? new Set<number>();
        const currentWeeklyHours = facHours.get(f.id) ?? 0;
        const breaches = evaluateCandidateBreaches(f, subj, hoursNeeded, isLabOnly);
        return {
          facultyId: f.id,
          facultyName: f.fullName,
          facultyCode: f.facultyCode,
          departmentId: f.departmentId,
          currentSubjects: distinctSet.size,
          maxSubjects: getFacMaxSubjects(f),
          currentWeeklyHours,
          maxWeeklyHours: getFacMaxWeekly(f),
          maxDailyHours: getFacMaxDaily(f),
          breaches,
        };
      })
      .sort((a, b) => {
        if (a.breaches.length !== b.breaches.length) return a.breaches.length - b.breaches.length;
        const aDept = a.departmentId === departmentId ? 0 : 1;
        const bDept = b.departmentId === departmentId ? 0 : 1;
        if (aDept !== bDept) return aDept - bDept;
        return a.currentWeeklyHours / Math.max(1, a.maxWeeklyHours) - b.currentWeeklyHours / Math.max(1, b.maxWeeklyHours);
      })
      .slice(0, 6);
  };

  // HARD-RULE PICKER: NEVER relaxes maxSubjects, maxWeeklyHours, or maxDailyHours
  const pickStrictFaculty = (
    subj: SchedulerSubject,
    hoursNeeded: number,
    excludeIds: Set<number> = new Set(),
    requireLabCapability = false
  ): { faculty: SchedulerFaculty; note?: string } | { faculty: null; reason: string; candidateOverrides: OverrideCandidate[] } => {
    const scoreSort = (list: SchedulerFaculty[]) =>
      [...list].sort((a, b) => {
        const aRatio = (facHours.get(a.id) ?? 0) / Math.max(1, getFacMaxWeekly(a));
        const bRatio = (facHours.get(b.id) ?? 0) / Math.max(1, getFacMaxWeekly(b));
        const aAlreadyTeaches = (facSubjects.get(a.id)?.has(subj.id) ? -0.25 : 0);
        const bAlreadyTeaches = (facSubjects.get(b.id)?.has(subj.id) ? -0.25 : 0);
        const deptBias = (a.departmentId === departmentId ? 0 : 0.15) - (b.departmentId === departmentId ? 0 : 0.15);
        return aRatio + aAlreadyTeaches + deptBias - (bRatio + bAlreadyTeaches);
      });

    const passesHardLimits = (f: SchedulerFaculty) =>
      evaluateCandidateBreaches(f, subj, hoursNeeded, requireLabCapability).length === 0;

    // Tier 1 (Strict): Explicitly eligible + dept/cross-dept + HARD limits (maxSubjects, maxWeeklyHours, maxDailyHours)
    const tier1 = activeFaculty.filter((f) => {
      if (excludeIds.has(f.id)) return false;
      if (!(f.eligibleSubjectIds || []).includes(subj.id)) return false;
      if (f.departmentId !== departmentId && !f.crossDepartmentAllowed) return false;
      return passesHardLimits(f);
    });
    if (tier1.length > 0) return { faculty: scoreSort(tier1)[0] };

    // Tier 2 (Strict): Same-department or cross-dept pool + HARD limits (maxSubjects, maxWeeklyHours, maxDailyHours)
    const tier2 = activeFaculty.filter((f) => {
      if (excludeIds.has(f.id)) return false;
      if (f.departmentId !== departmentId && !f.crossDepartmentAllowed) return false;
      if (requireLabCapability && f.labCapabilities.length === 0 && f.departmentId !== departmentId) return false;
      return passesHardLimits(f);
    });
    if (tier2.length > 0) {
      return {
        faculty: scoreSort(tier2)[0],
        note: 'Allocated from department faculty pool (within all hard limits)',
      };
    }

    // No faculty satisfies hard rules -> Diagnose exact cause & return UNASSIGNED
    const deptPool = activeFaculty.filter(
      (f) => !excludeIds.has(f.id) && (f.departmentId === departmentId || f.crossDepartmentAllowed || (f.eligibleSubjectIds || []).includes(subj.id))
    );
    const candidateOverrides = buildOverrideCandidates(subj, hoursNeeded, excludeIds, requireLabCapability);

    if (deptPool.length === 0) {
      return {
        faculty: null,
        reason: 'No active faculty member is available in this department or cross-department pool.',
        candidateOverrides,
      };
    }

    let blockedBySubjects = 0;
    let blockedByWeekly = 0;
    let blockedByDaily = 0;
    for (const f of deptPool) {
      const distinctSet = facSubjects.get(f.id) ?? new Set<number>();
      const curH = facHours.get(f.id) ?? 0;
      if (!distinctSet.has(subj.id) && distinctSet.size >= getFacMaxSubjects(f)) blockedBySubjects++;
      if (curH + hoursNeeded > getFacMaxWeekly(f)) blockedByWeekly++;
      const minBlock = getMinRequiredDailyBlock(subj, requireLabCapability);
      if (minBlock > getFacMaxDaily(f) || curH + hoursNeeded > getFacMaxDaily(f) * 6) blockedByDaily++;
    }

    const limitLabel = defaultMaxSubjects;
    let reason = `No faculty within the ${limitLabel}-subject limit`;
    if (blockedBySubjects > 0 && blockedByWeekly === 0 && blockedByDaily === 0) {
      reason = `No faculty within the ${limitLabel}-subject limit (${blockedBySubjects}/${deptPool.length} faculty already at max distinct subjects across campus).`;
    } else if (blockedBySubjects > 0 && (blockedByWeekly > 0 || blockedByDaily > 0)) {
      reason = `No faculty within the ${limitLabel}-subject limit or weekly/daily hour caps (${blockedBySubjects} at subject cap, ${blockedByWeekly} at weekly hour cap).`;
    } else if (blockedByWeekly > 0) {
      reason = `No faculty within max weekly hour limit for ${hoursNeeded}h/week (${blockedByWeekly}/${deptPool.length} at weekly hour cap).`;
    } else if (blockedByDaily > 0) {
      reason = `No faculty within max daily hour limit for this subject's block duration.`;
    }

    return { faculty: null, reason, candidateOverrides };
  };

  const defaultSuggestions = [
    'Add or choose another faculty member with available subject & hour capacity',
    'Enable cross-department eligibility or adjust faculty subject/hour limits if appropriate',
    'Apply an Admin Override with a documented reason (logged in Audit Log with a faculty warning badge)',
  ];

  const allocations: AllocationRecommendation[] = [];
  const unassignedSubjects: Array<{
    subjectId: number;
    subjectCode: string;
    subjectName: string;
    sectionId: number;
    requiredHours: number;
    reason: string;
    suggestions: string[];
    candidateOverrides: OverrideCandidate[];
  }> = [];
  const workloadWarnings: string[] = [];

  for (const subj of subjects) {
    const totalHours = subj.weeklyTheoryHours + subj.weeklyTutorialHours + subj.weeklyLabHours;
    if (totalHours <= 0) continue;

    // 1. Check explicit Admin Override passed for this run
    const overrideReq = adminOverrides.find(
      (o) =>
        o.subjectId === subj.id &&
        !o.isSecondary &&
        (o.sectionId == null || o.sectionId === sectionId) &&
        String(o.overrideReason || '').trim().length >= 5
    );
    if (overrideReq) {
      const overrideFac = activeFaculty.find((f) => f.id === overrideReq.facultyId);
      if (overrideFac) {
        const breaches = evaluateCandidateBreaches(overrideFac, subj, totalHours, false);
        facHours.set(overrideFac.id, (facHours.get(overrideFac.id) ?? 0) + totalHours);
        if (!facSubjects.has(overrideFac.id)) facSubjects.set(overrideFac.id, new Set());
        facSubjects.get(overrideFac.id)!.add(subj.id);

        let secondaryFac: SchedulerFaculty | null = null;
        if (subj.labBatchSplit && subj.weeklyLabHours > 0) {
          const secPick = pickStrictFaculty(subj, subj.weeklyLabHours, new Set([overrideFac.id]), true);
          if (secPick.faculty) {
            secondaryFac = secPick.faculty;
            facHours.set(secondaryFac.id, (facHours.get(secondaryFac.id) ?? 0) + subj.weeklyLabHours);
            if (!facSubjects.has(secondaryFac.id)) facSubjects.set(secondaryFac.id, new Set());
            facSubjects.get(secondaryFac.id)!.add(subj.id);
          }
        }

        if (breaches.length > 0) {
          workloadWarnings.push(
            `Admin override on ${overrideFac.fullName} for ${subj.code} (${breaches.join(', ')}): ${overrideReq.overrideReason.trim()}`
          );
        }

        allocations.push({
          subjectId: subj.id,
          subjectCode: subj.code,
          subjectName: subj.name,
          sectionId,
          labBatch: null,
          requiredHours: totalHours,
          assignedFacultyId: overrideFac.id,
          assignedFacultyName: overrideFac.fullName,
          secondaryFacultyId: secondaryFac?.id ?? null,
          secondaryFacultyName: secondaryFac?.fullName ?? null,
          isLocked: false,
          isOverride: breaches.length > 0,
          overrideReason: breaches.length > 0 ? overrideReq.overrideReason.trim() : null,
          status: 'ASSIGNED',
          reason: breaches.length > 0 ? `Admin override: ${overrideReq.overrideReason.trim()}` : 'Manually assigned via preview',
        });
        continue;
      }
    }

    // 2. Preserve locked assignment (including previously audited admin overrides)
    const locked = existingAssignments.find(
      (a) => a.sectionId === sectionId && a.subjectId === subj.id && a.isLocked
    );

    if (locked) {
      const f = activeFaculty.find((x) => x.id === locked.facultyId);
      facHours.set(locked.facultyId, (facHours.get(locked.facultyId) ?? 0) + totalHours);
      if (!facSubjects.has(locked.facultyId)) facSubjects.set(locked.facultyId, new Set());
      facSubjects.get(locked.facultyId)!.add(subj.id);

      let secondaryFac: SchedulerFaculty | null = null;
      if (subj.labBatchSplit && subj.weeklyLabHours > 0) {
        const secPick = pickStrictFaculty(subj, subj.weeklyLabHours, new Set([locked.facultyId]), true);
        if (secPick.faculty) {
          secondaryFac = secPick.faculty;
          facHours.set(secondaryFac.id, (facHours.get(secondaryFac.id) ?? 0) + subj.weeklyLabHours);
          if (!facSubjects.has(secondaryFac.id)) facSubjects.set(secondaryFac.id, new Set());
          facSubjects.get(secondaryFac.id)!.add(subj.id);
        }
      }

      allocations.push({
        subjectId: subj.id,
        subjectCode: subj.code,
        subjectName: subj.name,
        sectionId,
        labBatch: locked.labBatch,
        requiredHours: totalHours,
        assignedFacultyId: locked.facultyId,
        assignedFacultyName: f?.fullName ?? 'Assigned Faculty',
        secondaryFacultyId: secondaryFac?.id ?? null,
        secondaryFacultyName: secondaryFac?.fullName ?? null,
        isLocked: true,
        isOverride: Boolean(locked.isOverride),
        overrideReason: locked.overrideReason ?? null,
        status: 'LOCKED',
      });
      continue;
    }

    // 3. Strict automatic allocation (NO relaxation of maxSubjects or maxWeeklyHours)
    const picked = pickStrictFaculty(subj, totalHours);
    if (!picked.faculty) {
      allocations.push({
        subjectId: subj.id,
        subjectCode: subj.code,
        subjectName: subj.name,
        sectionId,
        labBatch: null,
        requiredHours: totalHours,
        assignedFacultyId: null,
        assignedFacultyName: null,
        isLocked: false,
        status: 'UNASSIGNED',
        reason: picked.reason,
        suggestions: defaultSuggestions,
        candidateOverrides: picked.candidateOverrides,
      });
      unassignedSubjects.push({
        subjectId: subj.id,
        subjectCode: subj.code,
        subjectName: subj.name,
        sectionId,
        requiredHours: totalHours,
        reason: picked.reason,
        suggestions: defaultSuggestions,
        candidateOverrides: picked.candidateOverrides,
      });
      continue;
    }

    const chosen = picked.faculty;
    facHours.set(chosen.id, (facHours.get(chosen.id) ?? 0) + totalHours);
    if (!facSubjects.has(chosen.id)) facSubjects.set(chosen.id, new Set());
    facSubjects.get(chosen.id)!.add(subj.id);

    // Pick a secondary lab faculty when lab batches split (also strictly respecting hard limits)
    let secondaryFac: SchedulerFaculty | null = null;
    if (subj.labBatchSplit && subj.weeklyLabHours > 0) {
      const secPick = pickStrictFaculty(subj, subj.weeklyLabHours, new Set([chosen.id]), true);
      if (secPick.faculty) {
        secondaryFac = secPick.faculty;
        facHours.set(secondaryFac.id, (facHours.get(secondaryFac.id) ?? 0) + subj.weeklyLabHours);
        if (!facSubjects.has(secondaryFac.id)) facSubjects.set(secondaryFac.id, new Set());
        facSubjects.get(secondaryFac.id)!.add(subj.id);
      }
    }

    allocations.push({
      subjectId: subj.id,
      subjectCode: subj.code,
      subjectName: subj.name,
      sectionId,
      labBatch: null,
      requiredHours: totalHours,
      assignedFacultyId: chosen.id,
      assignedFacultyName: chosen.fullName,
      secondaryFacultyId: secondaryFac?.id ?? null,
      secondaryFacultyName: secondaryFac?.fullName ?? null,
      isLocked: false,
      isOverride: false,
      overrideReason: null,
      status: 'ASSIGNED',
      reason: picked.note,
    });
  }

  for (const f of activeFaculty) {
    const h = facHours.get(f.id) ?? 0;
    const maxW = getFacMaxWeekly(f);
    const maxS = getFacMaxSubjects(f);
    const subjCount = facSubjects.get(f.id)?.size ?? 0;
    if (subjCount > maxS) {
      workloadWarnings.push(`${f.fullName} exceeds max distinct subjects (${subjCount}/${maxS} subjects — admin override active).`);
    }
    if (h > maxW) {
      workloadWarnings.push(`${f.fullName} exceeds max weekly load (${h}/${maxW} hrs — admin override active).`);
    } else if (h >= maxW - 1 && h > 0) {
      workloadWarnings.push(`${f.fullName} is near full weekly capacity (${h}/${maxW} hrs).`);
    }
  }

  return { allocations, unassignedSubjects, workloadWarnings };
}

function getSlotSpanIndices(slotIndex: number, durationSlots: number, slots: TimingSlotDef[]): number[] {
  const result: number[] = [];
  let cursor = slotIndex;
  while (result.length < durationSlots && cursor < slots.length) {
    const slotDef = slots.find((s) => s.index === cursor);
    if (slotDef && !slotDef.isBreak) {
      result.push(cursor);
    }
    cursor += 1;
  }
  return result;
}

export function detectConflicts(
  entries: SchedulerEntry[],
  slotsByGroup: Map<string, TimingSlotDef[]>,
  sectionGroupMap: Map<number, string>,
  facultyMap: Map<number, SchedulerFaculty>,
  roomMap: Map<number, SchedulerRoom>,
  sectionSizeMap: Map<number, number>,
  buildingTravelTimeMinutes = 10,
  extra?: {
    subjectMap?: Map<number, { id: number; code: string; name: string; requiredRoomType?: string }>;
    sectionBatchCountMap?: Map<number, number>;
    sectionLabelMap?: Map<number, string>;
    existingFacultyAssignmentSubjects?: Map<number, Set<number>>;
    defaultMaxSubjects?: number;
  }
): ConflictItem[] {
  const conflicts: ConflictItem[] = [];
  const active = entries.filter((e) => !e.isCancelled);
  const normBldg = (b?: string | null) => String(b || '').trim().toLowerCase();
  const subjectMap = extra?.subjectMap;
  const sectionBatchCountMap = extra?.sectionBatchCountMap;
  const sectionLabelMap = extra?.sectionLabelMap;
  const defaultMaxSubjects = extra?.defaultMaxSubjects ?? 2;

  const overlaps = (a: SchedulerEntry, b: SchedulerEntry) => {
    if (a.dayOfWeek !== b.dayOfWeek) return false;
    // Dated exam/event entries only collide with entries on the exact same specificDate
    if (a.specificDate && b.specificDate && a.specificDate !== b.specificDate) return false;
    // Dated exam/event overrides regular recurring classes for that single date rather than creating a permanent clash
    if ((a.specificDate && !b.specificDate) || (!a.specificDate && b.specificDate)) return false;
    return toMin(a.startTime) < toMin(b.endTime) && toMin(b.startTime) < toMin(a.endTime);
  };

  // Track faculty workload totals across recurring timetable entries
  const facWeeklyHours = new Map<number, { hours: number; entryIds: number[] }>();
  const facDailyHours = new Map<string, { facId: number; day: string; hours: number; entryIds: number[] }>();
  const facDistinctSubjects = new Map<number, { subjects: Set<number>; entryIds: number[] }>();

  // Seed distinct subjects from faculty_assignments if provided
  if (extra?.existingFacultyAssignmentSubjects) {
    extra.existingFacultyAssignmentSubjects.forEach((subjSet, facId) => {
      if (subjSet.size > 0) {
        facDistinctSubjects.set(facId, { subjects: new Set(subjSet), entryIds: [] });
      }
    });
  }

  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    const group = sectionGroupMap.get(a.sectionId) || 'B';
    const slots = slotsByGroup.get(group) || [];
    const slotDef = slots.find((s) => s.index === a.slotIndex);
    const secLabel = sectionLabelMap?.get(a.sectionId) || `Section #${a.sectionId}`;

    // Accumulate faculty workload for recurring classes
    if (a.facultyId && !a.specificDate) {
      const dur = Math.max(1, a.durationSlots || 1);
      const wRec = facWeeklyHours.get(a.facultyId) || { hours: 0, entryIds: [] };
      wRec.hours += dur;
      if (a.id) wRec.entryIds.push(a.id);
      facWeeklyHours.set(a.facultyId, wRec);

      const dKey = `${a.facultyId}:${a.dayOfWeek}`;
      const dRec = facDailyHours.get(dKey) || { facId: a.facultyId, day: a.dayOfWeek, hours: 0, entryIds: [] };
      dRec.hours += dur;
      if (a.id) dRec.entryIds.push(a.id);
      facDailyHours.set(dKey, dRec);

      if (a.subjectId) {
        const sRec = facDistinctSubjects.get(a.facultyId) || { subjects: new Set<number>(), entryIds: [] };
        sRec.subjects.add(a.subjectId);
        if (a.id) sRec.entryIds.push(a.id);
        facDistinctSubjects.set(a.facultyId, sRec);
      }
    }

    // Check break overlap (start slot or spanned slots)
    if (slotDef?.isBreak) {
      conflicts.push({
        severity: 'ERROR',
        code: 'BREAK_OVERLAP',
        message: `${a.title} (${secLabel}) on ${a.dayOfWeek} overlaps configured ${slotDef.label} (${slotDef.startTime}–${slotDef.endTime}).`,
        dayOfWeek: a.dayOfWeek,
        slotIndex: a.slotIndex,
        entryIds: a.id ? [a.id] : [],
        overridable: false,
      });
    } else if (a.durationSlots > 1) {
      for (let k = 1; k < a.durationSlots; k++) {
        const spanned = slots.find((s) => s.index === a.slotIndex + k);
        if (!spanned) {
          conflicts.push({
            severity: 'ERROR',
            code: 'BREAK_OVERLAP',
            message: `${a.title} (${secLabel}) on ${a.dayOfWeek} extends beyond the configured teaching day (slot #${a.slotIndex + k} does not exist).`,
            dayOfWeek: a.dayOfWeek,
            slotIndex: a.slotIndex,
            entryIds: a.id ? [a.id] : [],
            overridable: false,
          });
          break;
        }
        if (spanned.isBreak) {
          conflicts.push({
            severity: 'ERROR',
            code: 'BREAK_OVERLAP',
            message: `${a.title} (${secLabel}) on ${a.dayOfWeek} spans across ${spanned.label} (${spanned.startTime}–${spanned.endTime}).`,
            dayOfWeek: a.dayOfWeek,
            slotIndex: spanned.index,
            entryIds: a.id ? [a.id] : [],
            overridable: false,
          });
        }
      }
    }

    // Hard Room Type & Room Capacity checks
    if (a.roomId) {
      const room = roomMap.get(a.roomId);
      if (room) {
        const subj = a.subjectId ? subjectMap?.get(a.subjectId) : undefined;
        const typeCheck = isRoomTypeCompatible(a.entryType, subj?.requiredRoomType, room.roomType);
        if (!typeCheck.ok) {
          conflicts.push({
            severity: 'ERROR',
            code: 'ROOM_TYPE_MISMATCH',
            message: `Room ${room.roomNumber} (${room.roomType.replace(/_/g, ' ')}) is incompatible with ${a.title} (${a.entryType}): ${typeCheck.reason}`,
            dayOfWeek: a.dayOfWeek,
            slotIndex: a.slotIndex,
            entryIds: a.id ? [a.id] : [],
            roomId: room.id,
            overridable: false,
          });
        }

        const secSize = sectionSizeMap.get(a.sectionId) ?? 60;
        const batchCount = sectionBatchCountMap?.get(a.sectionId) ?? 2;
        const needed = getRequiredRoomCapacity(secSize, a.labBatch, batchCount);
        if (room.capacity < needed) {
          const scopeLabel = a.labBatch ? `Batch ${a.labBatch} size (${needed})` : `section size (${needed})`;
          conflicts.push({
            severity: 'ERROR',
            code: 'ROOM_CAPACITY',
            message: `Room ${room.roomNumber} capacity (${room.capacity}) is too small for ${a.title} ${scopeLabel}.`,
            dayOfWeek: a.dayOfWeek,
            slotIndex: a.slotIndex,
            entryIds: a.id ? [a.id] : [],
            roomId: room.id,
            overridable: false,
          });
        }
      }
    }

    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      const secLabelB = sectionLabelMap?.get(b.sectionId) || `Section #${b.sectionId}`;
      if (overlaps(a, b)) {
        // 1. Faculty double booking (across ALL sections, semesters, departments & Group A/B!)
        if (a.facultyId && b.facultyId && a.facultyId === b.facultyId) {
          const fac = facultyMap.get(a.facultyId);
          conflicts.push({
            severity: 'ERROR',
            code: 'FACULTY_CLASH',
            message: `${fac?.fullName ?? `Faculty #${a.facultyId}`} is double-booked on ${a.dayOfWeek}: "${a.title}" (${secLabel}, ${a.startTime}–${a.endTime}) clashes with "${b.title}" (${secLabelB}, ${b.startTime}–${b.endTime}).`,
            dayOfWeek: a.dayOfWeek,
            slotIndex: a.slotIndex,
            entryIds: [a.id, b.id].filter(Boolean) as number[],
            facultyId: a.facultyId,
            overridable: false,
          });
        }

        // 2. Room double booking
        if (a.roomId && b.roomId && a.roomId === b.roomId) {
          const room = roomMap.get(a.roomId);
          conflicts.push({
            severity: 'ERROR',
            code: 'ROOM_CLASH',
            message: `Room ${room?.roomNumber ?? `#${a.roomId}`} is double-booked on ${a.dayOfWeek}: "${a.title}" (${secLabel}, ${a.startTime}–${a.endTime}) clashes with "${b.title}" (${secLabelB}, ${b.startTime}–${b.endTime}).`,
            dayOfWeek: a.dayOfWeek,
            slotIndex: a.slotIndex,
            entryIds: [a.id, b.id].filter(Boolean) as number[],
            roomId: a.roomId,
            overridable: false,
          });
        }

        // 3. Section / Lab batch double booking
        if (a.sectionId === b.sectionId) {
          const bothDifferentBatches = Boolean(a.labBatch && b.labBatch && a.labBatch !== b.labBatch);
          if (!bothDifferentBatches) {
            conflicts.push({
              severity: 'ERROR',
              code: 'SECTION_CLASH',
              message: `${secLabel} has overlapping classes on ${a.dayOfWeek}: "${a.title}" (${a.startTime}–${a.endTime}) & "${b.title}" (${b.startTime}–${b.endTime}).`,
              dayOfWeek: a.dayOfWeek,
              slotIndex: a.slotIndex,
              entryIds: [a.id, b.id].filter(Boolean) as number[],
              overridable: false,
            });
          }
        }
        continue;
      }

      // 4. Inter-building travel time check for back-to-back classes in different buildings
      if (
        buildingTravelTimeMinutes > 0 &&
        a.dayOfWeek === b.dayOfWeek &&
        !a.specificDate &&
        !b.specificDate &&
        a.roomId &&
        b.roomId
      ) {
        const roomA = roomMap.get(a.roomId);
        const roomB = roomMap.get(b.roomId);
        const bldgA = normBldg(roomA?.building);
        const bldgB = normBldg(roomB?.building);
        if (roomA && roomB && bldgA && bldgB && bldgA !== bldgB) {
          const aStart = toMin(a.startTime);
          const aEnd = toMin(a.endTime);
          const bStart = toMin(b.startTime);
          const bEnd = toMin(b.endTime);
          const first = aEnd <= bStart ? { e: a, r: roomA } : bEnd <= aStart ? { e: b, r: roomB } : null;
          const second = aEnd <= bStart ? { e: b, r: roomB } : bEnd <= aStart ? { e: a, r: roomA } : null;
          if (first && second) {
            const gapMin = toMin(second.e.startTime) - toMin(first.e.endTime);
            if (gapMin >= 0 && gapMin < buildingTravelTimeMinutes) {
              const sameSection =
                a.sectionId === b.sectionId &&
                !(a.labBatch && b.labBatch && a.labBatch !== b.labBatch);
              if (sameSection) {
                conflicts.push({
                  severity: 'WARNING',
                  code: 'BUILDING_TRAVEL_GAP',
                  message: `${secLabel} has back-to-back classes in different buildings on ${a.dayOfWeek}: "${first.e.title}" (${first.r.roomNumber}, ${first.r.building}, ends ${first.e.endTime}) → "${second.e.title}" (${second.r.roomNumber}, ${second.r.building}, starts ${second.e.startTime}). Gap is ${gapMin} min (requires ${buildingTravelTimeMinutes} min travel time).`,
                  dayOfWeek: a.dayOfWeek,
                  slotIndex: second.e.slotIndex,
                  entryIds: [first.e.id, second.e.id].filter(Boolean) as number[],
                  overridable: true,
                });
              }
              if (a.facultyId && b.facultyId && a.facultyId === b.facultyId) {
                const fac = facultyMap.get(a.facultyId);
                conflicts.push({
                  severity: 'WARNING',
                  code: 'BUILDING_TRAVEL_GAP',
                  message: `${fac?.fullName ?? `Faculty #${a.facultyId}`} has back-to-back classes in different buildings on ${a.dayOfWeek}: ${first.r.roomNumber} (${first.r.building}, ends ${first.e.endTime}) → ${second.r.roomNumber} (${second.r.building}, starts ${second.e.startTime}). Gap is ${gapMin} min (requires ${buildingTravelTimeMinutes} min travel time).`,
                  dayOfWeek: a.dayOfWeek,
                  slotIndex: second.e.slotIndex,
                  entryIds: [first.e.id, second.e.id].filter(Boolean) as number[],
                  overridable: true,
                });
              }
            }
          }
        }
      }
    }
  }

  // 5. Faculty max distinct subjects, max weekly hours, and max daily hours violations
  facDistinctSubjects.forEach((rec, facId) => {
    const fac = facultyMap.get(facId);
    if (!fac) return;
    const maxS = fac.maxSubjects > 0 ? fac.maxSubjects : defaultMaxSubjects;
    if (rec.subjects.size > maxS) {
      conflicts.push({
        severity: 'ERROR',
        code: 'FACULTY_MAX_SUBJECTS',
        message: `${fac.fullName} is assigned ${rec.subjects.size} distinct subjects across campus (hard limit: ${maxS}).`,
        entryIds: rec.entryIds,
        facultyId: facId,
        overridable: true,
      });
    }
  });

  facWeeklyHours.forEach((rec, facId) => {
    const fac = facultyMap.get(facId);
    if (!fac) return;
    const maxW = fac.maxWeeklyHours > 0 ? fac.maxWeeklyHours : 16;
    if (rec.hours > maxW) {
      conflicts.push({
        severity: 'ERROR',
        code: 'FACULTY_OVERLOAD',
        message: `${fac.fullName} has ${rec.hours} weekly hours scheduled (hard limit: ${maxW} hrs/week).`,
        entryIds: rec.entryIds,
        facultyId: facId,
        overridable: true,
      });
    }
  });

  facDailyHours.forEach((rec) => {
    const fac = facultyMap.get(rec.facId);
    if (!fac) return;
    const maxD = fac.maxDailyHours > 0 ? fac.maxDailyHours : 4;
    if (rec.hours > maxD) {
      conflicts.push({
        severity: 'ERROR',
        code: 'FACULTY_DAILY_LIMIT',
        message: `${fac.fullName} has ${rec.hours} hours on ${rec.day} (hard daily limit: ${maxD} hrs/day).`,
        dayOfWeek: rec.day,
        entryIds: rec.entryIds,
        facultyId: rec.facId,
        overridable: true,
      });
    }
  });

  return conflicts;
}

export function validateTimetablePlacement(params: {
  candidate: SchedulerEntry;
  allEntries: SchedulerEntry[];
  slotsByGroup: Map<string, TimingSlotDef[]>;
  sectionGroupMap: Map<number, string>;
  facultyMap: Map<number, SchedulerFaculty>;
  roomMap: Map<number, SchedulerRoom>;
  sectionSizeMap: Map<number, number>;
  sectionBatchCountMap?: Map<number, number>;
  sectionLabelMap?: Map<number, string>;
  subjectMap?: Map<number, { id: number; code: string; name: string; requiredRoomType?: string }>;
  existingFacultyAssignmentSubjects?: Map<number, Set<number>>;
  datedExams?: Array<{
    id: number;
    title: string;
    examDate: string;
    startTime: string;
    endTime: string;
    roomId: number | null;
    invigilatorFacultyId: number | null;
    status?: string | null;
    seatAllocations?: Array<{ roomId?: number; invigilatorId?: number | null }>;
  }>;
  datedEvents?: Array<{
    id: number;
    title: string;
    eventDate: string;
    startTime: string;
    endTime: string;
    venue?: string | null;
    status?: string | null;
  }>;
  defaultMaxSubjects?: number;
  buildingTravelTimeMinutes?: number;
}): {
  hardConflicts: ConflictItem[];
  workloadViolations: ConflictItem[];
  warnings: ConflictItem[];
  allConflicts: ConflictItem[];
} {
  const {
    candidate,
    allEntries,
    slotsByGroup,
    sectionGroupMap,
    facultyMap,
    roomMap,
    sectionSizeMap,
    sectionBatchCountMap,
    sectionLabelMap,
    subjectMap,
    existingFacultyAssignmentSubjects,
    datedExams = [],
    datedEvents = [],
    defaultMaxSubjects = 2,
    buildingTravelTimeMinutes = 10,
  } = params;

  const tempId = candidate.id ?? -999999;
  const candidateWithId: SchedulerEntry = { ...candidate, id: tempId };
  const others = allEntries.filter((e) => !e.isCancelled && (candidate.id == null || e.id !== candidate.id));
  const combined = [...others, candidateWithId];

  const rawConflicts = detectConflicts(
    combined,
    slotsByGroup,
    sectionGroupMap,
    facultyMap,
    roomMap,
    sectionSizeMap,
    buildingTravelTimeMinutes,
    { subjectMap, sectionBatchCountMap, sectionLabelMap, defaultMaxSubjects }
  ).filter((c) => !c.entryIds?.length || c.entryIds.includes(tempId));

  const hardConflicts: ConflictItem[] = [];
  const workloadViolations: ConflictItem[] = [];
  const warnings: ConflictItem[] = [];

  for (const c of rawConflicts) {
    if (c.severity === 'WARNING') {
      warnings.push(c);
    } else if (isWorkloadViolationCode(c.code)) {
      workloadViolations.push(c);
    } else {
      hardConflicts.push(c);
    }
  }

  // Also check global distinct subjects combining existing facultyAssignments + timetable entries for candidate's faculty
  if (candidate.facultyId && candidate.subjectId && existingFacultyAssignmentSubjects && !candidate.specificDate) {
    const fac = facultyMap.get(candidate.facultyId);
    if (fac) {
      const maxS = fac.maxSubjects > 0 ? fac.maxSubjects : defaultMaxSubjects;
      const globalSet = new Set<number>(existingFacultyAssignmentSubjects.get(candidate.facultyId) ?? []);
      for (const e of combined) {
        if (!e.isCancelled && !e.specificDate && e.facultyId === candidate.facultyId && e.subjectId) {
          globalSet.add(e.subjectId);
        }
      }
      if (globalSet.size > maxS && !workloadViolations.some((w) => w.code === 'FACULTY_MAX_SUBJECTS')) {
        workloadViolations.push({
          severity: 'ERROR',
          code: 'FACULTY_MAX_SUBJECTS',
          message: `${fac.fullName} would have ${globalSet.size} distinct subjects across campus (hard limit: ${maxS}).`,
          entryIds: [tempId],
          overridable: true,
        });
      }
    }
  }

  // Check clashes against dated Exams (if candidate has a specificDate, check exact date; if recurring, check active upcoming exams if invigilator/room matches on same specificDate)
  if (candidate.specificDate) {
    const cDate = candidate.specificDate;
    for (const ex of datedExams) {
      if (ex.status === 'CANCELLED' || ex.examDate !== cDate) continue;
      if (!timesOverlapMinutes(candidate.startTime, candidate.endTime, ex.startTime, ex.endTime)) continue;
      const examRoomIds = new Set<number>();
      const examInvigIds = new Set<number>();
      if (ex.roomId) examRoomIds.add(ex.roomId);
      if (ex.invigilatorFacultyId) examInvigIds.add(ex.invigilatorFacultyId);
      for (const sa of ex.seatAllocations || []) {
        if (sa.roomId) examRoomIds.add(sa.roomId);
        if (sa.invigilatorId) examInvigIds.add(sa.invigilatorId);
      }
      if (candidate.facultyId && examInvigIds.has(candidate.facultyId)) {
        const fac = facultyMap.get(candidate.facultyId);
        hardConflicts.push({
          severity: 'ERROR',
          code: 'EXAM_CLASH',
          message: `${fac?.fullName ?? `Faculty #${candidate.facultyId}`} is invigilating exam "${ex.title}" on ${cDate} (${ex.startTime}–${ex.endTime}).`,
          dayOfWeek: candidate.dayOfWeek,
          slotIndex: candidate.slotIndex,
          entryIds: [tempId],
          overridable: false,
        });
      }
      if (candidate.roomId && examRoomIds.has(candidate.roomId)) {
        const room = roomMap.get(candidate.roomId);
        hardConflicts.push({
          severity: 'ERROR',
          code: 'EXAM_CLASH',
          message: `Room ${room?.roomNumber ?? `#${candidate.roomId}`} is allocated to exam "${ex.title}" on ${cDate} (${ex.startTime}–${ex.endTime}).`,
          dayOfWeek: candidate.dayOfWeek,
          slotIndex: candidate.slotIndex,
          entryIds: [tempId],
          overridable: false,
        });
      }
    }

    // Check clashes against dated Events
    const candRoom = candidate.roomId ? roomMap.get(candidate.roomId) : undefined;
    for (const ev of datedEvents) {
      if (ev.status === 'CANCELLED' || ev.eventDate !== cDate) continue;
      if (!timesOverlapMinutes(candidate.startTime, candidate.endTime, ev.startTime, ev.endTime)) continue;
      if (candRoom && ev.venue && ev.venue.toLowerCase().includes(candRoom.roomNumber.toLowerCase())) {
        hardConflicts.push({
          severity: 'ERROR',
          code: 'EVENT_CLASH',
          message: `Room ${candRoom.roomNumber} is booked for event "${ev.title}" on ${cDate} (${ev.startTime}–${ev.endTime}).`,
          dayOfWeek: candidate.dayOfWeek,
          slotIndex: candidate.slotIndex,
          entryIds: [tempId],
          overridable: false,
        });
      }
    }
  }

  return {
    hardConflicts,
    workloadViolations,
    warnings,
    allConflicts: [...hardConflicts, ...workloadViolations, ...warnings],
  };
}

export function generateConstrainedTimetable(params: {
  section: { id: number; departmentId: number; semester: number; name: string; timingGroup: string; studentCount: number; labBatches: string[]; homeRoomId?: number | null };
  timingSlots: TimingSlotDef[];
  workingDays: string[];
  saturdayEnabled: boolean;
  saturdayEndTime: string;
  subjects: SchedulerSubject[];
  faculty: SchedulerFaculty[];
  rooms: SchedulerRoom[];
  allocations: AllocationRecommendation[];
  lockedEntries: SchedulerEntry[];
  externalEntries: SchedulerEntry[];
  allSlotsByGroup?: Map<string, TimingSlotDef[]>;
  allSectionGroupMap?: Map<number, string>;
  allSectionSizeMap?: Map<number, number>;
  allSectionBatchCountMap?: Map<number, number>;
  allSectionLabelMap?: Map<number, string>;
  subjectMap?: Map<number, { id: number; code: string; name: string; requiredRoomType?: string }>;
  homeBuilding?: string | null;
  buildingTravelTimeMinutes?: number;
  defaultMaxSubjects?: number;
  overriddenFacultyIds?: Set<number>;
  seed?: number;
}): {
  entries: SchedulerEntry[];
  unscheduled: Array<{ subjectCode: string; subjectName: string; kind: string; remainingHours: number; reason: string }>;
  conflicts: ConflictItem[];
  qualityScore: number;
  metrics: {
    totalRequiredHours: number;
    scheduledHours: number;
    studentGapCount: number;
    facultyGapCount: number;
    dailyDistribution: Record<string, number>;
  };
} {
  const {
    section,
    timingSlots,
    workingDays,
    saturdayEnabled,
    saturdayEndTime,
    subjects,
    faculty,
    rooms,
    allocations,
    lockedEntries,
    externalEntries,
    allSlotsByGroup,
    allSectionGroupMap,
    allSectionSizeMap,
    allSectionBatchCountMap,
    allSectionLabelMap,
    subjectMap: extraSubjectMap,
    homeBuilding = null,
    buildingTravelTimeMinutes = 10,
    defaultMaxSubjects = 2,
    overriddenFacultyIds = new Set<number>(),
    seed = 0,
  } = params;

  const satLimitMin = toMin(saturdayEndTime || '13:30');
  const baseValidDays = saturdayEnabled ? workingDays : workingDays.filter((d) => d !== 'SAT');
  const weekdays = baseValidDays.filter((d) => d !== 'SAT');
  const rotatedWeekdays =
    seed > 0 && weekdays.length > 1
      ? [...weekdays.slice(seed % weekdays.length), ...weekdays.slice(0, seed % weekdays.length)]
      : weekdays;
  const validDays = baseValidDays.includes('SAT') ? [...rotatedWeekdays, 'SAT'] : rotatedWeekdays;
  const seedJitter = (subjId: number, dayStr: string, slotIdx: number): number => {
    if (!seed) return 0;
    let h = (seed * 2654435761 + subjId * 40503 + slotIdx * 97 + dayStr.charCodeAt(0) * 31) >>> 0;
    h = ((h ^ (h >>> 16)) * 0x45d9f3b) >>> 0;
    return (h % 21) - 10;
  };
  const teachableSlots = timingSlots.filter((s) => !s.isBreak).sort((a, b) => a.index - b.index);
  const facultyById = new Map(faculty.map((f) => [f.id, f]));
  const allocBySubj = new Map(allocations.map((a) => [a.subjectId, a]));
  const batches = section.labBatches?.length >= 2 ? section.labBatches : ['B1', 'B2'];
  const activeBatchCount = Math.max(2, batches.length);

  // Also allow explicit override faculty from allocations with isOverride=true
  const effectiveOverriddenFacIds = new Set<number>(overriddenFacultyIds);
  for (const a of allocations) {
    if (a.isOverride && a.assignedFacultyId) {
      effectiveOverriddenFacIds.add(a.assignedFacultyId);
    }
  }

  // Start with locked entries for this section
  const placed: SchedulerEntry[] = lockedEntries.map((e) => ({ ...e, isLocked: true }));

  const isFacultyAvailableForSlot = (fac: SchedulerFaculty | undefined, day: string, slot: TimingSlotDef): boolean => {
    if (!fac?.availability) return true;
    const avail = fac.availability[day];
    if (!avail || avail.length === 0) return true;
    if (day !== 'SAT' && avail.length >= 6) return true;
    if (day === 'SAT' && avail.length >= 3 && toMin(slot.endTime) <= satLimitMin) return true;
    return avail.includes(slot.index);
  };

  const isTimeFreeFor = (
    day: string,
    startTime: string,
    endTime: string,
    check: { facultyId?: number | null; roomId?: number | null; sectionId?: number; labBatch?: string | null }
  ): boolean => {
    const s1 = toMin(startTime);
    const e1 = toMin(endTime);
    const allCurrent = [...externalEntries, ...placed].filter((e) => !e.isCancelled && !e.specificDate && e.dayOfWeek === day);
    for (const existing of allCurrent) {
      const s2 = toMin(existing.startTime);
      const e2 = toMin(existing.endTime);
      if (!(s1 < e2 && s2 < e1)) continue;

      if (check.facultyId && existing.facultyId === check.facultyId) return false;
      if (check.roomId && existing.roomId === check.roomId) return false;
      if (check.sectionId && existing.sectionId === check.sectionId) {
        const diffBatches = Boolean(check.labBatch && existing.labBatch && check.labBatch !== existing.labBatch);
        if (!diffBatches) return false;
      }
    }
    return true;
  };

  const getFacultyDailyHours = (facId: number | null, day: string): number => {
    if (!facId) return 0;
    return [...externalEntries, ...placed]
      .filter((e) => !e.isCancelled && !e.specificDate && e.dayOfWeek === day && e.facultyId === facId)
      .reduce((acc, e) => acc + Math.max(1, e.durationSlots || 1), 0);
  };

  const getFacultyWeeklyHours = (facId: number | null): number => {
    if (!facId) return 0;
    return [...externalEntries, ...placed]
      .filter((e) => !e.isCancelled && !e.specificDate && e.facultyId === facId)
      .reduce((acc, e) => acc + Math.max(1, e.durationSlots || 1), 0);
  };

  const exceedsFacultyHardCaps = (facId: number | null, day: string, addHours: number): boolean => {
    if (!facId) return false;
    if (effectiveOverriddenFacIds.has(facId)) return false;
    const fac = facultyById.get(facId);
    if (!fac) return false;
    const maxD = fac.maxDailyHours > 0 ? fac.maxDailyHours : 4;
    const maxW = fac.maxWeeklyHours > 0 ? fac.maxWeeklyHours : 16;
    if (getFacultyDailyHours(facId, day) + addHours > maxD) return true;
    if (getFacultyWeeklyHours(facId) + addHours > maxW) return true;
    return false;
  };

  const getDayOccupiedSlots = (day: string): Set<number> => {
    const set = new Set<number>();
    for (const e of placed) {
      if (e.dayOfWeek !== day || e.isCancelled) continue;
      for (const idx of getSlotSpanIndices(e.slotIndex, e.durationSlots, timingSlots)) {
        set.add(idx);
      }
    }
    return set;
  };

  const getContiguousBlock = (day: string, startSlotIdx: number, durationSlots: number): TimingSlotDef[] | null => {
    const contiguous: TimingSlotDef[] = [];
    for (let k = 0; k < durationSlots; k++) {
      const candidateSlot = timingSlots.find((s) => s.index === startSlotIdx + k);
      if (!candidateSlot || candidateSlot.isBreak) return null;
      if (day === 'SAT' && toMin(candidateSlot.endTime) > satLimitMin) return null;
      contiguous.push(candidateSlot);
    }
    return contiguous.length === durationSlots ? contiguous : null;
  };

  // STRICT room matching: ONLY active, AVAILABLE classrooms, labs, and seminar halls.
  // Labs ONLY get LAB rooms, Theory/Tutorial ONLY get CLASSROOM/SEMINAR_HALL, capacity >= needed.
  const getMatchingRooms = (entryType: string, requiredRoomType: string, neededCapacity: number): SchedulerRoom[] => {
    const compatible = rooms.filter(
      (r) =>
        isRoomAutoSchedulable(r) &&
        r.capacity >= neededCapacity &&
        isRoomTypeCompatible(entryType, requiredRoomType, r.roomType).ok
    );
    const exact = compatible.filter((r) => r.roomType === requiredRoomType);
    const pool = exact.length > 0 ? exact : compatible;

    const normHome = String(homeBuilding || '').trim().toLowerCase();
    return [...pool].sort((a, b) => {
      if (normHome) {
        const aHome = String(a.building || '').trim().toLowerCase() === normHome ? 0 : 1;
        const bHome = String(b.building || '').trim().toLowerCase() === normHome ? 0 : 1;
        if (aHome !== bHome) return aHome - bHome;
      }
      const aDept = a.departmentId === section.departmentId ? 0 : 1;
      const bDept = b.departmentId === section.departmentId ? 0 : 1;
      if (aDept !== bDept) return aDept - bDept;
      return a.capacity - b.capacity;
    });
  };

  const describeMissingRoom = (entryType: string, requiredRoomType: string, neededCapacity: number, isBatch: boolean): string => {
    const typeMatched = rooms.filter(
      (r) => isRoomAutoSchedulable(r) && isRoomTypeCompatible(entryType, requiredRoomType, r.roomType).ok
    );
    const typeLabel = entryType === 'LAB' ? (isLabSpaceType(requiredRoomType) ? getSpaceTypeLabel(requiredRoomType) : 'LAB') : 'CLASSROOM / SEMINAR HALL';
    if (typeMatched.length === 0) {
      return `No active, available ${typeLabel} exists in the campus room directory.`;
    }
    const maxCap = Math.max(...typeMatched.map((r) => r.capacity));
    return `No active, available ${typeLabel} has capacity >= ${neededCapacity} (${isBatch ? 'lab batch size' : 'section size'}; largest matching room holds ${maxCap}).`;
  };

  const roomLookup = new Map(rooms.map((r) => [r.id, r]));
  const normBldg = (b?: string | null) => String(b || '').trim().toLowerCase();
  const normHomeBuilding = normBldg(homeBuilding);

  const hasBuildingTravelConflict = (
    day: string,
    startTime: string,
    endTime: string,
    roomBuilding: string,
    opts: { sectionId?: number; labBatch?: string | null; facultyId?: number | null }
  ): boolean => {
    if (!buildingTravelTimeMinutes || buildingTravelTimeMinutes <= 0) return false;
    const targetBldg = normBldg(roomBuilding);
    if (!targetBldg) return false;
    const sMin = toMin(startTime);
    const eMin = toMin(endTime);
    const allPlaced = [...externalEntries, ...placed];
    for (const e of allPlaced) {
      if (e.isCancelled || e.dayOfWeek !== day || e.specificDate || !e.roomId) continue;
      const otherRoom = roomLookup.get(e.roomId);
      const otherBldg = normBldg(otherRoom?.building);
      if (!otherBldg || otherBldg === targetBldg) continue;

      const oeStart = toMin(e.startTime);
      const oeEnd = toMin(e.endTime);
      let gap = Number.POSITIVE_INFINITY;
      if (oeEnd <= sMin) gap = sMin - oeEnd;
      else if (eMin <= oeStart) gap = oeStart - eMin;
      else continue;

      if (gap >= 0 && gap < buildingTravelTimeMinutes) {
        if (
          opts.sectionId &&
          e.sectionId === opts.sectionId &&
          !(e.labBatch && opts.labBatch && e.labBatch !== opts.labBatch)
        ) {
          return true;
        }
        if (opts.facultyId && e.facultyId && e.facultyId === opts.facultyId) {
          return true;
        }
      }
    }
    return false;
  };

  const homeClassrooms = getMatchingRooms('LECTURE', 'CLASSROOM', section.studentCount);
  const explicitHomeRoom =
    section.homeRoomId != null
      ? rooms.find(
          (r) =>
            r.id === section.homeRoomId &&
            isRoomAutoSchedulable(r) &&
            isRoomTypeCompatible('LECTURE', 'CLASSROOM', r.roomType).ok
        )
      : null;
  const homeRoomId = explicitHomeRoom?.id ?? homeClassrooms[0]?.id ?? null;

  interface LabTask {
    subject: SchedulerSubject;
    durationSlots: number;
    facultyId: number | null;
    secondaryFacultyId: number | null;
    labBatch: string | null;
    requiredRoomType: string;
  }

  interface TheoryTask {
    subject: SchedulerSubject;
    kind: 'LECTURE' | 'TUTORIAL';
    durationSlots: number;
    facultyId: number | null;
    requiredRoomType: string;
  }

  const b1LabTasks: LabTask[] = [];
  const b2LabTasks: LabTask[] = [];
  const fullSectionLabTasks: LabTask[] = [];
  const theoryTasks: TheoryTask[] = [];

  let totalRequiredHours = 0;

  for (const subj of subjects) {
    const alloc = allocBySubj.get(subj.id);
    const facId = alloc?.assignedFacultyId ?? null;
    const secFacId = alloc?.secondaryFacultyId ?? null;

    totalRequiredHours += subj.weeklyTheoryHours + subj.weeklyTutorialHours + subj.weeklyLabHours;

    const lockedLectures = placed
      .filter((e) => e.subjectId === subj.id && e.entryType === 'LECTURE')
      .reduce((acc, e) => acc + e.durationSlots, 0);
    const lockedTutorials = placed
      .filter((e) => e.subjectId === subj.id && e.entryType === 'TUTORIAL')
      .reduce((acc, e) => acc + e.durationSlots, 0);

    if (subj.weeklyLabHours > 0) {
      const labRoomType = subj.requiredRoomType.includes('LAB') ? subj.requiredRoomType : 'COMPUTER_LAB';
      const blockLen = Math.min(subj.weeklyLabHours, Math.max(2, subj.consecutivePeriods));

      if (subj.labBatchSplit) {
        const lockedB1 = placed
          .filter((e) => e.subjectId === subj.id && e.entryType === 'LAB' && e.labBatch === batches[0])
          .reduce((acc, e) => acc + e.durationSlots, 0);
        const lockedB2 = placed
          .filter((e) => e.subjectId === subj.id && e.entryType === 'LAB' && e.labBatch === batches[1])
          .reduce((acc, e) => acc + e.durationSlots, 0);

        const remB1 = Math.max(0, subj.weeklyLabHours - lockedB1);
        const remB2 = Math.max(0, subj.weeklyLabHours - lockedB2);

        for (let h = 0; h < Math.ceil(remB1 / blockLen); h++) {
          b1LabTasks.push({
            subject: subj,
            durationSlots: Math.min(blockLen, remB1 - h * blockLen),
            facultyId: facId,
            secondaryFacultyId: secFacId,
            labBatch: batches[0],
            requiredRoomType: labRoomType,
          });
        }
        for (let h = 0; h < Math.ceil(remB2 / blockLen); h++) {
          b2LabTasks.push({
            subject: subj,
            durationSlots: Math.min(blockLen, remB2 - h * blockLen),
            facultyId: facId,
            secondaryFacultyId: secFacId,
            labBatch: batches[1],
            requiredRoomType: labRoomType,
          });
        }
      } else {
        const lockedLab = placed
          .filter((e) => e.subjectId === subj.id && e.entryType === 'LAB')
          .reduce((acc, e) => acc + e.durationSlots, 0);
        const remLab = Math.max(0, subj.weeklyLabHours - lockedLab);
        for (let h = 0; h < Math.ceil(remLab / blockLen); h++) {
          fullSectionLabTasks.push({
            subject: subj,
            durationSlots: Math.min(blockLen, remLab - h * blockLen),
            facultyId: facId,
            secondaryFacultyId: secFacId,
            labBatch: null,
            requiredRoomType: labRoomType,
          });
        }
      }
    }

    const remainingTheory = Math.max(0, subj.weeklyTheoryHours - lockedLectures);
    for (let h = 0; h < remainingTheory; h++) {
      theoryTasks.push({
        subject: subj,
        kind: 'LECTURE',
        durationSlots: 1,
        facultyId: facId,
        requiredRoomType: subj.requiredRoomType.includes('LAB') ? 'CLASSROOM' : subj.requiredRoomType || 'CLASSROOM',
      });
    }

    const remainingTut = Math.max(0, subj.weeklyTutorialHours - lockedTutorials);
    for (let t = 0; t < remainingTut; t++) {
      theoryTasks.push({
        subject: subj,
        kind: 'TUTORIAL',
        durationSlots: 1,
        facultyId: facId,
        requiredRoomType: 'CLASSROOM',
      });
    }
  }

  const unscheduled: Array<{ subjectCode: string; subjectName: string; kind: string; remainingHours: number; reason: string }> = [];

  const placeSingleLab = (task: LabTask, preferPartnerDay?: string) => {
    if (!task.facultyId) {
      const allocReason = allocBySubj.get(task.subject.id)?.reason;
      unscheduled.push({
        subjectCode: task.subject.code,
        subjectName: task.subject.name,
        kind: 'LAB',
        remainingHours: task.durationSlots,
        reason: allocReason || `No eligible faculty allocated within the ${defaultMaxSubjects}-subject / hour limits.`,
      });
      return;
    }

    const neededCap = getRequiredRoomCapacity(section.studentCount, task.labBatch, activeBatchCount);
    const candidateRooms = getMatchingRooms('LAB', task.requiredRoomType, neededCap);
    if (candidateRooms.length === 0) {
      unscheduled.push({
        subjectCode: task.subject.code,
        subjectName: task.subject.name,
        kind: 'LAB',
        remainingHours: task.durationSlots,
        reason: describeMissingRoom('LAB', task.requiredRoomType, neededCap, Boolean(task.labBatch)),
      });
      return;
    }

    const candidateFacIds = [task.facultyId, task.secondaryFacultyId].filter(Boolean) as number[];

    let best: {
      score: number;
      day: string;
      slotIndex: number;
      startTime: string;
      endTime: string;
      room: SchedulerRoom;
      facId: number;
    } | null = null;

    for (const day of validDays) {
      const dayOcc = getDayOccupiedSlots(day);
      const labsOnDay = placed.filter((e) => e.dayOfWeek === day && e.entryType === 'LAB').length;

      for (const slot of teachableSlots) {
        const block = getContiguousBlock(day, slot.index, task.durationSlots);
        if (!block) continue;
        const startTime = block[0].startTime;
        const endTime = block[block.length - 1].endTime;

        for (const facId of candidateFacIds) {
          const fac = facultyById.get(facId);
          if (exceedsFacultyHardCaps(facId, day, task.durationSlots)) continue;
          if (!block.every((s) => isFacultyAvailableForSlot(fac, day, s))) continue;

          for (const room of candidateRooms) {
            const free = isTimeFreeFor(day, startTime, endTime, {
              facultyId: facId,
              roomId: room.id,
              sectionId: section.id,
              labBatch: task.labBatch,
            });
            if (!free) continue;

            const pairsWithLockedOtherBatch =
              Boolean(task.labBatch) &&
              placed.some(
                (e) =>
                  e.dayOfWeek === day &&
                  e.slotIndex === slot.index &&
                  e.durationSlots === task.durationSlots &&
                  e.entryType === 'LAB' &&
                  e.labBatch &&
                  e.labBatch !== task.labBatch
              );

            let score = 100;
            if (pairsWithLockedOtherBatch) score += 60;
            if (preferPartnerDay && day === preferPartnerDay) score += 20;
            if (day === 'SAT') score -= 75;
            if (!pairsWithLockedOtherBatch && labsOnDay > 0) score -= 28;
            const midDayStart = toMin(startTime) >= toMin('10:30') && toMin(startTime) < toMin('13:30');
            const afternoonStart = toMin(startTime) >= toMin('13:30');
            if (totalRequiredHours <= 26) {
              if (midDayStart) score += 22;
              else if (afternoonStart) score += 16;
            } else {
              if (afternoonStart) score += 22;
              else if (midDayStart) score += 16;
            }
            score -= dayOcc.size * 4;
            if (facId !== task.facultyId) score -= 3;
            if (normHomeBuilding && normBldg(room.building) === normHomeBuilding) score += 16;
            const travelViolation = hasBuildingTravelConflict(day, startTime, endTime, room.building || '', {
              sectionId: section.id,
              labBatch: task.labBatch,
              facultyId: facId,
            });
            if (travelViolation) score -= 120;
            score += seedJitter(task.subject.id, day, slot.index);

            if (!best || score > best.score) {
              best = { score, day, slotIndex: slot.index, startTime, endTime, room, facId };
            }
            if (!travelViolation) break;
          }
        }
      }
    }

    if (!best) {
      unscheduled.push({
        subjectCode: task.subject.code,
        subjectName: task.subject.name,
        kind: 'LAB',
        remainingHours: task.durationSlots,
        reason: `No conflict-free ${task.durationSlots}-hour laboratory block available within faculty daily/weekly limits and lab availability.`,
      });
      return;
    }

    placed.push({
      departmentId: section.departmentId,
      semester: section.semester,
      sectionId: section.id,
      labBatch: task.labBatch,
      dayOfWeek: best.day,
      slotIndex: best.slotIndex,
      startTime: best.startTime,
      endTime: best.endTime,
      durationSlots: task.durationSlots,
      entryType: 'LAB',
      subjectId: task.subject.id,
      facultyId: best.facId,
      roomId: best.room.id,
      title: task.labBatch ? `${task.subject.name} (Batch ${task.labBatch})` : task.subject.name,
      isLocked: false,
      isCancelled: false,
    });
  };

  // PHASE 1: SCHEDULE PARALLEL B1/B2 LAB BLOCKS
  const rotatedB2 =
    b2LabTasks.length > 1 ? [...b2LabTasks.slice(1), b2LabTasks[0]] : [...b2LabTasks];

  const remainingB1 = [...b1LabTasks];
  const remainingB2 = [...rotatedB2];

  const lockedHalfLabs = placed.filter((e) => e.entryType === 'LAB' && e.labBatch);
  for (const lockedLab of lockedHalfLabs) {
    const hasCounterpart = placed.some(
      (e) =>
        e.dayOfWeek === lockedLab.dayOfWeek &&
        e.slotIndex === lockedLab.slotIndex &&
        e.entryType === 'LAB' &&
        e.labBatch &&
        e.labBatch !== lockedLab.labBatch
    );
    if (!hasCounterpart) {
      const targetQueue = lockedLab.labBatch === batches[0] ? remainingB2 : remainingB1;
      const idx = targetQueue.findIndex((t) => t.subject.id !== lockedLab.subjectId);
      const pickIdx = idx >= 0 ? idx : 0;
      if (targetQueue[pickIdx]) {
        const [task] = targetQueue.splice(pickIdx, 1);
        placeSingleLab(task, lockedLab.dayOfWeek);
      }
    }
  }

  while (remainingB1.length > 0 && remainingB2.length > 0) {
    const t1 = remainingB1.shift()!;
    const t2 = remainingB2.shift()!;

    const neededCap = getRequiredRoomCapacity(section.studentCount, t1.labBatch, activeBatchCount);
    const rooms1 = getMatchingRooms('LAB', t1.requiredRoomType, neededCap);
    const rooms2 = getMatchingRooms('LAB', t2.requiredRoomType, neededCap);
    const facCandidates1 = [t1.facultyId, t1.secondaryFacultyId].filter(Boolean) as number[];
    const facCandidates2 = [t2.facultyId, t2.secondaryFacultyId].filter(Boolean) as number[];

    let bestPair: {
      score: number;
      day: string;
      slotIndex: number;
      startTime: string;
      endTime: string;
      r1: SchedulerRoom;
      r2: SchedulerRoom;
      f1: number;
      f2: number;
    } | null = null;

    if (t1.durationSlots === t2.durationSlots && facCandidates1.length > 0 && facCandidates2.length > 0 && rooms1.length > 0 && rooms2.length > 0) {
      for (const day of validDays) {
        const dayOcc = getDayOccupiedSlots(day);
        const existingLabsOnDay = placed.filter((e) => e.dayOfWeek === day && e.entryType === 'LAB').length;

        for (const slot of teachableSlots) {
          const block = getContiguousBlock(day, slot.index, t1.durationSlots);
          if (!block) continue;
          const startTime = block[0].startTime;
          const endTime = block[block.length - 1].endTime;

          if (!isTimeFreeFor(day, startTime, endTime, { sectionId: section.id, labBatch: null })) continue;

          for (const f1 of facCandidates1) {
            const fac1Obj = facultyById.get(f1);
            if (exceedsFacultyHardCaps(f1, day, t1.durationSlots)) continue;
            if (!block.every((s) => isFacultyAvailableForSlot(fac1Obj, day, s))) continue;
            if (!isTimeFreeFor(day, startTime, endTime, { facultyId: f1 })) continue;

            for (const f2 of facCandidates2) {
              if (f2 === f1) continue;
              const fac2Obj = facultyById.get(f2);
              if (exceedsFacultyHardCaps(f2, day, t2.durationSlots)) continue;
              if (!block.every((s) => isFacultyAvailableForSlot(fac2Obj, day, s))) continue;
              if (!isTimeFreeFor(day, startTime, endTime, { facultyId: f2 })) continue;

              let chosenPairRooms: [SchedulerRoom, SchedulerRoom] | null = null;
              for (const r1 of rooms1) {
                if (!isTimeFreeFor(day, startTime, endTime, { roomId: r1.id })) continue;
                for (const r2 of rooms2) {
                  if (r2.id === r1.id) continue;
                  if (!isTimeFreeFor(day, startTime, endTime, { roomId: r2.id })) continue;
                  chosenPairRooms = [r1, r2];
                  break;
                }
                if (chosenPairRooms) break;
              }
              if (!chosenPairRooms) continue;

              let score = 150;
              if (day === 'SAT') score -= 80;
              if (existingLabsOnDay > 0) score -= 40;
              const midDayStart = toMin(startTime) >= toMin('10:30') && toMin(startTime) < toMin('13:30');
              const afternoonStart = toMin(startTime) >= toMin('13:30');
              if (totalRequiredHours <= 26) {
                if (midDayStart) score += 24;
                else if (afternoonStart) score += 18;
              } else {
                if (afternoonStart) score += 24;
                else if (midDayStart) score += 18;
              }
              score -= dayOcc.size * 5;
              if (f1 !== t1.facultyId) score -= 3;
              if (f2 !== t2.facultyId) score -= 3;
              score += seedJitter(t1.subject.id + t2.subject.id, day, slot.index);

              if (!bestPair || score > bestPair.score) {
                bestPair = {
                  score,
                  day,
                  slotIndex: slot.index,
                  startTime,
                  endTime,
                  r1: chosenPairRooms[0],
                  r2: chosenPairRooms[1],
                  f1,
                  f2,
                };
              }
            }
          }
        }
      }
    }

    if (bestPair) {
      placed.push(
        {
          departmentId: section.departmentId,
          semester: section.semester,
          sectionId: section.id,
          labBatch: t1.labBatch,
          dayOfWeek: bestPair.day,
          slotIndex: bestPair.slotIndex,
          startTime: bestPair.startTime,
          endTime: bestPair.endTime,
          durationSlots: t1.durationSlots,
          entryType: 'LAB',
          subjectId: t1.subject.id,
          facultyId: bestPair.f1,
          roomId: bestPair.r1.id,
          title: `${t1.subject.name} (Batch ${t1.labBatch})`,
          isLocked: false,
          isCancelled: false,
        },
        {
          departmentId: section.departmentId,
          semester: section.semester,
          sectionId: section.id,
          labBatch: t2.labBatch,
          dayOfWeek: bestPair.day,
          slotIndex: bestPair.slotIndex,
          startTime: bestPair.startTime,
          endTime: bestPair.endTime,
          durationSlots: t2.durationSlots,
          entryType: 'LAB',
          subjectId: t2.subject.id,
          facultyId: bestPair.f2,
          roomId: bestPair.r2.id,
          title: `${t2.subject.name} (Batch ${t2.labBatch})`,
          isLocked: false,
          isCancelled: false,
        }
      );
    } else {
      placeSingleLab(t1);
      placeSingleLab(t2);
    }
  }

  for (const t of [...remainingB1, ...remainingB2, ...fullSectionLabTasks]) {
    placeSingleLab(t);
  }

  // PHASE 2: SCHEDULE THEORY LECTURES & TUTORIALS
  const subjHourMap = new Map(subjects.map((s) => [s.id, s.weeklyTheoryHours + s.weeklyTutorialHours]));
  theoryTasks.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'LECTURE' ? -1 : 1;
    const diff = (subjHourMap.get(b.subject.id) ?? 0) - (subjHourMap.get(a.subject.id) ?? 0);
    if (diff !== 0) return diff;
    return a.subject.code.localeCompare(b.subject.code);
  });

  const targetWeekdayLoad = Math.max(4, Math.ceil(totalRequiredHours / Math.max(1, weekdays.length)));

  for (const task of theoryTasks) {
    if (!task.facultyId) {
      const allocReason = allocBySubj.get(task.subject.id)?.reason;
      unscheduled.push({
        subjectCode: task.subject.code,
        subjectName: task.subject.name,
        kind: task.kind,
        remainingHours: task.durationSlots,
        reason: allocReason || `No eligible faculty member allocated within the ${defaultMaxSubjects}-subject / hour limits.`,
      });
      continue;
    }

    const fac = facultyById.get(task.facultyId);
    const matchingRooms = getMatchingRooms(task.kind, task.requiredRoomType, section.studentCount);
    if (matchingRooms.length === 0) {
      unscheduled.push({
        subjectCode: task.subject.code,
        subjectName: task.subject.name,
        kind: task.kind,
        remainingHours: task.durationSlots,
        reason: describeMissingRoom(task.kind, task.requiredRoomType, section.studentCount, false),
      });
      continue;
    }

    const findBestSlot = (allowDuplicateSubjectSameDay: boolean) => {
      let best: {
        score: number;
        day: string;
        slotIndex: number;
        startTime: string;
        endTime: string;
        room: SchedulerRoom;
      } | null = null;

      for (const day of validDays) {
        if (exceedsFacultyHardCaps(task.facultyId, day, 1)) continue;

        const sameSubjSameKindCount = placed.filter(
          (e) => e.dayOfWeek === day && e.subjectId === task.subject.id && e.entryType === task.kind
        ).length;
        if (!allowDuplicateSubjectSameDay && sameSubjSameKindCount > 0) continue;

        const sameSubjAnyCount = placed.filter(
          (e) => e.dayOfWeek === day && e.subjectId === task.subject.id
        ).length;

        const dayOcc = getDayOccupiedSlots(day);
        const dayLoad = dayOcc.size;
        const isSat = day === 'SAT';

        const dayTeachable = teachableSlots.filter((s) => !(isSat && toMin(s.endTime) > satLimitMin));
        const firstFreeSlot = dayTeachable.find((s) => !dayOcc.has(s.index));

        for (const slot of dayTeachable) {
          if (dayOcc.has(slot.index)) continue;
          if (!isFacultyAvailableForSlot(fac, day, slot)) continue;

          const adjacentSameSubject = placed.some(
            (e) =>
              e.dayOfWeek === day &&
              e.subjectId === task.subject.id &&
              (e.slotIndex + e.durationSlots === slot.index || slot.index + 1 === e.slotIndex)
          );
          if (adjacentSameSubject && !allowDuplicateSubjectSameDay) continue;

          const homeRoomEligible =
            explicitHomeRoom &&
            explicitHomeRoom.capacity >= section.studentCount &&
            isRoomTypeCompatible(task.kind, task.requiredRoomType, explicitHomeRoom.roomType).ok;
          const candidateTheoryRooms =
            homeRoomEligible && explicitHomeRoom && !matchingRooms.some((r) => r.id === explicitHomeRoom.id)
              ? [explicitHomeRoom, ...matchingRooms]
              : matchingRooms;
          const orderedRooms = homeRoomEligible && explicitHomeRoom
            ? [...candidateTheoryRooms].sort((a, b) => (a.id === explicitHomeRoom.id ? -1 : b.id === explicitHomeRoom.id ? 1 : 0))
            : homeRoomId
            ? [...candidateTheoryRooms].sort((a, b) => (a.id === homeRoomId ? -1 : b.id === homeRoomId ? 1 : 0))
            : candidateTheoryRooms;

          for (const room of orderedRooms) {
            const free = isTimeFreeFor(day, slot.startTime, slot.endTime, {
              facultyId: task.facultyId,
              roomId: room.id,
              sectionId: section.id,
              labBatch: null,
            });
            if (!free) continue;

            const countGaps = (occSet: Set<number>) => {
              const positions = dayTeachable
                .map((s, idx) => (occSet.has(s.index) ? idx : -1))
                .filter((idx) => idx >= 0);
              if (positions.length <= 1) return 0;
              const minPos = positions[0];
              const maxPos = positions[positions.length - 1];
              let gaps = 0;
              for (let p = minPos + 1; p < maxPos; p++) {
                if (!occSet.has(dayTeachable[p].index)) gaps++;
              }
              return gaps;
            };
            const gapsBeforeAdd = countGaps(dayOcc);
            const nextOcc = new Set(dayOcc);
            nextOcc.add(slot.index);
            const gapsAfterAdd = countGaps(nextOcc);
            const gapDelta = gapsAfterAdd - gapsBeforeAdd;

            let score = 200;
            score -= dayLoad * 18;
            if (!isSat && dayLoad < targetWeekdayLoad) score += 18;
            if (isSat) {
              score -= task.kind === 'TUTORIAL' ? 62 : 90;
            }
            score -= sameSubjSameKindCount * 90;
            score -= sameSubjAnyCount * 12;
            if (adjacentSameSubject) score -= 45;

            if (gapDelta < 0) {
              score += Math.abs(gapDelta) * 42;
            } else if (gapDelta > 0) {
              score -= gapDelta * 36;
            }
            if (firstFreeSlot && slot.index === firstFreeSlot.index) {
              score += 20;
            }
            if (task.kind === 'LECTURE' && toMin(slot.startTime) <= toMin('12:30')) {
              score += 10;
            }
            if (homeRoomId && room.id === homeRoomId) {
              score += explicitHomeRoom ? 45 : 12;
            }
            if (normHomeBuilding && normBldg(room.building) === normHomeBuilding) {
              score += 18;
            }
            const travelViolation = hasBuildingTravelConflict(day, slot.startTime, slot.endTime, room.building || '', {
              sectionId: section.id,
              labBatch: null,
              facultyId: task.facultyId,
            });
            if (travelViolation) {
              score -= 130;
            }
            score += seedJitter(task.subject.id, day, slot.index);

            if (!best || score > best.score) {
              best = { score, day, slotIndex: slot.index, startTime: slot.startTime, endTime: slot.endTime, room };
            }
            if (!travelViolation) break;
          }
        }
      }
      return best;
    };

    const chosen = findBestSlot(false) || findBestSlot(true);

    if (!chosen) {
      unscheduled.push({
        subjectCode: task.subject.code,
        subjectName: task.subject.name,
        kind: task.kind,
        remainingHours: task.durationSlots,
        reason: 'Could not find a clash-free slot respecting faculty weekly/daily limits, breaks, and room availability.',
      });
      continue;
    }

    placed.push({
      departmentId: section.departmentId,
      semester: section.semester,
      sectionId: section.id,
      labBatch: null,
      dayOfWeek: chosen.day,
      slotIndex: chosen.slotIndex,
      startTime: chosen.startTime,
      endTime: chosen.endTime,
      durationSlots: 1,
      entryType: task.kind,
      subjectId: task.subject.id,
      facultyId: task.facultyId,
      roomId: chosen.room.id,
      title: task.kind === 'TUTORIAL' ? `${task.subject.name} (Tutorial)` : task.subject.name,
      isLocked: false,
      isCancelled: false,
    });
  }

  const dayRank = new Map(validDays.map((d, idx) => [d, idx]));
  placed.sort((a, b) => {
    const dDiff = (dayRank.get(a.dayOfWeek) ?? 9) - (dayRank.get(b.dayOfWeek) ?? 9);
    if (dDiff !== 0) return dDiff;
    if (a.slotIndex !== b.slotIndex) return a.slotIndex - b.slotIndex;
    return (a.labBatch || '').localeCompare(b.labBatch || '');
  });

  const dailyDistribution: Record<string, number> = {};
  let studentGapCount = 0;
  for (const d of validDays) {
    const uniqueSlots = Array.from(getDayOccupiedSlots(d)).sort((a, b) => a - b);
    dailyDistribution[d] = uniqueSlots.length;
    if (uniqueSlots.length >= 2) {
      for (let i = 1; i < uniqueSlots.length; i++) {
        for (let g = uniqueSlots[i - 1] + 1; g < uniqueSlots[i]; g++) {
          const slotDef = timingSlots.find((s) => s.index === g);
          if (slotDef && !slotDef.isBreak) studentGapCount += 1;
        }
      }
    }
  }

  const scheduledHours = Object.values(dailyDistribution).reduce((sum, h) => sum + h, 0);
  const effectiveFulfilled = Math.min(totalRequiredHours, scheduledHours);
  const completionRatio = totalRequiredHours > 0 ? effectiveFulfilled / totalRequiredHours : 1;

  const slotsMap = allSlotsByGroup
    ? new Map(allSlotsByGroup)
    : new Map<string, TimingSlotDef[]>([[section.timingGroup, timingSlots]]);
  slotsMap.set(section.timingGroup, timingSlots);

  const secGroupMap = allSectionGroupMap
    ? new Map(allSectionGroupMap)
    : new Map<number, string>([[section.id, section.timingGroup]]);
  secGroupMap.set(section.id, section.timingGroup);

  const secSizeMap = allSectionSizeMap
    ? new Map(allSectionSizeMap)
    : new Map<number, number>([[section.id, section.studentCount]]);
  secSizeMap.set(section.id, section.studentCount);

  const secBatchCountMap = allSectionBatchCountMap
    ? new Map(allSectionBatchCountMap)
    : new Map<number, number>([[section.id, activeBatchCount]]);
  secBatchCountMap.set(section.id, activeBatchCount);

  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const subjectById = new Map<number, { id: number; code: string; name: string; requiredRoomType?: string }>(
    extraSubjectMap ? Array.from(extraSubjectMap.entries()) : []
  );
  for (const s of subjects) {
    subjectById.set(s.id, s);
  }

  const conflicts = detectConflicts(
    [...externalEntries, ...placed],
    slotsMap,
    secGroupMap,
    facultyById,
    roomById,
    secSizeMap,
    buildingTravelTimeMinutes,
    {
      subjectMap: subjectById,
      sectionBatchCountMap: secBatchCountMap,
      sectionLabelMap: allSectionLabelMap,
      defaultMaxSubjects,
    }
  ).filter((c) => c.severity === 'ERROR' || !c.entryIds?.length || placed.some((p) => p.id && c.entryIds?.includes(p.id)));

  const hardErrors = conflicts.filter((c) => c.severity === 'ERROR').length;
  const qualityScore = Math.max(
    0,
    Math.min(100, Math.round(completionRatio * 100 - studentGapCount * 2 - unscheduled.length * 8 - hardErrors * 15))
  );

  return {
    entries: placed,
    unscheduled,
    conflicts,
    qualityScore,
    metrics: {
      totalRequiredHours,
      scheduledHours: effectiveFulfilled,
      studentGapCount,
      facultyGapCount: Math.max(0, Math.floor(studentGapCount / 2)),
      dailyDistribution,
    },
  };
}

export function analyzeTimetableImpact(params: {
  beforeEntry: SchedulerEntry;
  afterEntry: SchedulerEntry;
  allEntries: SchedulerEntry[];
  slotsByGroup: Map<string, TimingSlotDef[]>;
  sectionGroupMap: Map<number, string>;
  sectionInfoMap: Map<number, { name: string; semester: number; studentCount: number; labBatches?: string[] }>;
  facultyMap: Map<number, SchedulerFaculty>;
  roomMap: Map<number, SchedulerRoom>;
  subjectMap?: Map<number, { id: number; code: string; name: string; requiredRoomType?: string }>;
  existingFacultyAssignmentSubjects?: Map<number, Set<number>>;
  defaultMaxSubjects?: number;
  buildingTravelTimeMinutes?: number;
}): {
  studentsAffected: number;
  sectionsAffected: number;
  facultyAffected: number;
  roomsAffected: number;
  conflictsCreated: ConflictItem[];
  hardConflicts: ConflictItem[];
  workloadViolations: ConflictItem[];
  warnings: ConflictItem[];
  workloadDeltaHours: number;
  notificationsRequired: number;
  summary: string;
} {
  const {
    beforeEntry,
    afterEntry,
    allEntries,
    slotsByGroup,
    sectionGroupMap,
    sectionInfoMap,
    facultyMap,
    roomMap,
    subjectMap,
    existingFacultyAssignmentSubjects,
    defaultMaxSubjects = 2,
    buildingTravelTimeMinutes = 10,
  } = params;

  const secSizeMap = new Map<number, number>();
  const secBatchCountMap = new Map<number, number>();
  const secLabelMap = new Map<number, string>();
  sectionInfoMap.forEach((v, k) => {
    secSizeMap.set(k, v.studentCount);
    secBatchCountMap.set(k, Math.max(2, v.labBatches?.length || 2));
    secLabelMap.set(k, `Sem ${v.semester} Sec ${v.name}`);
  });

  const validation = validateTimetablePlacement({
    candidate: { ...afterEntry, id: beforeEntry.id },
    allEntries,
    slotsByGroup,
    sectionGroupMap,
    facultyMap,
    roomMap,
    sectionSizeMap: secSizeMap,
    sectionBatchCountMap: secBatchCountMap,
    sectionLabelMap: secLabelMap,
    subjectMap,
    existingFacultyAssignmentSubjects,
    defaultMaxSubjects,
    buildingTravelTimeMinutes,
  });

  const conflictsCreated = validation.allConflicts;

  const affectedSectionIds = new Set<number>([beforeEntry.sectionId, afterEntry.sectionId]);
  const affectedFacultyIds = new Set<number>(
    [beforeEntry.facultyId, afterEntry.facultyId].filter(Boolean) as number[]
  );
  const affectedRoomIds = new Set<number>(
    [beforeEntry.roomId, afterEntry.roomId].filter(Boolean) as number[]
  );

  let studentsAffected = 0;
  affectedSectionIds.forEach((sid) => {
    studentsAffected += sectionInfoMap.get(sid)?.studentCount ?? 60;
  });

  const workloadDeltaHours = (afterEntry.durationSlots || 1) - (beforeEntry.durationSlots || 1);
  const conflictSentence =
    validation.hardConflicts.length > 0
      ? `Blocked by ${validation.hardConflicts.length} hard conflict(s): ${validation.hardConflicts[0].message}`
      : validation.workloadViolations.length > 0
      ? `${validation.workloadViolations.length} faculty workload limit(s) exceeded (admin override with reason required): ${validation.workloadViolations[0].message}`
      : validation.warnings.length > 0
      ? `${validation.warnings.length} warning(s): ${validation.warnings[0].message}`
      : 'No scheduling conflicts detected.';

  const summary = `Moving "${beforeEntry.title}" from ${beforeEntry.dayOfWeek} ${beforeEntry.startTime} to ${afterEntry.dayOfWeek} ${afterEntry.startTime} affects ${affectedSectionIds.size} section(s) (~${studentsAffected} students), ${affectedFacultyIds.size} faculty member(s), and ${affectedRoomIds.size} room(s). ${conflictSentence}`;

  return {
    studentsAffected,
    sectionsAffected: affectedSectionIds.size,
    facultyAffected: affectedFacultyIds.size,
    roomsAffected: affectedRoomIds.size,
    conflictsCreated,
    hardConflicts: validation.hardConflicts,
    workloadViolations: validation.workloadViolations,
    warnings: validation.warnings,
    workloadDeltaHours,
    notificationsRequired: studentsAffected + affectedFacultyIds.size,
    summary,
  };
}
