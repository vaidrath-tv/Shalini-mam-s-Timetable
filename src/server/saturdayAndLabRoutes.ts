import { Router, type Response } from 'express';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  academicYears,
  auditLogs,
  calendarDayOverrides,
  departments,
  facultyProfiles,
  notifications,
  rooms,
  sections,
  timetableEntries,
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
  detectSaturdayCrossSemesterClashes,
  getSaturdaysInRange,
  getSaturdayOrdinalInMonth,
  isFirstSaturdayOfMonth,
  isValidIsoDate,
  isWeekdayCode,
  resolveEffectiveDay,
  suggestWeekdayForSemester,
  WEEKDAY_FULL_NAMES,
  type CalendarDayOverrideRecord,
  type WeekdayCode,
} from '../lib/calendarRules.ts';

const router = Router();

async function writeCalendarOrLabAudit(params: {
  actor: AuthenticatedUser;
  action: string;
  entityType: string;
  entityId: string | number;
  summary: string;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
}) {
  try {
    await db.insert(auditLogs).values({
      actorId: params.actor.id,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: params.action,
      entityType: params.entityType,
      entityId: String(params.entityId),
      beforeState: params.beforeState ?? null,
      afterState: params.afterState ?? null,
      summary: params.summary,
    });
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}

function normalizeOverrideRecord(row: typeof calendarDayOverrides.$inferSelect): CalendarDayOverrideRecord {
  const kind = row.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY';
  const scope =
    row.scope === 'DEPARTMENT' || row.scope === 'SEMESTER' || row.scope === 'COLLEGE'
      ? row.scope
      : 'COLLEGE';
  const followsDay = isWeekdayCode(row.followsDay) ? row.followsDay : null;
  return {
    id: row.id,
    academicYear: row.academicYear,
    date: row.date,
    kind,
    followsDay,
    scope,
    semester: row.semester ?? null,
    departmentId: row.departmentId ?? null,
    reason: row.reason ?? null,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
  };
}

function defaultAcademicYearWindow(academicYearLabel: string): { startDate: string; endDate: string } {
  const match = String(academicYearLabel || '').match(/^(\d{4})-(\d{2,4})$/);
  if (match) {
    const y1 = Number(match[1]);
    const y2 = match[2].length === 2 ? Math.floor(y1 / 100) * 100 + Number(match[2]) : Number(match[2]);
    return {
      startDate: `${y1}-08-01`,
      endDate: `${y2}-05-31`,
    };
  }
  const nowYear = new Date().getFullYear();
  return {
    startDate: `${nowYear}-08-01`,
    endDate: `${nowYear + 1}-05-31`,
  };
}

function naturalPrnCompare(a: { prn: string | null; fullName: string }, b: { prn: string | null; fullName: string }) {
  const pa = (a.prn || '').trim();
  const pb = (b.prn || '').trim();
  if (pa && pb && pa !== pb) {
    return pa.localeCompare(pb, undefined, { numeric: true, sensitivity: 'base' });
  }
  if (pa && !pb) return -1;
  if (!pa && pb) return 1;
  return a.fullName.localeCompare(b.fullName, undefined, { sensitivity: 'base' });
}

// ============================================================================
// 1. CALENDAR DAY OVERRIDES & SATURDAY PLANNER (TASK C)
// ============================================================================

router.get('/calendar/day-overrides', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const academicYear = typeof req.query.academicYear === 'string' ? req.query.academicYear.trim() : '';
    const rows = academicYear
      ? await db
          .select()
          .from(calendarDayOverrides)
          .where(eq(calendarDayOverrides.academicYear, academicYear))
          .orderBy(asc(calendarDayOverrides.date), asc(calendarDayOverrides.id))
      : await db
          .select()
          .from(calendarDayOverrides)
          .orderBy(asc(calendarDayOverrides.date), asc(calendarDayOverrides.id));

    res.json(rows.map(normalizeOverrideRecord));
  } catch (err) {
    console.error('Get calendar day overrides error:', err);
    res.status(500).json({ error: 'Unable to fetch calendar day overrides.' });
  }
});

router.get('/calendar/effective-day', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    if (!isValidIsoDate(date)) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required.' });
    }
    const actor = req.authUser!;
    const isStudentOrCr = actor.role === 'STUDENT' || actor.role === 'CR';
    const semester = isStudentOrCr
      ? actor.semester
      : req.query.semester
      ? Number(req.query.semester)
      : actor.semester ?? null;
    const departmentId = isStudentOrCr
      ? actor.departmentId
      : req.query.departmentId
      ? Number(req.query.departmentId)
      : actor.departmentId ?? null;

    const [overridesRaw, blocks] = await Promise.all([
      db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, date)),
      db.select().from(academicCalendarBlocks),
    ]);

    const resolved = resolveEffectiveDay(
      date,
      { semester, departmentId },
      overridesRaw.map(normalizeOverrideRecord),
      blocks
    );
    res.json(resolved);
  } catch (err) {
    console.error('Effective day resolution error:', err);
    res.status(500).json({ error: 'Unable to resolve effective day.' });
  }
});

