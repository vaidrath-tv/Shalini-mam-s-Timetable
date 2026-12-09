import { Router, type Response } from 'express';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  departments,
  doubtResponses,
  events,
  facultyAssignments,
  facultyMeetingParticipants,
  facultyMeetingRequests,
  facultyProfiles,
  notifications,
  personalCalendarEvents,
  rooms,
  sections,
  studentDoubtRequests,
  subjects,
  timetableEntries,
  users,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  STAFF_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  requireRoles,
  type AuthRequest,
  type UserRole,
} from './auth.ts';
import { getActiveFacultyRoomMap } from './facultyRoomRoutes.ts';

const router = Router();

const DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const ALLOWED_CONSULTATION_METHODS = new Set(['FACE_TO_FACE', 'ONLINE', 'EMAIL']);
const ALLOWED_AVAILABILITY_STATUSES = new Set([
  'AVAILABLE',
  'BUSY',
  'IN_MEETING',
  'ON_LEAVE',
  'BY_APPOINTMENT',
]);
const ALLOWED_MEETING_TYPES = new Set([
  'ACADEMIC',
  'DEPARTMENT',
  'RESEARCH',
  'PROJECT_DISCUSSION',
  'ADMINISTRATIVE',
  'OTHER',
]);

function toMinutes(hhmm: string): number {
  const [h, m] = String(hhmm || '00:00')
    .split(':')
    .map((n) => Number(n));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function intervalsOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  const a1 = toMinutes(s1);
  const b1 = toMinutes(e1);
  const a2 = toMinutes(s2);
  const b2 = toMinutes(e2);
  return a1 < b2 && a2 < b1;
}

function dayCodeFromDate(isoDate: string): string {
  const dt = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return 'MON';
  return DAY_CODES[dt.getDay()] || 'MON';
}

function todayDayCode(): string {
  return DAY_CODES[new Date().getDay()] || 'MON';
}

function currentHHMM(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function sanitizePhotoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/') ||
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)
  ) {
    return trimmed.slice(0, 600_000);
  }
  return null;
}

async function logAudit(
  actor: AuthRequest['authUser'],
  action: string,
  entityType: string,
  entityId: number | null,
  summary: string,
  beforeState?: Record<string, unknown> | null,
  afterState?: Record<string, unknown> | null
) {
  await db.insert(auditLogs).values({
    actorId: actor?.id ?? null,
    actorEmail: actor?.email ?? 'system@vvce.ac.in',
    actorRole: actor?.role ?? 'SYSTEM',
    action,
    entityType,
    entityId: entityId !== null ? String(entityId) : null,
    summary,
    beforeState: beforeState ?? null,
    afterState: afterState ?? null,
  });
}

// Helper to build rich, verified faculty card data from real DB tables only
async function buildFacultyCards(filterDeptId?: number | null) {
  const [
    allDepts,
    allFaculty,
    allUsers,
    allSubjects,
    allSections,
    allAssignments,
    allEntries,
    activeRoomMap,
  ] = await Promise.all([
    db.select().from(departments),
    filterDeptId
      ? db.select().from(facultyProfiles).where(eq(facultyProfiles.departmentId, filterDeptId)).orderBy(facultyProfiles.fullName)
      : db.select().from(facultyProfiles).orderBy(facultyProfiles.fullName),
    db.select({ id: users.id, employeeId: users.employeeId, email: users.email, avatarUrl: users.avatarUrl }).from(users),
    db.select().from(subjects),
    db.select().from(sections),
    db.select().from(facultyAssignments),
    db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
    getActiveFacultyRoomMap(),
  ]);

  const deptMap = new Map(allDepts.map((d) => [d.id, d]));
  const userById = new Map(allUsers.map((u) => [u.id, u]));
  const userByEmail = new Map(allUsers.map((u) => [u.email.toLowerCase(), u]));
  const subjectMap = new Map(allSubjects.map((s) => [s.id, s]));
  const sectionMap = new Map(allSections.map((s) => [s.id, s]));

  return allFaculty.map((f) => {
    const dept = deptMap.get(f.departmentId);
    const linkedUser = (f.userId ? userById.get(f.userId) : undefined) || userByEmail.get(f.email.toLowerCase());
    const myEntries = allEntries.filter((e) => e.facultyId === f.id);
    const myAssignments = allAssignments.filter((a) => a.facultyId === f.id);

    const subjAgg = new Map<
      number,
      { subjectId: number; code: string; name: string; semester: number; sectionNames: Set<string>; types: Set<string> }
    >();
    const semestersSet = new Set<number>();
    const sectionsSet = new Set<string>();

    for (const a of myAssignments) {
      const subj = subjectMap.get(a.subjectId);
      const sec = sectionMap.get(a.sectionId);
      if (!subj) continue;
      semestersSet.add(subj.semester);
      const secLabel = sec ? `Sem ${sec.semester}-${sec.name}` : `Sem ${subj.semester}`;
      sectionsSet.add(secLabel);
      const existing = subjAgg.get(subj.id) || {
        subjectId: subj.id,
        code: subj.code,
        name: subj.name,
        semester: subj.semester,
        sectionNames: new Set<string>(),
        types: new Set<string>(),
      };
      existing.sectionNames.add(secLabel);
      if (subj.weeklyTheoryHours > 0) existing.types.add('Theory');
      if (subj.weeklyLabHours > 0) existing.types.add('Lab');
      if (subj.weeklyTutorialHours > 0) existing.types.add('Tutorial');
      subjAgg.set(subj.id, existing);
    }

    for (const e of myEntries) {
      semestersSet.add(e.semester);
      const sec = sectionMap.get(e.sectionId);
      const secLabel = sec ? `Sem ${sec.semester}-${sec.name}` : `Sem ${e.semester}`;
      sectionsSet.add(secLabel);
      if (e.subjectId) {
        const subj = subjectMap.get(e.subjectId);
        if (subj) {
          const existing = subjAgg.get(subj.id) || {
            subjectId: subj.id,
            code: subj.code,
            name: subj.name,
            semester: subj.semester,
            sectionNames: new Set<string>(),
            types: new Set<string>(),
          };
          existing.sectionNames.add(secLabel);
          existing.types.add(e.entryType === 'LAB' ? 'Lab' : e.entryType === 'TUTORIAL' ? 'Tutorial' : 'Theory');
          subjAgg.set(subj.id, existing);
        }
      }
    }

    const showEmail = f.showEmailPublic !== false;
    return {
      id: f.id,
      userId: f.userId ?? linkedUser?.id ?? null,
      facultyCode: f.facultyCode,
      employeeId: linkedUser?.employeeId ?? f.facultyCode,
      fullName: f.fullName,
      email: showEmail ? f.email : null,
      showEmailPublic: showEmail,
      departmentId: f.departmentId,
      departmentCode: dept?.code ?? '',
      departmentName: dept?.name ?? '',
      departmentBlock: dept?.building ?? '',
      designation: f.designation,
      qualification: f.qualification && f.qualification.trim() ? f.qualification.trim() : null,
      photoUrl: f.photoUrl || linkedUser?.avatarUrl || null,
      dateOfJoining: f.dateOfJoining || null,
      experienceYears: f.experienceYears ?? null,
      specialization: f.specialization && f.specialization.trim() ? f.specialization.trim() : null,
      consultationHours: Array.isArray(f.consultationHours) ? f.consultationHours : [],
      personalAvailabilityNote: f.personalAvailabilityNote || null,
      availabilityStatus: f.availabilityStatus || 'BY_APPOINTMENT',
      status: f.status,
      assignedRoom: activeRoomMap.get(f.id) || null,
      subjectsTeaching: Array.from(subjAgg.values()).map((x) => ({
        subjectId: x.subjectId,
        code: x.code,
        name: x.name,
        semester: x.semester,
        sectionNames: Array.from(x.sectionNames).sort(),
        types: Array.from(x.types),
      })),
      semestersAssigned: Array.from(semestersSet).sort((a, b) => a - b),
      sectionsAssigned: Array.from(sectionsSet).sort(),
      classesHandledCount: myEntries.length,
    };
  });
}

// ============================================================================
// 1. INTERACTIVE DEPARTMENT DETAILS & ADMIN DEPARTMENT UPDATE
// ============================================================================

