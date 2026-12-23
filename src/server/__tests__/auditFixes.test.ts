import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  detectConflicts,
  generateConstrainedTimetable,
  type SchedulerEntry,
  type SchedulerFaculty,
  type SchedulerRoom,
  type SchedulerSubject,
  type TimingSlotDef,
} from '../scheduler.ts';
import { apiFetch, clearOfflineCaches } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

const TIMING_SLOTS: TimingSlotDef[] = [
  { index: 0, label: 'Period 1', startTime: '09:00', endTime: '10:00' },
  { index: 1, label: 'Period 2', startTime: '10:00', endTime: '11:00' },
  { index: 2, label: 'Tea Break', startTime: '11:00', endTime: '11:15', isBreak: true, breakType: 'MORNING' },
  { index: 3, label: 'Period 3', startTime: '11:15', endTime: '12:15' },
  { index: 4, label: 'Period 4', startTime: '12:15', endTime: '13:15' },
  { index: 5, label: 'Lunch Break', startTime: '13:15', endTime: '14:00', isBreak: true, breakType: 'LUNCH' },
  { index: 6, label: 'Period 5', startTime: '14:00', endTime: '15:00' },
  { index: 7, label: 'Period 6', startTime: '15:00', endTime: '16:00' },
];

const BASE_FACULTY: SchedulerFaculty[] = [
  {
    id: 1,
    facultyCode: 'FAC-1',
    fullName: 'Dr. Alice',
    departmentId: 1,
    eligibleSubjectIds: [101, 102],
    labCapabilities: ['COMPUTER_LAB'],
    maxWeeklyHours: 16,
    maxDailyHours: 4,
    maxSubjects: 2,
    crossDepartmentAllowed: false,
    availability: {},
    status: 'ACTIVE',
  },
  {
    id: 2,
    facultyCode: 'FAC-2',
    fullName: 'Prof. Bob',
    departmentId: 1,
    eligibleSubjectIds: [101, 102],
    labCapabilities: ['COMPUTER_LAB'],
    maxWeeklyHours: 16,
    maxDailyHours: 4,
    maxSubjects: 2,
    crossDepartmentAllowed: false,
    availability: {},
    status: 'ACTIVE',
  },
];

const BASE_ROOMS: SchedulerRoom[] = [
  { id: 10, roomNumber: 'CR-101', building: 'Main', departmentId: 1, roomType: 'CLASSROOM', capacity: 60, active: true },
  { id: 11, roomNumber: 'CR-SMALL', building: 'Main', departmentId: 1, roomType: 'CLASSROOM', capacity: 25, active: true },
  { id: 12, roomNumber: 'LAB-1', building: 'Main', departmentId: 1, roomType: 'COMPUTER_LAB', capacity: 35, active: true },
  { id: 13, roomNumber: 'LAB-2', building: 'Main', departmentId: 1, roomType: 'COMPUTER_LAB', capacity: 35, active: true },
];

const BASE_SUBJECTS: SchedulerSubject[] = [
  {
    id: 101,
    code: 'CS101',
    name: 'Data Structures',
    departmentId: 1,
    semester: 3,
    weeklyTheoryHours: 3,
    weeklyLabHours: 2,
    weeklyTutorialHours: 0,
    requiredRoomType: 'COMPUTER_LAB',
    consecutivePeriods: 2,
    labBatchSplit: true,
  },
  {
    id: 102,
    code: 'CS102',
    name: 'Algorithms',
    departmentId: 1,
    semester: 3,
    weeklyTheoryHours: 3,
    weeklyLabHours: 0,
    weeklyTutorialHours: 0,
    requiredRoomType: 'CLASSROOM',
    consecutivePeriods: 1,
    labBatchSplit: false,
  },
];