router.get('/calendar/saturday-planner', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const canEdit = TOP_ADMIN_ROLES.includes(actor.role);

    const [allYears, allDepts, allSections, allOverridesRaw, allBlocks, allSatEntriesRaw, allFaculty, allRooms] =
      await Promise.all([
        db.select().from(academicYears).orderBy(desc(academicYears.isCurrent)),
        db.select().from(departments).orderBy(asc(departments.code)),
        db.select().from(sections).where(eq(sections.active, true)).orderBy(asc(sections.semester), asc(sections.name)),
        db.select().from(calendarDayOverrides).orderBy(asc(calendarDayOverrides.date), asc(calendarDayOverrides.id)),
        db.select().from(academicCalendarBlocks).orderBy(asc(academicCalendarBlocks.startDate)),
        db
          .select()
          .from(timetableEntries)
          .where(and(eq(timetableEntries.dayOfWeek, 'SAT'), eq(timetableEntries.isCancelled, false))),
        db.select().from(facultyProfiles),
        db.select().from(rooms),
      ]);

    const requestedYear = typeof req.query.academicYear === 'string' ? req.query.academicYear.trim() : '';
    const yearRow =
      allYears.find((y) => y.label === requestedYear) ||
      allYears.find((y) => y.isCurrent) ||
      allYears[0] ||
      null;
    const academicYear = requestedYear || yearRow?.label || '2026-27';
    const fallbackWindow = defaultAcademicYearWindow(academicYear);
    const startDate = yearRow?.startDate && isValidIsoDate(yearRow.startDate) ? yearRow.startDate : fallbackWindow.startDate;
    const endDate = yearRow?.endDate && isValidIsoDate(yearRow.endDate) ? yearRow.endDate : fallbackWindow.endDate;

    const overrides = allOverridesRaw
      .filter((o) => o.academicYear === academicYear || (o.date >= startDate && o.date <= endDate))
      .map(normalizeOverrideRecord);

    const activeSemesters = Array.from(new Set(allSections.map((s) => s.semester))).sort((a, b) => a - b);
    const saturdays = getSaturdaysInRange(startDate, endDate);

    // Group Saturdays by YYYY-MM
    const monthMap = new Map<
      string,
      {
        monthKey: string;
        monthLabel: string;
        saturdays: Array<{
          date: string;
          ordinal: number;
          isFirstSaturday: boolean;
          overrides: CalendarDayOverrideRecord[];
          collegeResolution: ReturnType<typeof resolveEffectiveDay>;
          suggestionsBySemester: Record<string, ReturnType<typeof suggestWeekdayForSemester>>;
        }>;
      }
    >();

    for (const satDate of saturdays) {
      const monthKey = satDate.slice(0, 7);
      const [y, m] = monthKey.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, 1));
      const monthLabel = dt.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

      const dateOverrides = overrides.filter((o) => o.date === satDate);
      const collegeResolution = resolveEffectiveDay(satDate, {}, dateOverrides, allBlocks);
      const suggestionsBySemester: Record<string, ReturnType<typeof suggestWeekdayForSemester>> = {};
      for (const sem of activeSemesters) {
        suggestionsBySemester[String(sem)] = suggestWeekdayForSemester(
          startDate,
          satDate,
          { semester: sem },
          overrides,
          allBlocks
        );
      }

      const bucket = monthMap.get(monthKey) || { monthKey, monthLabel, saturdays: [] };
      bucket.saturdays.push({
        date: satDate,
        ordinal: getSaturdayOrdinalInMonth(satDate) || 1,
        isFirstSaturday: isFirstSaturdayOfMonth(satDate),
        overrides: dateOverrides,
        collegeResolution,
        suggestionsBySemester,
      });
      monthMap.set(monthKey, bucket);
    }

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));
    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));

    // List existing regular SAT timetable entries (NEVER auto-deleted)
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const legacySatEntries = allSatEntriesRaw
      .filter((e) => !e.specificDate)
      .filter((e) => !isDeptScoped || (actor.departmentId && e.departmentId === actor.departmentId))
      .map((e) => {
        const sec = secMap.get(e.sectionId);
        const dept = deptMap.get(e.departmentId);
        return {
          id: e.id,
          departmentId: e.departmentId,
          departmentCode: dept?.code || '',
          semester: e.semester,
          sectionId: e.sectionId,
          sectionName: sec?.name || '',
          startTime: e.startTime,
          endTime: e.endTime,
          title: e.title,
          entryType: e.entryType,
          facultyName: e.facultyId ? facMap.get(e.facultyId)?.fullName || 'TBA' : 'TBA',
          roomNumber: e.roomId ? roomMap.get(e.roomId)?.roomNumber || 'TBA' : 'TBA',
        };
      });

    res.json({
      academicYear,
      startDate,
      endDate,
      canEdit,
      activeSemesters,
      departments: allDepts.map((d) => ({ id: d.id, code: d.code, name: d.name })),
      months: Array.from(monthMap.values()),
      legacySatEntries,
    });
  } catch (err) {
    console.error('Saturday planner load error:', err);
    res.status(500).json({ error: 'Unable to load Saturday Planner data.' });
  }
});

