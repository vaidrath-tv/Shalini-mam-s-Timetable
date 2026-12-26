import { describe, expect, it } from 'vitest';
import {
  computeStudentAcademicAssignment,
  deriveSemesterFromYearAndTerm,
  formatAcademicReviewStatusLabel,
  formatYearOfStudyLabel,
  normalizeAcademicTerm,
  parseAcademicYearStart,
  parseStudentPrnOrEmail,
} from '../../lib/studentYear.ts';
import { isStudentAlreadyPromotedForPeriod } from '../studentAcademicService.ts';
import { scopeTimetableEntriesForUser, type ScopeableTimetableEntry } from '../timetableScope.ts';

describe('Academic year label & term helpers', () => {
  it('parses start year from app academic year labels and never falls back to calendar year', () => {
    expect(parseAcademicYearStart('2026-27')).toBe(2026);
    expect(parseAcademicYearStart('2026-2027')).toBe(2026);
    expect(parseAcademicYearStart(' 2025 / 26 ')).toBe(2025);
    expect(parseAcademicYearStart('2024')).toBe(2024);
    expect(parseAcademicYearStart('')).toBeNull();
    expect(parseAcademicYearStart(null)).toBeNull();
    expect(parseAcademicYearStart('invalid-year')).toBeNull();
    expect(parseAcademicYearStart('1800-01')).toBeNull();
  });

  it('normalizes term to ODD or EVEN and maps year of study to semester', () => {
    expect(normalizeAcademicTerm('EVEN')).toBe('EVEN');
    expect(normalizeAcademicTerm(' even ')).toBe('EVEN');
    expect(normalizeAcademicTerm('ODD')).toBe('ODD');
    expect(normalizeAcademicTerm('')).toBe('ODD');
    expect(normalizeAcademicTerm(undefined)).toBe('ODD');

    // ODD term: 1st->1, 2nd->3, 3rd->5, 4th->7
    expect(deriveSemesterFromYearAndTerm(1, 'ODD')).toBe(1);
    expect(deriveSemesterFromYearAndTerm(2, 'ODD')).toBe(3);
    expect(deriveSemesterFromYearAndTerm(3, 'ODD')).toBe(5);
    expect(deriveSemesterFromYearAndTerm(4, 'ODD')).toBe(7);

    // EVEN term: 1st->2, 2nd->4, 3rd->6, 4th->8
    expect(deriveSemesterFromYearAndTerm(1, 'EVEN')).toBe(2);
    expect(deriveSemesterFromYearAndTerm(2, 'EVEN')).toBe(4);
    expect(deriveSemesterFromYearAndTerm(3, 'EVEN')).toBe(6);
    expect(deriveSemesterFromYearAndTerm(4, 'EVEN')).toBe(8);
  });

  it('formats labels clearly for UI display', () => {
    expect(formatYearOfStudyLabel(1)).toBe('1st Year');
    expect(formatYearOfStudyLabel(2)).toBe('2nd Year');
    expect(formatYearOfStudyLabel(3)).toBe('3rd Year');
    expect(formatYearOfStudyLabel(4)).toBe('4th Year');
    expect(formatYearOfStudyLabel(null)).toBe('—');

    expect(formatAcademicReviewStatusLabel('VALID')).toBe('Valid');
    expect(formatAcademicReviewStatusLabel('COMPLETION_REVIEW')).toBe('Completion Review');
    expect(formatAcademicReviewStatusLabel('ADMIN_REVIEW')).toBe('Admin Review');
    expect(formatAcademicReviewStatusLabel('OVERRIDDEN')).toBe('Overridden');
    expect(formatAcademicReviewStatusLabel('UNPARSED')).toBe('Needs Joining Year');
  });
});

