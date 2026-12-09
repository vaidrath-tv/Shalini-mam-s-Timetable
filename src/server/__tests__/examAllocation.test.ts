import { describe, expect, it } from 'vitest';
import {
  allocateExamRoomsWithLocking,
  autoAssignInvigilators,
  computeBalancedRoomSeats,
  detectFreeRoomsForExam,
  extractRoomNumericSuffix,
  matchRoomsByExamPlan,
  type ExamPlanRule,
  type ExamRoomCandidate,
  type ExamStudentCandidate,
} from '../examAllocationLogic.ts';

const makeRoom = (
  id: number,
  roomNumber: string,
  building = 'M-Block',
  capacity = 60,
  roomType = 'CLASSROOM',
  floor = '2nd Floor',
  active = true
): ExamRoomCandidate => ({
  id,
  roomNumber,
  building,
  floor,
  departmentId: 1,
  roomType,
  capacity,
  active,
});

const makeStudents = (count: number): ExamStudentCandidate[] =>
  Array.from({ length: count }, (_, i) => ({
    studentUserId: i + 1,
    studentName: `Student ${i + 1}`,
    prn: `4VV24CS${String(i + 1).padStart(3, '0')}`,
    sectionId: 1,
    sectionName: 'Sem 3-A',
  }));

describe('Workstream 3 — Exam Room Plans & 25–30 Balanced Seating', () => {
  it('extracts numeric room codes and matches numeric range plans (e.g., 505–515) plus explicit room IDs', () => {
    expect(extractRoomNumericSuffix('505')).toBe(505);
    expect(extractRoomNumericSuffix('C-512')).toBe(512);
    expect(extractRoomNumericSuffix('Auditorium')).toBeNull();

    const rooms: ExamRoomCandidate[] = [
      makeRoom(1, '504', 'C-Block'),
      makeRoom(2, '505', 'C-Block'),
      makeRoom(3, 'C-510', 'C-Block'),
      makeRoom(4, '515', 'C-Block'),
      makeRoom(5, '516', 'C-Block'),
      makeRoom(6, '201', 'M-Block'),
    ];

    const plan: ExamPlanRule = {
      id: 1,
      departmentId: 1,
      buildingName: 'C-Block',
      roomFrom: 505,
      roomTo: 515,
      explicitRoomIds: [6],
      priority: 1,
      active: true,
    };

    const matched = matchRoomsByExamPlan(rooms, plan);
    expect(matched.map((r) => r.id).sort((a, b) => a - b)).toEqual([2, 3, 4, 6]);
  });

  it('distributes 125 students -> 5x25 and 140 students -> 5x28 respecting 25–30 balanced seating', () => {
    const rooms = Array.from({ length: 8 }, (_, i) => makeRoom(i + 1, String(505 + i), 'M-Block', 60));

    const res125 = computeBalancedRoomSeats(125, rooms, {
      minSeatsPerRoom: 25,
      maxSeatsPerRoom: 30,
    });
    expect(res125.shortfall).toBe(0);
    expect(res125.items.map((i) => i.allocatedSeats)).toEqual([25, 25, 25, 25, 25]);

    const res140 = computeBalancedRoomSeats(140, rooms, {
      minSeatsPerRoom: 25,
      maxSeatsPerRoom: 30,
    });
    expect(res140.shortfall).toBe(0);
    expect(res140.items.map((i) => i.allocatedSeats)).toEqual([28, 28, 28, 28, 28]);
  });

  it('caps seats by physical room capacity and reports exact missing seats on shortage', () => {
    const smallRooms = [
      makeRoom(1, '101', 'M-Block', 20),
      makeRoom(2, '102', 'M-Block', 30),
    ];
    const res = computeBalancedRoomSeats(65, smallRooms, {
      minSeatsPerRoom: 25,
      maxSeatsPerRoom: 30,
    });
    expect(res.totalAllocated).toBe(50);
    expect(res.shortfall).toBe(15);
    expect(res.items.map((i) => i.allocatedSeats)).toEqual([20, 30]);
  });
});

