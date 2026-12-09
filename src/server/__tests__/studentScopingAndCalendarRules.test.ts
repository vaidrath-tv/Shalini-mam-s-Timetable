import { describe, expect, it } from 'vitest';
import {
  buildTimetableIcs,
  detectSaturdayCrossSemesterClashes,
  isFirstSaturdayOfMonth,
  resolveEffectiveDay,
  suggestWeekdayForSemester,
  type CalendarBlockLike,
  type CalendarDayOverrideRecord,
  type ClashCheckEntryInput,
  type ClashCheckSectionInfo,
} from '../../lib/calendarRules.ts';
import {
  getFacultyTaughtSectionIds,
  scopeTimetableEntriesForUser,
  type ScopeableTimetableEntry,
} from '../timetableScope.ts';

function makeEntry(overrides: Partial<ScopeableTimetableEntry> & { id: number }): ScopeableTimetableEntry {
  return {
    id: overrides.id,
    departmentId: overrides.departmentId ?? 1,
    semester: overrides.semester ?? 1,
    sectionId: overrides.sectionId ?? 10,
    labBatch: overrides.labBatch ?? null,
    dayOfWeek: overrides.dayOfWeek ?? 'MON',
    slotIndex: overrides.slotIndex ?? 1,
    startTime: overrides.startTime ?? '09:00',
    endTime: overrides.endTime ?? '10:00',
    durationSlots: overrides.durationSlots ?? 1,
    entryType: overrides.entryType ?? 'LECTURE',
    subjectId: overrides.subjectId ?? 100,
    facultyId: overrides.facultyId ?? 50,
    roomId: overrides.roomId ?? 200,
    title: overrides.title ?? `Class #${overrides.id}`,
    isCancelled: overrides.isCancelled ?? false,
    specificDate: overrides.specificDate ?? null,
  };
}