describe('Timetable conflict detection and scheduler invariants', () => {
  it('flags out-of-bounds multi-slot durations as a hard error', () => {
    const entry: SchedulerEntry = {
      id: 1,
      departmentId: 1,
      semester: 3,
      sectionId: 1,
      dayOfWeek: 'MON',
      slotIndex: 6,
      startTime: '14:00',
      endTime: '16:00',
      durationSlots: 3, // slot 8 does not exist
      entryType: 'LAB',
      subjectId: 101,
      facultyId: 1,
      roomId: 12,
      title: 'Oversized Lab',
    };
    const conflicts = detectConflicts(
      [entry],
      new Map([['A', TIMING_SLOTS]]),
      new Map([[1, 'A']]),
      new Map(BASE_FACULTY.map((f) => [f.id, f])),
      new Map(BASE_ROOMS.map((r) => [r.id, r])),
      new Map([[1, 60]])
    );
    expect(conflicts.some((c) => c.severity === 'ERROR' && c.code === 'BREAK_OVERLAP' && c.message.includes('extends beyond'))).toBe(true);
  });

  it('detects faculty, room, and section clashes plus break spans', () => {
    const entries: SchedulerEntry[] = [
      {
        id: 1,
        departmentId: 1,
        semester: 3,
        sectionId: 1,
        dayOfWeek: 'MON',
        slotIndex: 0,
        startTime: '09:00',
        endTime: '10:00',
        durationSlots: 1,
        entryType: 'LECTURE',
        subjectId: 102,
        facultyId: 1,
        roomId: 10,
        title: 'Algorithms A',
      },
      {
        id: 2,
        departmentId: 1,
        semester: 3,
        sectionId: 1,
        dayOfWeek: 'MON',
        slotIndex: 0,
        startTime: '09:00',
        endTime: '10:00',
        durationSlots: 1,
        entryType: 'LECTURE',
        subjectId: 101,
        facultyId: 1,
        roomId: 10,
        title: 'DS A',
      },
      {
        id: 3,
        departmentId: 1,
        semester: 3,
        sectionId: 2,
        dayOfWeek: 'TUE',
        slotIndex: 1,
        startTime: '10:00',
        endTime: '12:15',
        durationSlots: 2, // spans tea break at slot 2
        entryType: 'LAB',
        subjectId: 101,
        facultyId: 2,
        roomId: 12,
        title: 'Lab Across Break',
      },
    ];
    const conflicts = detectConflicts(
      entries,
      new Map([['A', TIMING_SLOTS]]),
      new Map([
        [1, 'A'],
        [2, 'A'],
      ]),
      new Map(BASE_FACULTY.map((f) => [f.id, f])),
      new Map(BASE_ROOMS.map((r) => [r.id, r])),
      new Map([
        [1, 60],
        [2, 30],
      ])
    );
    const codes = new Set(conflicts.map((c) => c.code));
    expect(codes.has('FACULTY_CLASH')).toBe(true);
    expect(codes.has('ROOM_CLASH')).toBe(true);
    expect(codes.has('SECTION_CLASH')).toBe(true);
    expect(codes.has('BREAK_OVERLAP')).toBe(true);
  });

  it('ignores an undersized or incompatible explicit homeRoomId during theory scheduling', () => {
    const result = generateConstrainedTimetable({
      section: {
        id: 1,
        departmentId: 1,
        semester: 3,
        name: 'A',
        timingGroup: 'A',
        studentCount: 60,
        labBatches: ['B1', 'B2'],
        homeRoomId: 11, // capacity 25 < 60
      },
      timingSlots: TIMING_SLOTS,
      workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
      saturdayEnabled: false,
      saturdayEndTime: '13:30',
      subjects: BASE_SUBJECTS,
      faculty: BASE_FACULTY,
      rooms: BASE_ROOMS,
      allocations: [
        {
          subjectId: 101,
          subjectCode: 'CS101',
          subjectName: 'Data Structures',
          sectionId: 1,
          labBatch: null,
          requiredHours: 5,
          assignedFacultyId: 1,
          assignedFacultyName: 'Dr. Alice',
          secondaryFacultyId: 2,
          secondaryFacultyName: 'Prof. Bob',
          isLocked: false,
          status: 'ASSIGNED',
        },
        {
          subjectId: 102,
          subjectCode: 'CS102',
          subjectName: 'Algorithms',
          sectionId: 1,
          labBatch: null,
          requiredHours: 3,
          assignedFacultyId: 2,
          assignedFacultyName: 'Prof. Bob',
          isLocked: false,
          status: 'ASSIGNED',
        },
      ],
      lockedEntries: [],
      externalEntries: [],
    });

    const theoryEntries = result.entries.filter((e) => e.entryType === 'LECTURE');
    expect(theoryEntries.length).toBeGreaterThan(0);
    // Must NEVER pick the undersized homeRoomId=11 (cap 25) when CR-101 (cap 60) exists
    expect(theoryEntries.every((e) => e.roomId === 10)).toBe(true);
    expect(result.conflicts.filter((c) => c.severity === 'ERROR')).toHaveLength(0);
  });
});

describe('API client & permission safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses generic Resource not found fallback for 404 without server error text', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({}), { status: 404, headers: { 'Content-Type': 'application/json' } })
    );
    await expect(apiFetch('/api/rooms/999')).rejects.toThrow('Resource not found.');
  });

  it('reports unreachable backend API clearly on non-JSON 404 for /api/* routes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('<html>404 Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } })
    );
    await expect(apiFetch('/api/auth/login', { method: 'POST' })).rejects.toThrow(/Cannot reach the backend API/i);
  });

  it('does not force application/json Content-Type when sending FormData', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    const fd = new FormData();
    fd.append('file', 'sample');
    await apiFetch('/api/upload', { method: 'POST', body: fd });
    const passedHeaders = (fetchSpy.mock.calls[0]?.[1]?.headers || {}) as Record<string, string>;
    expect(passedHeaders['Content-Type']).toBeUndefined();
  });

  it('clears offline timetable and event caches cleanly', () => {
    const removed: string[] = [];
    const originalWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        removeItem: (k: string) => removed.push(k),
      },
    };
    try {
      clearOfflineCaches();
      expect(removed).toEqual(['vvce_offline_timetable_v1', 'vvce_offline_events_v1']);
    } finally {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('prevents students from gaining manageEvents without server-granted capability', () => {
    expect(can({ role: 'STUDENT', preferences: {} }, 'manageEvents')).toBe(false);
    expect(can({ role: 'STUDENT', preferences: { capabilities: { canManageEvents: true } } }, 'manageEvents')).toBe(true);
  });
});