describe('Workstream 3 — Auto-Fetch Free Rooms & Conflict Exclusion', () => {
  it('excludes busy timetable rooms for other years, overlapping exams, events, and labs while freeing writing sections rooms', () => {
    const rooms: ExamRoomCandidate[] = [
      makeRoom(1, '101', 'M-Block', 60, 'CLASSROOM'), // Writing section's suspended regular class -> FREE!
      makeRoom(2, '102', 'M-Block', 60, 'CLASSROOM'), // Another semester's regular class -> BLOCKED
      makeRoom(3, '103', 'M-Block', 60, 'CLASSROOM'), // Overlapping exam -> BLOCKED
      makeRoom(4, '104', 'M-Block', 60, 'CLASSROOM'), // Campus event -> BLOCKED
      makeRoom(5, '105', 'M-Block', 60, 'LAB'),       // Lab excluded by default -> BLOCKED
      makeRoom(6, '106', 'M-Block', 60, 'SEMINAR_HALL'), // Completely free -> FREE!
    ];

    const res = detectFreeRoomsForExam({
      rooms,
      examDate: '2026-10-12', // Monday (MON)
      startTime: '09:00',
      endTime: '10:30',
      writingDepartmentId: 1,
      writingSemester: 3,
      writingSectionIds: [11],
      timetableEntries: [
        {
          departmentId: 1,
          semester: 3,
          sectionId: 11, // Writing section -> suspended during exam
          dayOfWeek: 'MON',
          startTime: '09:00',
          endTime: '10:00',
          entryType: 'LECTURE',
          roomId: 1,
          facultyId: 10,
          title: 'Data Structures',
        },
        {
          departmentId: 1,
          semester: 5,
          sectionId: 21, // Different year/sem -> still running!
          dayOfWeek: 'MON',
          startTime: '09:00',
          endTime: '10:00',
          entryType: 'LECTURE',
          roomId: 2,
          facultyId: 11,
          title: 'Operating Systems',
        },
      ],
      existingExams: [
        {
          id: 99,
          title: 'ECE CIE-1',
          examDate: '2026-10-12',
          startTime: '09:30',
          endTime: '11:00',
          status: 'PUBLISHED',
          roomId: 3,
          invigilatorFacultyId: 12,
          seatAllocations: [{ roomId: 3, invigilatorId: 12 }],
        },
      ],
      events: [
        {
          id: 7,
          title: 'Guest Lecture',
          eventDate: '2026-10-12',
          startTime: '09:00',
          endTime: '11:00',
          venue: 'M-Block Room 104',
          status: 'APPROVED',
        },
      ],
      approvedBookings: [],
      includeLabs: false,
    });

    expect(res.freeRooms.map((r) => r.id).sort((a, b) => a - b)).toEqual([1, 6]);
    expect(res.blockedRooms.map((b) => b.roomId).sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);
    expect(res.blockedRooms.find((b) => b.roomId === 2)?.reason).toMatch(/Regular class/i);
    expect(res.blockedRooms.find((b) => b.roomId === 3)?.reason).toMatch(/Overlapping exam/i);
    expect(res.blockedRooms.find((b) => b.roomId === 4)?.reason).toMatch(/Campus event/i);
    expect(res.busyFacultyIds.has(11)).toBe(true);
    expect(res.busyFacultyIds.has(12)).toBe(true);
  });
});