router.get('/departments/:id/details', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const deptId = Number(req.params.id);
    if (!Number.isFinite(deptId) || deptId <= 0) {
      return res.status(400).json({ error: 'Invalid department ID.' });
    }

    const [dept] = await db.select().from(departments).where(eq(departments.id, deptId)).limit(1);
    if (!dept) return res.status(404).json({ error: 'Department not found.' });

    const [facultyCards, deptSubjects, deptSections, deptEvents, studentRows] = await Promise.all([
      buildFacultyCards(deptId),
      db.select().from(subjects).where(eq(subjects.departmentId, deptId)).orderBy(subjects.semester, subjects.code),
      db.select().from(sections).where(eq(sections.departmentId, deptId)).orderBy(sections.semester, sections.name),
      db
        .select()
        .from(events)
        .where(eq(events.departmentId, deptId))
        .orderBy(desc(events.eventDate)),
      db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(and(eq(users.departmentId, deptId), eq(users.active, true))),
    ]);

    const visibleEvents = deptEvents
      .filter((e) => !['PENDING_APPROVAL', 'REJECTED'].includes(e.status) || ADMIN_ROLES.includes(req.authUser!.role))
      .map((e) => ({
        ...e,
        departmentCode: dept.code,
        departmentName: dept.name,
      }));

    const studentCount = studentRows.filter((u) => u.role === 'STUDENT' || u.role === 'CR').length;

    res.json({
      department: dept,
      stats: {
        facultyCount: facultyCards.length,
        studentCount,
        subjectCount: deptSubjects.length,
        sectionCount: deptSections.length,
        eventCount: visibleEvents.length,
      },
      faculty: facultyCards,
      subjects: deptSubjects,
      sections: deptSections,
      events: visibleEvents,
    });
  } catch (err) {
    console.error('Department details error:', err);
    res.status(500).json({ error: 'Unable to load department details.' });
  }
});

router.patch('/departments/:id/info', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const deptId = Number(req.params.id);
    const [existing] = await db.select().from(departments).where(eq(departments.id, deptId)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Department not found.' });

    if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId !== deptId) {
      return res.status(403).json({ error: 'HOD / Department Admin can only update their own department.' });
    }

    const b = req.body || {};
    const updates: Partial<typeof departments.$inferInsert> = {};
    if (typeof b.name === 'string' && b.name.trim()) updates.name = b.name.trim();
    if (typeof b.hodName === 'string') updates.hodName = b.hodName.trim();
    if (typeof b.building === 'string' && b.building.trim()) {
      updates.building = b.building.trim();
      updates.isBlockVerified = true;
    }
    if (typeof b.officeRoom === 'string') updates.officeRoom = b.officeRoom.trim();
    if (typeof b.contactEmail === 'string') updates.contactEmail = b.contactEmail.trim();
    if (typeof b.contactPhone === 'string') updates.contactPhone = b.contactPhone.trim();
    if (typeof b.description === 'string') updates.description = b.description.trim();
    if (typeof b.active === 'boolean' && TOP_ADMIN_ROLES.includes(actor.role)) updates.active = b.active;

    const [updated] = await db.update(departments).set(updates).where(eq(departments.id, deptId)).returning();

    const blockChanged = updates.building && updates.building !== existing.building;
    const officeChanged = updates.officeRoom !== undefined && updates.officeRoom !== existing.officeRoom;
    if (blockChanged || officeChanged) {
      await db.insert(notifications).values({
        targetDepartmentId: deptId,
        category: 'OFFICIAL_NOTICE',
        priority: 'NORMAL',
        title: `Department Location Updated: ${updated.code}`,
        message: `${updated.name} location is now ${updated.building}${updated.officeRoom ? ` (${updated.officeRoom})` : ''}.`,
        metadata: { departmentId: deptId, actionView: 'academics' },
        createdBy: actor.id,
      });
    }

    await logAudit(
      actor,
      'UPDATE_DEPARTMENT_INFO',
      'department',
      deptId,
      `Updated department info for ${updated.code} (${updated.building}).`,
      existing as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>
    );

    res.json(updated);
  } catch (err) {
    console.error('Update department info error:', err);
    res.status(500).json({ error: 'Unable to update department information.' });
  }
});

// ============================================================================
// 2. FACULTY DETAILED PROFILE, AVAILABILITY & ADMIN EDIT + BULK CSV/EXCEL IMPORT
// ============================================================================

router.get('/faculty/:id/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const facultyId = Number(req.params.id);
    if (!Number.isFinite(facultyId) || facultyId <= 0) {
      return res.status(400).json({ error: 'Invalid faculty ID.' });
    }

    const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, facultyId)).limit(1);
    if (!fac) return res.status(404).json({ error: 'Faculty profile not found.' });

    const [cards, allDepts, allSubjects, allSections, allRooms, facEntries] = await Promise.all([
      buildFacultyCards(fac.departmentId),
      db.select().from(departments),
      db.select().from(subjects),
      db.select().from(sections),
      db.select().from(rooms),
      db
        .select()
        .from(timetableEntries)
        .where(and(eq(timetableEntries.facultyId, facultyId), eq(timetableEntries.isCancelled, false))),
    ]);

    const card = cards.find((c) => c.id === facultyId);
    if (!card) return res.status(404).json({ error: 'Faculty profile not found.' });

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const subjMap = new Map(allSubjects.map((s) => [s.id, s]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));
    const dept = deptMap.get(fac.departmentId);

    const enrichedEntries = facEntries
      .map((e) => {
        const subj = e.subjectId ? subjMap.get(e.subjectId) : null;
        const sec = secMap.get(e.sectionId);
        const rm = e.roomId ? roomMap.get(e.roomId) : null;
        const d = deptMap.get(e.departmentId);
        return {
          ...e,
          subjectCode: subj?.code ?? null,
          subjectName: subj?.name ?? null,
          facultyName: fac.fullName,
          roomNumber: rm?.roomNumber ?? 'TBA',
          roomBuilding: rm?.building ?? '',
          sectionName: sec?.name ?? '',
          timingGroup: sec?.timingGroup ?? 'B',
          departmentCode: d?.code ?? '',
        };
      })
      .sort((a, b) => {
        const order = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        return order.indexOf(a.dayOfWeek) - order.indexOf(b.dayOfWeek) || a.slotIndex - b.slotIndex;
      });

    // Teaching breakdown by subject + section
    const teachMap = new Map<
      string,
      {
        subjectId: number | null;
        subjectCode: string;
        subjectName: string;
        semester: number;
        sectionId: number;
        sectionLabel: string;
        theorySlots: number;
        labSlots: number;
        tutorialSlots: number;
        totalSlots: number;
      }
    >();
    for (const e of enrichedEntries) {
      const key = `${e.subjectId || e.title}::${e.sectionId}`;
      const existing = teachMap.get(key) || {
        subjectId: e.subjectId,
        subjectCode: e.subjectCode || 'CLASS',
        subjectName: e.subjectName || e.title,
        semester: e.semester,
        sectionId: e.sectionId,
        sectionLabel: `${e.departmentCode} Sem ${e.semester}-${e.sectionName}`,
        theorySlots: 0,
        labSlots: 0,
        tutorialSlots: 0,
        totalSlots: 0,
      };
      const dur = e.durationSlots || 1;
      if (e.entryType === 'LAB') existing.labSlots += dur;
      else if (e.entryType === 'TUTORIAL') existing.tutorialSlots += dur;
      else existing.theorySlots += dur;
      existing.totalSlots += dur;
      teachMap.set(key, existing);
    }

    const todayCode = todayDayCode();
    const nowTime = currentHHMM();
    const todaySchedule = enrichedEntries.filter((e) => e.dayOfWeek === todayCode);
    const activeNow = todaySchedule.find(
      (e) => toMinutes(e.startTime) <= toMinutes(nowTime) && toMinutes(nowTime) < toMinutes(e.endTime)
    );
    const upcomingClasses = todaySchedule.filter((e) => toMinutes(e.startTime) > toMinutes(nowTime));

    const isSelf =
      (fac.userId && fac.userId === actor.id) || fac.email.toLowerCase() === actor.email.toLowerCase();
    const canEditProfile =
      TOP_ADMIN_ROLES.includes(actor.role) ||
      ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId === fac.departmentId);
    const canEditAvailability = Boolean(isSelf || canEditProfile);

    res.json({
      faculty: {
        ...card,
        email: canEditProfile || isSelf ? fac.email : card.email,
        departmentOfficeRoom: dept?.officeRoom || null,
        maxWeeklyHours: fac.maxWeeklyHours,
        maxDailyHours: fac.maxDailyHours,
        maxSubjects: fac.maxSubjects,
      },
      teachingAssignments: Array.from(teachMap.values()),
      weeklyTimetable: enrichedEntries,
      todayDayCode: todayCode,
      todaySchedule,
      upcomingClasses,
      currentTimetableStatus: activeNow ? 'IN_CLASS' : 'NO_CLASS_SCHEDULED',
      currentClassTitle: activeNow
        ? `${activeNow.subjectCode ? `${activeNow.subjectCode} · ` : ''}${activeNow.title} (${activeNow.startTime}–${activeNow.endTime}, Room ${activeNow.roomNumber})`
        : null,
      canEditAvailability,
      canEditProfile,
    });
  } catch (err) {
    console.error('Faculty detailed profile error:', err);
    res.status(500).json({ error: 'Unable to load faculty profile.' });
  }
});

