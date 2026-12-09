export type WeekdayCode = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI';
export type DayOfWeekCode = 'SUN' | WeekdayCode | 'SAT';

export const WEEKDAY_CODES: readonly WeekdayCode[] = ['MON', 'TUE', 'WED', 'THU', 'FRI'] as const;

export const WEEKDAY_FULL_NAMES: Record<WeekdayCode, string> = {
  MON: 'Monday',
  TUE: 'Tuesday',
  WED: 'Wednesday',
  THU: 'Thursday',
  FRI: 'Friday',
};

export interface CalendarDayOverrideRecord {
  id?: number;
  academicYear: string;
  date: string; // YYYY-MM-DD
  kind: 'HOLIDAY' | 'WORKING_AS';
  followsDay: WeekdayCode | null;
  scope: 'COLLEGE' | 'SEMESTER' | 'DEPARTMENT';
  semester: number | null;
  departmentId: number | null;
  reason: string | null;
  createdBy?: number | null;
  createdAt?: string | Date;
}

export interface CalendarBlockLike {
  id?: number;
  blockType: string; // HOLIDAY | EXAM_WEEK | VACATION | EVENT | ...
  title: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  departmentId?: number | null;
  semester?: number | null;
}

export interface EffectiveDayContext {
  semester?: number | null;
  departmentId?: number | null;
  academicYear?: string | null;
}

export interface EffectiveDayResolution {
  date: string;
  calendarDay: DayOfWeekCode;
  isWorking: boolean;
  effectiveDay: WeekdayCode | null;
  source:
    | 'DAY_OVERRIDE'
    | 'CALENDAR_BLOCK'
    | 'FIRST_SATURDAY_RULE'
    | 'REGULAR_WEEKDAY'
    | 'WEEKEND';
  note: string;
  badge: string | null;
  isSubstitutedSaturday: boolean;
  override: CalendarDayOverrideRecord | null;
}

const DAY_INDEX_MAP: readonly DayOfWeekCode[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export function isValidIsoDate(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(iso || '').trim());
}

export function parseIsoDateParts(iso: string): { year: number; month: number; day: number } | null {
  if (!isValidIsoDate(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { year: y, month: m, day: d };
}

export function toIsoDateUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toIsoDateLocal(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(iso: string, deltaDays: number): string {
  const parts = parseIsoDateParts(iso);
  if (!parts) return iso;
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return toIsoDateUtc(dt);
}

export function getCalendarDayOfWeek(iso: string): DayOfWeekCode {
  const parts = parseIsoDateParts(iso);
  if (!parts) return 'MON';
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return DAY_INDEX_MAP[dt.getUTCDay()] || 'MON';
}

export function isWeekdayCode(val: string | null | undefined): val is WeekdayCode {
  return val === 'MON' || val === 'TUE' || val === 'WED' || val === 'THU' || val === 'FRI';
}

/**
 * VVCE College Rule: The 1st Saturday of every month is a fixed holiday (day-of-month 1..7 and Saturday).
 */
export function isFirstSaturdayOfMonth(dateIso: string): boolean {
  const parts = parseIsoDateParts(dateIso);
  if (!parts) return false;
  return getCalendarDayOfWeek(dateIso) === 'SAT' && parts.day >= 1 && parts.day <= 7;
}

export function getSaturdayOrdinalInMonth(dateIso: string): number | null {
  const parts = parseIsoDateParts(dateIso);
  if (!parts || getCalendarDayOfWeek(dateIso) !== 'SAT') return null;
  return Math.floor((parts.day - 1) / 7) + 1;
}

export function getSaturdaysInMonth(year: number, month1To12: number): string[] {
  const results: string[] = [];
  const daysInMonth = new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
  for (let day = 1; day <= daysInMonth; day++) {
    const dt = new Date(Date.UTC(year, month1To12 - 1, day));
    if (dt.getUTCDay() === 6) {
      results.push(toIsoDateUtc(dt));
    }
  }
  return results;
}

export function getSaturdaysInRange(startIso: string, endIso: string): string[] {
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso) || endIso < startIso) return [];
  const out: string[] = [];
  let cur = startIso;
  // Advance to first Saturday
  for (let i = 0; i < 7 && cur <= endIso; i++) {
    if (getCalendarDayOfWeek(cur) === 'SAT') break;
    cur = addDaysIso(cur, 1);
  }
  while (cur <= endIso) {
    if (getCalendarDayOfWeek(cur) === 'SAT') {
      out.push(cur);
    }
    cur = addDaysIso(cur, 7);
  }
  return out;
}

export function parseTimeToMinutes(hhmm: string): number {
  const parts = String(hhmm || '').trim().split(':');
  if (parts.length < 2) return -1;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1;
  return h * 60 + m;
}

export function minuteRangesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  const a1 = parseTimeToMinutes(startA);
  const a2 = parseTimeToMinutes(endA);
  const b1 = parseTimeToMinutes(startB);
  const b2 = parseTimeToMinutes(endB);
  if (a1 < 0 || a2 < 0 || b1 < 0 || b2 < 0) return false;
  return a1 < b2 && b1 < a2;
}

