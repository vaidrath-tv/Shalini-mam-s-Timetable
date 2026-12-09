import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  auditLogs,
  buildings,
  calendarDayOverrides,
  campusSettings,
  departmentBuildingAccess,
  departments,
  events,
  examNotificationDeliveries,
  examRoomPlans,
  examSchedules,
  examSeatAssignments,
  facultyAssignments,
  facultyLeaveRequests,
  facultyProfiles,
  notifications,
  roomBookings,
  rooms,
  sections,
  subjectAllotments,
  subjects,
  timetableEntries,
  users,
} from '../db/schema.ts';
import { ADMIN_ROLES, type AuthenticatedUser } from './auth.ts';
import {
  allocateExamRoomsWithLocking,
  autoAssignInvigilators,
  detectFreeRoomsForExam,
} from './examAllocationLogic.ts';
import { isWeekdayCode, type CalendarDayOverrideRecord } from '../lib/calendarRules.ts';
import { isSmtpConfigured, sendMail } from './mailer.ts';
import type {
  ExamAutofillPreviewResponse,
  ExamBlockSummaryItem,
  ExamSeatAllocationRoom,
  ExamSeatSlipItem,
  StudentExamSeatInfo,
} from '../types.ts';

export interface ExamPolicySettings {
  examSeatsPerRoomMin: number;
  examSeatsPerRoomMax: number;
  invigilatorsPerRoom: number;
  includeLabsByDefault: boolean;
}

export const DEFAULT_EXAM_POLICY: ExamPolicySettings = {
  examSeatsPerRoomMin: 25,
  examSeatsPerRoomMax: 30,
  invigilatorsPerRoom: 1,
  includeLabsByDefault: false,
};

export async function getExamPolicySettings(): Promise<ExamPolicySettings> {
  const [row] = await db
    .select()
    .from(campusSettings)
    .where(eq(campusSettings.key, 'exam_allocation_policy'))
    .limit(1);
  const val = (row?.value || {}) as Record<string, unknown>;
  const maxSeats = Math.max(10, Math.min(80, Math.floor(Number(val.examSeatsPerRoomMax) || DEFAULT_EXAM_POLICY.examSeatsPerRoomMax)));
  const minSeats = Math.max(5, Math.min(maxSeats, Math.floor(Number(val.examSeatsPerRoomMin) || DEFAULT_EXAM_POLICY.examSeatsPerRoomMin)));
  const invPerRoom = Math.max(1, Math.min(4, Math.floor(Number(val.invigilatorsPerRoom) || DEFAULT_EXAM_POLICY.invigilatorsPerRoom)));
  const includeLabs = Boolean(val.includeLabsByDefault ?? DEFAULT_EXAM_POLICY.includeLabsByDefault);
  return {
    examSeatsPerRoomMin: minSeats,
    examSeatsPerRoomMax: maxSeats,
    invigilatorsPerRoom: invPerRoom,
    includeLabsByDefault: includeLabs,
  };
}