router.patch('/faculty/:id/availability', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const facultyId = Number(req.params.id);
    const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, facultyId)).limit(1);
    if (!fac) return res.status(404).json({ error: 'Faculty profile not found.' });

    const isSelf =
      (fac.userId && fac.userId === actor.id) || fac.email.toLowerCase() === actor.email.toLowerCase();
    const isAuthorizedAdmin =
      TOP_ADMIN_ROLES.includes(actor.role) ||
      ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId === fac.departmentId);
    if (!isSelf && !isAuthorizedAdmin) {
      return res.status(403).json({ error: 'You can only update your own consultation hours and availability.' });
    }

    const b = req.body || {};
    const updates: Partial<typeof facultyProfiles.$inferInsert> = {};

    if (typeof b.availabilityStatus === 'string') {
      const st = b.availabilityStatus.toUpperCase();
      if (!ALLOWED_AVAILABILITY_STATUSES.has(st)) {
        return res.status(400).json({ error: 'Invalid availability status.' });
      }
      updates.availabilityStatus = st;
    }

    if (b.personalAvailabilityNote !== undefined) {
      updates.personalAvailabilityNote =
        typeof b.personalAvailabilityNote === 'string' ? b.personalAvailabilityNote.trim().slice(0, 400) : null;
    }

    if (Array.isArray(b.consultationHours)) {
      const cleaned = b.consultationHours
        .slice(0, 14)
        .map((slot: Record<string, unknown>) => ({
          day: String(slot.day || 'MON').toUpperCase().slice(0, 10),
          startTime: String(slot.startTime || '14:00').slice(0, 5),
          endTime: String(slot.endTime || '15:00').slice(0, 5),
          mode: String(slot.mode || 'In-Person').slice(0, 30),
          note: String(slot.note || '').trim().slice(0, 120),
        }))
        .filter((s: { startTime: string; endTime: string }) => s.endTime > s.startTime);
      updates.consultationHours = cleaned;
    }

    const [updated] = await db
      .update(facultyProfiles)
      .set(updates)
      .where(eq(facultyProfiles.id, facultyId))
      .returning();

    res.json(updated);
  } catch (err) {
    console.error('Update faculty availability error:', err);
    res.status(500).json({ error: 'Unable to save consultation hours and availability.' });
  }
});

router.patch('/faculty/:id/details', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const facultyId = Number(req.params.id);
    const [existing] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, facultyId)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Faculty profile not found.' });

    if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId !== existing.departmentId) {
      return res.status(403).json({ error: 'Department admins can only edit faculty within their department.' });
    }

    const b = req.body || {};
    const updates: Partial<typeof facultyProfiles.$inferInsert> = {};
    if (typeof b.fullName === 'string' && b.fullName.trim()) updates.fullName = b.fullName.trim();
    if (typeof b.designation === 'string' && b.designation.trim()) updates.designation = b.designation.trim();
    if (b.qualification !== undefined) updates.qualification = typeof b.qualification === 'string' ? b.qualification.trim() : '';
    if (b.dateOfJoining !== undefined) updates.dateOfJoining = typeof b.dateOfJoining === 'string' && b.dateOfJoining.trim() ? b.dateOfJoining.trim() : null;
    if (b.experienceYears !== undefined) {
      const num = b.experienceYears === '' || b.experienceYears === null ? null : Number(b.experienceYears);
      updates.experienceYears = num !== null && Number.isFinite(num) && num >= 0 ? num : null;
    }
    if (b.specialization !== undefined) updates.specialization = typeof b.specialization === 'string' && b.specialization.trim() ? b.specialization.trim() : null;
    if (b.photoUrl !== undefined) updates.photoUrl = sanitizePhotoUrl(b.photoUrl);
    if (typeof b.showEmailPublic === 'boolean') updates.showEmailPublic = b.showEmailPublic;
    if (typeof b.status === 'string' && ['ACTIVE', 'ON_LEAVE', 'INACTIVE'].includes(b.status.toUpperCase())) {
      updates.status = b.status.toUpperCase();
    }
    if (b.departmentId !== undefined && TOP_ADMIN_ROLES.includes(actor.role)) {
      updates.departmentId = Number(b.departmentId);
    }

    const [updated] = await db
      .update(facultyProfiles)
      .set(updates)
      .where(eq(facultyProfiles.id, facultyId))
      .returning();

    await logAudit(
      actor,
      'UPDATE_FACULTY_PROFILE',
      'faculty',
      facultyId,
      `Updated faculty profile for ${updated.fullName} (${updated.designation}).`,
      existing as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>
    );

    res.json(updated);
  } catch (err) {
    console.error('Update faculty details error:', err);
    res.status(500).json({ error: 'Unable to update faculty profile details.' });
  }
});

// Faculty CSV / Excel Import Preview & Commit
interface MappedFacultyRow {
  rowIndex: number;
  facultyCode: string;
  fullName: string;
  email: string;
  departmentCode: string;
  departmentId: number | null;
  designation: string;
  qualification: string;
  dateOfJoining: string | null;
  experienceYears: number | null;
  specialization: string | null;
}