function findMatchingOverride(
  dateIso: string,
  ctx: EffectiveDayContext,
  overrides: CalendarDayOverrideRecord[]
): CalendarDayOverrideRecord | null {
  const sameDate = overrides.filter((o) => o.date === dateIso);
  if (sameDate.length === 0) return null;

  const deptId = ctx.departmentId != null ? Number(ctx.departmentId) : null;
  const sem = ctx.semester != null ? Number(ctx.semester) : null;

  // 1. Most specific: DEPARTMENT + SEMESTER
  if (deptId !== null && sem !== null) {
    const deptSem = sameDate.find(
      (o) =>
        o.scope === 'DEPARTMENT' &&
        o.departmentId !== null &&
        Number(o.departmentId) === deptId &&
        o.semester !== null &&
        Number(o.semester) === sem
    );
    if (deptSem) return deptSem;
  }

  // 2. DEPARTMENT (all semesters in dept)
  if (deptId !== null) {
    const deptOnly = sameDate.find(
      (o) =>
        o.scope === 'DEPARTMENT' &&
        o.departmentId !== null &&
        Number(o.departmentId) === deptId &&
        o.semester == null
    );
    if (deptOnly) return deptOnly;
  }

  // 3. SEMESTER (across college)
  if (sem !== null) {
    const semOverride = sameDate.find(
      (o) => o.scope === 'SEMESTER' && o.semester !== null && Number(o.semester) === sem
    );
    if (semOverride) return semOverride;
  }

  // 4. COLLEGE-wide override
  const collegeOverride = sameDate.find((o) => o.scope === 'COLLEGE');
  if (collegeOverride) return collegeOverride;

  return null;
}

function findMatchingCalendarBlock(
  dateIso: string,
  ctx: EffectiveDayContext,
  blocks: CalendarBlockLike[]
): CalendarBlockLike | null {
  const deptId = ctx.departmentId != null ? Number(ctx.departmentId) : null;
  const sem = ctx.semester != null ? Number(ctx.semester) : null;

  const matching = blocks.filter((b) => {
    const type = String(b.blockType || '').toUpperCase();
    if (type !== 'HOLIDAY' && type !== 'EXAM_WEEK' && type !== 'VACATION') return false;
    if (dateIso < b.startDate || dateIso > b.endDate) return false;
    if (b.departmentId != null && deptId !== null && Number(b.departmentId) !== deptId) return false;
    if (b.semester != null && sem !== null && Number(b.semester) !== sem) return false;
    return true;
  });

  if (matching.length === 0) return null;
  // Prefer HOLIDAY/VACATION over EXAM_WEEK if overlapping
  return (
    matching.find((b) => String(b.blockType).toUpperCase() === 'HOLIDAY') ||
    matching.find((b) => String(b.blockType).toUpperCase() === 'VACATION') ||
    matching[0]
  );
}