export function toMin(hhmm: string): number {
  const [h, m] = String(hhmm || '09:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function timesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return toMin(aStart) < toMin(bEnd) && toMin(bStart) < toMin(aEnd);
}

export function getDayCodeFromDate(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return map[d.getUTCDay()] || 'MON';
}

export function getLocalIsoDate(offsetDays = 0): string {
  const now = new Date();
  now.setDate(now.getDate() + offsetDays);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function escapeHtml(input: string | null | undefined): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export { isSmtpConfigured };

function buildExamEmailHtml(params: {
  heading: string;
  recipientName: string;
  examTitle: string;
  examType: string;
  examDate: string;
  session: string;
  startTime: string;
  endTime: string;
  venueSummary: string;
  seatInfo?: string | null;
  instructions?: string | null;
  whatChanged?: string[];
  footerNote?: string;
}): string {
  const changedBlock =
    params.whatChanged && params.whatChanged.length > 0
      ? `
      <div style="margin:16px 0;padding:12px 16px;background:#FFF7E6;border-left:4px solid #C88A1E;border-radius:6px;">
        <div style="font-weight:700;color:#8A5A00;margin-bottom:6px;font-size:13px;">What Changed</div>
        <ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;line-height:1.5;">
          ${params.whatChanged.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
        </ul>
      </div>`
      : '';

  const seatRow = params.seatInfo
    ? `<tr><td style="padding:8px 12px;color:#64748B;font-size:13px;border-bottom:1px solid #E2E8F0;">Seat / Hall</td><td style="padding:8px 12px;color:#0F294A;font-weight:700;font-size:13px;border-bottom:1px solid #E2E8F0;">${escapeHtml(params.seatInfo)}</td></tr>`
    : '';

  const instructionsBlock = params.instructions?.trim()
    ? `<div style="margin-top:16px;padding:12px 16px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;font-size:13px;color:#334155;">
         <div style="font-weight:700;color:#0F294A;margin-bottom:4px;">Exam Instructions</div>
         <div>${escapeHtml(params.instructions)}</div>
       </div>`
    : '';

  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #CBD5E1;">
    <div style="background:#0F294A;padding:20px 24px;border-bottom:4px solid #C88A1E;">
      <div style="color:#F5C26B;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">VVCE SmartCampus · Examination Cell</div>
      <h1 style="margin:6px 0 0;color:#FFFFFF;font-size:20px;font-weight:700;">${escapeHtml(params.heading)}</h1>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 14px;color:#1E293B;font-size:14px;">Dear <strong>${escapeHtml(params.recipientName)}</strong>,</p>
      <p style="margin:0 0 16px;color:#475569;font-size:14px;line-height:1.5;">
        Here are your official examination details for <strong>${escapeHtml(params.examTitle)}</strong> (${escapeHtml(params.examType)}):
      </p>
      ${changedBlock}
      <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;">
        <tr>
          <td style="padding:8px 12px;color:#64748B;font-size:13px;border-bottom:1px solid #E2E8F0;width:36%;">Examination</td>
          <td style="padding:8px 12px;color:#0F294A;font-weight:700;font-size:13px;border-bottom:1px solid #E2E8F0;">${escapeHtml(params.examTitle)}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;color:#64748B;font-size:13px;border-bottom:1px solid #E2E8F0;">Date</td>
          <td style="padding:8px 12px;color:#0F294A;font-weight:600;font-size:13px;border-bottom:1px solid #E2E8F0;">${escapeHtml(params.examDate)}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;color:#64748B;font-size:13px;border-bottom:1px solid #E2E8F0;">Session &amp; Time</td>
          <td style="padding:8px 12px;color:#0F294A;font-weight:600;font-size:13px;border-bottom:1px solid #E2E8F0;">${escapeHtml(params.session)} · ${escapeHtml(params.startTime)} – ${escapeHtml(params.endTime)}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;color:#64748B;font-size:13px;border-bottom:1px solid #E2E8F0;">Block &amp; Room</td>
          <td style="padding:8px 12px;color:#0F294A;font-weight:600;font-size:13px;border-bottom:1px solid #E2E8F0;">${escapeHtml(params.venueSummary)}</td>
        </tr>
        ${seatRow}
      </table>
      ${instructionsBlock}
      <p style="margin:20px 0 0;color:#64748B;font-size:12px;">
        ${escapeHtml(params.footerNote || 'You can manage email alerts anytime under Settings → Notification Preferences in VVCE SmartCampus.')}
      </p>
    </div>
  </div>
</body>
</html>`;
}

function naturalCompare(a: string, b: string): number {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}

export function computeBlockSummary(allocations: ExamSeatAllocationRoom[]): ExamBlockSummaryItem[] {
  const byBuilding = new Map<string, ExamSeatAllocationRoom[]>();
  for (const alloc of allocations) {
    const bld = (alloc.building || 'Academic Block').trim();
    const list = byBuilding.get(bld) || [];
    list.push(alloc);
    byBuilding.set(bld, list);
  }
  const summary: ExamBlockSummaryItem[] = [];
  for (const [building, list] of byBuilding.entries()) {
    const sortedRooms = [...list].sort((a, b) => naturalCompare(a.roomNumber, b.roomNumber));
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

export interface RoomAllocationRequest {
  departmentId: number;
  semester: number;
  examType: string; // CIE | CCE | SEE | CLASS_TEST
  examDate: string;
  startTime: string;
  endTime: string;
  subjectId?: number | null;
  subjectCode?: string;
  subjectName?: string;
  blockPriority?: string[];
  roomIds?: number[];
  roomSeatOverrides?: Record<string, number>;
  defaultSeatsPerHall?: number;
  minSeatsPerRoom?: number;
  maxSeatsPerRoom?: number;
  invigilatorsPerRoom?: number;
  includeLabs?: boolean;
  avoidSameSubjectAdjacent?: boolean;
  excludeExamId?: number | null;
  lockedAllocations?: ExamSeatAllocationRoom[];
  lockedSeatSlips?: ExamSeatSlipItem[];
  invigilatorDutyCount?: Map<number, number>;
  extraBusyRoomIds?: Set<number>;
  extraBusyInvigilatorIds?: Set<number>;
}

function planMatchesExam(
  plan: typeof examRoomPlans.$inferSelect,
  departmentId: number,
  semester: number,
  examType: string
): boolean {
  if (!plan.active) return false;
  if (plan.departmentId !== departmentId) return false;

  const pType = String(plan.examType || 'ALL').toUpperCase();
  const normType = String(examType || 'CIE').toUpperCase();
  const isCceFamily = normType === 'CIE' || normType === 'CCE' || normType === 'CLASS_TEST';
  if (pType !== 'ALL') {
    if (pType === 'CCE' || pType === 'CIE') {
      if (!isCceFamily) return false;
    } else if (pType !== normType) {
      return false;
    }
  }

  const ys = String(plan.yearOrSemester || 'ALL').trim().toUpperCase();
  if (!ys || ys === 'ALL') return true;
  const year = Math.ceil(semester / 2);
  if (ys === `SEM_${semester}` || ys === `SEM ${semester}` || ys === String(semester)) return true;
  if (ys === `YEAR_${year}` || ys === `YEAR ${year}`) return true;
  return false;
}

export async function allocateExamRoomsAndSeats(req: RoomAllocationRequest): Promise<ExamAutofillPreviewResponse> {
  const [
    allRooms,
    allSections,
    allFaculty,
    allUsers,
    existingExams,
    allTimetable,
    allEvents,
    approvedBookings,
    allPlans,
    allBuildings,
    deptBuildingLinks,
    allLeaves,
    allDepts,
    policy,
    examDayOverridesRaw,
    examCalBlocks,
  ] = await Promise.all([
    db.select().from(rooms),
    db.select().from(sections),
    db.select().from(facultyProfiles),
    db.select().from(users),
    db.select().from(examSchedules),
    db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
    db.select().from(events),
    db.select().from(roomBookings).where(eq(roomBookings.status, 'APPROVED')),
    db.select().from(examRoomPlans),
    db.select().from(buildings),
    db.select().from(departmentBuildingAccess).where(eq(departmentBuildingAccess.departmentId, req.departmentId)),
    db.select().from(facultyLeaveRequests).where(eq(facultyLeaveRequests.status, 'APPROVED')),
    db.select().from(departments),
    getExamPolicySettings(),
    db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, req.examDate)),
    db.select().from(academicCalendarBlocks),
  ]);

  const examDayOverrides: CalendarDayOverrideRecord[] = examDayOverridesRaw.map((o) => ({
    id: o.id,
    academicYear: o.academicYear,
    date: o.date,
    kind: o.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY',
    followsDay: isWeekdayCode(o.followsDay) ? o.followsDay : null,
    scope: o.scope === 'DEPARTMENT' || o.scope === 'SEMESTER' ? o.scope : 'COLLEGE',
    semester: o.semester ?? null,
    departmentId: o.departmentId ?? null,
    reason: o.reason ?? null,
  }));

  const semSections = allSections
    .filter((s) => s.departmentId === req.departmentId && s.semester === req.semester && s.active)
    .sort((a, b) => naturalCompare(a.name, b.name));
  const sectionMap = new Map(allSections.map((s) => [s.id, s]));
  const buildingMap = new Map(allBuildings.map((b) => [b.id, b]));
  const deptRow = allDepts.find((d) => d.id === req.departmentId);

  // Gather real active students for this department & semester
  const realStudents = allUsers
    .filter(
      (u) =>
        (u.role === 'STUDENT' || u.role === 'CR') &&
        u.active &&
        u.accountStatus === 'ACTIVE' &&
        u.departmentId === req.departmentId &&
        u.semester === req.semester
    )
    .sort((a, b) => naturalCompare(a.prn || a.fullName, b.prn || b.fullName));

  interface StudentSeatCandidate {
    studentUserId: number | null;
    studentName: string;
    prn: string;
    sectionId: number | null;
    sectionName: string;
  }

  let candidates: StudentSeatCandidate[] = [];
  let usedFallbackPlaceholders = false;

  if (realStudents.length > 0) {
    candidates = realStudents.map((u, idx) => {
      const sec = u.sectionId ? sectionMap.get(u.sectionId) : semSections[0];
      return {
        studentUserId: u.id,
        studentName: u.fullName,
        prn: u.prn || `STU-${req.semester}-${String(idx + 1).padStart(3, '0')}`,
        sectionId: sec?.id ?? u.sectionId ?? null,
        sectionName: sec ? `Sem ${req.semester}-${sec.name}` : `Sem ${req.semester}`,
      };
    });
  } else {
    usedFallbackPlaceholders = true;
    let seq = 1;
    const effectiveSections =
      semSections.length > 0
        ? semSections
        : [{ id: null as number | null, name: 'A', studentCount: 30 }];
    for (const sec of effectiveSections) {
      const count = Math.max(1, Number(sec.studentCount) || 30);
      for (let i = 1; i <= count; i++) {
        candidates.push({
          studentUserId: null,
          studentName: `Candidate ${sec.name}-${String(i).padStart(2, '0')}`,
          prn: `4VV26S${req.semester}${sec.name}${String(seq).padStart(3, '0')}`,
          sectionId: sec.id,
          sectionName: `Sem ${req.semester}-${sec.name}`,
        });
        seq++;
      }
    }
  }

  const includeLabs = req.includeLabs ?? policy.includeLabsByDefault;
  const maxSeatsPerRoom =
    req.maxSeatsPerRoom && req.maxSeatsPerRoom > 0
      ? req.maxSeatsPerRoom
      : req.defaultSeatsPerHall && req.defaultSeatsPerHall > 0
      ? Math.min(policy.examSeatsPerRoomMax, req.defaultSeatsPerHall)
      : policy.examSeatsPerRoomMax;
  const minSeatsPerRoom =
    req.minSeatsPerRoom && req.minSeatsPerRoom > 0
      ? Math.min(maxSeatsPerRoom, req.minSeatsPerRoom)
      : Math.min(maxSeatsPerRoom, policy.examSeatsPerRoomMin);
  const invigilatorsPerRoom = req.invigilatorsPerRoom ?? policy.invigilatorsPerRoom;

  // Detect free vs blocked rooms for this date & time window
  const { freeRooms, blockedRooms, busyFacultyIds } = detectFreeRoomsForExam({
    rooms: allRooms.map((r) => ({
      id: r.id,
      roomNumber: r.roomNumber,
      building: r.building,
      floor: r.floor,
      departmentId: r.departmentId,
      roomType: r.roomType,
      capacity: r.capacity,
      active: r.active,
    })),
    examDate: req.examDate,
    startTime: req.startTime,
    endTime: req.endTime,
    writingDepartmentId: req.departmentId,
    writingSemester: req.semester,
    writingSectionIds: semSections.map((s) => s.id),
    timetableEntries: allTimetable.map((te) => ({
      id: te.id,
      departmentId: te.departmentId,
      semester: te.semester,
      sectionId: te.sectionId,
      dayOfWeek: te.dayOfWeek,
      specificDate: te.specificDate,
      startTime: te.startTime,
      endTime: te.endTime,
      entryType: te.entryType,
      roomId: te.roomId,
      facultyId: te.facultyId,
      title: te.title,
      isCancelled: te.isCancelled,
    })),
    existingExams: existingExams.map((ex) => ({
      id: ex.id,
      title: ex.title,
      examDate: ex.examDate,
      startTime: ex.startTime,
      endTime: ex.endTime,
      status: ex.status,
      roomId: ex.roomId,
      invigilatorFacultyId: ex.invigilatorFacultyId,
      seatAllocations: ex.seatAllocations,
    })),
    events: allEvents.map((ev) => ({
      id: ev.id,
      title: ev.title,
      eventDate: ev.eventDate,
      startTime: ev.startTime,
      endTime: ev.endTime,
      venue: ev.venue,
      status: ev.status,
    })),
    approvedBookings: approvedBookings.map((bk) => ({
      id: bk.id,
      roomId: bk.roomId,
      bookingDate: bk.bookingDate,
      startTime: bk.startTime,
      endTime: bk.endTime,
      purpose: bk.purpose,
      status: bk.status,
    })),
    includeLabs,
    currentExamId: req.excludeExamId ?? null,
    extraBusyRoomIds: req.extraBusyRoomIds,
    calendarDayOverrides: examDayOverrides,
    calendarBlocks: examCalBlocks,
  });

  // Add any caller-provided busy invigilators
  for (const fid of req.extraBusyInvigilatorIds || []) {
    busyFacultyIds.add(fid);
  }

  // Faculty on approved leave on req.examDate
  const onLeaveFacultyIds = new Set<number>();
  for (const lv of allLeaves) {
    if (lv.startDate <= req.examDate && lv.endDate >= req.examDate) {
      onLeaveFacultyIds.add(lv.facultyId);
    }
  }

  // Build existing duty counts across non-cancelled exams for fair load balancing
  const dutyMap = new Map<number, number>(req.invigilatorDutyCount || []);
  if (dutyMap.size === 0) {
    for (const ex of existingExams) {
      if (ex.status === 'CANCELLED') continue;
      if (req.excludeExamId && ex.id === req.excludeExamId) continue;
      const seenInExam = new Set<number>();
      for (const sa of ex.seatAllocations || []) {
        if (sa.invigilatorId && !seenInExam.has(sa.invigilatorId)) {
          seenInExam.add(sa.invigilatorId);
          dutyMap.set(sa.invigilatorId, (dutyMap.get(sa.invigilatorId) ?? 0) + 1);
        }
        for (const inv of sa.invigilators || []) {
          if (inv.facultyId && !seenInExam.has(inv.facultyId)) {
            seenInExam.add(inv.facultyId);
            dutyMap.set(inv.facultyId, (dutyMap.get(inv.facultyId) ?? 0) + 1);
          }
        }
      }
    }
  }

  // Resolve department preferred (HOME) and allowed/shared buildings
  const preferredBlockNames: string[] = [];
  const allowedSharedBlockNames: string[] = [];
  const sortedLinks = [...deptBuildingLinks].sort((a, b) => (a.priority ?? 1) - (b.priority ?? 1));
  for (const link of sortedLinks) {
    const bld = buildingMap.get(link.buildingId);
    if (!bld || !bld.active) continue;
    if (link.accessType === 'HOME') {
      preferredBlockNames.push(bld.name, bld.code);
    } else {
      allowedSharedBlockNames.push(bld.name, bld.code);
    }
  }
  if (deptRow?.building) {
    preferredBlockNames.push(deptRow.building);
  }

  // Matching exam room plans for this department, semester & examType
  const matchingPlans = allPlans.filter((p) =>
    planMatchesExam(p, req.departmentId, req.semester, req.examType)
  );

  // Allocate rooms with 25–30 balanced seating & locked room preservation
  const allocated = allocateExamRoomsWithLocking({
    students: candidates,
    freeRooms,
    lockedAllocations: req.lockedAllocations || [],
    lockedSeatSlips: req.lockedSeatSlips || [],
    examPlans: matchingPlans,
    preferredBlockNames,
    allowedSharedBlockNames,
    explicitBlockPriority: Array.isArray(req.blockPriority) ? req.blockPriority : [],
    explicitRoomIds: Array.isArray(req.roomIds) ? req.roomIds : [],
    departmentId: req.departmentId,
    minSeatsPerRoom,
    maxSeatsPerRoom,
    manualOverrides: req.roomSeatOverrides || {},
    avoidSameSubjectAdjacent: Boolean(req.avoidSameSubjectAdjacent),
    defaultSubjectCode: req.subjectCode || '',
    defaultSubjectName: req.subjectName || '',
  });

  // Assign clash-free, non-on-leave, balanced invigilators per room
  const invRes = autoAssignInvigilators({
    roomsAllocated: allocated.seatAllocations,
    facultyList: allFaculty.map((f) => ({
      id: f.id,
      fullName: f.fullName,
      departmentId: f.departmentId,
      status: f.status,
      eligibleSubjectIds: f.eligibleSubjectIds,
    })),
    busyFacultyIds,
    onLeaveFacultyIds,
    existingDutyCountMap: dutyMap,
    examDepartmentId: req.departmentId,
    examSubjectId: req.subjectId ?? null,
    invigilatorsPerRoom,
    preserveLockedRoomInvigilators: true,
  });

  // Propagate updated duty counts back if caller passed a shared map
  if (req.invigilatorDutyCount) {
    invRes.dutyCounts.forEach((cnt, fid) => req.invigilatorDutyCount!.set(fid, cnt));
  }

  // Sync invigilators onto seatSlips
  const allocByRoomId = new Map(invRes.seatAllocations.map((sa) => [sa.roomId, sa]));
  const finalSeatSlips = allocated.seatSlips.map((slip) => {
    const roomAlloc = slip.roomId ? allocByRoomId.get(slip.roomId) : undefined;
    if (!roomAlloc) return slip;
    return {
      ...slip,
      floor: slip.floor || roomAlloc.floor,
      invigilatorFacultyId: roomAlloc.invigilatorId ?? slip.invigilatorFacultyId,
      invigilatorName: roomAlloc.invigilatorName || slip.invigilatorName,
    };
  });

  const warningParts = [...allocated.warnings];
  if (allocated.seatAllocations.length === 0 && allocated.totalStudents > 0) {
    warningParts.push('No free rooms available for this date and time slot.');
  }
  if (invRes.unassignedRooms.length > 0) {
    warningParts.push(
      `Insufficient clash-free/available invigilators for room(s): ${invRes.unassignedRooms.join(', ')}.`
    );
  }

  return {
    totalStudents: allocated.totalStudents,
    totalAllocated: allocated.totalAllocated,
    totalAvailableCapacity: allocated.totalAvailableCapacity,
    shortfall: allocated.shortfall,
    warning: warningParts.length > 0 ? warningParts.join(' ') : null,
    avoidSameSubjectAdjacent: Boolean(req.avoidSameSubjectAdjacent),
    usedFallbackPlaceholders,
    seatAllocations: invRes.seatAllocations,
    blockSummary: allocated.blockSummary,
    seatSlips: finalSeatSlips,
    skippedBusyRooms: blockedRooms.map((b) => ({
      roomId: b.roomId,
      roomNumber: b.roomNumber,
      building: b.building,
      floor: b.floor,
      reason: b.reason,
    })),
    outsidePreferredBlockRooms: allocated.outsidePreferredBlockRooms,
    settingsUsed: {
      minSeatsPerRoom,
      maxSeatsPerRoom,
      invigilatorsPerRoom,
      includeLabs,
    },
  };
}

export async function getScopedExamsForUser(
  actor: AuthenticatedUser,
  filters?: { departmentId?: number | null; semester?: number | null; examType?: string | null }
) {
  const role = actor.role;

  // Non-faculty receive no exam schedules
  if (role === 'NON_FACULTY') {
    return [];
  }

  const isAdmin = ADMIN_ROLES.includes(role);
  const isStudentOrCr = role === 'STUDENT' || role === 'CR';
  const isFaculty = role === 'FACULTY';

  const [allExams, allDepts, allSubjects, allRooms, allFaculty, allSections] = await Promise.all([
    db.select().from(examSchedules).orderBy(examSchedules.examDate, examSchedules.startTime),
    db.select().from(departments),
    db.select().from(subjects),
    db.select().from(rooms),
    db.select().from(facultyProfiles),
    db.select().from(sections),
  ]);

  const deptMap = new Map(allDepts.map((d) => [d.id, d]));
  const subjectMap = new Map(allSubjects.map((s) => [s.id, s]));
  const roomMap = new Map(allRooms.map((r) => [r.id, r]));
  const facultyMap = new Map(allFaculty.map((f) => [f.id, f]));
  const sectionMap = new Map(allSections.map((s) => [s.id, s]));

  // For faculty, resolve profile + taught sections/subjects
  let facultyProfileId: number | null = null;
  let facultyFullName = '';
  const taughtSubjectIds = new Set<number>();
  const taughtSectionIds = new Set<number>();
  const taughtDeptSems = new Set<string>();

  if (isFaculty) {
    const fp = allFaculty.find((f) => f.userId === actor.id || f.email.toLowerCase() === actor.email.toLowerCase());
    if (fp) {
      facultyProfileId = fp.id;
      facultyFullName = fp.fullName;
      const [fAssignments, fAllotments, fEntries] = await Promise.all([
        db.select().from(facultyAssignments).where(eq(facultyAssignments.facultyId, fp.id)),
        db.select().from(subjectAllotments).where(eq(subjectAllotments.facultyId, fp.id)),
        db.select().from(timetableEntries).where(eq(timetableEntries.facultyId, fp.id)),
      ]);
      for (const fa of fAssignments) {
        taughtSubjectIds.add(fa.subjectId);
        taughtSectionIds.add(fa.sectionId);
        const sec = sectionMap.get(fa.sectionId);
        if (sec) taughtDeptSems.add(`${sec.departmentId}:${sec.semester}`);
      }
      for (const al of fAllotments) {
        taughtSubjectIds.add(al.subjectId);
        taughtDeptSems.add(`${al.departmentId}:${al.semester}`);
      }
      for (const te of fEntries) {
        if (te.subjectId) taughtSubjectIds.add(te.subjectId);
        if (te.sectionId) taughtSectionIds.add(te.sectionId);
        taughtDeptSems.add(`${te.departmentId}:${te.semester}`);
      }
    }
  }

  // Filter exams strictly by role
  let scoped = allExams.filter((e) => {
    if (isAdmin) return true;
    if (isStudentOrCr) {
      if (e.status === 'DRAFT') return false;
      if (!actor.departmentId || !actor.semester) return false;
      if (e.departmentId !== actor.departmentId) return false;
      if (e.semester !== actor.semester) return false;
      if (e.sectionId && actor.sectionId && e.sectionId !== actor.sectionId) return false;
      return true;
    }
    if (isFaculty) {
      if (e.status === 'DRAFT') return false;
      const isInv =
        (facultyProfileId !== null && e.invigilatorFacultyId === facultyProfileId) ||
        (e.seatAllocations || []).some(
          (sa) =>
            (facultyProfileId !== null && sa.invigilatorId === facultyProfileId) ||
            (facultyFullName && sa.invigilatorName === facultyFullName)
        );
      if (isInv) return true;
      if (e.subjectId && taughtSubjectIds.has(e.subjectId)) return true;
      if (e.sectionId && taughtSectionIds.has(e.sectionId)) return true;
      if (e.departmentId && e.semester && taughtDeptSems.has(`${e.departmentId}:${e.semester}`)) return true;
      return false;
    }
    return false;
  });

  // Apply optional client filters (NOTE: for students, NEVER relax their own dept/semester lock)
  if (filters?.examType) {
    const t = String(filters.examType).toUpperCase();
    scoped = scoped.filter((e) => e.examType === t);
  }
  if (isAdmin || isFaculty) {
    if (filters?.departmentId) {
      scoped = scoped.filter((e) => e.departmentId === Number(filters.departmentId));
    }
    if (filters?.semester) {
      scoped = scoped.filter((e) => e.semester === Number(filters.semester));
    }
  }

  // For students, fetch ONLY their own seat assignments for scoped exams (never any other student's seat!)
  const mySeatByExamId = new Map<number, StudentExamSeatInfo>();
  if (isStudentOrCr && scoped.length > 0) {
    const examIds = scoped.map((e) => e.id);
    const seatRows = await db
      .select()
      .from(examSeatAssignments)
      .where(inArray(examSeatAssignments.examScheduleId, examIds));

    const actorPrn = (actor.prn || '').trim().toUpperCase();
    for (const row of seatRows) {
      const matchesUser = row.studentUserId !== null && row.studentUserId === actor.id;
      const matchesPrn = Boolean(actorPrn) && row.prn.trim().toUpperCase() === actorPrn;
      if (matchesUser || matchesPrn) {
        const seatRoom = row.roomId ? roomMap.get(row.roomId) : undefined;
        mySeatByExamId.set(row.examScheduleId, {
          building: row.building,
          floor: row.floor || seatRoom?.floor || undefined,
          roomNumber: row.roomNumber,
          seatNumber: row.seatNumber,
          prn: row.prn,
          studentName: row.studentName,
          sectionName: row.sectionName || '',
          invigilatorName: row.invigilatorName || null,
        });
      }
    }
  }

  const actorSection = actor.sectionId ? sectionMap.get(actor.sectionId) : null;

  return scoped.map((e) => {
    const dept = e.departmentId ? deptMap.get(e.departmentId) : null;
    const subj = e.subjectId ? subjectMap.get(e.subjectId) : null;
    const rm = e.roomId ? roomMap.get(e.roomId) : null;
    const inv = e.invigilatorFacultyId ? facultyMap.get(e.invigilatorFacultyId) : null;
    const sec = e.sectionId ? sectionMap.get(e.sectionId) : null;

    const isInvigilator =
      isFaculty &&
      ((facultyProfileId !== null && e.invigilatorFacultyId === facultyProfileId) ||
        (e.seatAllocations || []).some(
          (sa) =>
            (facultyProfileId !== null && sa.invigilatorId === facultyProfileId) ||
            (facultyFullName && sa.invigilatorName === facultyFullName)
        ));

    const canViewSeating = isAdmin || Boolean(isInvigilator);
    const computedBlockSummary =
      Array.isArray(e.blockSummary) && e.blockSummary.length > 0
        ? e.blockSummary
        : computeBlockSummary(e.seatAllocations || []);

    if (isStudentOrCr) {
      // Determine student's own hall/seat WITHOUT exposing any other student's PRN or full hall list
      let mySeat = mySeatByExamId.get(e.id) || null;
      let studentRoomNumber = mySeat?.roomNumber || rm?.roomNumber || null;
      let studentBlock = mySeat?.building || rm?.building || computedBlockSummary[0]?.building || null;
      let studentSeatRange: string | null = mySeat?.seatNumber || null;

      if (!mySeat && (e.seatAllocations || []).length > 0) {
        const secToken = actorSection ? `Sem ${actor.semester}-${actorSection.name}` : `Sem ${actor.semester}`;
        const matchedHall =
          (e.seatAllocations || []).find((sa) => (sa.sections || []).some((s) => s.includes(secToken))) ||
          e.seatAllocations[0];
        if (matchedHall) {
          studentRoomNumber = matchedHall.roomNumber;
          studentBlock = matchedHall.building;
          studentSeatRange =
            matchedHall.prnFrom && matchedHall.prnTo
              ? `${matchedHall.prnFrom} – ${matchedHall.prnTo}`
              : `Room ${matchedHall.roomNumber} (${matchedHall.allocatedSeats} seats)`;
          const hallRoom = matchedHall.roomId ? roomMap.get(matchedHall.roomId) : undefined;
          mySeat = {
            building: matchedHall.building,
            floor: matchedHall.floor || hallRoom?.floor || rm?.floor || undefined,
            roomNumber: matchedHall.roomNumber,
            seatNumber: null,
            seatRange: studentSeatRange,
            prn: actor.prn || '',
            studentName: actor.fullName,
            sectionName: secToken,
            invigilatorName: matchedHall.invigilatorName || inv?.fullName || null,
          };
        }
      }

      return {
        ...e,
        departmentCode: dept?.code ?? null,
        subjectCode: subj?.code ?? null,
        subjectName: subj?.name ?? null,
        roomNumber: studentRoomNumber,
        blockName: studentBlock,
        invigilatorName: mySeat?.invigilatorName || inv?.fullName || null,
        sectionName: sec?.name ?? actorSection?.name ?? null,
        sectionLabel: sec ? `Sem ${e.semester}-${sec.name}` : actorSection ? `Sem ${actor.semester}-${actorSection.name}` : null,
        // Strictly redact other students' seat allocations and PRN ranges from student responses
        seatAllocations: [],
        blockSummary: computedBlockSummary,
        mySeat,
        seatRange: studentSeatRange,
        isInvigilator: false,
        canViewSeating: false,
      };
    }

    // Faculty (non-invigilator) gets room summary without PRN lists
    const sanitizedAllocations = canViewSeating
      ? e.seatAllocations || []
      : (e.seatAllocations || []).map((sa) => ({
          ...sa,
          prnFrom: null,
          prnTo: null,
        }));

    return {
      ...e,
      departmentCode: dept?.code ?? null,
      subjectCode: subj?.code ?? null,
      subjectName: subj?.name ?? null,
      roomNumber: rm?.roomNumber ?? e.seatAllocations?.[0]?.roomNumber ?? null,
      blockName: rm?.building ?? e.seatAllocations?.[0]?.building ?? null,
      invigilatorName: inv?.fullName ?? e.seatAllocations?.[0]?.invigilatorName ?? null,
      sectionName: sec?.name ?? null,
      sectionLabel: sec ? `Sem ${e.semester}-${sec.name}` : null,
      seatAllocations: sanitizedAllocations,
      blockSummary: computedBlockSummary,
      mySeat: null,
      seatRange: null,
      isInvigilator: Boolean(isInvigilator),
      canViewSeating,
    };
  });
}

export async function checkExamSeatingAccess(actor: AuthenticatedUser, examId: number) {
  const [exam] = await db.select().from(examSchedules).where(eq(examSchedules.id, examId)).limit(1);
  if (!exam) return { found: false as const, allowed: false as const, exam: null };

  if (ADMIN_ROLES.includes(actor.role)) {
    return { found: true as const, allowed: true as const, exam, isAdmin: true, isInvigilator: false };
  }

  if (actor.role === 'FACULTY') {
    const allFac = await db.select().from(facultyProfiles);
    const fp = allFac.find((f) => f.userId === actor.id || f.email.toLowerCase() === actor.email.toLowerCase());
    if (fp) {
      const assigned =
        exam.invigilatorFacultyId === fp.id ||
        (exam.seatAllocations || []).some(
          (sa) => sa.invigilatorId === fp.id || sa.invigilatorName === fp.fullName
        );
      if (assigned) {
        return { found: true as const, allowed: true as const, exam, isAdmin: false, isInvigilator: true };
      }
      const seatInv = await db
        .select()
        .from(examSeatAssignments)
        .where(
          and(
            eq(examSeatAssignments.examScheduleId, examId),
            eq(examSeatAssignments.invigilatorFacultyId, fp.id)
          )
        )
        .limit(1);
      if (seatInv.length > 0) {
        return { found: true as const, allowed: true as const, exam, isAdmin: false, isInvigilator: true };
      }
    }
  }

  return { found: true as const, allowed: false as const, exam, isAdmin: false, isInvigilator: false };
}

export async function dispatchExamNotifications(params: {
  exam: typeof examSchedules.$inferSelect;
  eventKind: 'PUBLISHED' | 'UPDATED' | 'REMINDER_1D' | 'REMINDER_MORNING' | 'CANCELLED';
  whatChanged?: string[];
  actor?: AuthenticatedUser | null;
}): Promise<{ inAppSent: number; emailSent: number; emailSkipped: number; emailFailed: number; recipientCount: number }> {
  const { exam, eventKind, whatChanged = [], actor } = params;

  const [allUsers, allFaculty, allRooms, allSeats] = await Promise.all([
    db.select().from(users),
    db.select().from(facultyProfiles),
    db.select().from(rooms),
    db.select().from(examSeatAssignments).where(eq(examSeatAssignments.examScheduleId, exam.id)),
  ]);

  const roomMap = new Map(allRooms.map((r) => [r.id, r]));
  const facultyMap = new Map(allFaculty.map((f) => [f.id, f]));
  const userById = new Map(allUsers.map((u) => [u.id, u]));
  const userByEmail = new Map(allUsers.map((u) => [u.email.toLowerCase(), u]));
  const seatByUserId = new Map<number, typeof allSeats[number]>();
  const seatByPrn = new Map<string, typeof allSeats[number]>();
  for (const s of allSeats) {
    if (s.studentUserId) seatByUserId.set(s.studentUserId, s);
    if (s.prn) seatByPrn.set(s.prn.trim().toUpperCase(), s);
  }

  // 1. Affected semester's active students ONLY
  const recipientMap = new Map<number, typeof allUsers[number]>();
  if (exam.departmentId && exam.semester) {
    for (const u of allUsers) {
      if (
        (u.role === 'STUDENT' || u.role === 'CR') &&
        u.active &&
        u.accountStatus === 'ACTIVE' &&
        u.departmentId === exam.departmentId &&
        u.semester === exam.semester &&
        (!exam.sectionId || !u.sectionId || u.sectionId === exam.sectionId)
      ) {
        recipientMap.set(u.id, u);
      }
    }
  }

  // 2. Assigned invigilator(s)
  const invFacultyIds = new Set<number>();
  const invFacultyNames = new Set<string>();
  if (exam.invigilatorFacultyId) invFacultyIds.add(exam.invigilatorFacultyId);
  for (const sa of exam.seatAllocations || []) {
    if (sa.invigilatorId) invFacultyIds.add(sa.invigilatorId);
    if (sa.invigilatorName && sa.invigilatorName !== 'TBA') invFacultyNames.add(sa.invigilatorName);
  }
  for (const s of allSeats) {
    if (s.invigilatorFacultyId) invFacultyIds.add(s.invigilatorFacultyId);
  }

  for (const fid of invFacultyIds) {
    const fp = facultyMap.get(fid);
    if (!fp) continue;
    const facUser = (fp.userId ? userById.get(fp.userId) : null) || userByEmail.get(fp.email.toLowerCase());
    if (facUser && facUser.active && facUser.accountStatus === 'ACTIVE') {
      recipientMap.set(facUser.id, facUser);
    }
  }
  for (const fname of invFacultyNames) {
    const fp = allFaculty.find((f) => f.fullName === fname);
    if (!fp) continue;
    const facUser = (fp.userId ? userById.get(fp.userId) : null) || userByEmail.get(fp.email.toLowerCase());
    if (facUser && facUser.active && facUser.accountStatus === 'ACTIVE') {
      recipientMap.set(facUser.id, facUser);
    }
  }

  const primaryRoom = exam.roomId ? roomMap.get(exam.roomId) : null;
  const venueSummary =
    (exam.seatAllocations || []).length > 0
      ? (exam.seatAllocations || []).map((sa) => `${sa.building} · Room ${sa.roomNumber}`).join(', ')
      : primaryRoom
      ? `${primaryRoom.building} · Room ${primaryRoom.roomNumber}`
      : 'Exam Hall TBA';

  const headingByKind: Record<typeof eventKind, string> = {
    PUBLISHED: `Exam Published: ${exam.title}`,
    UPDATED: `Exam Schedule Updated: ${exam.title}`,
    REMINDER_1D: `Exam Tomorrow: ${exam.title}`,
    REMINDER_MORNING: `Exam Today (${exam.startTime}): ${exam.title}`,
    CANCELLED: `Exam Cancelled: ${exam.title}`,
  };

  const priorityByKind: Record<typeof eventKind, string> = {
    PUBLISHED: 'HIGH',
    UPDATED: 'URGENT',
    REMINDER_1D: 'HIGH',
    REMINDER_MORNING: 'URGENT',
    CANCELLED: 'URGENT',
  };

  const smtpReady = isSmtpConfigured();

  let inAppSent = 0;
  let emailSent = 0;
  let emailSkipped = 0;
  let emailFailed = 0;

  const recipients = [...recipientMap.values()];
  for (const user of recipients) {
    const isStudent = user.role === 'STUDENT' || user.role === 'CR';
    const seat = isStudent
      ? seatByUserId.get(user.id) || (user.prn ? seatByPrn.get(user.prn.trim().toUpperCase()) : undefined)
      : undefined;

    const personalVenue = seat
      ? `${seat.building} · Room ${seat.roomNumber} · Seat ${seat.seatNumber}`
      : venueSummary;
    const roleTag = isStudent ? 'Your Exam' : 'Invigilation Duty';
    const changedText = whatChanged.length > 0 ? ` Changes: ${whatChanged.join('; ')}.` : '';
    const title = headingByKind[eventKind];
    const message = `[${roleTag}] ${exam.title} on ${exam.examDate} (${exam.session}, ${exam.startTime}–${exam.endTime}) at ${personalVenue}.${changedText}`;

    // 1. In-app notification scoped strictly to this recipient userId
    await db.insert(notifications).values({
      userId: user.id,
      category: 'TIMETABLE_CHANGE',
      priority: priorityByKind[eventKind],
      title,
      message,
      createdBy: actor?.id ?? null,
    });
    inAppSent++;

    await db.insert(examNotificationDeliveries).values({
      examScheduleId: exam.id,
      eventKind,
      recipientUserId: user.id,
      recipientName: user.fullName,
      recipientRole: user.role,
      recipientPrn: user.prn || user.employeeId || null,
      recipientEmail: user.email,
      channel: 'IN_APP',
      status: 'SENT',
      reason: null,
      subjectLine: title,
    });

    // 2. Email notification (Nodemailer via shared mailer; silently skipped if SMTP unset or opted out)
    const emailPref = user.preferences?.notifications?.emailNotifications;
    const emailOptedOut = emailPref === false;

    if (emailOptedOut) {
      emailSkipped++;
      await db.insert(examNotificationDeliveries).values({
        examScheduleId: exam.id,
        eventKind,
        recipientUserId: user.id,
        recipientName: user.fullName,
        recipientRole: user.role,
        recipientPrn: user.prn || user.employeeId || null,
        recipientEmail: user.email,
        channel: 'EMAIL',
        status: 'SKIPPED',
        reason: 'Email notifications turned off in user Settings',
        subjectLine: title,
      });
      continue;
    }

    if (!smtpReady) {
      emailSkipped++;
      await db.insert(examNotificationDeliveries).values({
        examScheduleId: exam.id,
        eventKind,
        recipientUserId: user.id,
        recipientName: user.fullName,
        recipientRole: user.role,
        recipientPrn: user.prn || user.employeeId || null,
        recipientEmail: user.email,
        channel: 'EMAIL',
        status: 'SKIPPED',
        reason: 'SMTP not configured on server',
        subjectLine: title,
      });
      continue;
    }

    if (!user.email || !user.email.includes('@')) {
      emailSkipped++;
      await db.insert(examNotificationDeliveries).values({
        examScheduleId: exam.id,
        eventKind,
        recipientUserId: user.id,
        recipientName: user.fullName,
        recipientRole: user.role,
        recipientPrn: user.prn || user.employeeId || null,
        recipientEmail: user.email || null,
        channel: 'EMAIL',
        status: 'SKIPPED',
        reason: 'No valid email address on account',
        subjectLine: title,
      });
      continue;
    }

    try {
      const html = buildExamEmailHtml({
        heading: title,
        recipientName: user.fullName,
        examTitle: exam.title,
        examType: exam.examType,
        examDate: exam.examDate,
        session: exam.session,
        startTime: exam.startTime,
        endTime: exam.endTime,
        venueSummary: seat ? `${seat.building} · Room ${seat.roomNumber}` : venueSummary,
        seatInfo: seat ? `Seat ${seat.seatNumber} (PRN: ${seat.prn})` : !isStudent ? 'Assigned Invigilator' : null,
        instructions: exam.instructions || null,
        whatChanged,
      });

      const sendRes = await sendMail({
        to: user.email,
        subject: `[VVCE SmartCampus] ${title}`,
        text: message,
        html,
      });
      if (!sendRes.sent) {
        throw new Error(sendRes.reason || 'SMTP send failed');
      }
      emailSent++;

      await db.insert(examNotificationDeliveries).values({
        examScheduleId: exam.id,
        eventKind,
        recipientUserId: user.id,
        recipientName: user.fullName,
        recipientRole: user.role,
        recipientPrn: user.prn || user.employeeId || null,
        recipientEmail: user.email,
        channel: 'EMAIL',
        status: 'SENT',
        reason: null,
        subjectLine: sendRes.effectiveSubject,
      });
    } catch (err: unknown) {
      emailFailed++;
      const errMsg = err instanceof Error ? err.message.slice(0, 220) : 'SMTP send failed';
      await db.insert(examNotificationDeliveries).values({
        examScheduleId: exam.id,
        eventKind,
        recipientUserId: user.id,
        recipientName: user.fullName,
        recipientRole: user.role,
        recipientPrn: user.prn || user.employeeId || null,
        recipientEmail: user.email,
        channel: 'EMAIL',
        status: 'FAILED',
        reason: errMsg,
        subjectLine: title,
      });
    }
  }

  await db.insert(auditLogs).values({
    actorId: actor?.id ?? null,
    actorEmail: actor?.email ?? 'system@vvce.ac.in',
    actorRole: actor?.role ?? 'SYSTEM',
    action: `EXAM_NOTIFY_${eventKind}`,
    entityType: 'exam_schedule',
    entityId: String(exam.id),
    summary: `Dispatched ${eventKind} exam notifications for "${exam.title}" (${exam.examDate}) to ${recipients.length} recipient(s) — In-App: ${inAppSent}, Email sent: ${emailSent}, skipped: ${emailSkipped}, failed: ${emailFailed}.${whatChanged.length > 0 ? ` Changes: ${whatChanged.join('; ')}` : ''}`,
  });

  return {
    inAppSent,
    emailSent,
    emailSkipped,
    emailFailed,
    recipientCount: recipients.length,
  };
}

export async function runExamReminderSweep(actor?: AuthenticatedUser | null) {
  const todayIso = getLocalIsoDate(0);
  const tomorrowIso = getLocalIsoDate(1);

  const publishedExams = await db
    .select()
    .from(examSchedules)
    .where(eq(examSchedules.status, 'PUBLISHED'));

  let reminder1dCount = 0;
  let reminderMorningCount = 0;
  let totalRecipients = 0;
  let totalEmailsSent = 0;
  let totalEmailsSkipped = 0;
  let totalEmailsFailed = 0;

  for (const exam of publishedExams) {
    if (exam.examDate === tomorrowIso && !exam.reminder1dSentAt) {
      const res = await dispatchExamNotifications({
        exam,
        eventKind: 'REMINDER_1D',
        actor: actor ?? null,
      });
      await db
        .update(examSchedules)
        .set({ reminder1dSentAt: new Date() })
        .where(eq(examSchedules.id, exam.id));
      reminder1dCount++;
      totalRecipients += res.recipientCount;
      totalEmailsSent += res.emailSent;
      totalEmailsSkipped += res.emailSkipped;
      totalEmailsFailed += res.emailFailed;
    }

    if (exam.examDate === todayIso && !exam.reminderMorningSentAt) {
      const res = await dispatchExamNotifications({
        exam,
        eventKind: 'REMINDER_MORNING',
        actor: actor ?? null,
      });
      await db
        .update(examSchedules)
        .set({ reminderMorningSentAt: new Date() })
        .where(eq(examSchedules.id, exam.id));
      reminderMorningCount++;
      totalRecipients += res.recipientCount;
      totalEmailsSent += res.emailSent;
      totalEmailsSkipped += res.emailSkipped;
      totalEmailsFailed += res.emailFailed;
    }
  }

  return {
    todayIso,
    tomorrowIso,
    reminder1dCount,
    reminderMorningCount,
    totalRecipients,
    totalEmailsSent,
    totalEmailsSkipped,
    totalEmailsFailed,
    smtpConfigured: isSmtpConfigured(),
  };
}

let examReminderTimerStarted = false;
export function startExamReminderScheduler() {
  if (examReminderTimerStarted) return;
  examReminderTimerStarted = true;
  const runSafely = async () => {
    try {
      await runExamReminderSweep(null);
    } catch (err) {
      console.error('Exam reminder sweep error:', err);
    }
  };
  setTimeout(runSafely, 8000);
  setInterval(runSafely, 15 * 60 * 1000);
}

export async function getExamDeliveryLogs(filters?: {
  examScheduleId?: number | null;
  status?: string | null;
  channel?: string | null;
  search?: string | null;
}) {
  const [rawLogs, allExams] = await Promise.all([
    db.select().from(examNotificationDeliveries).orderBy(desc(examNotificationDeliveries.createdAt)).limit(500),
    db.select().from(examSchedules),
  ]);
  const examMap = new Map(allExams.map((e) => [e.id, e]));

  let filtered = rawLogs;
  if (filters?.examScheduleId) {
    filtered = filtered.filter((l) => l.examScheduleId === Number(filters.examScheduleId));
  }
  if (filters?.status && filters.status !== 'ALL') {
    filtered = filtered.filter((l) => l.status === String(filters.status).toUpperCase());
  }
  if (filters?.channel && filters.channel !== 'ALL') {
    filtered = filtered.filter((l) => l.channel === String(filters.channel).toUpperCase());
  }
  if (filters?.search) {
    const q = String(filters.search).toLowerCase();
    filtered = filtered.filter(
      (l) =>
        l.recipientName.toLowerCase().includes(q) ||
        (l.recipientPrn || '').toLowerCase().includes(q) ||
        (l.subjectLine || '').toLowerCase().includes(q) ||
        (l.reason || '').toLowerCase().includes(q)
    );
  }

  const summary = {
    total: filtered.length,
    sent: filtered.filter((l) => l.status === 'SENT').length,
    failed: filtered.filter((l) => l.status === 'FAILED').length,
    skipped: filtered.filter((l) => l.status === 'SKIPPED').length,
    inAppSent: filtered.filter((l) => l.channel === 'IN_APP' && l.status === 'SENT').length,
    emailSent: filtered.filter((l) => l.channel === 'EMAIL' && l.status === 'SENT').length,
    emailSkipped: filtered.filter((l) => l.channel === 'EMAIL' && l.status === 'SKIPPED').length,
    emailFailed: filtered.filter((l) => l.channel === 'EMAIL' && l.status === 'FAILED').length,
  };

  return {
    smtpConfigured: isSmtpConfigured(),
    summary,
    logs: filtered.map((l) => {
      const ex = l.examScheduleId ? examMap.get(l.examScheduleId) : null;
      return {
        ...l,
        examTitle: ex?.title ?? null,
        examDate: ex?.examDate ?? null,
        testLabel: ex?.testLabel ?? null,
      };
    }),
  };
}