router.get('/timetable/saturday-entries', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const [satEntries, allDepts, allSections, allFaculty, allRooms] = await Promise.all([
      db
        .select()
        .from(timetableEntries)
        .where(and(eq(timetableEntries.dayOfWeek, 'SAT'), eq(timetableEntries.isCancelled, false))),
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(facultyProfiles),
      db.select().from(rooms),
    ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));
    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));

    const list = satEntries
      .filter((e) => !e.specificDate)
      .filter((e) => !isDeptScoped || (actor.departmentId && e.departmentId === actor.departmentId))
      .map((e) => ({
        id: e.id,
        departmentId: e.departmentId,
        departmentCode: deptMap.get(e.departmentId)?.code || '',
        semester: e.semester,
        sectionId: e.sectionId,
        sectionName: secMap.get(e.sectionId)?.name || '',
        startTime: e.startTime,
        endTime: e.endTime,
        title: e.title,
        entryType: e.entryType,
        facultyName: e.facultyId ? facMap.get(e.facultyId)?.fullName || 'TBA' : 'TBA',
        roomNumber: e.roomId ? roomMap.get(e.roomId)?.roomNumber || 'TBA' : 'TBA',
      }));

    res.json({ count: list.length, entries: list });
  } catch (err) {
    console.error('List Saturday entries error:', err);
    res.status(500).json({ error: 'Unable to list existing Saturday timetable entries.' });
  }
});

router.post('/calendar/day-overrides/auto-fill', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { academicYear: reqYear, overwrite = false } = req.body || {};

    const allYears = await db.select().from(academicYears).orderBy(desc(academicYears.isCurrent));
    const yearRow =
      allYears.find((y) => y.label === String(reqYear || '').trim()) ||
      allYears.find((y) => y.isCurrent) ||
      allYears[0] ||
      null;
    const academicYear = String(reqYear || '').trim() || yearRow?.label || '2026-27';
    const fallback = defaultAcademicYearWindow(academicYear);
    const startDate = yearRow?.startDate && isValidIsoDate(yearRow.startDate) ? yearRow.startDate : fallback.startDate;
    const endDate = yearRow?.endDate && isValidIsoDate(yearRow.endDate) ? yearRow.endDate : fallback.endDate;

    const firstSats = getSaturdaysInRange(startDate, endDate).filter(isFirstSaturdayOfMonth);
    const existing = await db.select().from(calendarDayOverrides);
    const existingByDate = new Map<string, typeof calendarDayOverrides.$inferSelect[]>();
    for (const row of existing) {
      const list = existingByDate.get(row.date) || [];
      list.push(row);
      existingByDate.set(row.date, list);
    }

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const date of firstSats) {
      const dateRows = existingByDate.get(date) || [];
      const collegeRow = dateRows.find((r) => r.scope === 'COLLEGE');
      if (collegeRow) {
        if (overwrite) {
          await db
            .update(calendarDayOverrides)
            .set({
              academicYear,
              kind: 'HOLIDAY',
              followsDay: null,
              reason: '1st Saturday Fixed Holiday',
              createdBy: actor.id,
            })
            .where(eq(calendarDayOverrides.id, collegeRow.id));
          updatedCount++;
        } else {
          skippedCount++;
        }
      } else if (dateRows.length > 0 && !overwrite) {
        skippedCount++;
      } else {
        if (overwrite && dateRows.length > 0) {
          await db.delete(calendarDayOverrides).where(eq(calendarDayOverrides.date, date));
        }
        await db.insert(calendarDayOverrides).values({
          academicYear,
          date,
          kind: 'HOLIDAY',
          followsDay: null,
          scope: 'COLLEGE',
          semester: null,
          departmentId: null,
          reason: '1st Saturday Fixed Holiday',
          createdBy: actor.id,
        });
        createdCount++;
      }
    }

    await writeCalendarOrLabAudit({
      actor,
      action: 'AUTO_FILL_FIRST_SATURDAYS',
      entityType: 'calendar_day_override',
      entityId: academicYear,
      summary: `Auto-filled 1st Saturday fixed holidays for ${academicYear}: ${createdCount} added, ${updatedCount} updated, ${skippedCount} preserved.`,
    });

    res.json({
      academicYear,
      totalFirstSaturdays: firstSats.length,
      createdCount,
      updatedCount,
      skippedCount,
    });
  } catch (err) {
    console.error('Auto-fill first Saturdays error:', err);
    res.status(500).json({ error: 'Unable to auto-fill 1st Saturdays.' });
  }
});