/**
 * Central effective-day resolver used across timetables, personal calendar,
 * dashboard, ICS export, free-time/room finders, events, exams, and leave checks.
 *
 * Precedence:
 *  1. calendar_day_overrides (DEPARTMENT > SEMESTER > COLLEGE)
 *  2. academic_calendar_blocks (HOLIDAY / VACATION / EXAM_WEEK)
 *  3. Normal weekday (MON–FRI working; SUN & regular SAT non-working, 1st SAT flagged as Holiday)
 */
export function resolveEffectiveDay(
  dateIso: string,
  ctx: EffectiveDayContext = {},
  overrides: CalendarDayOverrideRecord[] = [],
  blocks: CalendarBlockLike[] = []
): EffectiveDayResolution {
  const calendarDay = getCalendarDayOfWeek(dateIso);

  // 1. Explicit day override for this section/semester/college scope
  const override = findMatchingOverride(dateIso, ctx, overrides);
  if (override) {
    if (override.kind === 'HOLIDAY') {
      const label = override.reason?.trim() || (isFirstSaturdayOfMonth(dateIso) ? '1st Saturday' : 'Declared Holiday');
      return {
        date: dateIso,
        calendarDay,
        isWorking: false,
        effectiveDay: null,
        source: 'DAY_OVERRIDE',
        note: `Holiday: ${label}`,
        badge: `Holiday: ${label}`,
        isSubstitutedSaturday: false,
        override,
      };
    }
    if (override.kind === 'WORKING_AS' && isWeekdayCode(override.followsDay)) {
      const isSat = calendarDay === 'SAT';
      const badge = isSat ? `SAT follows ${override.followsDay}` : `${calendarDay} follows ${override.followsDay}`;
      const reasonSuffix = override.reason?.trim() ? ` (${override.reason.trim()})` : '';
      return {
        date: dateIso,
        calendarDay,
        isWorking: true,
        effectiveDay: override.followsDay,
        source: 'DAY_OVERRIDE',
        note: `${badge}${reasonSuffix}`,
        badge,
        isSubstitutedSaturday: isSat,
        override,
      };
    }
  }

  // 2. Academic calendar block (HOLIDAY / VACATION / EXAM_WEEK)
  const block = findMatchingCalendarBlock(dateIso, ctx, blocks);
  if (block) {
    const bType = String(block.blockType).toUpperCase();
    const prefix = bType === 'EXAM_WEEK' ? 'Exam Week' : 'Holiday';
    return {
      date: dateIso,
      calendarDay,
      isWorking: false,
      effectiveDay: null,
      source: 'CALENDAR_BLOCK',
      note: `${prefix}: ${block.title}`,
      badge: `${prefix}: ${block.title}`,
      isSubstitutedSaturday: false,
      override: null,
    };
  }

  // 3. Sunday
  if (calendarDay === 'SUN') {
    return {
      date: dateIso,
      calendarDay,
      isWorking: false,
      effectiveDay: null,
      source: 'WEEKEND',
      note: 'Sunday (Weekly Off)',
      badge: 'Sunday',
      isSubstitutedSaturday: false,
      override: null,
    };
  }

  // 4. Regular Saturday (no override)
  if (calendarDay === 'SAT') {
    if (isFirstSaturdayOfMonth(dateIso)) {
      return {
        date: dateIso,
        calendarDay,
        isWorking: false,
        effectiveDay: null,
        source: 'FIRST_SATURDAY_RULE',
        note: 'Holiday: 1st Saturday',
        badge: 'Holiday: 1st Saturday',
        isSubstitutedSaturday: false,
        override: null,
      };
    }
    return {
      date: dateIso,
      calendarDay,
      isWorking: false,
      effectiveDay: null,
      source: 'WEEKEND',
      note: 'No regular Saturday classes',
      badge: 'Saturday Off',
      isSubstitutedSaturday: false,
      override: null,
    };
  }

  // 5. Regular Monday–Friday
  return {
    date: dateIso,
    calendarDay,
    isWorking: true,
    effectiveDay: calendarDay,
    source: 'REGULAR_WEEKDAY',
    note: 'Regular teaching day',
    badge: null,
    isSubstitutedSaturday: false,
    override: null,
  };
}

