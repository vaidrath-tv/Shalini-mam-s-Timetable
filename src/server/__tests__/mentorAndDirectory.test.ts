import { describe, expect, it } from 'vitest';
import {
  canViewStudentIssue,
  computeAutoMentorAllocation,
  filterFacultyDirectoryForStudent,
  filterStudentContactForViewer,
  getNextEscalationLevel,
  suggestMentorForNewStudent,
  type DirectoryFacultyRecord,
  type MentorCandidate,
  type StudentCandidate,
} from '../mentorLogic.ts';

describe('Workstream 2 — Mentor-Mentee Allocation (10–15 limits & dept scoping)', () => {
  const makeStudents = (count: number, deptId = 1, sectionName = 'A'): StudentCandidate[] =>
    Array.from({ length: count }, (_, i) => ({
      userId: deptId * 1000 + i + 1,
      departmentId: deptId,
      sectionId: deptId * 10 + (sectionName === 'A' ? 1 : 2),
      sectionName,
      semester: 3,
      prn: `4VV24CS${String(i + 1).padStart(3, '0')}`,
      fullName: `Student ${i + 1}`,
    }));

  const makeMentors = (count: number, deptId = 1): MentorCandidate[] =>
    Array.from({ length: count }, (_, i) => ({
      facultyId: deptId * 100 + i + 1,
      departmentId: deptId,
      fullName: `Prof. Dept${deptId}-${i + 1}`,
      active: true,
    }));

  it('allocates 45 students into 3 balanced groups of 15 within 10–15 range', () => {
    const res = computeAutoMentorAllocation({
      departmentId: 1,
      students: makeStudents(45, 1, 'A'),
      mentors: makeMentors(6, 1),
      mentorMin: 10,
      mentorMax: 15,
    });
    expect(res.unassignedStudentIds).toHaveLength(0);
    expect(res.warnings).toHaveLength(0);
    expect(res.mentorsUsed).toBe(3);
    expect(res.groups.map((g) => g.studentUserIds.length)).toEqual([15, 15, 15]);
  });

  it('keeps same-section students together and ignores other departments strictly', () => {
    const secA = makeStudents(14, 1, 'A');
    const secB = makeStudents(14, 1, 'B').map((s, idx) => ({ ...s, userId: 1500 + idx }));
    const otherDept = makeStudents(12, 2, 'A');
    const res = computeAutoMentorAllocation({
      departmentId: 1,
      students: [...secA, ...secB, ...otherDept],
      mentors: [...makeMentors(4, 1), ...makeMentors(3, 2)],
      mentorMin: 10,
      mentorMax: 15,
    });
    expect(res.mentorsUsed).toBe(2);
    expect(res.groups[0].studentUserIds).toHaveLength(14);
    expect(res.groups[1].studentUserIds).toHaveLength(14);
    expect(res.groups[0].sectionsCovered).toEqual(['Sem 3-A']);
    expect(res.groups[1].sectionsCovered).toEqual(['Sem 3-B']);
    // Ensure zero students from dept 2 leaked into dept 1 groups
    const allAssigned = res.groups.flatMap((g) => g.studentUserIds);
    const otherDeptIds = new Set(otherDept.map((o) => o.userId));
    expect(allAssigned.some((id) => id >= 1500 && id < 1514)).toBe(true);
    expect(allAssigned.some((id) => otherDeptIds.has(id))).toBe(false);
  });

  it('emits warning when mentors are insufficient to stay <= maxPerMentor', () => {
    const res = computeAutoMentorAllocation({
      departmentId: 1,
      students: makeStudents(40, 1, 'A'),
      mentors: makeMentors(2, 1),
      mentorMin: 10,
      mentorMax: 15,
    });
    expect(res.mentorsUsed).toBe(2);
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.warnings[0]).toMatch(/Insufficient mentors/i);
  });

  it('suggests same-section mentor under max limit for a newly joined student', () => {
    const suggestion = suggestMentorForNewStudent({
      departmentId: 1,
      sectionId: 11,
      mentorMax: 15,
      mentors: [
        { facultyId: 1, departmentId: 1, fullName: 'Prof. A', active: true, currentCount: 10, sectionIds: [12] },
        { facultyId: 2, departmentId: 1, fullName: 'Prof. B', active: true, currentCount: 12, sectionIds: [11] },
        { facultyId: 3, departmentId: 1, fullName: 'Prof. C', active: true, currentCount: 15, sectionIds: [11] },
      ],
    });
    expect(suggestion.recommendedFacultyId).toBe(2);
    expect(suggestion.exceedsMax).toBe(false);
  });
});