describe('Student PRN/email parsing for year-of-study auto-assignment', () => {
  it('parses all 6 branch codes exactly and never reads cseaiml as cse', () => {
    const cases = [
      { input: '26vvcecseaiml0198@vvce.ac.in', joiningYear: 2026, dept: 'CSE-AIML', code: 'cseaiml' },
      { input: '25VVCECSE0012@VVCE.AC.IN', joiningYear: 2025, dept: 'CSE', code: 'cse' },
      { input: '24vvcecv0034@vvce.ac.in', joiningYear: 2024, dept: 'CV', code: 'cv' },
      { input: '23vvceec0056@vvce.ac.in', joiningYear: 2023, dept: 'ECE', code: 'ec' },
      { input: '22vvceeee0078@vvce.ac.in', joiningYear: 2022, dept: 'EEE', code: 'eee' },
      { input: '21vvceme0099@vvce.ac.in', joiningYear: 2021, dept: 'ME', code: 'me' },
    ];
    for (const tc of cases) {
      const parsed = parseStudentPrnOrEmail({ email: tc.input });
      expect(parsed.isStudentPattern).toBe(true);
      expect(parsed.matched).toBe(true);
      expect(parsed.joiningYear).toBe(tc.joiningYear);
      expect(parsed.branchCode).toBe(tc.code);
      expect(parsed.departmentCode).toBe(tc.dept);
      expect(parsed.source).toBe('EMAIL');
    }

    // Explicitly falls back to PRN if email is non-standard
    const fromPrn = parseStudentPrnOrEmail({ email: 'student.alias@gmail.com', prn: '26VVCECSEAIML0198' });
    expect(fromPrn.matched).toBe(true);
    expect(fromPrn.prn).toBe('26vvcecseaiml0198');
    expect(fromPrn.joiningYear).toBe(2026);
    expect(fromPrn.departmentCode).toBe('CSE-AIML');
    expect(fromPrn.source).toBe('PRN');
  });

  it('handles unknown branch codes and non-matching formats without guessing', () => {
    const unknown = parseStudentPrnOrEmail({ email: '26vvcebiotech0001@vvce.ac.in' });
    expect(unknown.isStudentPattern).toBe(true);
    expect(unknown.matched).toBe(false);
    expect(unknown.joiningYear).toBe(2026);
    expect(unknown.departmentCode).toBeNull();

    const bad = parseStudentPrnOrEmail({ email: 'faculty.name@vvce.ac.in', prn: '4VV24CI012' });
    expect(bad.isStudentPattern).toBe(false);
    expect(bad.matched).toBe(false);
    expect(bad.joiningYear).toBeNull();
    expect(bad.departmentCode).toBeNull();
  });
});