router.post('/calendar/day-overrides/check-clashes', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { date, entries: proposedEntries } = req.body || {};
    if (!isValidIsoDate(String(date || ''))) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required.' });
    }

    const [allEntries, allSections, allDepts, allFaculty, allRooms, existingDateRows] = await Promise.all([
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(sections).where(eq(sections.active, true)),
      db.select().from(departments),
      db.select().from(facultyProfiles),
      db.select().from(rooms),
      db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, String(date))),
    ]);

    const deptCodeMap = new Map(allDepts.map((d) => [d.id, d.code]));
    const facultyNames = new Map(allFaculty.map((f) => [f.id, f.fullName]));
    const roomNames = new Map(allRooms.map((r) => [r.id, `${r.roomNumber} (${r.building})`]));

    const proposedOverridesForDate: CalendarDayOverrideRecord[] = Array.isArray(proposedEntries)
      ? proposedEntries.map((item: Record<string, unknown>) => ({
          academicYear: String(item.academicYear || '2026-27'),
          date: String(date),
          kind: item.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY',
          followsDay: isWeekdayCode(String(item.followsDay || '')) ? (String(item.followsDay) as WeekdayCode) : null,
          scope:
            item.scope === 'DEPARTMENT' || item.scope === 'SEMESTER' || item.scope === 'COLLEGE'
              ? item.scope
              : 'COLLEGE',
          semester: item.semester != null && item.semester !== '' ? Number(item.semester) : null,
          departmentId: item.departmentId != null && item.departmentId !== '' ? Number(item.departmentId) : null,
          reason: item.reason ? String(item.reason) : null,
        }))
      : existingDateRows.map(normalizeOverrideRecord);

    const clashResult = detectSaturdayCrossSemesterClashes({
      date: String(date),
      proposedOverridesForDate,
      allEntries,
      sections: allSections.map((s) => ({
        id: s.id,
        name: s.name,
        semester: s.semester,
        departmentId: s.departmentId,
        departmentCode: deptCodeMap.get(s.departmentId) || '',
        timingGroup: s.timingGroup,
      })),
      facultyNames,
      roomNames,
    });

    res.json(clashResult);
  } catch (err) {
    console.error('Saturday clash check error:', err);
    res.status(500).json({ error: 'Unable to check cross-semester clashes.' });
  }
});