async function analyzeFacultyImportRows(
  rows: Array<Record<string, unknown>>,
  mapping: Record<string, string>,
  fallbackDeptId?: number | null
) {
  const [allDepts, existingFaculty] = await Promise.all([
    db.select().from(departments),
    db.select().from(facultyProfiles),
  ]);
  const deptByCode = new Map(allDepts.map((d) => [d.code.toUpperCase(), d]));
  const deptByName = new Map(allDepts.map((d) => [d.name.toLowerCase(), d]));
  const existingByEmail = new Map(existingFaculty.map((f) => [f.email.toLowerCase(), f]));
  const existingByCode = new Map(existingFaculty.map((f) => [f.facultyCode.toUpperCase(), f]));

  const readField = (row: Record<string, unknown>, key: string, defaults: string[]): string => {
    const col = mapping[key];
    if (col && row[col] !== undefined && row[col] !== null) return String(row[col]).trim();
    for (const d of defaults) {
      const matchKey = Object.keys(row).find((k) => k.trim().toLowerCase() === d.toLowerCase());
      if (matchKey && row[matchKey] !== undefined && row[matchKey] !== null) {
        return String(row[matchKey]).trim();
      }
    }
    return '';
  };

  const validRows: MappedFacultyRow[] = [];
  const duplicates: Array<{ rowIndex: number; facultyCode: string; email: string; existingId: number; existingName: string }> = [];
  const errors: Array<{ rowIndex: number; message: string }> = [];
  const seenEmails = new Set<string>();
  const seenCodes = new Set<string>();

  rows.forEach((raw, idx) => {
    const rowIndex = idx + 2;
    const fullName = readField(raw, 'fullName', ['Full Name', 'Name', 'Faculty Name']);
    const email = readField(raw, 'email', ['Email', 'Institutional Email', 'Official Email']).toLowerCase();
    const facultyCode = readField(raw, 'facultyCode', ['Employee ID', 'Faculty ID', 'Faculty Code', 'Emp ID']).toUpperCase();
    const deptRaw = readField(raw, 'department', ['Department', 'Department Code', 'Dept']);
    const designation = readField(raw, 'designation', ['Designation', 'Role']) || 'Assistant Professor';
    const qualification = readField(raw, 'qualification', ['Qualification', 'Qualifications', 'Education']);
    const dateOfJoining = readField(raw, 'dateOfJoining', ['Date of Joining', 'DOJ', 'Joining Date']) || null;
    const expRaw = readField(raw, 'experienceYears', ['Experience', 'Years of Experience', 'Experience Years']);
    const specialization = readField(raw, 'specialization', ['Specialization', 'Research Interests', 'Research']) || null;

    if (!fullName) {
      errors.push({ rowIndex, message: 'Missing faculty full name.' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push({ rowIndex, message: `Invalid or missing email "${email || '(blank)'}".` });
      return;
    }
    const resolvedCode = facultyCode || `VVCE-FAC-${String(rowIndex).padStart(3, '0')}`;
    const deptObj =
      (deptRaw && (deptByCode.get(deptRaw.toUpperCase()) || deptByName.get(deptRaw.toLowerCase()))) ||
      (fallbackDeptId ? allDepts.find((d) => d.id === fallbackDeptId) : undefined);

    if (!deptObj) {
      errors.push({ rowIndex, message: `Unknown department "${deptRaw || '(blank)'}".` });
      return;
    }

    if (seenEmails.has(email) || seenCodes.has(resolvedCode)) {
      errors.push({ rowIndex, message: `Duplicate entry within upload file (${email} / ${resolvedCode}).` });
      return;
    }
    seenEmails.add(email);
    seenCodes.add(resolvedCode);

    const parsedExp = expRaw ? Number(expRaw) : null;
    const mapped: MappedFacultyRow = {
      rowIndex,
      facultyCode: resolvedCode,
      fullName,
      email,
      departmentCode: deptObj.code,
      departmentId: deptObj.id,
      designation,
      qualification,
      dateOfJoining,
      experienceYears: parsedExp !== null && Number.isFinite(parsedExp) && parsedExp >= 0 ? parsedExp : null,
      specialization,
    };

    const existing = existingByEmail.get(email) || existingByCode.get(resolvedCode);
    if (existing) {
      duplicates.push({
        rowIndex,
        facultyCode: resolvedCode,
        email,
        existingId: existing.id,
        existingName: existing.fullName,
      });
    }
    validRows.push(mapped);
  });

  return { validRows, duplicates, errors };
}

router.post('/faculty/import-preview', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { rows, mapping = {}, defaultDepartmentId } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No faculty rows provided for preview.' });
    }
    if (rows.length > 500) {
      return res.status(400).json({ error: 'Maximum 500 rows per import batch.' });
    }
    const fallbackDept =
      actor.role === 'HOD' || actor.role === 'DEPT_ADMIN'
        ? actor.departmentId
        : defaultDepartmentId
        ? Number(defaultDepartmentId)
        : null;

    const result = await analyzeFacultyImportRows(rows, mapping, fallbackDept);
    res.json({
      totalRows: rows.length,
      validCount: result.validRows.length,
      duplicateCount: result.duplicates.length,
      errorCount: result.errors.length,
      preview: result.validRows.slice(0, 50),
      duplicates: result.duplicates,
      errors: result.errors,
    });
  } catch (err) {
    console.error('Faculty import preview error:', err);
    res.status(500).json({ error: 'Unable to validate faculty import file.' });
  }
});

router.post('/faculty/import-commit', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { rows, mapping = {}, defaultDepartmentId, overwriteExisting = false } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No faculty rows provided.' });
    }
    const fallbackDept =
      actor.role === 'HOD' || actor.role === 'DEPT_ADMIN'
        ? actor.departmentId
        : defaultDepartmentId
        ? Number(defaultDepartmentId)
        : null;

    const { validRows, duplicates, errors } = await analyzeFacultyImportRows(rows, mapping, fallbackDept);
    const dupMap = new Map(duplicates.map((d) => [d.rowIndex, d]));

    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    for (const r of validRows) {
      if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && r.departmentId !== actor.departmentId) {
        skipped++;
        continue;
      }
      const dup = dupMap.get(r.rowIndex);
      if (dup) {
        if (!overwriteExisting) {
          skipped++;
          continue;
        }
        await db
          .update(facultyProfiles)
          .set({
            fullName: r.fullName,
            departmentId: r.departmentId!,
            designation: r.designation,
            ...(r.qualification ? { qualification: r.qualification } : {}),
            ...(r.dateOfJoining ? { dateOfJoining: r.dateOfJoining } : {}),
            ...(r.experienceYears !== null ? { experienceYears: r.experienceYears } : {}),
            ...(r.specialization ? { specialization: r.specialization } : {}),
          })
          .where(eq(facultyProfiles.id, dup.existingId));
        updated++;
      } else {
        await db.insert(facultyProfiles).values({
          facultyCode: r.facultyCode,
          fullName: r.fullName,
          email: r.email,
          departmentId: r.departmentId!,
          designation: r.designation,
          qualification: r.qualification || '',
          dateOfJoining: r.dateOfJoining,
          experienceYears: r.experienceYears,
          specialization: r.specialization,
          status: 'ACTIVE',
          isDemo: false,
        });
        inserted++;
      }
    }

    await logAudit(
      actor,
      'IMPORT_FACULTY_DIRECTORY',
      'faculty',
      null,
      `Imported faculty directory: ${inserted} added, ${updated} updated, ${skipped} skipped, ${errors.length} error(s).`
    );

    res.json({ inserted, updated, skipped, errorCount: errors.length, errors });
  } catch (err) {
    console.error('Faculty import commit error:', err);
    res.status(500).json({ error: 'Faculty import failed.' });
  }
});

// ============================================================================
// 3. UNIFIED FACULTY & DEPARTMENT FINDER + BLOCK DIRECTORY
// ============================================================================

router.get('/directory/finder', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const [allDepts, facultyCards, allEntries] = await Promise.all([
      db.select().from(departments).orderBy(departments.code),
      buildFacultyCards(),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
    ]);

    const today = todayDayCode();
    const nowMin = toMinutes(currentHHMM());

    const facultyDirectory = facultyCards.map((f) => {
      const todayClasses = allEntries
        .filter((e) => e.facultyId === f.id && e.dayOfWeek === today)
        .sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
      const nextClass = todayClasses.find((e) => toMinutes(e.startTime) >= nowMin) || todayClasses[0] || null;
      return {
        ...f,
        nextScheduledClass: nextClass
          ? `${nextClass.dayOfWeek} ${nextClass.startTime}–${nextClass.endTime} · ${nextClass.title}`
          : null,
      };
    });

    const departmentDirectory = allDepts.map((d) => ({
      ...d,
      facultyCount: facultyCards.filter((f) => f.departmentId === d.id).length,
    }));

    // Build Campus Block summary grouped by official building/block names
    const blockMap = new Map<
      string,
      { blockName: string; isOfficial: boolean; departments: Array<{ id: number; code: string; name: string; officeRoom: string | null }> }
    >();
    const officialOrder = ['A-Block', 'B-Block', 'C-Block', 'D-Block', 'M-Block'];
    for (const blk of officialOrder) {
      blockMap.set(blk, { blockName: blk, isOfficial: true, departments: [] });
    }
    for (const d of allDepts) {
      const blk = (d.building || 'Campus Block').trim();
      const entry = blockMap.get(blk) || {
        blockName: blk,
        isOfficial: officialOrder.includes(blk),
        departments: [],
      };
      entry.departments.push({
        id: d.id,
        code: d.code,
        name: d.name,
        officeRoom: d.officeRoom || null,
      });
      blockMap.set(blk, entry);
    }

    res.json({
      faculty: facultyDirectory,
      departments: departmentDirectory,
      blocks: Array.from(blockMap.values()),
    });
  } catch (err) {
    console.error('Directory finder error:', err);
    res.status(500).json({ error: 'Unable to load campus directory.' });
  }
});

// ============================================================================
// 4. STUDENT–FACULTY ACADEMIC DOUBTS SYSTEM
// ============================================================================