describe('computeStudentAcademicAssignment rules', () => {
  it('computes valid years 1 to 4 strictly from the app academic year and never guesses section', () => {
    const appStart = parseAcademicYearStart('2026-27'); // 2026
    expect(appStart).toBe(2026);

    const expectedByJoining = [
      { joiningYear: 2026, year: 1, oddSem: 1, evenSem: 2 },
      { joiningYear: 2025, year: 2, oddSem: 3, evenSem: 4 },
      { joiningYear: 2024, year: 3, oddSem: 5, evenSem: 6 },
      { joiningYear: 2023, year: 4, oddSem: 7, evenSem: 8 },
    ];

    for (const tc of expectedByJoining) {
      const odd = computeStudentAcademicAssignment({
        joiningYear: tc.joiningYear,
        currentAcademicYearStart: appStart,
        currentTerm: 'ODD',
        parsedDepartmentId: 2,
      });
      expect(odd.status).toBe('VALID');
      expect(odd.yearOfStudy).toBe(tc.year);
      expect(odd.semester).toBe(tc.oddSem);
      expect(odd.departmentId).toBe(2);
      expect(odd.sectionId).toBeNull(); // never guessed
      expect(odd.needsSection).toBe(true);

      const even = computeStudentAcademicAssignment({
        joiningYear: tc.joiningYear,
        currentAcademicYearStart: appStart,
        currentTerm: 'EVEN',
        parsedDepartmentId: 2,
        existingSectionId: 14,
      });
      expect(even.status).toBe('VALID');
      expect(even.yearOfStudy).toBe(tc.year);
      expect(even.semester).toBe(tc.evenSem);
      expect(even.sectionId).toBe(14);
      expect(even.needsSection).toBe(false);
    }
  });

  it('January edge case: inside academic year 2026-27 (EVEN term), January 2027 still computes from 2026 (NOT calendar year 2027)', () => {
    // Even if Date is 2027-01-15, the app academic year label configured by admin is still "2026-27".
    const configuredAcademicYearLabel = '2026-27';
    const academicYearStart = parseAcademicYearStart(configuredAcademicYearLabel);
    expect(academicYearStart).toBe(2026);

    const janStudent = computeStudentAcademicAssignment({
      joiningYear: 2026,
      currentAcademicYearStart: academicYearStart,
      currentTerm: 'EVEN',
      parsedDepartmentId: 2,
    });
    // Must be 1st Year, Sem 2 (NOT 2nd Year!)
    expect(janStudent.status).toBe('VALID');
    expect(janStudent.rawYearOfStudy).toBe(1);
    expect(janStudent.yearOfStudy).toBe(1);
    expect(janStudent.semester).toBe(2);
    expect(janStudent.sectionId).toBeNull();

    // Only once admin explicitly advances the app's academic year to "2027-28" does year increment to 2.
    const nextAcademicYearStart = parseAcademicYearStart('2027-28');
    const afterAdminSwitch = computeStudentAcademicAssignment({
      joiningYear: 2026,
      currentAcademicYearStart: nextAcademicYearStart,
      currentTerm: 'ODD',
      parsedDepartmentId: 2,
    });
    expect(afterAdminSwitch.yearOfStudy).toBe(2);
    expect(afterAdminSwitch.semester).toBe(3);
  });

  it('flags year > 4 for COMPLETION_REVIEW and year < 1 for ADMIN_REVIEW without wiping existing values', () => {
    const above4 = computeStudentAcademicAssignment({
      joiningYear: 2022,
      currentAcademicYearStart: 2026,
      currentTerm: 'ODD',
      existingYearOfStudy: 4,
      existingSemester: 7,
      existingDepartmentId: 1,
      existingSectionId: 10,
    });
    expect(above4.status).toBe('COMPLETION_REVIEW');
    expect(above4.rawYearOfStudy).toBe(5);
    expect(above4.yearOfStudy).toBe(4);
    expect(above4.semester).toBe(7);
    expect(above4.sectionId).toBe(10);
    expect(above4.reviewReason).toContain('completion review');

    const below1 = computeStudentAcademicAssignment({
      joiningYear: 2027,
      currentAcademicYearStart: 2026,
      currentTerm: 'ODD',
      existingDepartmentId: 1,
    });
    expect(below1.status).toBe('ADMIN_REVIEW');
    expect(below1.rawYearOfStudy).toBe(0);
    expect(below1.yearOfStudy).toBeNull();
    expect(below1.semester).toBeNull();
    expect(below1.reviewReason).toContain('admin review');
  });

  it('handles missing configured academic year and unparsed joining year safely', () => {
    const noYear = computeStudentAcademicAssignment({
      joiningYear: 2026,
      currentAcademicYearStart: null,
      currentTerm: 'ODD',
    });
    expect(noYear.status).toBe('ADMIN_REVIEW');

    const unparsed = computeStudentAcademicAssignment({
      joiningYear: null,
      currentAcademicYearStart: 2026,
      currentTerm: 'ODD',
    });
    expect(unparsed.status).toBe('UNPARSED');
  });

  it('preserves manual overrides (lateral entry, branch change, year-back) even after academic year advances', () => {
    // Lateral entry student joined in 2026 directly into 2nd year (Sem 3), CSE-AIML, Sec B.
    const lateral = computeStudentAcademicAssignment({
      joiningYear: 2026,
      currentAcademicYearStart: 2026,
      currentTerm: 'ODD',
      parsedDepartmentId: 1, // automatic would say CSE / 1st Year / Sem 1
      existingOverride: {
        manualOverride: true,
        overrideFields: ['year', 'semester', 'branch', 'section'],
        overrideReason: 'Lateral entry — joins directly in 2nd year',
      },
      existingYearOfStudy: 2,
      existingSemester: 3,
      existingDepartmentId: 2,
      existingSectionId: 22,
    });

    expect(lateral.status).toBe('OVERRIDDEN');
    expect(lateral.overridden).toBe(true);
    expect(lateral.yearOfStudy).toBe(2);
    expect(lateral.semester).toBe(3);
    expect(lateral.departmentId).toBe(2);
    expect(lateral.sectionId).toBe(22);
    expect(lateral.reviewReason).toContain('Lateral entry');

    // Even when academic year advances to 2027-28 EVEN, override stays locked until admin clicks "Reset to automatic".
    const stillLocked = computeStudentAcademicAssignment({
      joiningYear: 2026,
      currentAcademicYearStart: 2027,
      currentTerm: 'EVEN',
      parsedDepartmentId: 1,
      existingOverride: {
        manualOverride: true,
        overrideFields: ['year', 'semester'],
        overrideReason: 'Year-back repeat',
      },
      existingYearOfStudy: 2,
      existingSemester: 3,
      existingDepartmentId: 2,
      existingSectionId: 22,
    });
    expect(stillLocked.status).toBe('OVERRIDDEN');
    expect(stillLocked.yearOfStudy).toBe(2);
    expect(stillLocked.semester).toBe(3);

    // After Reset to automatic (manualOverride: false), recalculates cleanly from app academic year.
    const resetAuto = computeStudentAcademicAssignment({
      joiningYear: 2026,
      currentAcademicYearStart: 2027,
      currentTerm: 'EVEN',
      parsedDepartmentId: 1,
      existingOverride: { manualOverride: false },
      existingDepartmentId: 2,
      existingSectionId: 22,
    });
    expect(resetAuto.status).toBe('VALID');
    expect(resetAuto.overridden).toBe(false);
    expect(resetAuto.yearOfStudy).toBe(2);
    expect(resetAuto.semester).toBe(4);
    expect(resetAuto.sectionId).toBe(22);
  });
});