router.put('/calendar/day-overrides', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const body = req.body || {};
    const date = String(body.date || '').trim();
    if (!isValidIsoDate(date)) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required.' });
    }

    const academicYear = String(body.academicYear || '2026-27').trim() || '2026-27';
    const allowClashes = Boolean(body.allowClashes);
    const replaceDate = body.replaceDate !== false;

    const rawItems: Array<Record<string, unknown>> = Array.isArray(body.entries)
      ? body.entries
      : [body];

    const normalizedItems: CalendarDayOverrideRecord[] = [];
    for (const item of rawItems) {
      const kind = String(item.kind || '').toUpperCase();
      if (kind !== 'HOLIDAY' && kind !== 'WORKING_AS') {
        return res.status(400).json({ error: 'Override kind must be HOLIDAY or WORKING_AS.' });
      }
      const scope = String(item.scope || 'COLLEGE').toUpperCase();
      if (scope !== 'COLLEGE' && scope !== 'SEMESTER' && scope !== 'DEPARTMENT') {
        return res.status(400).json({ error: 'Override scope must be COLLEGE, SEMESTER, or DEPARTMENT.' });
      }
      const followsDayRaw = item.followsDay ? String(item.followsDay).toUpperCase() : null;
      if (kind === 'WORKING_AS' && !isWeekdayCode(followsDayRaw)) {
        return res.status(400).json({ error: 'WORKING_AS overrides must specify followsDay (MON to FRI).' });
      }
      const semester =
        scope === 'SEMESTER' || (scope === 'DEPARTMENT' && item.semester != null && item.semester !== '')
          ? Number(item.semester)
          : null;
      if (scope === 'SEMESTER' && (!semester || Number.isNaN(semester))) {
        return res.status(400).json({ error: 'SEMESTER scope requires a valid semester number.' });
      }
      const departmentId =
        scope === 'DEPARTMENT' && item.departmentId != null && item.departmentId !== ''
          ? Number(item.departmentId)
          : null;
      if (scope === 'DEPARTMENT' && (!departmentId || Number.isNaN(departmentId))) {
        return res.status(400).json({ error: 'DEPARTMENT scope requires a valid department.' });
      }

      normalizedItems.push({
        academicYear,
        date,
        kind: kind as 'HOLIDAY' | 'WORKING_AS',
        followsDay: kind === 'WORKING_AS' ? (followsDayRaw as WeekdayCode) : null,
        scope: scope as 'COLLEGE' | 'SEMESTER' | 'DEPARTMENT',
        semester,
        departmentId,
        reason: typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim().slice(0, 180) : null,
      });
    }

    // Load existing overrides for this date + timetable entries for clash detection
    const [existingForDate, allEntries, allSections, allDepts, allFaculty, allRooms] = await Promise.all([
      db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, date)),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(sections).where(eq(sections.active, true)),
      db.select().from(departments),
      db.select().from(facultyProfiles),
      db.select().from(rooms),
    ]);

    const effectiveProposedForDate: CalendarDayOverrideRecord[] = replaceDate
      ? normalizedItems
      : [
          ...existingForDate
            .map(normalizeOverrideRecord)
            .filter(
              (ex) =>
                !normalizedItems.some(
                  (n) =>
                    n.scope === ex.scope &&
                    (n.semester ?? 0) === (ex.semester ?? 0) &&
                    (n.departmentId ?? 0) === (ex.departmentId ?? 0)
                )
            ),
          ...normalizedItems,
        ];

    const hasWorkingMapping = effectiveProposedForDate.some((o) => o.kind === 'WORKING_AS');
    let clashResult = null;
    if (hasWorkingMapping) {
      const deptCodeMap = new Map(allDepts.map((d) => [d.id, d.code]));
      const facultyNames = new Map(allFaculty.map((f) => [f.id, f.fullName]));
      const roomNames = new Map(allRooms.map((r) => [r.id, `${r.roomNumber} (${r.building})`]));
      clashResult = detectSaturdayCrossSemesterClashes({
        date,
        proposedOverridesForDate: effectiveProposedForDate,
        allEntries,
        sections: allSections.map((s) => ({
          id: s.id,
          name: s.name,
          semester: s.semester,
          departmentId: s.departmentId,
          departmentCode: deptCodeMap.get(s.departmentId) || '',
          timingGroup: s.timingGroup,
        })),
        facultyNames,
        roomNames,
      });
      if (clashResult.hasClashes && !allowClashes) {
        return res.status(409).json({
          error: `${clashResult.clashes.length} cross-semester clash(es) detected on ${date}. Review conflicts or apply the safest uniform weekday mapping.`,
          clashResult,
        });
      }
    }

    // Persist changes cleanly
    if (replaceDate) {
      await db.delete(calendarDayOverrides).where(eq(calendarDayOverrides.date, date));
    } else {
      for (const item of normalizedItems) {
        const matched = existingForDate.find(
          (ex) =>
            ex.scope === item.scope &&
            (ex.semester ?? 0) === (item.semester ?? 0) &&
            (ex.departmentId ?? 0) === (item.departmentId ?? 0)
        );
        if (matched) {
          await db.delete(calendarDayOverrides).where(eq(calendarDayOverrides.id, matched.id));
        }
      }
    }

    const inserted =
      normalizedItems.length > 0
        ? await db
            .insert(calendarDayOverrides)
            .values(
              normalizedItems.map((n) => ({
                academicYear: n.academicYear,
                date: n.date,
                kind: n.kind,
                followsDay: n.followsDay,
                scope: n.scope,
                semester: n.semester,
                departmentId: n.departmentId,
                reason: n.reason,
                createdBy: actor.id,
              }))
            )
            .returning()
        : [];

    // Notify affected students and faculty when a Saturday/day override is declared or changed
    const notifValues: Array<typeof notifications.$inferInsert> = [];
    for (const item of normalizedItems) {
      const actionSummary =
        item.kind === 'HOLIDAY'
          ? `Declared Holiday${item.reason ? ` (${item.reason})` : ''}`
          : `Working Day following ${WEEKDAY_FULL_NAMES[item.followsDay!]} (${item.followsDay}) timetable${
              item.reason ? ` — ${item.reason}` : ''
            }`;

      if (item.scope === 'COLLEGE') {
        for (const role of ['STUDENT', 'CR', 'FACULTY']) {
          notifValues.push({
            targetRole: role,
            category: 'TIMETABLE_CHANGE',
            priority: 'HIGH',
            title: `Saturday Schedule Updated: ${date}`,
            message: `${date} is set as: ${actionSummary}. Check My Timetable for the updated schedule.`,
            metadata: { date, actionView: 'timetable', overrideKind: item.kind, followsDay: item.followsDay },
            createdBy: actor.id,
          });
        }
      } else if (item.scope === 'SEMESTER' && item.semester) {
        const affectedSections = allSections.filter((s) => s.semester === item.semester);
        for (const sec of affectedSections) {
          notifValues.push({
            targetSectionId: sec.id,
            category: 'TIMETABLE_CHANGE',
            priority: 'HIGH',
            title: `Sem ${item.semester} Saturday Update (${date})`,
            message: `For Semester ${item.semester}, ${date} is set as: ${actionSummary}.`,
            metadata: { date, semester: item.semester, actionView: 'timetable' },
            createdBy: actor.id,
          });
        }
        // Notify faculty teaching those sections
        const secIdSet = new Set(affectedSections.map((s) => s.id));
        const affectedFacultyIds = new Set(
          allEntries.filter((e) => secIdSet.has(e.sectionId) && e.facultyId).map((e) => e.facultyId!)
        );
        for (const fac of allFaculty) {
          if (affectedFacultyIds.has(fac.id) && fac.userId) {
            notifValues.push({
              userId: fac.userId,
              category: 'TIMETABLE_CHANGE',
              priority: 'HIGH',
              title: `Sem ${item.semester} Saturday Schedule (${date})`,
              message: `Semester ${item.semester} classes on ${date}: ${actionSummary}.`,
              metadata: { date, semester: item.semester, actionView: 'timetable' },
              createdBy: actor.id,
            });
          }
        }
      } else if (item.scope === 'DEPARTMENT' && item.departmentId) {
        const dept = allDepts.find((d) => d.id === item.departmentId);
        notifValues.push({
          targetDepartmentId: item.departmentId,
          category: 'TIMETABLE_CHANGE',
          priority: 'HIGH',
          title: `${dept?.code || 'Department'} Saturday Update (${date})`,
          message: `For ${dept?.code || 'your department'}${item.semester ? ` Sem ${item.semester}` : ''}, ${date} is set as: ${actionSummary}.`,
          metadata: { date, departmentId: item.departmentId, semester: item.semester, actionView: 'timetable' },
          createdBy: actor.id,
        });
      }
    }

    if (notifValues.length > 0) {
      await db.insert(notifications).values(notifValues);
    }

    await writeCalendarOrLabAudit({
      actor,
      action: 'UPSERT_CALENDAR_DAY_OVERRIDE',
      entityType: 'calendar_day_override',
      entityId: date,
      beforeState: { count: existingForDate.length },
      afterState: { count: inserted.length, items: normalizedItems, allowClashes },
      summary: `Updated Saturday/day override for ${date} (${normalizedItems.length} rule(s)).`,
    });

    res.json({
      date,
      saved: inserted.map(normalizeOverrideRecord),
      notificationsSent: notifValues.length,
      clashResult,
    });
  } catch (err) {
    console.error('Upsert calendar day override error:', err);
    res.status(500).json({ error: 'Unable to save calendar day override.' });
  }
});

