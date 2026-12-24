import { describe, expect, it } from 'vitest';
import {
  SPACE_TYPE_OPTIONS,
  canManageRoomsAndBlocks,
  checkDuplicateRoomNumberInBlock,
  describeUsageBlockers,
  findMatchingBuilding,
  formatFloorName,
  getSpaceTypeLabel,
  isAutoSchedulableRoomType,
  isRoomAutoSchedulable,
  parseFloorLevelOrder,
} from '../../lib/roomTypes.ts';
import {
  generateConstrainedTimetable,
  isRoomTypeCompatible,
} from '../scheduler.ts';

describe('Rooms & Labs — space types and labels', () => {
  it('supports all 11 required space types', () => {
    const labels = SPACE_TYPE_OPTIONS.map((o) => o.label);
    expect(labels).toEqual([
      'Classroom',
      'Lab',
      'Computer Lab',
      'Faculty Chamber',
      'Office Room',
      'HOD Cabin',
      'Library',
      'Seminar Hall',
      'Staff Room',
      'Washroom',
      'Other',
    ]);
    expect(getSpaceTypeLabel('HOD_CABIN')).toBe('HOD Cabin');
    expect(getSpaceTypeLabel('FACULTY_CHAMBER')).toBe('Faculty Chamber');
    expect(getSpaceTypeLabel('COMPUTER_LAB')).toBe('Computer Lab');
    expect(getSpaceTypeLabel('PHYSICS_LAB')).toBe('Physics Lab');
  });
});

describe('Rooms & Labs — permissions (Principal & Admin only)', () => {
  it('allows only SUPER_ADMIN, COLLEGE_ADMIN, and DEPT_ADMIN to manage blocks/floors/rooms', () => {
    expect(canManageRoomsAndBlocks('SUPER_ADMIN')).toBe(true);
    expect(canManageRoomsAndBlocks('COLLEGE_ADMIN')).toBe(true);
    expect(canManageRoomsAndBlocks('DEPT_ADMIN')).toBe(true);

    expect(canManageRoomsAndBlocks('DEAN')).toBe(false);
    expect(canManageRoomsAndBlocks('HOD')).toBe(false);
    expect(canManageRoomsAndBlocks('FACULTY')).toBe(false);
    expect(canManageRoomsAndBlocks('NON_FACULTY')).toBe(false);
    expect(canManageRoomsAndBlocks('CR')).toBe(false);
    expect(canManageRoomsAndBlocks('STUDENT')).toBe(false);
    expect(canManageRoomsAndBlocks(null)).toBe(false);
    expect(canManageRoomsAndBlocks(undefined)).toBe(false);
  });
});

describe('Rooms & Labs — floor naming & ordering', () => {
  it('formats Ground Floor and numbered floors accurately', () => {
    expect(formatFloorName(0)).toBe('Ground Floor');
    expect(formatFloorName(1)).toBe('1st Floor');
    expect(formatFloorName(2)).toBe('2nd Floor');
    expect(formatFloorName(3)).toBe('3rd Floor');
    expect(formatFloorName(4)).toBe('4th Floor');
    expect(formatFloorName(-1)).toBe('Basement');
  });

  it('parses floor names into sortable level orders', () => {
    expect(parseFloorLevelOrder('Basement')).toBe(-1);
    expect(parseFloorLevelOrder('Ground Floor')).toBe(0);
    expect(parseFloorLevelOrder('G')).toBe(0);
    expect(parseFloorLevelOrder('1st Floor')).toBe(1);
    expect(parseFloorLevelOrder('2nd Floor')).toBe(2);
    expect(parseFloorLevelOrder('11th Floor')).toBe(11);
  });
});

describe('Rooms & Labs — per-block room number uniqueness', () => {
  const existing = [
    { id: 1, roomNumber: '101', buildingId: 10, building: 'M-Block' },
    { id: 2, roomNumber: 'AI-201', buildingId: null, building: 'Innovation & AI Block' },
  ];

  it('allows the same room number in two different blocks', () => {
    const res = checkDuplicateRoomNumberInBlock(existing, {
      roomNumber: '101',
      buildingId: 20,
      building: 'C-Block',
    });
    expect(res.duplicate).toBe(false);
  });

  it('rejects duplicate room numbers in the same block ignoring case and spaces', () => {
    const res = checkDuplicateRoomNumberInBlock(existing, {
      roomNumber: '  101 ',
      buildingId: 10,
      building: 'M-Block',
    });
    expect(res.duplicate).toBe(true);
    expect(res.conflictRoom?.id).toBe(1);

    const legacyDup = checkDuplicateRoomNumberInBlock(existing, {
      roomNumber: 'ai-201',
      buildingId: null,
      building: 'innovation & ai block',
    });
    expect(legacyDup.duplicate).toBe(true);
  });

  it('allows editing the same room without colliding with itself', () => {
    const res = checkDuplicateRoomNumberInBlock(
      existing,
      { roomNumber: '101', buildingId: 10, building: 'M-Block' },
      1
    );
    expect(res.duplicate).toBe(false);
  });
});