router.get('/doubts', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const [allDoubts, allResponses, allUsers, allFaculty, allDepts, allSections, allSubjects] = await Promise.all([
      db.select().from(studentDoubtRequests).orderBy(desc(studentDoubtRequests.updatedAt)),
      db.select().from(doubtResponses).orderBy(doubtResponses.createdAt),
      db.select({ id: users.id, fullName: users.fullName, prn: users.prn, email: users.email }).from(users),
      db.select().from(facultyProfiles),
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(subjects),
    ]);

    const myFaculty = allFaculty.find(
      (f) => (f.userId && f.userId === actor.id) || f.email.toLowerCase() === actor.email.toLowerCase()
    );

    // Strict privacy isolation
    const visible = allDoubts.filter((d) => {
      if (TOP_ADMIN_ROLES.includes(actor.role)) return true;
      if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId) {
        return d.departmentId === actor.departmentId || (myFaculty && d.facultyId === myFaculty.id);
      }
      if (actor.role === 'FACULTY') {
        return Boolean(myFaculty && d.facultyId === myFaculty.id);
      }
      if (actor.role === 'STUDENT' || actor.role === 'CR') {
        return d.studentUserId === actor.id;
      }
      return false;
    });

    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));
    const subjMap = new Map(allSubjects.map((s) => [s.id, s]));
    const respByDoubt = new Map<number, typeof allResponses>();
    for (const r of allResponses) {
      const list = respByDoubt.get(r.doubtId) || [];
      list.push(r);
      respByDoubt.set(r.doubtId, list);
    }

    res.json(
      visible.map((d) => {
        const student = userMap.get(d.studentUserId);
        const fac = facMap.get(d.facultyId);
        const dept = d.departmentId ? deptMap.get(d.departmentId) : null;
        const sec = d.sectionId ? secMap.get(d.sectionId) : null;
        const subj = d.subjectId ? subjMap.get(d.subjectId) : null;
        return {
          ...d,
          studentName: student?.fullName || 'VVCE Student',
          studentPrn: student?.prn || null,
          studentEmail: student?.email || '',
          facultyName: fac?.fullName || 'Faculty Member',
          facultyDesignation: fac?.designation || '',
          facultyCode: fac?.facultyCode || '',
          departmentCode: dept?.code || null,
          departmentName: dept?.name || null,
          sectionLabel: sec ? `Sem ${sec.semester}-${sec.name}` : d.semester ? `Sem ${d.semester}` : null,
          subjectCode: subj?.code || null,
          subjectName: subj?.name || null,
          responses: (respByDoubt.get(d.id) || []).map((r) => ({
            ...r,
            senderName: userMap.get(r.senderUserId)?.fullName || 'VVCE User',
            createdAt: r.createdAt.toISOString(),
          })),
        };
      })
    );
  } catch (err) {
    console.error('List doubts error:', err);
    res.status(500).json({ error: 'Unable to load academic doubts.' });
  }
});

router.post('/doubts', requireAuth, requireRoles('STUDENT', 'CR'), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const b = req.body || {};
    const facultyId = Number(b.facultyId);
    const title = String(b.title || '').trim();
    const description = String(b.description || '').trim();
    const method = String(b.consultationMethod || 'FACE_TO_FACE').toUpperCase();

    if (!Number.isFinite(facultyId) || facultyId <= 0) {
      return res.status(400).json({ error: 'Please select a faculty member.' });
    }
    if (title.length < 3 || description.length < 5) {
      return res.status(400).json({ error: 'Please enter a doubt title and detailed description.' });
    }
    if (!ALLOWED_CONSULTATION_METHODS.has(method)) {
      return res.status(400).json({ error: 'Invalid consultation method.' });
    }

    const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, facultyId)).limit(1);
    if (!fac) return res.status(404).json({ error: 'Selected faculty member not found.' });

    const [created] = await db
      .insert(studentDoubtRequests)
      .values({
        studentUserId: actor.id,
        facultyId: fac.id,
        departmentId: b.departmentId ? Number(b.departmentId) : actor.departmentId ?? fac.departmentId,
        semester: b.semester ? Number(b.semester) : actor.semester ?? null,
        sectionId: b.sectionId ? Number(b.sectionId) : actor.sectionId ?? null,
        subjectId: b.subjectId ? Number(b.subjectId) : null,
        title: title.slice(0, 180),
        description: description.slice(0, 2000),
        consultationMethod: method,
        preferredDate: typeof b.preferredDate === 'string' && b.preferredDate.trim() ? b.preferredDate.trim() : null,
        preferredTime: typeof b.preferredTime === 'string' && b.preferredTime.trim() ? b.preferredTime.trim() : null,
        status: 'PENDING',
      })
      .returning();

    // Notify target faculty user
    let targetUserId = fac.userId;
    if (!targetUserId) {
      const [uMatch] = await db.select({ id: users.id }).from(users).where(eq(users.email, fac.email)).limit(1);
      targetUserId = uMatch?.id ?? null;
    }
    if (targetUserId) {
      await db.insert(notifications).values({
        userId: targetUserId,
        category: 'OFFICIAL_NOTICE',
        priority: 'NORMAL',
        title: `New Academic Doubt from ${actor.fullName}`,
        message: `"${created.title}" (${method.replace(/_/g, ' ')}${created.preferredDate ? ` · Preferred ${created.preferredDate} ${created.preferredTime || ''}` : ''}).`,
        metadata: { doubtId: created.id, actionView: 'doubts' },
        createdBy: actor.id,
      });
    }

    res.status(201).json(created);
  } catch (err) {
    console.error('Create doubt error:', err);
    res.status(500).json({ error: 'Unable to submit your academic doubt.' });
  }
});

router.post('/doubts/:id/respond', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const doubtId = Number(req.params.id);
    const [doubt] = await db
      .select()
      .from(studentDoubtRequests)
      .where(eq(studentDoubtRequests.id, doubtId))
      .limit(1);
    if (!doubt) return res.status(404).json({ error: 'Doubt request not found.' });

    const [fac] = await db
      .select()
      .from(facultyProfiles)
      .where(eq(facultyProfiles.id, doubt.facultyId))
      .limit(1);

    const isStudentOwner = doubt.studentUserId === actor.id;
    const isTargetFaculty = Boolean(
      fac && ((fac.userId && fac.userId === actor.id) || fac.email.toLowerCase() === actor.email.toLowerCase())
    );
    const isAuthorizedAdmin =
      TOP_ADMIN_ROLES.includes(actor.role) ||
      ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId === doubt.departmentId);

    if (!isStudentOwner && !isTargetFaculty && !isAuthorizedAdmin) {
      return res.status(403).json({ error: 'You do not have permission to access this doubt thread.' });
    }

    const b = req.body || {};
    const action = String(b.action || '').toUpperCase();
    const message = String(b.message || '').trim();

    let nextStatus = doubt.status;
    let responseType = 'ANSWER';
    const updates: Partial<typeof studentDoubtRequests.$inferInsert> = { updatedAt: new Date() };

    if (isStudentOwner && !isTargetFaculty && !isAuthorizedAdmin) {
      if (action === 'STUDENT_REPLY') {
        if (!message) return res.status(400).json({ error: 'Please enter your reply message.' });
        responseType = 'STUDENT_REPLY';
      } else if (action === 'RESOLVE') {
        nextStatus = 'RESOLVED';
        responseType = 'STATUS_UPDATE';
      } else if (action === 'ACCEPT_SUGGESTED_TIME' && doubt.status === 'TIME_SUGGESTED') {
        nextStatus = 'ACCEPTED';
        responseType = 'STATUS_UPDATE';
      } else {
        return res.status(403).json({ error: 'Students can reply, accept a suggested time, or mark resolved.' });
      }
    } else {
      // Faculty or Admin action
      switch (action) {
        case 'ACCEPT':
          nextStatus = 'ACCEPTED';
          responseType = 'STATUS_UPDATE';
          break;
        case 'REJECT':
          if (message.length < 3) {
            return res.status(400).json({ error: 'Please provide a reason for rejecting this request.' });
          }
          nextStatus = 'REJECTED';
          updates.rejectionReason = message;
          responseType = 'STATUS_UPDATE';
          break;
        case 'SUGGEST_TIME':
          if (!b.suggestedDate || !b.suggestedTime) {
            return res.status(400).json({ error: 'Suggested date and time are required.' });
          }
          nextStatus = 'TIME_SUGGESTED';
          updates.suggestedDate = String(b.suggestedDate).trim();
          updates.suggestedTime = String(b.suggestedTime).trim();
          responseType = 'TIME_SUGGESTION';
          break;
        case 'ANSWER':
          if (!message) return res.status(400).json({ error: 'Please enter an answer.' });
          nextStatus = 'ANSWERED';
          responseType = 'ANSWER';
          break;
        case 'REQUEST_INFO':
          if (!message) return res.status(400).json({ error: 'Please enter what additional information is needed.' });
          nextStatus = 'PENDING';
          responseType = 'INFO_REQUEST';
          break;
        case 'RESOLVE':
          nextStatus = 'RESOLVED';
          responseType = 'STATUS_UPDATE';
          break;
        default:
          return res.status(400).json({ error: 'Unsupported doubt action.' });
      }
    }

    updates.status = nextStatus;
    const [updated] = await db
      .update(studentDoubtRequests)
      .set(updates)
      .where(eq(studentDoubtRequests.id, doubtId))
      .returning();

    const responseText =
      message ||
      (action === 'ACCEPT'
        ? 'Accepted consultation request.'
        : action === 'SUGGEST_TIME'
        ? `Suggested alternate slot: ${updates.suggestedDate} at ${updates.suggestedTime}.`
        : action === 'RESOLVE'
        ? 'Marked academic doubt as resolved.'
        : action === 'ACCEPT_SUGGESTED_TIME'
        ? 'Confirmed the suggested consultation time.'
        : `Updated status to ${nextStatus}.`);

    await db.insert(doubtResponses).values({
      doubtId,
      senderUserId: actor.id,
      senderRole: actor.role,
      message: responseText.slice(0, 2000),
      responseType,
    });

    // Notify the counterparty
    if (isStudentOwner) {
      let targetUserId = fac?.userId ?? null;
      if (!targetUserId && fac) {
        const [uMatch] = await db.select({ id: users.id }).from(users).where(eq(users.email, fac.email)).limit(1);
        targetUserId = uMatch?.id ?? null;
      }
      if (targetUserId) {
        await db.insert(notifications).values({
          userId: targetUserId,
          category: 'OFFICIAL_NOTICE',
          priority: 'NORMAL',
          title: `Student Reply on Doubt: ${doubt.title}`,
          message: `${actor.fullName}: ${responseText.slice(0, 180)}`,
          metadata: { doubtId, actionView: 'doubts' },
          createdBy: actor.id,
        });
      }
    } else {
      await db.insert(notifications).values({
        userId: doubt.studentUserId,
        category: 'OFFICIAL_NOTICE',
        priority: 'NORMAL',
        title: `Doubt Update (${nextStatus.replace(/_/g, ' ')}): ${doubt.title}`,
        message: `${actor.fullName}: ${responseText.slice(0, 200)}`,
        metadata: { doubtId, actionView: 'doubts' },
        createdBy: actor.id,
      });
    }

    res.json(updated);
  } catch (err) {
    console.error('Respond doubt error:', err);
    res.status(500).json({ error: 'Unable to update doubt request.' });
  }
});