router.delete('/calendar/day-overrides/:id', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid override ID.' });
    }
    const [existing] = await db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Calendar override not found.' });

    await db.delete(calendarDayOverrides).where(eq(calendarDayOverrides.id, id));
    await writeCalendarOrLabAudit({
      actor: req.authUser!,
      action: 'DELETE_CALENDAR_DAY_OVERRIDE',
      entityType: 'calendar_day_override',
      entityId: id,
      beforeState: existing as unknown as Record<string, unknown>,
      summary: `Removed calendar override for ${existing.date} (${existing.scope}).`,
    });
    res.json({ deleted: true, id });
  } catch (err) {
    console.error('Delete calendar day override error:', err);
    res.status(500).json({ error: 'Unable to delete calendar day override.' });
  }
});

// ============================================================================
// 2. SECTION LAB BATCH ASSIGNMENT TOOL (TASK B.4)
// Authorized: SUPER_ADMIN, COLLEGE_ADMIN, DEAN, own-dept HOD/DEPT_ADMIN,
// and the section's assigned Class Teacher (FACULTY).
// ============================================================================

async function authorizeLabBatchManagement(
  actor: AuthenticatedUser,
  sectionRow: typeof sections.$inferSelect
): Promise<{ allowed: boolean; reason?: string }> {
  if (TOP_ADMIN_ROLES.includes(actor.role)) {
    return { allowed: true };
  }
  if (actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') {
    if (actor.departmentId && Number(actor.departmentId) === Number(sectionRow.departmentId)) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'HODs and department admins can only manage lab batches in their own department.' };
  }
  if (actor.role === 'FACULTY') {
    const allFac = await db.select().from(facultyProfiles);
    const myFac = allFac.find(
      (f) => (f.userId && f.userId === actor.id) || f.email.toLowerCase() === actor.email.toLowerCase()
    );
    if (myFac && sectionRow.classTeacherId && Number(sectionRow.classTeacherId) === Number(myFac.id)) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Only the assigned Class Teacher, HOD, or Administrator can manage lab batches for this section.' };
  }
  return { allowed: false, reason: 'You do not have permission to manage lab batch assignments.' };
}