export interface WeekdayLossSuggestion {
  suggestedDay: WeekdayCode;
  lostCounts: Record<WeekdayCode, number>;
  compensatedCounts: Record<WeekdayCode, number>;
  netLossCounts: Record<WeekdayCode, number>;
  explanation: string;
}

/**
 * Counts how many times each weekday (MON..FRI) was lost to holidays or exam weeks
 * from semesterStartIso up to targetDateIso, minus any compensatory WORKING_AS Saturdays
 * already assigned to that weekday, and recommends the weekday with the highest loss.
 */
export function suggestWeekdayForSemester(
  semesterStartIso: string,
  targetDateIso: string,
  ctx: EffectiveDayContext,
  overrides: CalendarDayOverrideRecord[],
  blocks: CalendarBlockLike[]
): WeekdayLossSuggestion {
  const lostCounts: Record<WeekdayCode, number> = { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0 };
  const compensatedCounts: Record<WeekdayCode, number> = { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0 };

  if (isValidIsoDate(semesterStartIso) && isValidIsoDate(targetDateIso) && semesterStartIso <= targetDateIso) {
    let cur = semesterStartIso;
    let guard = 0;
    while (cur < targetDateIso && guard < 400) {
      guard++;
      const calDay = getCalendarDayOfWeek(cur);
      const res = resolveEffectiveDay(cur, ctx, overrides, blocks);
      if (isWeekdayCode(calDay)) {
        if (!res.isWorking) {
          lostCounts[calDay] += 1;
        }
      } else if (calDay === 'SAT' && res.isWorking && res.effectiveDay) {
        compensatedCounts[res.effectiveDay] += 1;
      }
      cur = addDaysIso(cur, 1);
    }
  }

  const netLossCounts: Record<WeekdayCode, number> = {
    MON: lostCounts.MON - compensatedCounts.MON,
    TUE: lostCounts.TUE - compensatedCounts.TUE,
    WED: lostCounts.WED - compensatedCounts.WED,
    THU: lostCounts.THU - compensatedCounts.THU,
    FRI: lostCounts.FRI - compensatedCounts.FRI,
  };

  let bestDay: WeekdayCode = 'MON';
  let bestScore = -Infinity;
  for (const d of WEEKDAY_CODES) {
    // Primary: net loss; tiebreaker: raw lost days
    const score = netLossCounts[d] * 100 + lostCounts[d];
    if (score > bestScore) {
      bestScore = score;
      bestDay = d;
    }
  }

  const rawLost = lostCounts[bestDay];
  const comp = compensatedCounts[bestDay];
  const fullName = WEEKDAY_FULL_NAMES[bestDay];
  const explanation =
    rawLost === 0
      ? `No weekdays lost yet; ${fullName} is the balanced default.`
      : comp > 0
      ? `${fullName} lost ${rawLost} day${rawLost === 1 ? '' : 's'} (${comp} already compensated).`
      : `${fullName} lost ${rawLost} day${rawLost === 1 ? '' : 's'}.`;

  return {
    suggestedDay: bestDay,
    lostCounts,
    compensatedCounts,
    netLossCounts,
    explanation,
  };
}

export interface ClashCheckEntryInput {
  id: number;
  sectionId: number;
  departmentId: number;
  semester: number;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  facultyId: number | null;
  roomId: number | null;
  title: string;
  isCancelled?: boolean;
  specificDate?: string | null;
}