describe('Workstream 2 — Private Student Issues Visibility & Escalation', () => {
  const baseIssue = {
    issueStudentUserId: 500,
    issueDepartmentId: 1,
    studentMentorFacultyId: 10,
    studentClassTeacherFacultyId: 20,
  };

  it('allows the student themselves, their mentor, and their class teacher', () => {
    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 500,
        viewerRole: 'STUDENT',
        viewerDepartmentId: 1,
        viewerFacultyId: null,
      })
    ).toBe(true);

    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 101,
        viewerRole: 'FACULTY',
        viewerDepartmentId: 1,
        viewerFacultyId: 10,
      })
    ).toBe(true);

    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 102,
        viewerRole: 'FACULTY',
        viewerDepartmentId: 1,
        viewerFacultyId: 20,
      })
    ).toBe(true);
  });

  it('denies unrelated students, subject teachers, non-faculty, and other-department HODs', () => {
    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 501,
        viewerRole: 'STUDENT',
        viewerDepartmentId: 1,
        viewerFacultyId: null,
      })
    ).toBe(false);

    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 103,
        viewerRole: 'FACULTY',
        viewerDepartmentId: 1,
        viewerFacultyId: 30, // Subject teacher, not mentor or class teacher
      })
    ).toBe(false);

    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 900,
        viewerRole: 'NON_FACULTY',
        viewerDepartmentId: 1,
        viewerFacultyId: null,
      })
    ).toBe(false);

    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 80,
        viewerRole: 'HOD',
        viewerDepartmentId: 2, // Different department HOD
        viewerFacultyId: 88,
      })
    ).toBe(false);
  });

  it('allows own-department HOD and top admins, and escalates along MENTOR -> CLASS_TEACHER -> HOD -> DEAN', () => {
    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 79,
        viewerRole: 'HOD',
        viewerDepartmentId: 1,
        viewerFacultyId: 77,
      })
    ).toBe(true);

    expect(
      canViewStudentIssue({
        ...baseIssue,
        viewerUserId: 1,
        viewerRole: 'SUPER_ADMIN',
        viewerDepartmentId: null,
        viewerFacultyId: null,
      })
    ).toBe(true);

    expect(getNextEscalationLevel('MENTOR')).toBe('CLASS_TEACHER');
    expect(getNextEscalationLevel('CLASS_TEACHER')).toBe('HOD');
    expect(getNextEscalationLevel('HOD')).toBe('DEAN');
    expect(getNextEscalationLevel('DEAN')).toBeNull();
  });
});