describe('Semester Promotion consistency', () => {
  it('detects students already promoted for the current academic year so they are never promoted twice', () => {
    const byMeta = isStudentAlreadyPromotedForPeriod({
      studentUserId: 10,
      currentAcademicYearLabel: '2026-27',
      academicAssignment: { lastPromotedAcademicYear: '2026-27', lastPromotionRunId: 4 },
      appliedPromotionRuns: [],
      records: [],
    });
    expect(byMeta.alreadyPromoted).toBe(true);
    expect(byMeta.promotionRunId).toBe(4);

    const byRun = isStudentAlreadyPromotedForPeriod({
      studentUserId: 11,
      currentAcademicYearLabel: '2026-27',
      appliedPromotionRuns: [
        {
          id: 7,
          academicYear: '2025-26',
          nextAcademicYear: '2026-27',
          status: 'APPLIED',
          studentSnapshots: [{ userId: 11, outcome: 'PROMOTED' }],
        },
      ],
      records: [],
    });
    expect(byRun.alreadyPromoted).toBe(true);
    expect(byRun.promotionRunId).toBe(7);

    const byRecord = isStudentAlreadyPromotedForPeriod({
      studentUserId: 12,
      currentAcademicYearLabel: '2026-27',
      appliedPromotionRuns: [],
      records: [
        {
          studentUserId: 12,
          academicYear: '2026-27',
          outcome: 'PROMOTED_WITH_BACKLOGS',
          promotionRunId: 9,
        },
      ],
    });
    expect(byRecord.alreadyPromoted).toBe(true);
    expect(byRecord.promotionRunId).toBe(9);

    const notPromoted = isStudentAlreadyPromotedForPeriod({
      studentUserId: 13,
      currentAcademicYearLabel: '2026-27',
      appliedPromotionRuns: [
        {
          id: 8,
          academicYear: '2025-26',
          nextAcademicYear: '2026-27',
          status: 'DRAFT', // draft runs do not count
          studentSnapshots: [{ userId: 13, outcome: 'PROMOTED' }],
        },
      ],
      records: [],
    });
    expect(notPromoted.alreadyPromoted).toBe(false);
  });
});