export interface ClashCheckSectionInfo {
  id: number;
  name: string;
  semester: number;
  departmentId: number;
  departmentCode?: string;
  timingGroup?: string;
}

export interface SaturdayClashItem {
  type: 'FACULTY_CLASH' | 'ROOM_CLASH';
  resourceId: number;
  resourceLabel: string;
  entryA: {
    id: number;
    sectionLabel: string;
    semester: number;
    followsDay: WeekdayCode;
    startTime: string;
    endTime: string;
    title: string;
  };
  entryB: {
    id: number;
    sectionLabel: string;
    semester: number;
    followsDay: WeekdayCode;
    startTime: string;
    endTime: string;
    title: string;
  };
  message: string;
}

export interface SaturdayClashCheckResult {
  date: string;
  clashes: SaturdayClashItem[];
  hasClashes: boolean;
  safestUniformDay: WeekdayCode;
  safestMappingNote: string;
}

/**
 * Checks whether mapping different semesters/departments to different weekdays on the same Saturday
 * creates real-time (minute-level) faculty or room double-bookings across Timing Groups A & B.
 */
export function detectSaturdayCrossSemesterClashes(params: {
  date: string;
  proposedOverridesForDate: CalendarDayOverrideRecord[];
  allEntries: ClashCheckEntryInput[];
  sections: ClashCheckSectionInfo[];
  facultyNames: Map<number, string>;
  roomNames: Map<number, string>;
  preferredUniformDay?: WeekdayCode;
}): SaturdayClashCheckResult {
  const { date, proposedOverridesForDate, allEntries, sections, facultyNames, roomNames, preferredUniformDay } = params;

  const sectionMap = new Map(sections.map((s) => [s.id, s]));

  // Collect effective entries that will actually run on this Saturday for every active section
  interface ActiveSatEntry {
    entry: ClashCheckEntryInput;
    sectionLabel: string;
    followsDay: WeekdayCode;
  }

  const activeEntries: ActiveSatEntry[] = [];
  const followsDayCounts: Record<WeekdayCode, number> = { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0 };

  for (const sec of sections) {
    const resolved = resolveEffectiveDay(
      date,
      { semester: sec.semester, departmentId: sec.departmentId },
      proposedOverridesForDate,
      []
    );
    if (!resolved.isWorking || !resolved.effectiveDay) continue;
    const effDay = resolved.effectiveDay;
    followsDayCounts[effDay] += 1;

    const secLabel = `${sec.departmentCode ? `${sec.departmentCode} ` : ''}Sem ${sec.semester} Sec ${sec.name}`;
    for (const e of allEntries) {
      if (e.isCancelled || e.specificDate) continue;
      if (e.sectionId !== sec.id) continue;
      if (e.dayOfWeek !== effDay) continue;
      activeEntries.push({
        entry: e,
        sectionLabel: secLabel,
        followsDay: effDay,
      });
    }
  }

  const clashes: SaturdayClashItem[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < activeEntries.length; i++) {
    const a = activeEntries[i];
    for (let j = i + 1; j < activeEntries.length; j++) {
      const b = activeEntries[j];
      // Same section on the same followed day isn't a cross-semester clash (e.g., parallel lab batches B1/B2)
      if (a.entry.sectionId === b.entry.sectionId && a.followsDay === b.followsDay) continue;
      // Compare by real clock minutes (handles Timing Group A vs Group B overlaps accurately)
      if (!minuteRangesOverlap(a.entry.startTime, a.entry.endTime, b.entry.startTime, b.entry.endTime)) {
        continue;
      }

      // Faculty double-booking
      if (a.entry.facultyId && b.entry.facultyId && a.entry.facultyId === b.entry.facultyId) {
        const key = `FAC:${a.entry.facultyId}:${Math.min(a.entry.id, b.entry.id)}:${Math.max(a.entry.id, b.entry.id)}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          const facName = facultyNames.get(a.entry.facultyId) || `Faculty #${a.entry.facultyId}`;
          clashes.push({
            type: 'FACULTY_CLASH',
            resourceId: a.entry.facultyId,
            resourceLabel: facName,
            entryA: {
              id: a.entry.id,
              sectionLabel: a.sectionLabel,
              semester: sectionMap.get(a.entry.sectionId)?.semester ?? a.entry.semester,
              followsDay: a.followsDay,
              startTime: a.entry.startTime,
              endTime: a.entry.endTime,
              title: a.entry.title,
            },
            entryB: {
              id: b.entry.id,
              sectionLabel: b.sectionLabel,
              semester: sectionMap.get(b.entry.sectionId)?.semester ?? b.entry.semester,
              followsDay: b.followsDay,
              startTime: b.entry.startTime,
              endTime: b.entry.endTime,
              title: b.entry.title,
            },
            message: `Faculty clash: ${facName} is scheduled for ${a.sectionLabel} (${a.followsDay} ${a.entry.startTime}–${a.entry.endTime}) and ${b.sectionLabel} (${b.followsDay} ${b.entry.startTime}–${b.entry.endTime}).`,
          });
        }
      }

      // Room double-booking
      if (a.entry.roomId && b.entry.roomId && a.entry.roomId === b.entry.roomId) {
        const key = `ROOM:${a.entry.roomId}:${Math.min(a.entry.id, b.entry.id)}:${Math.max(a.entry.id, b.entry.id)}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          const rmName = roomNames.get(a.entry.roomId) || `Room #${a.entry.roomId}`;
          clashes.push({
            type: 'ROOM_CLASH',
            resourceId: a.entry.roomId,
            resourceLabel: rmName,
            entryA: {
              id: a.entry.id,
              sectionLabel: a.sectionLabel,
              semester: sectionMap.get(a.entry.sectionId)?.semester ?? a.entry.semester,
              followsDay: a.followsDay,
              startTime: a.entry.startTime,
              endTime: a.entry.endTime,
              title: a.entry.title,
            },
            entryB: {
              id: b.entry.id,
              sectionLabel: b.sectionLabel,
              semester: sectionMap.get(b.entry.sectionId)?.semester ?? b.entry.semester,
              followsDay: b.followsDay,
              startTime: b.entry.startTime,
              endTime: b.entry.endTime,
              title: b.entry.title,
            },
            message: `Room clash: ${rmName} is booked for ${a.sectionLabel} (${a.followsDay} ${a.entry.startTime}–${a.entry.endTime}) and ${b.sectionLabel} (${b.followsDay} ${b.entry.startTime}–${b.entry.endTime}).`,
          });
        }
      }
    }
  }

  // Safest mapping: all semesters follow the same weekday (creates zero new cross-semester clashes)
  let safestUniformDay: WeekdayCode = preferredUniformDay || 'MON';
  if (!preferredUniformDay) {
    let maxCount = -1;
    for (const d of WEEKDAY_CODES) {
      if (followsDayCounts[d] > maxCount) {
        maxCount = followsDayCounts[d];
        safestUniformDay = d;
      }
    }
  }

  return {
    date,
    clashes,
    hasClashes: clashes.length > 0,
    safestUniformDay,
    safestMappingNote: `Safest mapping: set all semesters on ${date} to follow ${WEEKDAY_FULL_NAMES[safestUniformDay]} (${safestUniformDay}) — uniform weekday mapping introduces zero new cross-semester faculty or room clashes.`,
  };
}