describe('Workstream 2 — Student Faculty Room Directory & Contact Masking', () => {
  const facultyPool: DirectoryFacultyRecord[] = [
    {
      facultyId: 1,
      fullName: 'Dr. Class Teacher',
      designation: 'Associate Professor',
      departmentId: 1,
      departmentCode: 'CSE',
      email: 'ct@vvce.ac.in',
      phone: '9880000001',
      showPhoneToStudents: false,
      building: 'M-Block',
      floor: '2nd Floor',
      cabinNumber: 'M-201',
      visitingHours: 'Mon-Fri 2-4 PM',
    },
    {
      facultyId: 2,
      fullName: 'Prof. Mentor',
      designation: 'Assistant Professor',
      departmentId: 1,
      departmentCode: 'CSE',
      email: 'mentor@vvce.ac.in',
      phone: '9880000002',
      showPhoneToStudents: false,
      building: 'M-Block',
      floor: '2nd Floor',
      cabinNumber: 'M-202',
      visitingHours: 'Tue/Thu 3-5 PM',
    },
    {
      facultyId: 3,
      fullName: 'Prof. Subject PrivatePhone',
      designation: 'Assistant Professor',
      departmentId: 1,
      departmentCode: 'CSE',
      email: 'subj1@vvce.ac.in',
      phone: '9880000003',
      showPhoneToStudents: false,
      building: 'M-Block',
      floor: '3rd Floor',
      cabinNumber: 'M-301',
      visitingHours: 'Wed 11-12 PM',
    },
    {
      facultyId: 4,
      fullName: 'Prof. Subject PublicPhone',
      designation: 'Professor',
      departmentId: 1,
      departmentCode: 'CSE',
      email: 'subj2@vvce.ac.in',
      phone: '9880000004',
      showPhoneToStudents: true,
      building: 'C-Block',
      floor: '1st Floor',
      cabinNumber: 'C-105',
      visitingHours: 'Fri 10-12 PM',
    },
    {
      facultyId: 5,
      fullName: 'Dr. Unrelated Faculty',
      designation: 'Professor',
      departmentId: 2,
      departmentCode: 'ECE',
      email: 'ece@vvce.ac.in',
      phone: '9880000005',
      showPhoneToStudents: true,
      building: 'E-Block',
      floor: '1st Floor',
      cabinNumber: 'E-101',
      visitingHours: 'Mon 10-11 AM',
    },
  ];

  it('strictly scopes student faculty directory to CT, Mentor, and own-section Subject Teachers with phone privacy', () => {
    const visible = filterFacultyDirectoryForStudent({
      allFaculty: facultyPool,
      classTeacherFacultyId: 1,
      mentorFacultyId: 2,
      subjectTeacherFacultyIds: [3, 4],
    });

    expect(visible.map((v) => v.facultyId)).toEqual([1, 2, 3, 4]);
    // Unrelated faculty #5 must NOT be returned
    expect(visible.find((v) => v.facultyId === 5)).toBeUndefined();
    // Class Teacher & Mentor always show phone
    expect(visible.find((v) => v.facultyId === 1)?.phone).toBe('9880000001');
    expect(visible.find((v) => v.facultyId === 2)?.phone).toBe('9880000002');
    // Subject teacher without showPhoneToStudents has phone masked
    expect(visible.find((v) => v.facultyId === 3)?.phone).toBeNull();
    // Subject teacher with showPhoneToStudents=true exposes phone
    expect(visible.find((v) => v.facultyId === 4)?.phone).toBe('9880000004');
  });

  it('masks student contact details for plain subject teachers while allowing mentor/class teacher', () => {
    const sampleStudent = {
      userId: 42,
      fullName: 'Aarav Rao',
      prn: '4VV24CS001',
      sectionName: 'A',
      email: 'aarav@vvce.ac.in',
      phone: '9900112233',
      guardianName: 'Ramesh Rao',
      guardianPhone: '9900112244',
    };

    const forSubjectTeacher = filterStudentContactForViewer({
      viewerRole: 'FACULTY',
      viewerUserId: 99,
      isMentorOrClassTeacher: false,
      student: sampleStudent,
    });
    expect(forSubjectTeacher.phone).toBeNull();
    expect(forSubjectTeacher.guardianPhone).toBeNull();
    expect(forSubjectTeacher.email).toBeNull();

    const forMentor = filterStudentContactForViewer({
      viewerRole: 'FACULTY',
      viewerUserId: 10,
      isMentorOrClassTeacher: true,
      student: sampleStudent,
    });
    expect(forMentor.phone).toBe('9900112233');
    expect(forMentor.guardianPhone).toBe('9900112244');
  });
});