router.get('/sections/:id/lab-batches', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const secId = Number(req.params.id);
    if (!Number.isFinite(secId) || secId <= 0) {
      return res.status(400).json({ error: 'Invalid section ID.' });
    }
    const [sec] = await db.select().from(sections).where(eq(sections.id, secId)).limit(1);
    if (!sec) return res.status(404).json({ error: 'Section not found.' });

    const authz = await authorizeLabBatchManagement(req.authUser!, sec);
    if (!authz.allowed) {
      return res.status(403).json({ error: authz.reason });
    }

    const [deptRow] = await db.select().from(departments).where(eq(departments.id, sec.departmentId)).limit(1);
    const sectionUsers = await db
      .select({
        id: users.id,
        fullName: users.fullName,
        prn: users.prn,
        email: users.email,
        role: users.role,
        labBatch: users.labBatch,
        active: users.active,
      })
      .from(users)
      .where(and(eq(users.sectionId, sec.id), eq(users.active, true), inArray(users.role, ['STUDENT', 'CR'])));

    const sortedStudents = [...sectionUsers].sort(naturalPrnCompare);
    const batches = Array.isArray(sec.labBatches) && sec.labBatches.length > 0 ? sec.labBatches : ['B1', 'B2'];
    const counts: Record<string, number> = { UNASSIGNED: 0 };
    for (const b of batches) counts[b] = 0;
    for (const st of sortedStudents) {
      if (st.labBatch && counts[st.labBatch] !== undefined) {
        counts[st.labBatch] += 1;
      } else if (st.labBatch) {
        counts[st.labBatch] = (counts[st.labBatch] || 0) + 1;
      } else {
        counts.UNASSIGNED += 1;
      }
    }

    res.json({
      section: {
        id: sec.id,
        name: sec.name,
        semester: sec.semester,
        departmentId: sec.departmentId,
        departmentCode: deptRow?.code || '',
        departmentName: deptRow?.name || '',
        labBatches: batches,
      },
      students: sortedStudents,
      counts,
    });
  } catch (err) {
    console.error('Get section lab batches error:', err);
    res.status(500).json({ error: 'Unable to load section lab batch assignments.' });
  }
});

router.post('/sections/:id/lab-batches/auto-split', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const secId = Number(req.params.id);
    if (!Number.isFinite(secId) || secId <= 0) {
      return res.status(400).json({ error: 'Invalid section ID.' });
    }
    const [sec] = await db.select().from(sections).where(eq(sections.id, secId)).limit(1);
    if (!sec) return res.status(404).json({ error: 'Section not found.' });

    const authz = await authorizeLabBatchManagement(req.authUser!, sec);
    if (!authz.allowed) {
      return res.status(403).json({ error: authz.reason });
    }

    const body = req.body || {};
    const requestedBatches: string[] = Array.isArray(body.labBatches)
      ? body.labBatches.map((b: unknown) => String(b).trim().toUpperCase()).filter(Boolean)
      : Array.isArray(sec.labBatches) && sec.labBatches.length > 0
      ? sec.labBatches
      : ['B1', 'B2'];
    const batches = requestedBatches.length > 0 ? Array.from(new Set(requestedBatches)) : ['B1', 'B2'];
    const commit = Boolean(body.commit);

    const sectionUsers = await db
      .select({
        id: users.id,
        fullName: users.fullName,
        prn: users.prn,
        email: users.email,
        role: users.role,
        labBatch: users.labBatch,
      })
      .from(users)
      .where(and(eq(users.sectionId, sec.id), eq(users.active, true), inArray(users.role, ['STUDENT', 'CR'])));

    const sorted = [...sectionUsers].sort(naturalPrnCompare);
    const total = sorted.length;
    const numBatches = batches.length;
    const baseSize = Math.floor(total / numBatches);
    const remainder = total % numBatches;

    const assignments: Array<{ userId: number; fullName: string; prn: string | null; previousBatch: string | null; labBatch: string }> = [];
    let cursor = 0;
    for (let bIdx = 0; bIdx < numBatches; bIdx++) {
      const size = baseSize + (bIdx < remainder ? 1 : 0);
      const batchLabel = batches[bIdx];
      for (let i = 0; i < size && cursor < total; i++, cursor++) {
        const st = sorted[cursor];
        assignments.push({
          userId: st.id,
          fullName: st.fullName,
          prn: st.prn,
          previousBatch: st.labBatch ?? null,
          labBatch: batchLabel,
        });
      }
    }

    if (commit) {
      if (JSON.stringify(batches) !== JSON.stringify(sec.labBatches || [])) {
        await db.update(sections).set({ labBatches: batches }).where(eq(sections.id, sec.id));
      }
      for (const a of assignments) {
        await db
          .update(users)
          .set({ labBatch: a.labBatch })
          .where(and(eq(users.id, a.userId), eq(users.sectionId, sec.id)));
      }
      await writeCalendarOrLabAudit({
        actor: req.authUser!,
        action: 'AUTO_SPLIT_LAB_BATCHES',
        entityType: 'section',
        entityId: sec.id,
        afterState: { batches, studentCount: assignments.length },
        summary: `Auto-split ${assignments.length} student(s) in Sem ${sec.semester} Sec ${sec.name} into batches ${batches.join(', ')} by USN order.`,
      });
    }

    res.json({
      sectionId: sec.id,
      labBatches: batches,
      committed: commit,
      assignments,
    });
  } catch (err) {
    console.error('Auto-split lab batches error:', err);
    res.status(500).json({ error: 'Unable to auto-split lab batches.' });
  }
});

