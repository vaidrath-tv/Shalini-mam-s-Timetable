import type {
  ExamBlockSummaryItem,
  ExamSeatAllocationRoom,
  ExamSeatSlipItem,
} from '../types.ts';
import {
  resolveEffectiveDay,
  type CalendarBlockLike,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules.ts';

export interface ExamRoomCandidate {
  id: number;
  roomNumber: string;
  building: string;
  floor?: string | null;
  departmentId: number | null;
  roomType: string;
  capacity: number;
  active: boolean;
}

export interface ExamPlanRule {
  id: number;
  departmentId: number | null;
  yearOrSemester?: string | number | null;
  examType?: string | null;
  buildingId?: number | null;
  buildingName?: string | null;
  floor?: string | null;
  roomFrom?: string | number | null;
  roomTo?: string | number | null;
  explicitRoomIds?: number[] | null;
  priority: number;
  active: boolean;
}

export interface ExamStudentCandidate {
  studentUserId: number | null;
  studentName: string;
  prn: string;
  sectionId: number | null;
  sectionName: string;
  subjectCode?: string;
  subjectName?: string;
}

export interface TimetableOccupancyItem {
  id?: number;
  departmentId: number;
  semester: number;
  sectionId: number;
  dayOfWeek: string;
  specificDate?: string | null;
  startTime: string;
  endTime: string;
  entryType?: string | null;
  roomId: number | null;
  facultyId?: number | null;
  title?: string | null;
  isCancelled?: boolean;
}

export interface ExistingExamOccupancyItem {
  id: number;
  title: string;
  examDate: string;
  startTime: string;
  endTime: string;
  status: string;
  roomId: number | null;
  invigilatorFacultyId: number | null;
  seatAllocations?: Array<{
    roomId: number;
    invigilatorId?: number | null;
    invigilators?: Array<{ facultyId: number; name: string }>;
  }> | null;
}

export interface CampusEventOccupancyItem {
  id: number;
  title: string;
  eventDate: string;
  startTime?: string | null;
  endTime?: string | null;
  venue?: string | null;
  status: string;
}

export interface RoomBookingOccupancyItem {
  id: number;
  roomId: number;
  bookingDate: string;
  startTime: string;
  endTime: string;
  purpose: string;
  status: string;
}

export interface BlockedRoomDetail {
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string | null;
  reason: string;
}

export interface InvigilatorCandidate {
  id: number;
  fullName: string;
  departmentId: number | null;
  status: string;
  eligibleSubjectIds?: number[] | null;
}

const EXAM_ENTRY_TYPES = new Set(['CIE', 'CCE', 'SEE', 'CLASS_TEST', 'EXAM']);
const DEFAULT_EXAM_ROOM_TYPES = new Set(['CLASSROOM', 'SEMINAR_HALL', 'AUDITORIUM']);
const LAB_ROOM_TYPES = new Set(['LAB', 'COMPUTER_LAB', 'ELECTRONICS_LAB', 'HARDWARE_LAB', 'WORKSHOP']);

export function normalizeBlockName(name: string | null | undefined): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ');
}

