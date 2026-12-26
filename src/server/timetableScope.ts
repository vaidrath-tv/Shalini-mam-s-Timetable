import type { AuthenticatedUser } from './auth.ts';
import { TOP_ADMIN_ROLES } from './auth.ts';

export interface ScopeableTimetableEntry {
  id: number;
  departmentId: number;
  semester: number;
  sectionId: number;
  labBatch: string | null;
  dayOfWeek: string;
  slotIndex: number;
  startTime: string;
  endTime: string;
  durationSlots: number;
  entryType: string;
  subjectId: number | null;
  facultyId: number | null;
  roomId: number | null;
  title: string;
  isCancelled: boolean;
  specificDate: string | null;
}

export interface TimetableQueryParams {
  departmentId?: string | number | null;
  semester?: string | number | null;
  sectionId?: string | number | null;
  labBatch?: string | null;
  facultyId?: string | number | null;
  roomId?: string | number | null;
  entryType?: string | null;
  dayOfWeek?: string | null;
}

export interface ScopeTimetableResult<T extends ScopeableTimetableEntry> {
  entries: T[];
  forcedSectionId: number | null;
  forcedFacultyId: number | null;
  taughtSectionIds: number[];
  forbiddenReason: string | null;
  missingFields?: Array<'branch' | 'semester' | 'section'>;
  missingMessage?: string | null;
}

const EXAM_ENTRY_TYPES = new Set(['CIE', 'CCE', 'SEE', 'CLASS_TEST', 'EXAM']);

/**
 * Computes the strict set of section IDs that a faculty member is authorized to view
 * (sections they teach in timetableEntries, facultyAssignments, or serve as Class Teacher).
 */
export function getFacultyTaughtSectionIds(params: {
  facultyId: number | null;
  allEntries: Array<{ facultyId: number | null; sectionId: number; isCancelled?: boolean }>;
  allAssignments: Array<{ facultyId: number; sectionId: number }>;
  allSections: Array<{ id: number; classTeacherId?: number | null }>;
}): Set<number> {
  const result = new Set<number>();
  if (!params.facultyId) return result;
  for (const e of params.allEntries) {
    if (!e.isCancelled && e.facultyId === params.facultyId) {
      result.add(e.sectionId);
    }
  }
  for (const a of params.allAssignments) {
    if (a.facultyId === params.facultyId) {
      result.add(a.sectionId);
    }
  }
  for (const s of params.allSections) {
    if (s.classTeacherId && Number(s.classTeacherId) === params.facultyId) {
      result.add(s.id);
    }
  }
  return result;
}

/**
 * Central server-side timetable entry scoping enforcing VVCE SmartCampus role rules:
 * - STUDENT / CR: ignores sectionId/departmentId/semester/facultyId/roomId/labBatch query params;
 *   requires branch (departmentId), semester, AND sectionId. If any is missing, returns empty
 *   entries + structured missingFields/missingMessage instead of another section's timetable.
 * - NON_FACULTY: never sees exam entries or class timetable details (returns empty).
 * - FACULTY: defaults to own teaching timetable + sections they teach; explicit sectionId allowed ONLY if taught by them.
 * - HOD / DEPT_ADMIN: own department only; cross-department params ignored/blocked.
 * - TOP ADMIN (SUPER_ADMIN / COLLEGE_ADMIN / DEAN): unrestricted with optional filters.
 */