describe('Task A — Student/CR & Faculty Timetable & ICS Scoping', () => {
  const entries: ScopeableTimetableEntry[] = [
    // Own section (10), theory
    makeEntry({ id: 1, departmentId: 1, semester: 1, sectionId: 10, dayOfWeek: 'MON', title: 'AIML Maths' }),
    // Own section (10), lab batch B1
    makeEntry({ id: 2, departmentId: 1, semester: 1, sectionId: 10, dayOfWeek: 'WED', labBatch: 'B1', entryType: 'LAB', title: 'Python Lab (B1)' }),
    // Own section (10), lab batch B2
    makeEntry({ id: 3, departmentId: 1, semester: 1, sectionId: 10, dayOfWeek: 'WED', labBatch: 'B2', entryType: 'LAB', title: 'Python Lab (B2)' }),
    // Different section (20) in same dept
    makeEntry({ id: 4, departmentId: 1, semester: 3, sectionId: 20, dayOfWeek: 'MON', facultyId: 50, title: 'DSA Sec A' }),
    // Different department & section (30)
    makeEntry({ id: 5, departmentId: 2, semester: 5, sectionId: 30, dayOfWeek: 'MON', facultyId: 99, title: 'ECE Signals' }),
  ];

  it('ignores tampered sectionId/departmentId/facultyId/roomId/labBatch params for STUDENT and returns only own section + own labBatch', () => {
    const student = {
      id: 501,
      email: 'student.b1@vvce.ac.in',
      role: 'STUDENT' as const,
      departmentId: 1,
      semester: 1,
      sectionId: 10,
      labBatch: 'B1',
    };

    const scoped = scopeTimetableEntriesForUser({
      actor: student,
      allEntries: entries,
      query: {
        sectionId: 20, // tampered!
        departmentId: 2, // tampered!
        semester: 5, // tampered!
        facultyId: 99, // tampered!
        roomId: 999, // tampered!
        labBatch: 'B2', // tampered!
      },
    });

    expect(scoped.forcedSectionId).toBe(10);
    expect(scoped.entries.map((e) => e.id)).toEqual([1, 2]);
    expect(scoped.entries.every((e) => e.sectionId === 10)).toBe(true);
    expect(scoped.entries.some((e) => e.labBatch === 'B2')).toBe(false);
  });

  it('shows all lab batches of own section (and never other sections) when student labBatch is unassigned', () => {
    const unassignedStudent = {
      id: 502,
      email: 'student.unassigned@vvce.ac.in',
      role: 'CR' as const,
      departmentId: 1,
      semester: 1,
      sectionId: 10,
      labBatch: null,
    };

    const scoped = scopeTimetableEntriesForUser({
      actor: unassignedStudent,
      allEntries: entries,
      query: { sectionId: 30 }, // tampered!
    });

    expect(scoped.entries.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(scoped.entries.every((e) => e.sectionId === 10)).toBe(true);
  });

  it('emits only the student own section classes in exported .ics even when other sections exist', () => {
    const student = {
      id: 501,
      email: 'student.b1@vvce.ac.in',
      role: 'STUDENT' as const,
      departmentId: 1,
      semester: 1,
      sectionId: 10,
      labBatch: 'B1',
    };

    const scoped = scopeTimetableEntriesForUser({
      actor: student,
      allEntries: entries,
      query: { sectionId: 20 },
    });

    const ics = buildTimetableIcs({
      entries: scoped.entries.map((e) => ({
        id: e.id,
        dayOfWeek: e.dayOfWeek,
        startTime: e.startTime,
        endTime: e.endTime,
        title: e.title,
        entryType: e.entryType,
        roomNumber: 'CS-101',
        facultyName: 'Dr. Asha',
        semester: e.semester,
        departmentId: e.departmentId,
        specificDate: e.specificDate,
      })),
      startDateIso: '2026-05-04', // Mon
      endDateIso: '2026-05-08', // Fri
      overrides: [],
      blocks: [],
    });

    expect(ics).toContain('SUMMARY:AIML Maths');
    expect(ics).toContain('SUMMARY:Python Lab (B1)');
    expect(ics).not.toContain('Python Lab (B2)');
    expect(ics).not.toContain('DSA Sec A');
    expect(ics).not.toContain('ECE Signals');
  });

  it('restricts FACULTY section views strictly to sections they teach or class-teach', () => {
    const facultyActor = {
      id: 301,
      email: 'prof.asha@vvce.ac.in',
      role: 'FACULTY' as const,
      departmentId: 1,
      semester: null,
      sectionId: null,
      labBatch: null,
    };

    const taught = getFacultyTaughtSectionIds({
      facultyId: 50,
      allEntries: entries,
      allAssignments: [],
      allSections: [{ id: 10, classTeacherId: null }, { id: 20, classTeacherId: null }, { id: 30, classTeacherId: null }],
    });
    expect(Array.from(taught).sort()).toEqual([10, 20]);

    const allowedRes = scopeTimetableEntriesForUser({
      actor: facultyActor,
      allEntries: entries,
      query: { sectionId: 20 },
      myFacultyId: 50,
      taughtSectionIds: taught,
    });
    expect(allowedRes.forbiddenReason).toBeNull();
    expect(allowedRes.entries.map((e) => e.id)).toEqual([4]);

    const refusedRes = scopeTimetableEntriesForUser({
      actor: facultyActor,
      allEntries: entries,
      query: { sectionId: 30 }, // untaught section!
      myFacultyId: 50,
      taughtSectionIds: taught,
    });
    expect(refusedRes.forbiddenReason).toBeTruthy();
    expect(refusedRes.entries).toHaveLength(0);
  });
});

describe('Task C — Saturday Rules, Effective-Day Precedence, ICS & Cross-Semester Clashes', () => {
  it('identifies the 1st Saturday of every month as a fixed holiday and regular unconfigured Saturdays as non-working', () => {
    // 2026-05-02 is the 1st Saturday of May 2026
    expect(isFirstSaturdayOfMonth('2026-05-02')).toBe(true);
    const firstSat = resolveEffectiveDay('2026-05-02', { semester: 1, departmentId: 1 }, [], []);
    expect(firstSat.isWorking).toBe(false);
    expect(firstSat.source).toBe('FIRST_SATURDAY_RULE');
    expect(firstSat.badge).toBe('Holiday: 1st Saturday');

    // 2026-05-09 is the 2nd Saturday of May 2026 (no override -> non-working by default)
    expect(isFirstSaturdayOfMonth('2026-05-09')).toBe(false);
    const secondSat = resolveEffectiveDay('2026-05-09', { semester: 1, departmentId: 1 }, [], []);
    expect(secondSat.isWorking).toBe(false);
    expect(secondSat.source).toBe('WEEKEND');
  });

  it('enforces resolveEffectiveDay precedence: DEPARTMENT > SEMESTER > COLLEGE > calendar_block > default', () => {
    const date = '2026-05-09'; // 2nd Saturday
    const blocks: CalendarBlockLike[] = [
      { blockType: 'HOLIDAY', title: 'Mid-Term Break', startDate: '2026-05-08', endDate: '2026-05-10' },
    ];
    const collegeOverride: CalendarDayOverrideRecord = {
      academicYear: '2025-26',
      date,
      kind: 'WORKING_AS',
      followsDay: 'MON',
      scope: 'COLLEGE',
      semester: null,
      departmentId: null,
      reason: 'College compensatory day',
    };
    const semOverride: CalendarDayOverrideRecord = {
      academicYear: '2025-26',
      date,
      kind: 'WORKING_AS',
      followsDay: 'WED',
      scope: 'SEMESTER',
      semester: 3,
      departmentId: null,
      reason: 'Sem 3 lab catchup',
    };
    const deptOverride: CalendarDayOverrideRecord = {
      academicYear: '2025-26',
      date,
      kind: 'WORKING_AS',
      followsDay: 'FRI',
      scope: 'DEPARTMENT',
      semester: null,
      departmentId: 2,
      reason: 'ECE accreditation prep',
    };

    // Without overrides, calendar block wins on a weekday (2026-05-08 is Friday)
    const blockWins = resolveEffectiveDay('2026-05-08', { semester: 3, departmentId: 2 }, [], blocks);
    expect(blockWins.isWorking).toBe(false);
    expect(blockWins.source).toBe('CALENDAR_BLOCK');

    // COLLEGE override beats calendar block
    const collegeWins = resolveEffectiveDay(date, { semester: 1, departmentId: 1 }, [collegeOverride], blocks);
    expect(collegeWins.isWorking).toBe(true);
    expect(collegeWins.effectiveDay).toBe('MON');

    // SEMESTER override beats COLLEGE override
    const semWins = resolveEffectiveDay(date, { semester: 3, departmentId: 1 }, [collegeOverride, semOverride], blocks);
    expect(semWins.effectiveDay).toBe('WED');

    // DEPARTMENT override beats SEMESTER and COLLEGE overrides
    const deptWins = resolveEffectiveDay(
      date,
      { semester: 3, departmentId: 2 },
      [collegeOverride, semOverride, deptOverride],
      blocks
    );
    expect(deptWins.effectiveDay).toBe('FRI');
  });

  it('emits substituted Wednesday classes on a WORKING_AS Saturday in .ics and zero events on 1st Saturday or Holiday', () => {
    const overrides: CalendarDayOverrideRecord[] = [
      {
        academicYear: '2025-26',
        date: '2026-05-09', // 2nd Saturday -> follows WED
        kind: 'WORKING_AS',
        followsDay: 'WED',
        scope: 'COLLEGE',
        semester: null,
        departmentId: null,
        reason: 'Compensatory working Saturday',
      },
    ];
    const blocks: CalendarBlockLike[] = [
      { blockType: 'HOLIDAY', title: 'Campus Holiday', startDate: '2026-05-06', endDate: '2026-05-06' }, // Wed holiday
    ];

    const ics = buildTimetableIcs({
      entries: [
        {
          id: 10,
          dayOfWeek: 'WED',
          startTime: '10:30',
          endTime: '11:30',
          title: 'Machine Learning',
          entryType: 'LECTURE',
          roomNumber: 'AI-201',
          facultyName: 'Dr. Ananya',
          semester: 3,
          departmentId: 1,
        },
      ],
      startDateIso: '2026-05-02', // 1st Sat
      endDateIso: '2026-05-09', // 2nd Sat (follows WED)
      overrides,
      blocks,
    });

    // Zero events on 2026-05-02 (1st Saturday) and 2026-05-06 (declared Holiday)
    expect(ics).not.toContain('DTSTART:20260502');
    expect(ics).not.toContain('DTSTART:20260506');
    // Emits Wednesday class on 2026-05-09 with substituted Saturday label
    expect(ics).toContain('DTSTART:20260509T103000');
    expect(ics).toContain('DTEND:20260509T113000');
    expect(ics).toContain('SUMMARY:Machine Learning (SAT follows WED)');

    // Also verify weekday-loss suggestion recommends WED (lost 1 day on 2026-05-06)
    const suggestion = suggestWeekdayForSemester(
      '2026-05-04',
      '2026-05-09',
      { semester: 3, departmentId: 1 },
      [],
      blocks
    );
    expect(suggestion.suggestedDay).toBe('WED');
    expect(suggestion.lostCounts.WED).toBe(1);
    expect(suggestion.explanation).toContain('Wednesday lost 1 day');
  });

  it('detects cross-semester faculty AND room clashes in real clock minutes across Timing Groups A & B, and reports 0 clashes for uniform mapping', () => {
    const sections: ClashCheckSectionInfo[] = [
      { id: 10, name: 'A', semester: 1, departmentId: 1, departmentCode: 'CSE', timingGroup: 'GROUP_A' },
      { id: 20, name: 'A', semester: 3, departmentId: 1, departmentCode: 'CSE', timingGroup: 'GROUP_B' },
    ];

    // Group A Sem 1 has MON 10:30–11:30 with Faculty #7 in Room #301
    // Group B Sem 3 has WED 10:00–11:00 with Faculty #7 in Room #301 (overlaps 10:30–11:00 in real clock minutes!)
    // On MON, Group B Sem 3 has Faculty #8 in Room #302 at 10:00–11:00 (no overlap on uniform MON)
    const allEntries: ClashCheckEntryInput[] = [
      {
        id: 101,
        sectionId: 10,
        departmentId: 1,
        semester: 1,
        dayOfWeek: 'MON',
        startTime: '10:30',
        endTime: '11:30',
        facultyId: 7,
        roomId: 301,
        title: 'C Programming',
      },
      {
        id: 102,
        sectionId: 20,
        departmentId: 1,
        semester: 3,
        dayOfWeek: 'WED',
        startTime: '10:00',
        endTime: '11:00',
        facultyId: 7,
        roomId: 301,
        title: 'Data Structures',
      },
      {
        id: 103,
        sectionId: 20,
        departmentId: 1,
        semester: 3,
        dayOfWeek: 'MON',
        startTime: '10:00',
        endTime: '11:00',
        facultyId: 8,
        roomId: 302,
        title: 'OS Concepts',
      },
    ];

    const facultyNames = new Map<number, string>([
      [7, 'Prof. Vikram'],
      [8, 'Dr. Meena'],
    ]);
    const roomNames = new Map<number, string>([
      [301, 'CS-301 (CS Block)'],
      [302, 'CS-302 (CS Block)'],
    ]);

    // Mixed mapping: Sem 1 follows MON, Sem 3 follows WED -> BOTH faculty & room clash!
    const mixedResult = detectSaturdayCrossSemesterClashes({
      date: '2026-05-09',
      proposedOverridesForDate: [
        {
          academicYear: '2025-26',
          date: '2026-05-09',
          kind: 'WORKING_AS',
          followsDay: 'MON',
          scope: 'SEMESTER',
          semester: 1,
          departmentId: null,
          reason: null,
        },
        {
          academicYear: '2025-26',
          date: '2026-05-09',
          kind: 'WORKING_AS',
          followsDay: 'WED',
          scope: 'SEMESTER',
          semester: 3,
          departmentId: null,
          reason: null,
        },
      ],
      allEntries,
      sections,
      facultyNames,
      roomNames,
    });

    expect(mixedResult.hasClashes).toBe(true);
    expect(mixedResult.clashes.some((c) => c.type === 'FACULTY_CLASH' && c.resourceId === 7)).toBe(true);
    expect(mixedResult.clashes.some((c) => c.type === 'ROOM_CLASH' && c.resourceId === 301)).toBe(true);

    // Uniform mapping: ALL semesters follow MON -> 0 clashes!
    const uniformResult = detectSaturdayCrossSemesterClashes({
      date: '2026-05-09',
      proposedOverridesForDate: [
        {
          academicYear: '2025-26',
          date: '2026-05-09',
          kind: 'WORKING_AS',
          followsDay: 'MON',
          scope: 'COLLEGE',
          semester: null,
          departmentId: null,
          reason: null,
        },
      ],
      allEntries,
      sections,
      facultyNames,
      roomNames,
    });

    expect(uniformResult.hasClashes).toBe(false);
    expect(uniformResult.clashes).toHaveLength(0);
  });
});