describe('Workstream 3 — Room Locking, Overflow Flagging & Invigilator Balancing', () => {
  it('never touches locked rooms on re-allocation and flags overflow rooms outside preferred block', () => {
    const students = makeStudents(55);
    const freeRooms: ExamRoomCandidate[] = [
      makeRoom(1, '505', 'M-Block', 60, 'CLASSROOM', '5th Floor'), // already locked
      makeRoom(2, '201', 'B-Block', 60, 'CLASSROOM', '2nd Floor'), // outside preferred M-Block
    ];

    // First 25 students are locked in M-Block Room 505
    const lockedStudents = students.slice(0, 25);
    const lockedAllocations = [
      {
        roomId: 1,
        roomNumber: '505',
        building: 'M-Block',
        floor: '5th Floor',
        capacity: 30,
        allocatedSeats: 25,
        sections: ['Sem 3-A (25)'],
        invigilatorId: 50,
        invigilatorName: 'Dr. Locked Invigilator',
        prnFrom: lockedStudents[0].prn,
        prnTo: lockedStudents[24].prn,
        locked: true,
      },
    ];
    const lockedSeatSlips = lockedStudents.map((st, idx) => ({
      studentUserId: st.studentUserId,
      studentName: st.studentName,
      prn: st.prn,
      sectionId: st.sectionId,
      sectionName: st.sectionName,
      subjectCode: 'BCS301',
      subjectName: 'DSA',
      building: 'M-Block',
      floor: '5th Floor',
      roomId: 1,
      roomNumber: '505',
      seatNumber: `S-${String(idx + 1).padStart(2, '0')}`,
      seatIndex: idx + 1,
      invigilatorFacultyId: 50,
      invigilatorName: 'Dr. Locked Invigilator',
    }));

    const result = allocateExamRoomsWithLocking({
      students,
      freeRooms,
      lockedAllocations,
      lockedSeatSlips,
      preferredBlockNames: ['M-Block'],
      allowedSharedBlockNames: ['B-Block'],
      minSeatsPerRoom: 25,
      maxSeatsPerRoom: 30,
    });

    expect(result.shortfall).toBe(0);
    expect(result.seatAllocations).toHaveLength(2);
    // Locked room #1 preserved untouched
    const lockedRoom = result.seatAllocations.find((a) => a.roomId === 1)!;
    expect(lockedRoom.locked).toBe(true);
    expect(lockedRoom.allocatedSeats).toBe(25);
    expect(lockedRoom.invigilatorId).toBe(50);

    // Remaining 30 students seated in B-Block Room 201 and flagged outsidePreferredBlock
    const overflowRoom = result.seatAllocations.find((a) => a.roomId === 2)!;
    expect(overflowRoom.allocatedSeats).toBe(30);
    expect(overflowRoom.outsidePreferredBlock).toBe(true);
    expect(result.outsidePreferredBlockRooms).toEqual(['B-Block · 201']);
  });

  it('auto-assigns balanced invigilators excluding busy and on-leave faculty', () => {
    const roomsAllocated = [
      {
        roomId: 1,
        roomNumber: '505',
        building: 'M-Block',
        capacity: 30,
        allocatedSeats: 28,
        sections: ['Sem 3-A (28)'],
        invigilatorId: null,
        invigilatorName: 'TBA',
      },
      {
        roomId: 2,
        roomNumber: '506',
        building: 'M-Block',
        capacity: 30,
        allocatedSeats: 28,
        sections: ['Sem 3-B (28)'],
        invigilatorId: null,
        invigilatorName: 'TBA',
      },
    ];

    const res = autoAssignInvigilators({
      roomsAllocated,
      facultyList: [
        { id: 1, fullName: 'Dr. Busy', departmentId: 1, status: 'ACTIVE' },
        { id: 2, fullName: 'Dr. OnLeave', departmentId: 1, status: 'ACTIVE' },
        { id: 3, fullName: 'Prof. HeavyDuty', departmentId: 1, status: 'ACTIVE' },
        { id: 4, fullName: 'Prof. Fresh SameDept', departmentId: 1, status: 'ACTIVE' },
        { id: 5, fullName: 'Prof. Fresh OtherDept', departmentId: 2, status: 'ACTIVE' },
      ],
      busyFacultyIds: new Set([1]),
      onLeaveFacultyIds: new Set([2]),
      existingDutyCountMap: new Map([[3, 5]]),
      examDepartmentId: 1,
      invigilatorsPerRoom: 1,
    });

    expect(res.unassignedRooms).toHaveLength(0);
    expect(res.seatAllocations[0].invigilatorId).toBe(4); // Fresh same-dept first
    expect(res.seatAllocations[1].invigilatorId).toBe(5); // Fresh other-dept before heavy-duty #3
  });
});