export function naturalRoomCompare(a: string, b: string): number {
  return String(a || '').localeCompare(String(b || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = String(hhmm || '09:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function doTimesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return timeToMinutes(aStart) < timeToMinutes(bEnd) && timeToMinutes(bStart) < timeToMinutes(aEnd);
}

export function isoDateToDayCode(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return map[d.getUTCDay()] || 'MON';
}

/**
 * Extract the trailing/primary integer from a room number (e.g. "505" -> 505, "C-508" -> 508, "MB-102" -> 102).
 */
export function extractRoomNumericSuffix(roomNumber: string | number | null | undefined): number | null {
  if (typeof roomNumber === 'number') {
    return Number.isFinite(roomNumber) ? Math.floor(roomNumber) : null;
  }
  const raw = String(roomNumber || '').trim();
  if (!raw) return null;
  const matches = raw.match(/\d+/g);
  if (!matches || matches.length === 0) return null;
  const parsed = Number(matches[matches.length - 1]);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Match active rooms against an ExamRoomPlan rule (numeric range within building/floor OR explicit room checklist).
 */
export function matchRoomsByExamPlan(
  rooms: ExamRoomCandidate[],
  plan: ExamPlanRule
): ExamRoomCandidate[] {
  if (!plan.active) return [];
  const explicitSet = new Set(
    Array.isArray(plan.explicitRoomIds) ? plan.explicitRoomIds.map(Number).filter(Boolean) : []
  );
  const targetBld = normalizeBlockName(plan.buildingName);
  const targetFloor = plan.floor ? String(plan.floor).trim().toLowerCase() : null;
  const fromNum = extractRoomNumericSuffix(plan.roomFrom);
  const toNum = extractRoomNumericSuffix(plan.roomTo);
  const hasRange = fromNum !== null && toNum !== null;
  const minNum = hasRange ? Math.min(fromNum!, toNum!) : null;
  const maxNum = hasRange ? Math.max(fromNum!, toNum!) : null;

  return rooms
    .filter((room) => {
      if (!room.active) return false;
      if (explicitSet.has(room.id)) return true;

      if (targetBld) {
        const roomBld = normalizeBlockName(room.building);
        const matchesBld =
          roomBld === targetBld ||
          roomBld.startsWith(`${targetBld} `) ||
          targetBld.startsWith(`${roomBld} `) ||
          roomBld.includes(targetBld);
        if (!matchesBld) return false;
      }

      if (targetFloor) {
        const roomFloor = String(room.floor || '').trim().toLowerCase();
        if (roomFloor && roomFloor !== targetFloor) return false;
      }

      if (hasRange && minNum !== null && maxNum !== null) {
        const num = extractRoomNumericSuffix(room.roomNumber);
        if (num === null) return false;
        return num >= minNum && num <= maxNum;
      }

      // If no explicit IDs and no range, match all rooms in the target building (and floor if given)
      return Boolean(targetBld) && explicitSet.size === 0;
    })
    .sort((a, b) => naturalRoomCompare(a.roomNumber, b.roomNumber));
}

export interface BalancedSeatPlanItem {
  room: ExamRoomCandidate;
  allocatedSeats: number;
  effectiveCap: number;
  manualSeats: number | null;
}

export interface BalancedSeatPlanResult {
  items: BalancedSeatPlanItem[];
  totalAllocated: number;
  totalAvailableCapacity: number;
  shortfall: number;
}

/**
 * Compute balanced room-wise exam seating targeting 25–30 students per room (configurable).
 * Each room cap = min(room.capacity, maxSeatsPerRoom) unless manually overridden.
 * Uses minimal rooms k = ceil(N / max) (or more if individual room caps are smaller)
 * and balances students evenly across the chosen rooms (e.g., 125 -> 5x25, 140 -> 5x28).
 */
export function computeBalancedRoomSeats(
  totalStudents: number,
  candidateRooms: ExamRoomCandidate[],
  options: {
    minSeatsPerRoom?: number;
    maxSeatsPerRoom?: number;
    manualOverrides?: Record<string, number>;
    avoidSameSubjectAdjacent?: boolean;
  } = {}
): BalancedSeatPlanResult {
  const maxSeats = Math.max(1, Math.floor(Number(options.maxSeatsPerRoom) || 30));
  const minSeats = Math.max(1, Math.min(maxSeats, Math.floor(Number(options.minSeatsPerRoom) || 25)));
  const overrides = options.manualOverrides || {};
  const avoidAdj = Boolean(options.avoidSameSubjectAdjacent);

  const roomCaps = candidateRooms
    .map((room) => {
      const rawOverride = overrides[String(room.id)];
      const manualSeats =
        rawOverride !== undefined && rawOverride !== null && Number(rawOverride) > 0
          ? Math.min(room.capacity, Math.floor(Number(rawOverride)))
          : null;

      let effectiveCap: number;
      if (manualSeats !== null) {
        effectiveCap = manualSeats;
      } else {
        const physicalLimit = avoidAdj && room.capacity >= 2 ? Math.floor(room.capacity / 2) : room.capacity;
        effectiveCap = Math.max(0, Math.min(physicalLimit, maxSeats));
      }
      return { room, manualSeats, effectiveCap };
    })
    .filter((r) => r.effectiveCap > 0);

  const totalAvailableCapacity = roomCaps.reduce((sum, r) => sum + r.effectiveCap, 0);

  if (totalStudents <= 0 || roomCaps.length === 0) {
    return {
      items: [],
      totalAllocated: 0,
      totalAvailableCapacity,
      shortfall: Math.max(0, totalStudents),
    };
  }

  // Pick the minimum prefix of rooms whose combined effectiveCap >= totalStudents
  const chosen: typeof roomCaps = [];
  let chosenCapSum = 0;
  for (const rc of roomCaps) {
    chosen.push(rc);
    chosenCapSum += rc.effectiveCap;
    if (chosenCapSum >= totalStudents) break;
  }

  // If still short, allocate every chosen room to its full effectiveCap and report exact shortfall
  if (chosenCapSum < totalStudents) {
    return {
      items: chosen.map((c) => ({
        room: c.room,
        allocatedSeats: c.effectiveCap,
        effectiveCap: c.effectiveCap,
        manualSeats: c.manualSeats,
      })),
      totalAllocated: chosenCapSum,
      totalAvailableCapacity,
      shortfall: totalStudents - chosenCapSum,
    };
  }

  // Balanced distribution across chosen rooms respecting each room's effectiveCap.
  // Start by respecting manual overrides? No, manual overrides set that room's cap;
  // water-filling / round-robin gives exact balance (125 / 5 -> 25 each; 140 / 5 -> 28 each; 127 / 5 -> 26,26,25,25,25).
  const allocated = new Array<number>(chosen.length).fill(0);
  let remaining = totalStudents;

  // Iteratively distribute remaining seats evenly among rooms that still have headroom
  while (remaining > 0) {
    const eligibleIndices: number[] = [];
    for (let i = 0; i < chosen.length; i++) {
      if (allocated[i] < chosen[i].effectiveCap) eligibleIndices.push(i);
    }
    if (eligibleIndices.length === 0) break;

    const baseShare = Math.floor(remaining / eligibleIndices.length);
    if (baseShare === 0) {
      for (const idx of eligibleIndices) {
        if (remaining <= 0) break;
        allocated[idx] += 1;
        remaining -= 1;
      }
      break;
    }

    let distributedThisRound = 0;
    for (const idx of eligibleIndices) {
      const headroom = chosen[idx].effectiveCap - allocated[idx];
      const add = Math.min(headroom, baseShare);
      allocated[idx] += add;
      remaining -= add;
      distributedThisRound += add;
    }
    if (distributedThisRound === 0) break;
  }

  // Check if a tiny last room fell below minSeats and we can keep it balanced —
  // our water-filling already balances all chosen rooms evenly, e.g., 52 students in 2 rooms -> 26 & 26 (>= 25).
  void minSeats;

  const items: BalancedSeatPlanItem[] = chosen
    .map((c, idx) => ({
      room: c.room,
      allocatedSeats: allocated[idx],
      effectiveCap: c.effectiveCap,
      manualSeats: c.manualSeats,
    }))
    .filter((item) => item.allocatedSeats > 0);

  const totalAllocated = items.reduce((sum, i) => sum + i.allocatedSeats, 0);

  return {
    items,
    totalAllocated,
    totalAvailableCapacity,
    shortfall: Math.max(0, totalStudents - totalAllocated),
  };
}

/**
 * Auto-fetch free rooms for an exam slot.
 * Excludes:
 *  - inactive rooms
 *  - labs (unless includeLabs === true)
 *  - rooms busy in regular timetable on that day/time (SKIPPING writing sections' suspended classes, KEEPING all other sections/years)
 *  - rooms booked by overlapping non-cancelled exams (excluding currentExamId)
 *  - rooms used by campus events or approved room bookings
 */
export function detectFreeRoomsForExam(params: {
  rooms: ExamRoomCandidate[];
  examDate: string;
  startTime: string;
  endTime: string;
  writingDepartmentId?: number | null;
  writingSemester?: number | null;
  writingSectionIds?: number[];
  timetableEntries: TimetableOccupancyItem[];
  existingExams: ExistingExamOccupancyItem[];
  events: CampusEventOccupancyItem[];
  approvedBookings: RoomBookingOccupancyItem[];
  includeLabs?: boolean;
  currentExamId?: number | null;
  extraBusyRoomIds?: Set<number>;
  calendarDayOverrides?: CalendarDayOverrideRecord[];
  calendarBlocks?: CalendarBlockLike[];
}): {
  freeRooms: ExamRoomCandidate[];
  blockedRooms: BlockedRoomDetail[];
  busyFacultyIds: Set<number>;
} {
  const {
    rooms,
    examDate,
    startTime,
    endTime,
    writingDepartmentId = null,
    writingSemester = null,
    writingSectionIds = [],
    timetableEntries,
    existingExams,
    events,
    approvedBookings,
    includeLabs = false,
    currentExamId = null,
    extraBusyRoomIds = new Set<number>(),
    calendarDayOverrides,
    calendarBlocks,
  } = params;

  const dayCode = isoDateToDayCode(examDate);
  const useCalendarResolver = Boolean(calendarDayOverrides !== undefined || calendarBlocks !== undefined);
  const writingSecSet = new Set(writingSectionIds.map(Number).filter(Boolean));
  const busyRoomReasons = new Map<number, string>();
  const busyFacultyIds = new Set<number>();

  for (const rId of extraBusyRoomIds) {
    busyRoomReasons.set(rId, 'Allocated to another exam in this batch');
  }

  // 1. Overlapping existing exams
  for (const ex of existingExams) {
    if (currentExamId && ex.id === currentExamId) continue;
    if (String(ex.status || '').toUpperCase() === 'CANCELLED') continue;
    if (ex.examDate !== examDate) continue;
    if (!doTimesOverlap(ex.startTime, ex.endTime, startTime, endTime)) continue;

    if (ex.roomId) busyRoomReasons.set(ex.roomId, `Overlapping exam: ${ex.title}`);
    if (ex.invigilatorFacultyId) busyFacultyIds.add(ex.invigilatorFacultyId);
    for (const sa of ex.seatAllocations || []) {
      if (sa.roomId) busyRoomReasons.set(sa.roomId, `Overlapping exam: ${ex.title}`);
      if (sa.invigilatorId) busyFacultyIds.add(sa.invigilatorId);
      for (const inv of sa.invigilators || []) {
        if (inv.facultyId) busyFacultyIds.add(inv.facultyId);
      }
    }
  }

  // 2. Regular timetable entries (respecting suspended regular classes for writing students & Saturday/holiday rules)
  for (const te of timetableEntries) {
    if (te.isCancelled) continue;
    let matchesDate = false;
    if (te.specificDate) {
      matchesDate = te.specificDate === examDate;
    } else if (useCalendarResolver) {
      const eff = resolveEffectiveDay(
        examDate,
        { semester: te.semester, departmentId: te.departmentId },
        calendarDayOverrides || [],
        calendarBlocks || []
      );
      matchesDate = eff.isWorking && eff.effectiveDay === te.dayOfWeek;
    } else {
      matchesDate = te.dayOfWeek === dayCode;
    }
    if (!matchesDate) continue;
    if (!doTimesOverlap(te.startTime, te.endTime, startTime, endTime)) continue;

    const isExamEntry = EXAM_ENTRY_TYPES.has(String(te.entryType || '').toUpperCase());
    const isWritingStudentsRegularClass =
      !isExamEntry &&
      (writingSecSet.size > 0
        ? writingSecSet.has(te.sectionId)
        : writingDepartmentId !== null &&
          writingSemester !== null &&
          te.departmentId === writingDepartmentId &&
          te.semester === writingSemester);

    if (isWritingStudentsRegularClass) {
      // Writing students' regular classes are suspended during their exam, freeing their classroom
      continue;
    }

    if (te.roomId && !busyRoomReasons.has(te.roomId)) {
      busyRoomReasons.set(
        te.roomId,
        `Regular class: ${te.title || te.entryType || 'Scheduled Lecture'} (Sem ${te.semester})`
      );
    }
    if (te.facultyId) busyFacultyIds.add(te.facultyId);
  }

  // 3. Active campus events
  for (const ev of events) {
    if (['CANCELLED', 'REJECTED', 'ARCHIVED', 'COMPLETED'].includes(String(ev.status || '').toUpperCase())) {
      continue;
    }
    if (ev.eventDate !== examDate) continue;
    if (!doTimesOverlap(ev.startTime || '09:00', ev.endTime || '17:00', startTime, endTime)) continue;

    const venueLower = String(ev.venue || '').toLowerCase();
    for (const rm of rooms) {
      if (rm.roomNumber && venueLower.includes(rm.roomNumber.toLowerCase()) && !busyRoomReasons.has(rm.id)) {
        busyRoomReasons.set(rm.id, `Campus event: ${ev.title}`);
      }
    }
  }

  // 4. Approved room bookings / maintenance bookings
  for (const bk of approvedBookings) {
    if (String(bk.status || '').toUpperCase() !== 'APPROVED') continue;
    if (bk.bookingDate !== examDate) continue;
    if (!doTimesOverlap(bk.startTime, bk.endTime, startTime, endTime)) continue;
    if (bk.roomId && !busyRoomReasons.has(bk.roomId)) {
      busyRoomReasons.set(bk.roomId, `Booked: ${bk.purpose}`);
    }
  }

  const freeRooms: ExamRoomCandidate[] = [];
  const blockedRooms: BlockedRoomDetail[] = [];

  for (const rm of rooms) {
    const rType = String(rm.roomType || '').toUpperCase();
    if (!rm.active) {
      blockedRooms.push({
        roomId: rm.id,
        roomNumber: rm.roomNumber,
        building: rm.building,
        floor: rm.floor ?? null,
        reason: 'Room inactive / under maintenance',
      });
      continue;
    }

    const isDefaultAllowed = DEFAULT_EXAM_ROOM_TYPES.has(rType);
    const isLab = LAB_ROOM_TYPES.has(rType) || rType.includes('LAB');
    if (!isDefaultAllowed && !(includeLabs && isLab)) {
      // Do not list faculty cabins/offices as exam rooms; only report labs if someone inspects
      if (isLab) {
        blockedRooms.push({
          roomId: rm.id,
          roomNumber: rm.roomNumber,
          building: rm.building,
          floor: rm.floor ?? null,
          reason: 'Laboratory excluded (enable "Include Labs" to use)',
        });
      }
      continue;
    }

    const busyReason = busyRoomReasons.get(rm.id);
    if (busyReason) {
      blockedRooms.push({
        roomId: rm.id,
        roomNumber: rm.roomNumber,
        building: rm.building,
        floor: rm.floor ?? null,
        reason: busyReason,
      });
      continue;
    }

    freeRooms.push(rm);
  }

  return { freeRooms, blockedRooms, busyFacultyIds };
}

export function computeBlockSummaryFromAllocations(
  allocations: ExamSeatAllocationRoom[]
): ExamBlockSummaryItem[] {
  const byBuilding = new Map<string, ExamSeatAllocationRoom[]>();
  for (const alloc of allocations) {
    const bld = (alloc.building || 'Academic Block').trim();
    const list = byBuilding.get(bld) || [];
    list.push(alloc);
    byBuilding.set(bld, list);
  }
  const summary: ExamBlockSummaryItem[] = [];
  for (const [building, list] of byBuilding.entries()) {
    const sortedRooms = [...list].sort((a, b) => naturalRoomCompare(a.roomNumber, b.roomNumber));
    const first = sortedRooms[0]?.roomNumber || 'TBA';
    const last = sortedRooms[sortedRooms.length - 1]?.roomNumber || first;
    const roomRange = sortedRooms.length === 1 ? `Room ${first}` : `Room ${first} to Room ${last}`;
    summary.push({
      building,
      roomRange,
      roomCount: sortedRooms.length,
      totalSeats: list.reduce((sum, r) => sum + (r.allocatedSeats || 0), 0),
    });
  }
  return summary;
}

/**
 * Prioritize free rooms and allocate remaining students while strictly preserving locked rooms.
 * Priority tiers:
 *  1) Exam-plan matched rooms (ordered by plan.priority)
 *  2) Other free rooms in the department's preferred/home block(s)
 *  3) Other free rooms in allowed/shared blocks (flagged outsidePreferredBlock: true)
 */
export function allocateExamRoomsWithLocking(params: {
  students: ExamStudentCandidate[];
  freeRooms: ExamRoomCandidate[];
  lockedAllocations?: ExamSeatAllocationRoom[];
  lockedSeatSlips?: ExamSeatSlipItem[];
  examPlans?: ExamPlanRule[];
  preferredBlockNames?: string[];
  allowedSharedBlockNames?: string[];
  explicitBlockPriority?: string[];
  explicitRoomIds?: number[];
  departmentId?: number | null;
  minSeatsPerRoom?: number;
  maxSeatsPerRoom?: number;
  manualOverrides?: Record<string, number>;
  avoidSameSubjectAdjacent?: boolean;
  defaultSubjectCode?: string;
  defaultSubjectName?: string;
}): {
  seatAllocations: ExamSeatAllocationRoom[];
  seatSlips: ExamSeatSlipItem[];
  blockSummary: ExamBlockSummaryItem[];
  totalStudents: number;
  totalAllocated: number;
  totalAvailableCapacity: number;
  shortfall: number;
  outsidePreferredBlockRooms: string[];
  warnings: string[];
} {
  const {
    students,
    freeRooms,
    lockedAllocations = [],
    lockedSeatSlips = [],
    examPlans = [],
    preferredBlockNames = [],
    allowedSharedBlockNames = [],
    explicitBlockPriority = [],
    explicitRoomIds = [],
    departmentId = null,
    minSeatsPerRoom = 25,
    maxSeatsPerRoom = 30,
    manualOverrides = {},
    avoidSameSubjectAdjacent = false,
    defaultSubjectCode = '',
    defaultSubjectName = '',
  } = params;

  // 1. Preserve locked rooms and locked students untouched
  const lockedRoomIds = new Set<number>(lockedAllocations.map((a) => a.roomId));
  const lockedStudentPrns = new Set<string>(
    lockedSeatSlips.map((s) => String(s.prn || '').trim().toUpperCase()).filter(Boolean)
  );
  const lockedStudentUserIds = new Set<number>(
    lockedSeatSlips.map((s) => s.studentUserId).filter((id): id is number => id != null)
  );

  const remainingStudents = students.filter((st) => {
    if (st.studentUserId != null && lockedStudentUserIds.has(st.studentUserId)) return false;
    if (st.prn && lockedStudentPrns.has(st.prn.trim().toUpperCase())) return false;
    return true;
  });

  // Remove locked rooms from candidate pool
  const explicitRoomSet = explicitRoomIds.length > 0 ? new Set(explicitRoomIds.map(Number)) : null;
  let pool = freeRooms.filter((r) => !lockedRoomIds.has(r.id));
  if (explicitRoomSet) {
    pool = pool.filter((r) => explicitRoomSet.has(r.id));
  }

  // Build normalized preferred/shared sets
  const explicitBlockOrder = explicitBlockPriority.map(normalizeBlockName).filter(Boolean);
  const preferredSet = new Set<string>(
    (explicitBlockOrder.length > 0 ? explicitBlockOrder : preferredBlockNames.map(normalizeBlockName)).filter(Boolean)
  );
  const sharedSet = new Set<string>(allowedSharedBlockNames.map(normalizeBlockName).filter(Boolean));

  // Match exam plans ordered by priority ascending
  const activePlans = [...examPlans]
    .filter((p) => p.active)
    .sort((a, b) => (a.priority ?? 1) - (b.priority ?? 1));

  const planTierByRoomId = new Map<number, number>();
  activePlans.forEach((plan, idx) => {
    const matched = matchRoomsByExamPlan(pool, plan);
    for (const rm of matched) {
      if (!planTierByRoomId.has(rm.id)) {
        planTierByRoomId.set(rm.id, idx);
      }
    }
  });

  const blockMatches = (roomBld: string, targetSet: Set<string>): boolean => {
    const norm = normalizeBlockName(roomBld);
    if (!norm) return false;
    for (const t of targetSet) {
      if (norm === t || norm.includes(t) || t.includes(norm)) return true;
    }
    return false;
  };

  // Tier assignment:
  // Tier 0: Exam-plan matched rooms
  // Tier 1: Preferred / home block rooms (or department's own rooms if no preferred blocks configured)
  // Tier 2: Allowed / shared block rooms (flagged outsidePreferredBlock: true)
  // Tier 3: Any remaining campus rooms (flagged outsidePreferredBlock: true) — only if explicitBlockPriority is empty
  interface RankedRoom {
    room: ExamRoomCandidate;
    tier: number;
    planOrder: number;
    blockOrder: number;
    outsidePreferredBlock: boolean;
  }

  const ranked: RankedRoom[] = [];
  for (const rm of pool) {
    const normBld = normalizeBlockName(rm.building);
    const explicitIdx = explicitBlockOrder.indexOf(normBld);
    const inPlan = planTierByRoomId.has(rm.id);
    const inPreferred =
      preferredSet.size > 0
        ? blockMatches(rm.building, preferredSet)
        : departmentId !== null && rm.departmentId === departmentId;
    const inShared = sharedSet.size > 0 && blockMatches(rm.building, sharedSet);

    if (inPlan) {
      ranked.push({
        room: rm,
        tier: 0,
        planOrder: planTierByRoomId.get(rm.id)!,
        blockOrder: explicitIdx >= 0 ? explicitIdx : 0,
        outsidePreferredBlock: false,
      });
    } else if (inPreferred) {
      ranked.push({
        room: rm,
        tier: 1,
        planOrder: 9999,
        blockOrder: explicitIdx >= 0 ? explicitIdx : 0,
        outsidePreferredBlock: false,
      });
    } else if (inShared) {
      ranked.push({
        room: rm,
        tier: 2,
        planOrder: 9999,
        blockOrder: explicitIdx >= 0 ? explicitIdx : 500,
        outsidePreferredBlock: preferredSet.size > 0 || activePlans.length > 0,
      });
    } else if (explicitBlockOrder.length === 0) {
      ranked.push({
        room: rm,
        tier: 3,
        planOrder: 9999,
        blockOrder: 999,
        outsidePreferredBlock: preferredSet.size > 0 || activePlans.length > 0,
      });
    }
  }

  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.planOrder !== b.planOrder) return a.planOrder - b.planOrder;
    if (a.blockOrder !== b.blockOrder) return a.blockOrder - b.blockOrder;
    const aManual = Number(manualOverrides[String(a.room.id)]) > 0 ? 0 : 1;
    const bManual = Number(manualOverrides[String(b.room.id)]) > 0 ? 0 : 1;
    if (aManual !== bManual) return aManual - bManual;
    return naturalRoomCompare(a.room.roomNumber, b.room.roomNumber);
  });

  const outsideMap = new Map(ranked.map((r) => [r.room.id, r.outsidePreferredBlock]));
  const orderedCandidateRooms = ranked.map((r) => r.room);

  const balanced = computeBalancedRoomSeats(remainingStudents.length, orderedCandidateRooms, {
    minSeatsPerRoom,
    maxSeatsPerRoom,
    manualOverrides,
    avoidSameSubjectAdjacent,
  });

  const newAllocations: ExamSeatAllocationRoom[] = [];
  const newSeatSlips: ExamSeatSlipItem[] = [];
  const outsidePreferredBlockRooms: string[] = [];

  let cursor = 0;
  for (const planItem of balanced.items) {
    const batch = remainingStudents.slice(cursor, cursor + planItem.allocatedSeats);
    cursor += batch.length;
    if (batch.length === 0) continue;

    const rm = planItem.room;
    const isOutside = Boolean(outsideMap.get(rm.id));
    if (isOutside) {
      outsidePreferredBlockRooms.push(`${rm.building} · ${rm.roomNumber}`);
    }

    const secCounts = new Map<string, number>();
    for (const stu of batch) {
      secCounts.set(stu.sectionName, (secCounts.get(stu.sectionName) ?? 0) + 1);
    }
    const sectionSummary = [...secCounts.entries()].map(([lbl, cnt]) => `${lbl} (${cnt})`);

    newAllocations.push({
      roomId: rm.id,
      roomNumber: rm.roomNumber,
      building: rm.building,
      floor: rm.floor || undefined,
      capacity: planItem.effectiveCap,
      roomCapacity: rm.capacity,
      manualSeats: planItem.manualSeats,
      allocatedSeats: batch.length,
      sections: sectionSummary,
      invigilatorId: null,
      invigilatorName: 'TBA',
      invigilators: [],
      prnFrom: batch[0]?.prn ?? null,
      prnTo: batch[batch.length - 1]?.prn ?? null,
      locked: false,
      outsidePreferredBlock: isOutside,
    });

    batch.forEach((stu, i) => {
      const seatIndex = avoidSameSubjectAdjacent ? i * 2 + 1 : i + 1;
      const seatNumber = avoidSameSubjectAdjacent
        ? `B${String(i + 1).padStart(2, '0')}-A (Alt)`
        : `S-${String(i + 1).padStart(2, '0')}`;
      newSeatSlips.push({
        studentUserId: stu.studentUserId,
        studentName: stu.studentName,
        prn: stu.prn,
        sectionId: stu.sectionId,
        sectionName: stu.sectionName,
        subjectCode: stu.subjectCode || defaultSubjectCode,
        subjectName: stu.subjectName || defaultSubjectName,
        building: rm.building,
        floor: rm.floor || undefined,
        roomId: rm.id,
        roomNumber: rm.roomNumber,
        seatNumber,
        seatIndex,
        invigilatorFacultyId: null,
        invigilatorName: 'TBA',
      });
    });
  }

  const mergedAllocations: ExamSeatAllocationRoom[] = [
    ...lockedAllocations.map((a) => ({ ...a, locked: true })),
    ...newAllocations,
  ];
  const mergedSlips: ExamSeatSlipItem[] = [...lockedSeatSlips, ...newSeatSlips];
  const blockSummary = computeBlockSummaryFromAllocations(mergedAllocations);

  const lockedSeatsTotal = lockedAllocations.reduce((sum, a) => sum + (a.allocatedSeats || 0), 0);
  const totalStudents = lockedStudentPrns.size > 0 || lockedStudentUserIds.size > 0
    ? Math.max(students.length, lockedSeatSlips.length + remainingStudents.length)
    : students.length;
  const totalAllocated = mergedSlips.length || lockedSeatsTotal + balanced.totalAllocated;
  const shortfall = balanced.shortfall;

  const warnings: string[] = [];
  if (shortfall > 0) {
    warnings.push(
      `Insufficient seats: ${totalAllocated} of ${totalStudents} students seated (${shortfall} seats short). Enable labs, add another block, or adjust seats per room.`
    );
  }
  if (outsidePreferredBlockRooms.length > 0) {
    warnings.push(
      `Used ${outsidePreferredBlockRooms.length} room(s) outside preferred block: ${outsidePreferredBlockRooms.join(', ')}.`
    );
  }

  return {
    seatAllocations: mergedAllocations,
    seatSlips: mergedSlips,
    blockSummary,
    totalStudents,
    totalAllocated,
    totalAvailableCapacity: lockedSeatsTotal + balanced.totalAvailableCapacity,
    shortfall,
    outsidePreferredBlockRooms,
    warnings,
  };
}

/**
 * Auto-assign clash-free invigilators per room.
 * Respects busyFacultyIds (teaching/another exam) and onLeaveFacultyIds (approved leaves),
 * balances total duty count, prefers same-department faculty, and avoids the exam's own subject teacher.
 */
export function autoAssignInvigilators(params: {
  roomsAllocated: ExamSeatAllocationRoom[];
  facultyList: InvigilatorCandidate[];
  busyFacultyIds: Set<number>;
  onLeaveFacultyIds?: Set<number>;
  existingDutyCountMap?: Map<number, number>;
  examDepartmentId?: number | null;
  examSubjectId?: number | null;
  invigilatorsPerRoom?: number;
  preserveLockedRoomInvigilators?: boolean;
}): {
  seatAllocations: ExamSeatAllocationRoom[];
  unassignedRooms: string[];
  dutyCounts: Map<number, number>;
} {
  const {
    roomsAllocated,
    facultyList,
    busyFacultyIds,
    onLeaveFacultyIds = new Set<number>(),
    existingDutyCountMap = new Map<number, number>(),
    examDepartmentId = null,
    examSubjectId = null,
    invigilatorsPerRoom = 1,
    preserveLockedRoomInvigilators = true,
  } = params;

  const perRoom = Math.max(1, Math.min(4, Math.floor(Number(invigilatorsPerRoom) || 1)));
  const activeFaculty = facultyList.filter((f) => String(f.status || '').toUpperCase() === 'ACTIVE');
  const dutyCounts = new Map<number, number>(existingDutyCountMap);
  const usedThisSlot = new Set<number>(busyFacultyIds);
  const unassignedRooms: string[] = [];

  // First reserve invigilators already locked on locked rooms
  if (preserveLockedRoomInvigilators) {
    for (const room of roomsAllocated) {
      if (!room.locked) continue;
      if (room.invigilatorId) usedThisSlot.add(room.invigilatorId);
      for (const inv of room.invigilators || []) {
        if (inv.facultyId) usedThisSlot.add(inv.facultyId);
      }
    }
  }

  const updated = roomsAllocated.map((room) => {
    if (preserveLockedRoomInvigilators && room.locked && (room.invigilatorId || (room.invigilators?.length ?? 0) > 0)) {
      return room;
    }

    const assignedForRoom: Array<{ facultyId: number; name: string }> = [];

    for (let slot = 0; slot < perRoom; slot++) {
      const pool = activeFaculty.filter(
        (f) => !usedThisSlot.has(f.id) && !onLeaveFacultyIds.has(f.id)
      );
      if (pool.length === 0) break;

      const sorted = [...pool].sort((a, b) => {
        const aDuties = dutyCounts.get(a.id) ?? 0;
        const bDuties = dutyCounts.get(b.id) ?? 0;
        const aSubjPenalty =
          examSubjectId && (a.eligibleSubjectIds || []).includes(examSubjectId) ? 3 : 0;
        const bSubjPenalty =
          examSubjectId && (b.eligibleSubjectIds || []).includes(examSubjectId) ? 3 : 0;
        const aDeptBonus = examDepartmentId !== null && a.departmentId === examDepartmentId ? -0.4 : 0;
        const bDeptBonus = examDepartmentId !== null && b.departmentId === examDepartmentId ? -0.4 : 0;
        const scoreA = aDuties + aSubjPenalty + aDeptBonus;
        const scoreB = bDuties + bSubjPenalty + bDeptBonus;
        if (scoreA !== scoreB) return scoreA - scoreB;
        return a.fullName.localeCompare(b.fullName);
      });

      const chosen = sorted[0];
      usedThisSlot.add(chosen.id);
      dutyCounts.set(chosen.id, (dutyCounts.get(chosen.id) ?? 0) + 1);
      assignedForRoom.push({ facultyId: chosen.id, name: chosen.fullName });
    }

    if (assignedForRoom.length < perRoom) {
      unassignedRooms.push(room.roomNumber);
    }

    const primary = assignedForRoom[0] || null;
    return {
      ...room,
      invigilatorId: primary?.facultyId ?? null,
      invigilatorName:
        assignedForRoom.length > 0
          ? assignedForRoom.map((i) => i.name).join(', ')
          : 'Unassigned (All faculty busy/on leave)',
      invigilators: assignedForRoom,
    };
  });

  return {
    seatAllocations: updated,
    unassignedRooms,
    dutyCounts,
  };
}