describe('Strict student timetable scoping (branch, semester, section)', () => {
  const sampleEntries: ScopeableTimetableEntry[] = [
    {
      id: 1,
      departmentId: 2,
      semester: 1,
      sectionId: 101,
      labBatch: null,
      dayOfWeek: 'MON',
      slotIndex: 0,
      startTime: '09:00',
      endTime: '10:00',
      durationSlots: 1,
      entryType: 'LECTURE',
      subjectId: 1,
      facultyId: 1,
      roomId: 1,
      title: 'CSE-AIML Sem 1 Sec A',
      isCancelled: false,
      specificDate: null,
    },
    {
      id: 2,
      departmentId: 2,
      semester: 1,
      sectionId: 102,
      labBatch: null,
      dayOfWeek: 'MON',
      slotIndex: 0,
      startTime: '09:00',
      endTime: '10:00',
      durationSlots: 1,
      entryType: 'LECTURE',
      subjectId: 2,
      facultyId: 2,
      roomId: 2,
      title: 'CSE-AIML Sem 1 Sec B',
      isCancelled: false,
      specificDate: null,
    },
    {
      id: 3,
      departmentId: 1,
      semester: 1,
      sectionId: 101, // wrong department!
      labBatch: null,
      dayOfWeek: 'TUE',
      slotIndex: 0,
      startTime: '09:00',
      endTime: '10:00',
      durationSlots: 1,
      entryType: 'LECTURE',
      subjectId: 3,
      facultyId: 3,
      roomId: 3,
      title: 'Wrong Dept Entry',
      isCancelled: false,
      specificDate: null,
    },
    {
      id: 4,
      departmentId: 2,
      semester: 3, // wrong semester!
      sectionId: 101,
      labBatch: null,
      dayOfWeek: 'WED',
      slotIndex: 0,
      startTime: '09:00',
      endTime: '10:00',
      durationSlots: 1,
      entryType: 'LECTURE',
      subjectId: 4,
      facultyId: 4,
      roomId: 4,
      title: 'Wrong Sem Entry',
      isCancelled: false,
      specificDate: null,
    },
  ];

  it('returns empty entries and a clear message when section, branch, or semester is missing (never another section)', () => {
    const missingSection = scopeTimetableEntriesForUser({
      actor: {
        id: 1,
        email: '26vvcecseaiml0198@vvce.ac.in',
        role: 'STUDENT',
        departmentId: 2,
        semester: 1,
        sectionId: null,
        labBatch: null,
      },
      allEntries: sampleEntries,
      query: { sectionId: 101 }, // even if client attempts to pass a sectionId!
    });
    expect(missingSection.entries).toEqual([]);
    expect(missingSection.missingFields).toEqual(['section']);
    expect(missingSection.missingMessage).toContain('section');

    const missingBranchAndSem = scopeTimetableEntriesForUser({
      actor: {
        id: 2,
        email: '26vvcebiotech0001@vvce.ac.in',
        role: 'STUDENT',
        departmentId: null,
        semester: null,
        sectionId: 101,
        labBatch: null,
      },
      allEntries: sampleEntries,
      query: {},
    });
    expect(missingBranchAndSem.entries).toEqual([]);
    expect(missingBranchAndSem.missingFields).toEqual(['branch', 'semester']);
    expect(missingBranchAndSem.missingMessage).toContain('branch and semester');
  });

  it('strictly matches all three fields (branch, semester, and section)', () => {
    const result = scopeTimetableEntriesForUser({
      actor: {
        id: 3,
        email: '26vvcecseaiml0198@vvce.ac.in',
        role: 'STUDENT',
        departmentId: 2,
        semester: 1,
        sectionId: 101,
        labBatch: null,
      },
      allEntries: sampleEntries,
      query: { sectionId: 102 }, // ignored for student
    });
    expect(result.missingFields).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].id).toBe(1);
  });
});