// ============================================================================
// 5. FACULTY MEETING MANAGEMENT (TIMETABLE & DOUBLE-BOOKING AWARE)
// ============================================================================

async function checkFacultyAvailabilityForDate(
  facultyIds: number[],
  dateIso: string,
  excludeMeetingId?: number
) {
  const uniqueIds = Array.from(new Set(facultyIds.filter((n) => Number.isFinite(n) && n > 0)));
  const dayCode = dayCodeFromDate(dateIso);

  const [facRows, ttRows, meetingRows, partRows] = await Promise.all([
    uniqueIds.length > 0 ? db.select().from(facultyProfiles).where(inArray(facultyProfiles.id, uniqueIds)) : Promise.resolve([]),
    uniqueIds.length > 0
      ? db
          .select()
          .from(timetableEntries)
          .where(
            and(
              inArray(timetableEntries.facultyId, uniqueIds),
              eq(timetableEntries.dayOfWeek, dayCode),
              eq(timetableEntries.isCancelled, false)
            )
          )
      : Promise.resolve([]),
    db.select().from(facultyMeetingRequests).where(eq(facultyMeetingRequests.meetingDate, dateIso)),
    db.select().from(facultyMeetingParticipants),
  ]);

  const activeMeetings = meetingRows.filter(
    (m) => m.id !== excludeMeetingId && m.status !== 'CANCELLED' && m.status !== 'COMPLETED'
  );
  const activeMeetingMap = new Map(activeMeetings.map((m) => [m.id, m]));

  const busyByFaculty = new Map<
    number,
    Array<{ startTime: string; endTime: string; source: 'CLASS' | 'MEETING'; label: string }>
  >();

  for (const fid of uniqueIds) busyByFaculty.set(fid, []);

  for (const e of ttRows) {
    if (!e.facultyId) continue;
    busyByFaculty.get(e.facultyId)?.push({
      startTime: e.startTime,
      endTime: e.endTime,
      source: 'CLASS',
      label: `Scheduled Class: ${e.title}`,
    });
  }

  // Organizer meetings
  for (const m of activeMeetings) {
    if (m.organizerFacultyId && busyByFaculty.has(m.organizerFacultyId)) {
      busyByFaculty.get(m.organizerFacultyId)!.push({
        startTime: m.startTime,
        endTime: m.endTime,
        source: 'MEETING',
        label: `Meeting: ${m.title}`,
      });
    }
  }

  // Invited participant meetings (PENDING or ACCEPTED count as occupied to prevent double-booking)
  for (const p of partRows) {
    const mtg = activeMeetingMap.get(p.meetingId);
    if (!mtg || p.responseStatus === 'REJECTED') continue;
    if (busyByFaculty.has(p.facultyId)) {
      const list = busyByFaculty.get(p.facultyId)!;
      if (!list.some((b) => b.source === 'MEETING' && b.startTime === mtg.startTime && b.endTime === mtg.endTime && b.label === `Meeting: ${mtg.title}`)) {
        list.push({
          startTime: mtg.startTime,
          endTime: mtg.endTime,
          source: 'MEETING',
          label: `Meeting (${p.responseStatus}): ${mtg.title}`,
        });
      }
    }
  }

  // Compute conflict-free 30-min & 60-min windows across campus hours 09:00–17:00
  const availableSlots: Array<{ startTime: string; endTime: string }> = [];
  for (let startMin = 9 * 60; startMin <= 16 * 60; startMin += 30) {
    const s = formatMinutes(startMin);
    const e = formatMinutes(startMin + 60);
    let hasConflict = false;
    for (const fid of uniqueIds) {
      const busy = busyByFaculty.get(fid) || [];
      if (busy.some((b) => intervalsOverlap(s, e, b.startTime, b.endTime))) {
        hasConflict = true;
        break;
      }
    }
    if (!hasConflict) {
      availableSlots.push({ startTime: s, endTime: e });
    }
  }

  const facultyDetails = facRows.map((f) => ({
    facultyId: f.id,
    fullName: f.fullName,
    designation: f.designation,
    busyIntervals: (busyByFaculty.get(f.id) || []).sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime)),
  }));

  return { dayCode, date: dateIso, facultyDetails, availableSlots };
}

router.post('/meetings/check-availability', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { facultyIds = [], date, excludeMeetingId } = req.body || {};
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'Valid meeting date (YYYY-MM-DD) is required.' });
    }

    const ids: number[] = Array.isArray(facultyIds) ? facultyIds.map(Number).filter((n) => n > 0) : [];
    // Include organizer's own faculty profile if they have one
    const [myFac] = await db
      .select()
      .from(facultyProfiles)
      .where(or(eq(facultyProfiles.userId, actor.id), eq(facultyProfiles.email, actor.email)))
      .limit(1);
    if (myFac && !ids.includes(myFac.id)) ids.push(myFac.id);

    const result = await checkFacultyAvailabilityForDate(ids, String(date), excludeMeetingId ? Number(excludeMeetingId) : undefined);
    res.json(result);
  } catch (err) {
    console.error('Check meeting availability error:', err);
    res.status(500).json({ error: 'Unable to check faculty schedule availability.' });
  }
});