router.put('/sections/:id/lab-batches', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const secId = Number(req.params.id);
    if (!Number.isFinite(secId) || secId <= 0) {
      return res.status(400).json({ error: 'Invalid section ID.' });
    }
    const [sec] = await db.select().from(sections).where(eq(sections.id, secId)).limit(1);
    if (!sec) return res.status(404).json({ error: 'Section not found.' });

    const authz = await authorizeLabBatchManagement(req.authUser!, sec);
    if (!authz.allowed) {
      return res.status(403).json({ error: authz.reason });
    }

    const body = req.body || {};
    const batches: string[] = Array.isArray(body.labBatches)
      ? Array.from(new Set(body.labBatches.map((b: unknown) => String(b).trim().toUpperCase()).filter(Boolean)))
      : Array.isArray(sec.labBatches) && sec.labBatches.length > 0
      ? sec.labBatches
      : ['B1', 'B2'];
    const allowedBatchSet = new Set(batches);

    const assignments: Array<{ userId: number; labBatch: string | null }> = Array.isArray(body.assignments)
      ? body.assignments
      : [];

    const validSectionStudents = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.sectionId, sec.id), inArray(users.role, ['STUDENT', 'CR'])));
    const validIdSet = new Set(validSectionStudents.map((u) => u.id));

    for (const a of assignments) {
      const uid = Number(a.userId);
      if (!validIdSet.has(uid)) {
        return res.status(400).json({ error: `Student #${uid} does not belong to this section.` });
      }
      const cleanBatch = a.labBatch ? String(a.labBatch).trim().toUpperCase() : null;
      if (cleanBatch && !allowedBatchSet.has(cleanBatch)) {
        return res.status(400).json({ error: `Invalid lab batch "${cleanBatch}". Allowed batches: ${batches.join(', ')}.` });
      }
    }

    if (Array.isArray(body.labBatches) && batches.length > 0) {
      await db.update(sections).set({ labBatches: batches }).where(eq(sections.id, sec.id));
    }

    let updatedCount = 0;
    for (const a of assignments) {
      const uid = Number(a.userId);
      const cleanBatch = a.labBatch ? String(a.labBatch).trim().toUpperCase() : null;
      await db
        .update(users)
        .set({ labBatch: cleanBatch })
        .where(and(eq(users.id, uid), eq(users.sectionId, sec.id)));
      updatedCount++;
    }

    await writeCalendarOrLabAudit({
      actor: req.authUser!,
      action: 'UPDATE_SECTION_LAB_BATCHES',
      entityType: 'section',
      entityId: sec.id,
      afterState: { batches, updatedCount },
      summary: `Saved manual lab batch assignments for ${updatedCount} student(s) in Sem ${sec.semester} Sec ${sec.name}.`,
    });

    res.json({ updated: true, updatedCount, labBatches: batches });
  } catch (err) {
    console.error('Save lab batches error:', err);
    res.status(500).json({ error: 'Unable to save lab batch assignments.' });
  }
});

export default router;