export function scopeTimetableEntriesForUser<T extends ScopeableTimetableEntry>(params: {
  actor: Pick<AuthenticatedUser, 'id' | 'email' | 'role' | 'departmentId' | 'semester' | 'sectionId' | 'labBatch'>;
  allEntries: T[];
  query: TimetableQueryParams;
  myFacultyId?: number | null;
  taughtSectionIds?: Set<number>;
}): ScopeTimetableResult<T> {
  const { actor, allEntries, query, myFacultyId = null, taughtSectionIds = new Set<number>() } = params;
  const isStudentOrCr = actor.role === 'STUDENT' || actor.role === 'CR';
  const isNonFaculty = actor.role === 'NON_FACULTY';
  const isFaculty = actor.role === 'FACULTY';
  const isDeptScopedAdmin = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
  const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);

  const reqDeptId = query.departmentId ? Number(query.departmentId) : null;
  const reqSem = query.semester ? Number(query.semester) : null;
  const reqSecId = query.sectionId ? Number(query.sectionId) : null;
  const reqFacId = query.facultyId ? Number(query.facultyId) : null;
  const reqRoomId = query.roomId ? Number(query.roomId) : null;
  const reqLabBatch = query.labBatch ? String(query.labBatch).trim() : null;
  const reqEntryType = query.entryType ? String(query.entryType).trim().toUpperCase() : null;
  const reqDay = query.dayOfWeek ? String(query.dayOfWeek).trim().toUpperCase() : null;

  if (isNonFaculty) {
    return {
      entries: [],
      forcedSectionId: null,
      forcedFacultyId: null,
      taughtSectionIds: [],
      forbiddenReason: null,
    };
  }

  // 1. STUDENT / CR — strictly locked to own branch, semester, AND section (never show another section)
  if (isStudentOrCr) {
    const missingFields: Array<'branch' | 'semester' | 'section'> = [];
    if (!actor.departmentId) missingFields.push('branch');
    if (!actor.semester) missingFields.push('semester');
    if (!actor.sectionId) missingFields.push('section');

    if (missingFields.length > 0) {
      const labelMap = { branch: 'branch', semester: 'semester', section: 'section' } as const;
      const list = missingFields.map((f) => labelMap[f]);
      const joined =
        list.length === 1
          ? list[0]
          : list.length === 2
          ? `${list[0]} and ${list[1]}`
          : `${list[0]}, ${list[1]}, and ${list[2]}`;
      return {
        entries: [],
        forcedSectionId: actor.sectionId ?? null,
        forcedFacultyId: null,
        taughtSectionIds: [],
        forbiddenReason: null,
        missingFields,
        missingMessage: `Your timetable is not available yet because your ${joined} ${
          missingFields.length === 1 ? 'is' : 'are'
        } not assigned. Please contact VVCE Administration.`,
      };
    }

    const userBatch = actor.labBatch ? String(actor.labBatch).trim() : '';
    let filtered = allEntries.filter((e) => {
      if (e.sectionId !== actor.sectionId) return false;
      if (e.departmentId !== actor.departmentId) return false;
      if (e.semester !== actor.semester) return false;
      if (userBatch && e.labBatch && e.labBatch !== userBatch) {
        return false;
      }
      return true;
    });

    if (reqEntryType && reqEntryType !== 'ALL') {
      filtered = filtered.filter((e) => String(e.entryType || '').toUpperCase() === reqEntryType);
    }
    if (reqDay) {
      filtered = filtered.filter((e) => String(e.dayOfWeek || '').toUpperCase() === reqDay);
    }

    return {
      entries: filtered,
      forcedSectionId: actor.sectionId,
      forcedFacultyId: null,
      taughtSectionIds: [],
      forbiddenReason: null,
      missingFields: [],
      missingMessage:
        filtered.length === 0
          ? 'No timetable has been published yet for your assigned branch, semester, and section.'
          : null,
    };
  }

  // 2. FACULTY — own teaching timetable + sections they teach
  if (isFaculty) {
    if (reqSecId && !taughtSectionIds.has(reqSecId)) {
      return {
        entries: [],
        forcedSectionId: null,
        forcedFacultyId: myFacultyId,
        taughtSectionIds: Array.from(taughtSectionIds),
        forbiddenReason: 'Faculty can only view section timetables for sections they teach.',
      };
    }

    let filtered = allEntries.filter(
      (e) => (myFacultyId !== null && e.facultyId === myFacultyId) || taughtSectionIds.has(e.sectionId)
    );

    if (reqSecId) {
      filtered = filtered.filter((e) => e.sectionId === reqSecId);
    } else if (reqFacId && myFacultyId !== null) {
      // Faculty cannot query another faculty member's private timetable via facultyId param
      filtered = filtered.filter((e) => e.facultyId === myFacultyId);
    }
    if (reqLabBatch && reqLabBatch !== 'ALL') {
      filtered = filtered.filter((e) => !e.labBatch || e.labBatch === reqLabBatch);
    }
    if (reqEntryType && reqEntryType !== 'ALL') {
      filtered = filtered.filter((e) => String(e.entryType || '').toUpperCase() === reqEntryType);
    }
    if (reqDay) {
      filtered = filtered.filter((e) => String(e.dayOfWeek || '').toUpperCase() === reqDay);
    }

    return {
      entries: filtered,
      forcedSectionId: null,
      forcedFacultyId: myFacultyId,
      taughtSectionIds: Array.from(taughtSectionIds),
      forbiddenReason: null,
    };
  }

  // 3. HOD / DEPT_ADMIN — own department only
  if (isDeptScopedAdmin) {
    const deptId = actor.departmentId ?? null;
    let filtered = deptId !== null ? allEntries.filter((e) => e.departmentId === deptId) : [];

    if (reqSem) filtered = filtered.filter((e) => e.semester === reqSem);
    if (reqSecId) filtered = filtered.filter((e) => e.sectionId === reqSecId);
    if (reqLabBatch && reqLabBatch !== 'ALL') {
      filtered = filtered.filter((e) => !e.labBatch || e.labBatch === reqLabBatch);
    }
    if (reqFacId) filtered = filtered.filter((e) => e.facultyId === reqFacId);
    if (reqRoomId) filtered = filtered.filter((e) => e.roomId === reqRoomId);
    if (reqEntryType && reqEntryType !== 'ALL') {
      filtered = filtered.filter((e) => String(e.entryType || '').toUpperCase() === reqEntryType);
    }
    if (reqDay) filtered = filtered.filter((e) => String(e.dayOfWeek || '').toUpperCase() === reqDay);

    return {
      entries: filtered,
      forcedSectionId: null,
      forcedFacultyId: null,
      taughtSectionIds: [],
      forbiddenReason: null,
    };
  }

  // 4. TOP ADMIN (SUPER_ADMIN / COLLEGE_ADMIN / DEAN)
  if (isTopAdmin) {
    let filtered = allEntries;
    if (reqDeptId) filtered = filtered.filter((e) => e.departmentId === reqDeptId);
    if (reqSem) filtered = filtered.filter((e) => e.semester === reqSem);
    if (reqSecId) filtered = filtered.filter((e) => e.sectionId === reqSecId);
    if (reqLabBatch && reqLabBatch !== 'ALL') {
      filtered = filtered.filter((e) => !e.labBatch || e.labBatch === reqLabBatch);
    }
    if (reqFacId) filtered = filtered.filter((e) => e.facultyId === reqFacId);
    if (reqRoomId) filtered = filtered.filter((e) => e.roomId === reqRoomId);
    if (reqEntryType && reqEntryType !== 'ALL') {
      filtered = filtered.filter((e) => String(e.entryType || '').toUpperCase() === reqEntryType);
    }
    if (reqDay) filtered = filtered.filter((e) => String(e.dayOfWeek || '').toUpperCase() === reqDay);

    return {
      entries: filtered,
      forcedSectionId: null,
      forcedFacultyId: null,
      taughtSectionIds: [],
      forbiddenReason: null,
    };
  }

  return {
    entries: [],
    forcedSectionId: null,
    forcedFacultyId: null,
    taughtSectionIds: [],
    forbiddenReason: 'Unauthorized role.',
  };
}