router.get('/meetings', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const [allMeetings, allParts, allFaculty, allUsers, allDepts] = await Promise.all([
      db.select().from(facultyMeetingRequests).orderBy(desc(facultyMeetingRequests.meetingDate), facultyMeetingRequests.startTime),
      db.select().from(facultyMeetingParticipants),
      db.select().from(facultyProfiles),
      db.select({ id: users.id, fullName: users.fullName, email: users.email }).from(users),
      db.select().from(departments),
    ]);

    const myFac = allFaculty.find(
      (f) => (f.userId && f.userId === actor.id) || f.email.toLowerCase() === actor.email.toLowerCase()
    );
    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));

    const partsByMeeting = new Map<number, typeof allParts>();
    for (const p of allParts) {
      const list = partsByMeeting.get(p.meetingId) || [];
      list.push(p);
      partsByMeeting.set(p.meetingId, list);
    }

    const visible = allMeetings.filter((m) => {
      if (TOP_ADMIN_ROLES.includes(actor.role)) return true;
      if (m.organizerUserId === actor.id) return true;
      const parts = partsByMeeting.get(m.id) || [];
      if (parts.some((p) => p.userId === actor.id || (myFac && p.facultyId === myFac.id))) return true;
      if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId && m.departmentId === actor.departmentId) {
        return true;
      }
      return false;
    });

    res.json(
      visible.map((m) => {
        const parts = (partsByMeeting.get(m.id) || []).map((p) => {
          const f = facMap.get(p.facultyId);
          const d = f ? deptMap.get(f.departmentId) : null;
          return {
            ...p,
            facultyName: f?.fullName || 'Faculty Member',
            facultyCode: f?.facultyCode || '',
            designation: f?.designation || '',
            departmentCode: d?.code || '',
            respondedAt: p.respondedAt ? p.respondedAt.toISOString() : null,
          };
        });
        const myPart = parts.find((p) => p.userId === actor.id || (myFac && p.facultyId === myFac.id)) || null;
        const dept = m.departmentId ? deptMap.get(m.departmentId) : null;
        return {
          ...m,
          organizerName: userMap.get(m.organizerUserId)?.fullName || 'VVCE Staff',
          departmentCode: dept?.code || null,
          departmentName: dept?.name || null,
          createdAt: m.createdAt.toISOString(),
          updatedAt: m.updatedAt.toISOString(),
          participants: parts,
          isOrganizer: m.organizerUserId === actor.id || TOP_ADMIN_ROLES.includes(actor.role),
          myParticipant: myPart,
        };
      })
    );
  } catch (err) {
    console.error('List meetings error:', err);
    res.status(500).json({ error: 'Unable to load faculty meetings.' });
  }
});

router.post('/meetings', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const b = req.body || {};
    const title = String(b.title || '').trim();
    const meetingDate = String(b.meetingDate || '').trim();
    const startTime = String(b.startTime || '').trim();
    const endTime = String(b.endTime || '').trim();
    const meetingType = String(b.meetingType || 'DEPARTMENT').toUpperCase();
    const invitedFacultyIds: number[] = Array.isArray(b.invitedFacultyIds)
      ? Array.from(new Set(b.invitedFacultyIds.map(Number).filter((n: number) => Number.isFinite(n) && n > 0)))
      : [];

    if (!title || !meetingDate || !startTime || !endTime) {
      return res.status(400).json({ error: 'Meeting title, date, start time, and end time are required.' });
    }
    if (toMinutes(endTime) <= toMinutes(startTime)) {
      return res.status(400).json({ error: 'Meeting end time must be after start time.' });
    }
    if (invitedFacultyIds.length === 0) {
      return res.status(400).json({ error: 'Invite at least one faculty member.' });
    }
    if (!ALLOWED_MEETING_TYPES.has(meetingType)) {
      return res.status(400).json({ error: 'Invalid meeting type.' });
    }

    const [myFac] = await db
      .select()
      .from(facultyProfiles)
      .where(or(eq(facultyProfiles.userId, actor.id), eq(facultyProfiles.email, actor.email)))
      .limit(1);

    const checkIds = [...invitedFacultyIds, ...(myFac ? [myFac.id] : [])];
    const availability = await checkFacultyAvailabilityForDate(checkIds, meetingDate);

    // Hard double-booking check
    const conflicts: string[] = [];
    for (const fd of availability.facultyDetails) {
      for (const busy of fd.busyIntervals) {
        if (intervalsOverlap(startTime, endTime, busy.startTime, busy.endTime)) {
          conflicts.push(`${fd.fullName} has ${busy.label} (${busy.startTime}–${busy.endTime})`);
        }
      }
    }
    if (conflicts.length > 0) {
      return res.status(409).json({
        error: `Scheduling conflict prevented double-booking: ${conflicts.join('; ')}. Choose one of the conflict-free time slots.`,
        conflicts,
        availableSlots: availability.availableSlots,
      });
    }

    const [created] = await db
      .insert(facultyMeetingRequests)
      .values({
        organizerUserId: actor.id,
        organizerFacultyId: myFac?.id ?? null,
        departmentId: b.departmentId ? Number(b.departmentId) : actor.departmentId ?? null,
        title: title.slice(0, 180),
        description: String(b.description || '').trim().slice(0, 1500),
        meetingType,
        meetingDate,
        startTime,
        endTime,
        preferredLocation: String(b.preferredLocation || '').trim().slice(0, 180),
        status: 'PENDING',
      })
      .returning();

    const invitedRows = await db
      .select()
      .from(facultyProfiles)
      .where(inArray(facultyProfiles.id, invitedFacultyIds));
    const allUsers = await db.select({ id: users.id, email: users.email }).from(users);
    const userByEmail = new Map(allUsers.map((u) => [u.email.toLowerCase(), u.id]));

    for (const f of invitedRows) {
      const uid = f.userId ?? userByEmail.get(f.email.toLowerCase()) ?? null;
      await db.insert(facultyMeetingParticipants).values({
        meetingId: created.id,
        facultyId: f.id,
        userId: uid,
        responseStatus: 'PENDING',
      });
      if (uid && uid !== actor.id) {
        await db.insert(notifications).values({
          userId: uid,
          category: 'OFFICIAL_NOTICE',
          priority: 'HIGH',
          title: `Faculty Meeting Invitation: ${created.title}`,
          message: `${actor.fullName} invited you on ${created.meetingDate} (${created.startTime}–${created.endTime})${created.preferredLocation ? ` at ${created.preferredLocation}` : ''}.`,
          metadata: { meetingId: created.id, actionView: 'meetings' },
          createdBy: actor.id,
        });
      }
    }

    await logAudit(
      actor,
      'SCHEDULE_FACULTY_MEETING',
      'faculty_meeting',
      created.id,
      `Scheduled "${created.title}" on ${created.meetingDate} (${created.startTime}–${created.endTime}) with ${invitedRows.length} faculty.`
    );

    res.status(201).json(created);
  } catch (err) {
    console.error('Create meeting error:', err);
    res.status(500).json({ error: 'Unable to schedule faculty meeting.' });
  }
});