export interface IcsTimetableEntryInput {
  id: number;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  title: string;
  entryType: string;
  roomNumber: string;
  facultyName: string;
  semester: number;
  departmentId: number;
  specificDate?: string | null;
}

/**
 * Generates an RFC 5545 .ics calendar over a date window (default 16 weeks) using resolveEffectiveDay:
 * - Emits date-specific VEVENTs for working weekdays and substituted WORKING_AS Saturdays.
 * - Emits NOTHING on holidays, exam weeks, Sundays, 1st Saturdays, or non-working Saturdays.
 */
export function buildTimetableIcs(params: {
  entries: IcsTimetableEntryInput[];
  startDateIso: string;
  endDateIso: string;
  overrides: CalendarDayOverrideRecord[];
  blocks: CalendarBlockLike[];
  calendarName?: string;
}): string {
  const { entries, startDateIso, endDateIso, overrides, blocks, calendarName = 'VVCE SmartCampus Timetable' } = params;

  const fmtIcsStamp = (isoDate: string, hhmm: string): string => {
    const cleanDate = isoDate.replace(/-/g, '');
    const [h = '09', m = '00'] = String(hhmm || '09:00').split(':');
    return `${cleanDate}T${h.padStart(2, '0')}${m.padStart(2, '0')}00`;
  };

  const escapeIcs = (s: string) =>
    String(s || '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//VVCE Mysuru//SmartCampus Academic Calendar//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcs(calendarName)}`,
  ];

  // 1. Dated specificDate entries inside window
  for (const e of entries) {
    if (!e.specificDate) continue;
    if (e.specificDate < startDateIso || e.specificDate > endDateIso) continue;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:vvce-tt-dated-${e.id}-${e.specificDate.replace(/-/g, '')}@vvce.ac.in`);
    lines.push(`DTSTART:${fmtIcsStamp(e.specificDate, e.startTime)}`);
    lines.push(`DTEND:${fmtIcsStamp(e.specificDate, e.endTime)}`);
    lines.push(`SUMMARY:${escapeIcs(e.title)}`);
    lines.push(`LOCATION:${escapeIcs(`Room ${e.roomNumber || 'VVCE'}, VVCE Mysuru`)}`);
    lines.push(`DESCRIPTION:${escapeIcs(`${e.entryType}${e.facultyName ? ` — ${e.facultyName}` : ''}`)}`);
    lines.push('END:VEVENT');
  }

  // 2. Date-by-date resolution for regular + substituted Saturday classes
  const regularEntries = entries.filter((e) => !e.specificDate);
  if (regularEntries.length > 0 && isValidIsoDate(startDateIso) && isValidIsoDate(endDateIso)) {
    let cur = startDateIso;
    let guard = 0;
    while (cur <= endDateIso && guard < 200) {
      guard++;
      for (const e of regularEntries) {
        const res = resolveEffectiveDay(
          cur,
          { semester: e.semester, departmentId: e.departmentId },
          overrides,
          blocks
        );
        if (!res.isWorking || !res.effectiveDay) continue;
        if (e.dayOfWeek !== res.effectiveDay) continue;

        const summary = res.isSubstitutedSaturday
          ? `${e.title} (SAT follows ${res.effectiveDay})`
          : e.title;
        const descParts = [e.entryType];
        if (e.facultyName) descParts.push(e.facultyName);
        if (res.isSubstitutedSaturday) descParts.push(res.note);

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:vvce-tt-${e.id}-${cur.replace(/-/g, '')}@vvce.ac.in`);
        lines.push(`DTSTART:${fmtIcsStamp(cur, e.startTime)}`);
        lines.push(`DTEND:${fmtIcsStamp(cur, e.endTime)}`);
        lines.push(`SUMMARY:${escapeIcs(summary)}`);
        lines.push(`LOCATION:${escapeIcs(`Room ${e.roomNumber || 'VVCE'}, VVCE Mysuru`)}`);
        lines.push(`DESCRIPTION:${escapeIcs(descParts.join(' — '))}`);
        lines.push('END:VEVENT');
      }
      cur = addDaysIso(cur, 1);
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