describe('Rooms & Labs — legacy Innovation & AI Block matching', () => {
  const listedBlocks = [
    { id: 1, code: 'M-BLOCK', name: 'M-Block' },
    { id: 2, code: 'C-BLOCK', name: 'C-Block' },
    { id: 3, code: 'D-BLOCK', name: 'D-Block' },
  ];

  it('does not auto-match Innovation & AI Block to any listed VVCE block', () => {
    const match = findMatchingBuilding(
      { buildingId: null, building: 'Innovation & AI Block' },
      listedBlocks
    );
    expect(match).toBeNull();
  });

  it('matches rooms by buildingId first or exact case-insensitive name/code', () => {
    expect(findMatchingBuilding({ buildingId: 2, building: 'Old Name' }, listedBlocks)?.code).toBe('C-BLOCK');
    expect(findMatchingBuilding({ buildingId: null, building: 'm-block' }, listedBlocks)?.id).toBe(1);
    expect(findMatchingBuilding({ buildingId: null, building: 'M-Block' }, listedBlocks)?.id).toBe(1);
  });
});

describe('Rooms & Labs — delete protection blocker explanations', () => {
  it('explains rooms, timetable entries, bookings, faculty allocations, and exam plans', () => {
    const empty = describeUsageBlockers({});
    expect(empty.blocked).toBe(false);
    expect(empty.items).toEqual([]);

    const used = describeUsageBlockers({
      rooms: 2,
      roomNumbers: ['M-101', 'M-102'],
      timetableEntries: 5,
      bookings: 1,
      facultyAllocations: 3,
      sectionHomeRooms: 1,
      examSchedules: 2,
      examRoomPlans: 1,
    });
    expect(used.blocked).toBe(true);
    expect(used.summary).toContain('2 rooms (M-101, M-102)');
    expect(used.summary).toContain('5 timetable entries');
    expect(used.summary).toContain('1 room booking');
    expect(used.summary).toContain('3 active faculty allocations');
    expect(used.summary).toContain('1 section home room assignment');
    expect(used.summary).toContain('2 exam schedules');
    expect(used.summary).toContain('1 exam room plan');
  });
});