router.patch('/meetings/:id/respond', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const meetingId = Number(req.params.id);
    const [meeting] = await db
      .select()
      .from(facultyMeetingRequests)
      .where(eq(facultyMeetingRequests.id, meetingId))
      .limit(1);
    if (!meeting) return res.status(404).json({ error: 'Meeting not found.' });

    const [myFac] = await db
      .select()
      .from(facultyProfiles)
      .where(or(eq(facultyProfiles.userId, actor.id), eq(facultyProfiles.email, actor.email)))
      .limit(1);

    const parts = await db
      .select()
      .from(facultyMeetingParticipants)
      .where(eq(facultyMeetingParticipants.meetingId, meetingId));
    const myPart = parts.find((p) => p.userId === actor.id || (myFac && p.facultyId === myFac.id));
    if (!myPart) {
      return res.status(403).json({ error: 'You are not an invited participant of this meeting.' });
    }

    const b = req.body || {};
    const decision = String(b.responseStatus || '').toUpperCase();
    if (!['ACCEPTED', 'REJECTED', 'TIME_SUGGESTED'].includes(decision)) {
      return res.status(400).json({ error: 'Invalid response status.' });
    }
    if (decision === 'REJECTED' && String(b.responseNote || '').trim().length < 3) {
      return res.status(400).json({ error: 'Please provide a brief reason for declining.' });
    }

    await db
      .update(facultyMeetingParticipants)
      .set({
        responseStatus: decision,
        responseNote: typeof b.responseNote === 'string' ? b.responseNote.trim().slice(0, 400) : null,
        suggestedDate: decision === 'TIME_SUGGESTED' ? String(b.suggestedDate || meeting.meetingDate) : null,
        suggestedStartTime: decision === 'TIME_SUGGESTED' ? String(b.suggestedStartTime || '') : null,
        suggestedEndTime: decision === 'TIME_SUGGESTED' ? String(b.suggestedEndTime || '') : null,
        respondedAt: new Date(),
      })
      .where(eq(facultyMeetingParticipants.id, myPart.id));

    const updatedParts = await db
      .select()
      .from(facultyMeetingParticipants)
      .where(eq(facultyMeetingParticipants.meetingId, meetingId));
    const anyAccepted = updatedParts.some((p) => p.responseStatus === 'ACCEPTED');
    const nextMeetingStatus = anyAccepted ? 'ACCEPTED' : meeting.status;

    await db
      .update(facultyMeetingRequests)
      .set({ status: nextMeetingStatus, updatedAt: new Date() })
      .where(eq(facultyMeetingRequests.id, meetingId));

    // Add to Personal Calendar for accepting faculty and organizer once accepted
    if (decision === 'ACCEPTED') {
      const calendarTargets = Array.from(new Set([actor.id, meeting.organizerUserId]));
      for (const targetUid of calendarTargets) {
        const existingCal = await db
          .select({ id: personalCalendarEvents.id })
          .from(personalCalendarEvents)
          .where(
            and(
              eq(personalCalendarEvents.userId, targetUid),
              eq(personalCalendarEvents.sourceType, 'FACULTY_MEETING'),
              eq(personalCalendarEvents.sourceId, meeting.id)
            )
          )
          .limit(1);
        if (!existingCal[0]) {
          await db.insert(personalCalendarEvents).values({
            userId: targetUid,
            title: `Faculty Meeting: ${meeting.title}`,
            description: `${meeting.meetingType.replace(/_/g, ' ')}${meeting.preferredLocation ? ` · ${meeting.preferredLocation}` : ''}`,
            eventDate: meeting.meetingDate,
            startTime: meeting.startTime,
            endTime: meeting.endTime,
            category: 'MEETING',
            color: '#0F294A',
            reminderMinutes: 15,
            recurrence: 'NONE',
            notes: meeting.description || '',
            sourceType: 'FACULTY_MEETING',
            sourceId: meeting.id,
          });
        }
      }
    }

    // Notify organizer
    if (meeting.organizerUserId !== actor.id) {
      await db.insert(notifications).values({
        userId: meeting.organizerUserId,
        category: 'OFFICIAL_NOTICE',
        priority: 'NORMAL',
        title: `Meeting ${decision.replace(/_/g, ' ')}: ${meeting.title}`,
        message: `${actor.fullName} responded ${decision.replace(/_/g, ' ').toLowerCase()}${b.responseNote ? ` — "${String(b.responseNote).trim()}"` : ''}${decision === 'TIME_SUGGESTED' && b.suggestedStartTime ? ` (Suggested: ${b.suggestedDate || meeting.meetingDate} ${b.suggestedStartTime}–${b.suggestedEndTime || ''})` : ''}.`,
        metadata: { meetingId: meeting.id, actionView: 'meetings' },
        createdBy: actor.id,
      });
    }

    res.json({ updated: true, status: nextMeetingStatus });
  } catch (err) {
    console.error('Meeting respond error:', err);
    res.status(500).json({ error: 'Unable to record meeting response.' });
  }
});

router.patch('/meetings/:id', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const meetingId = Number(req.params.id);
    const [existing] = await db
      .select()
      .from(facultyMeetingRequests)
      .where(eq(facultyMeetingRequests.id, meetingId))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Meeting not found.' });

    if (existing.organizerUserId !== actor.id && !TOP_ADMIN_ROLES.includes(actor.role)) {
      return res.status(403).json({ error: 'Only the meeting organizer or admin can update this meeting.' });
    }

    const b = req.body || {};
    const nextDate = typeof b.meetingDate === 'string' && b.meetingDate.trim() ? b.meetingDate.trim() : existing.meetingDate;
    const nextStart = typeof b.startTime === 'string' && b.startTime.trim() ? b.startTime.trim() : existing.startTime;
    const nextEnd = typeof b.endTime === 'string' && b.endTime.trim() ? b.endTime.trim() : existing.endTime;
    const nextStatus = typeof b.status === 'string' ? b.status.toUpperCase() : existing.status;

    if (nextStatus !== 'CANCELLED' && toMinutes(nextEnd) <= toMinutes(nextStart)) {
      return res.status(400).json({ error: 'End time must be after start time.' });
    }

    const parts = await db
      .select()
      .from(facultyMeetingParticipants)
      .where(eq(facultyMeetingParticipants.meetingId, meetingId));

    const timeChanged =
      nextDate !== existing.meetingDate || nextStart !== existing.startTime || nextEnd !== existing.endTime;
    if (nextStatus !== 'CANCELLED' && timeChanged) {
      const checkIds = [
        ...parts.map((p) => p.facultyId),
        ...(existing.organizerFacultyId ? [existing.organizerFacultyId] : []),
      ];
      const avail = await checkFacultyAvailabilityForDate(checkIds, nextDate, meetingId);
      const conflicts: string[] = [];
      for (const fd of avail.facultyDetails) {
        for (const busy of fd.busyIntervals) {
          if (intervalsOverlap(nextStart, nextEnd, busy.startTime, busy.endTime)) {
            conflicts.push(`${fd.fullName} has ${busy.label} (${busy.startTime}–${busy.endTime})`);
          }
        }
      }
      if (conflicts.length > 0) {
        return res.status(409).json({
          error: `Reschedule conflict: ${conflicts.join('; ')}.`,
          conflicts,
          availableSlots: avail.availableSlots,
        });
      }
    }

    const [updated] = await db
      .update(facultyMeetingRequests)
      .set({
        ...(typeof b.title === 'string' && b.title.trim() ? { title: b.title.trim() } : {}),
        ...(typeof b.description === 'string' ? { description: b.description.trim() } : {}),
        ...(typeof b.preferredLocation === 'string' ? { preferredLocation: b.preferredLocation.trim() } : {}),
        meetingDate: nextDate,
        startTime: nextStart,
        endTime: nextEnd,
        status: timeChanged && nextStatus !== 'CANCELLED' ? 'RESCHEDULED' : nextStatus,
        updatedAt: new Date(),
      })
      .where(eq(facultyMeetingRequests.id, meetingId))
      .returning();

    // Update or remove calendar items
    if (updated.status === 'CANCELLED') {
      await db
        .delete(personalCalendarEvents)
        .where(
          and(
            eq(personalCalendarEvents.sourceType, 'FACULTY_MEETING'),
            eq(personalCalendarEvents.sourceId, meetingId)
          )
        );
    } else if (timeChanged || b.title || b.preferredLocation !== undefined) {
      await db
        .update(personalCalendarEvents)
        .set({
          title: `Faculty Meeting: ${updated.title}`,
          eventDate: updated.meetingDate,
          startTime: updated.startTime,
          endTime: updated.endTime,
          description: `${updated.meetingType.replace(/_/g, ' ')}${updated.preferredLocation ? ` · ${updated.preferredLocation}` : ''}`,
        })
        .where(
          and(
            eq(personalCalendarEvents.sourceType, 'FACULTY_MEETING'),
            eq(personalCalendarEvents.sourceId, meetingId)
          )
        );
    }

    // Notify all participants
    for (const p of parts) {
      if (p.userId && p.userId !== actor.id) {
        await db.insert(notifications).values({
          userId: p.userId,
          category: 'OFFICIAL_NOTICE',
          priority: 'HIGH',
          title:
            updated.status === 'CANCELLED'
              ? `Meeting Cancelled: ${updated.title}`
              : `Meeting Updated: ${updated.title}`,
          message:
            updated.status === 'CANCELLED'
              ? `${actor.fullName} cancelled the faculty meeting scheduled for ${existing.meetingDate}.`
              : `${actor.fullName} updated meeting schedule to ${updated.meetingDate} (${updated.startTime}–${updated.endTime})${updated.preferredLocation ? ` at ${updated.preferredLocation}` : ''}.`,
          metadata: { meetingId, actionView: 'meetings' },
          createdBy: actor.id,
        });
      }
    }

    res.json(updated);
  } catch (err) {
    console.error('Update meeting error:', err);
    res.status(500).json({ error: 'Unable to update faculty meeting.' });
  }
});

export default router;