describe('Rooms & Labs — auto-scheduler restrictions', () => {
  it('allows only classrooms, labs, and seminar halls for scheduling', () => {
    expect(isAutoSchedulableRoomType('CLASSROOM')).toBe(true);
    expect(isAutoSchedulableRoomType('LAB')).toBe(true);
    expect(isAutoSchedulableRoomType('COMPUTER_LAB')).toBe(true);
    expect(isAutoSchedulableRoomType('PHYSICS_LAB')).toBe(true);
    expect(isAutoSchedulableRoomType('ELECTRONICS_LAB')).toBe(true);
    expect(isAutoSchedulableRoomType('SEMINAR_HALL')).toBe(true);

    // Explicitly blocked non-teaching spaces
    expect(isAutoSchedulableRoomType('FACULTY_CHAMBER')).toBe(false);
    expect(isAutoSchedulableRoomType('OFFICE_ROOM')).toBe(false);
    expect(isAutoSchedulableRoomType('HOD_CABIN')).toBe(false);
    expect(isAutoSchedulableRoomType('LIBRARY')).toBe(false);
    expect(isAutoSchedulableRoomType('STAFF_ROOM')).toBe(false);
    expect(isAutoSchedulableRoomType('WASHROOM')).toBe(false);
    expect(isAutoSchedulableRoomType('OTHER')).toBe(false);
    expect(isAutoSchedulableRoomType('STUDY_ROOM')).toBe(false);
    expect(isAutoSchedulableRoomType('AUDITORIUM')).toBe(false);
    expect(isAutoSchedulableRoomType('SPORTS_FACILITY')).toBe(false);
  });

  it('excludes inactive or maintenance rooms even when type is CLASSROOM', () => {
    expect(isRoomAutoSchedulable({ roomType: 'CLASSROOM', active: true, status: 'AVAILABLE' })).toBe(true);
    expect(isRoomAutoSchedulable({ roomType: 'CLASSROOM', active: true, status: 'MAINTENANCE' })).toBe(false);
    expect(isRoomAutoSchedulable({ roomType: 'CLASSROOM', active: true, status: 'UNAVAILABLE' })).toBe(false);
    expect(isRoomAutoSchedulable({ roomType: 'CLASSROOM', active: false, status: 'AVAILABLE' })).toBe(false);
  });

  it('rejects non-teaching spaces in isRoomTypeCompatible', () => {
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'FACULTY_CHAMBER').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'WASHROOM').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'HOD_CABIN').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'LIBRARY').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'OFFICE_ROOM').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'STAFF_ROOM').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'OTHER').ok).toBe(false);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'CLASSROOM').ok).toBe(true);
    expect(isRoomTypeCompatible('LECTURE', 'CLASSROOM', 'SEMINAR_HALL').ok).toBe(true);
    expect(isRoomTypeCompatible('LAB', 'COMPUTER_LAB', 'COMPUTER_LAB').ok).toBe(true);
    expect(isRoomTypeCompatible('LAB', 'LAB', 'LAB').ok).toBe(true);
    expect(isRoomTypeCompatible('LAB', 'COMPUTER_LAB', 'CLASSROOM').ok).toBe(false);
  });

  it('generateConstrainedTimetable refuses to schedule into Washroom, HOD Cabin, Faculty Chamber, Library, or Maintenance rooms', () => {
    const res = generateConstrainedTimetable({
      section: {
        id: 1,
        departmentId: 1,
        semester: 3,
        name: 'A',
        timingGroup: 'A',
        studentCount: 60,
        labBatches: ['B1', 'B2'],
      },
      timingSlots: [
        { index: 1, label: 'P1', startTime: '09:00', endTime: '10:00', isBreak: false },
        { index: 2, label: 'P2', startTime: '10:00', endTime: '11:00', isBreak: false },
      ],
      workingDays: ['MON', 'TUE'],
      saturdayEnabled: false,
      saturdayEndTime: '13:30',
      subjects: [
        {
          id: 1,
          code: 'CS301',
          name: 'Algorithms',
          departmentId: 1,
          semester: 3,
          weeklyTheoryHours: 2,
          weeklyLabHours: 0,
          weeklyTutorialHours: 0,
          requiredRoomType: 'CLASSROOM',
          consecutivePeriods: 1,
          labBatchSplit: false,
        },
      ],
      faculty: [
        {
          id: 1,
          facultyCode: 'FAC-001',
          fullName: 'Dr. Test Faculty',
          departmentId: 1,
          eligibleSubjectIds: [1],
          labCapabilities: [],
          maxWeeklyHours: 16,
          maxDailyHours: 4,
          maxSubjects: 3,
          crossDepartmentAllowed: false,
          availability: {},
          status: 'ACTIVE',
        },
      ],
      rooms: [
        { id: 10, roomNumber: 'WR-1', building: 'M-Block', departmentId: 1, roomType: 'WASHROOM', capacity: 80, active: true, status: 'AVAILABLE' },
        { id: 11, roomNumber: 'HOD-1', building: 'M-Block', departmentId: 1, roomType: 'HOD_CABIN', capacity: 80, active: true, status: 'AVAILABLE' },
        { id: 12, roomNumber: 'FC-1', building: 'M-Block', departmentId: 1, roomType: 'FACULTY_CHAMBER', capacity: 80, active: true, status: 'AVAILABLE' },
        { id: 13, roomNumber: 'LIB-1', building: 'M-Block', departmentId: 1, roomType: 'LIBRARY', capacity: 100, active: true, status: 'AVAILABLE' },
        { id: 14, roomNumber: 'M-101', building: 'M-Block', departmentId: 1, roomType: 'CLASSROOM', capacity: 70, active: true, status: 'MAINTENANCE' },
      ],
      allocations: [
        {
          subjectId: 1,
          subjectCode: 'CS301',
          subjectName: 'Algorithms',
          sectionId: 1,
          labBatch: null,
          requiredHours: 2,
          assignedFacultyId: 1,
          assignedFacultyName: 'Dr. Test Faculty',
          secondaryFacultyId: null,
          isLocked: false,
          status: 'ASSIGNED',
          reason: 'Test allocation',
        },
      ],
      lockedEntries: [],
      externalEntries: [],
    });

    expect(res.entries.length).toBe(0);
    expect(res.unscheduled.length).toBeGreaterThan(0);
    expect(res.unscheduled[0].reason).toMatch(/No active, available/i);
  });
});
