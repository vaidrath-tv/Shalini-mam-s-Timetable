import { Router, type Response } from 'express';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { db } from '../db/index.ts';
import {
  academicYears,
  auditLogs,
  campusSettings,
  departments,
  facultyAssignments,
  facultyProfiles,
  facultyRoomAllocations,
  facultyRooms,
  mentorAssignments,
  mentorMeetings,
  notifications,
  rooms,
  sections,
  studentIssues,
  studentIssueUpdates,
  subjects,
  timetableEntries,
  users,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  consumeRateLimit,
  requireAuth,
  requireRoles,
  type AuthRequest,
} from './auth.ts';
import {
  canViewStudentIssue,
  computeAutoMentorAllocation,
  ESCALATION_CHAIN,
  filterStudentContactForViewer,
  getNextEscalationLevel,
  suggestMentorForNewStudent,
} from './mentorLogic.ts';

const router = Router();

const MENTOR_CONFIG_KEY = 'mentor_config';

interface MentorConfigValue {
  defaultMin: number;
  defaultMax: number;
  departmentOverrides: Record<string, { min: number; max: number }>;
}

const DEFAULT_MENTOR_CONFIG: MentorConfigValue = {
  defaultMin: 10,
  defaultMax: 15,
  departmentOverrides: {},
};

async function getMentorConfig(): Promise<MentorConfigValue> {
  const [row] = await db
    .select()
    .from(campusSettings)
    .where(eq(campusSettings.key, MENTOR_CONFIG_KEY))
    .limit(1);
  if (!row?.value) return { ...DEFAULT_MENTOR_CONFIG, departmentOverrides: {} };
  const val = row.value as Partial<MentorConfigValue>;
  return {
    defaultMin: Math.max(1, Number(val.defaultMin ?? 10)),
    defaultMax: Math.max(1, Number(val.defaultMax ?? 15)),
    departmentOverrides: val.departmentOverrides && typeof val.departmentOverrides === 'object' ? val.departmentOverrides : {},
  };
}

function getDeptLimits(cfg: MentorConfigValue, departmentId: number): { min: number; max: number } {
  const ov = cfg.departmentOverrides[String(departmentId)];
  const min = Math.max(1, Number(ov?.min ?? cfg.defaultMin ?? 10));
  const max = Math.max(min, Number(ov?.max ?? cfg.defaultMax ?? 15));
  return { min, max };
}

async function getCurrentAcademicYearLabel(): Promise<string> {
  const [yr] = await db.select().from(academicYears).where(eq(academicYears.isCurrent, true)).limit(1);
  return yr?.label || '2026-27';
}

async function findFacultyForUser(userId: number, email: string) {
  const [fac] = await db
    .select()
    .from(facultyProfiles)
    .where(sql`${facultyProfiles.userId} = ${userId} OR LOWER(${facultyProfiles.email}) = ${email.toLowerCase()}`)
    .limit(1);
  return fac || null;
}

function csvEscape(v: unknown): string {
  let s = String(v ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function formatVisitingHours(
  hours: Array<{ day: string; startTime: string; endTime: string; mode?: string; note?: string }> | null | undefined
): string | null {
  if (!Array.isArray(hours) || hours.length === 0) return null;
  return hours
    .slice(0, 4)
    .map((h) => `${h.day} ${h.startTime}–${h.endTime}`)
    .join(', ');
}

// ============================================================================
// 1. CLASS TEACHER ASSIGNMENT ON SECTION
// ============================================================================
router.patch(
  '/sections/:id/class-teacher',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const sectionId = Number(req.params.id);
      if (!Number.isInteger(sectionId) || sectionId <= 0) {
        return res.status(400).json({ error: 'Invalid section ID.' });
      }
      const rawId = req.body?.classTeacherId;
      const classTeacherId = rawId === null || rawId === '' || rawId === undefined ? null : Number(rawId);

      const [sec] = await db.select().from(sections).where(eq(sections.id, sectionId)).limit(1);
      if (!sec) return res.status(404).json({ error: 'Section not found.' });

      if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId && sec.departmentId !== actor.departmentId) {
        return res.status(403).json({ error: 'You can only assign class teachers for sections in your own department.' });
      }

      let teacherLabel = 'Unassigned';
      if (classTeacherId !== null) {
        const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, classTeacherId)).limit(1);
        if (!fac || fac.status !== 'ACTIVE') {
          return res.status(404).json({ error: 'Selected faculty member not found or inactive.' });
        }
        teacherLabel = `${fac.fullName} (${fac.facultyCode})`;
      }

      const [updated] = await db
        .update(sections)
        .set({ classTeacherId })
        .where(eq(sections.id, sectionId))
        .returning();

      await db.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'ASSIGN_CLASS_TEACHER',
        entityType: 'section',
        entityId: String(sectionId),
        beforeState: { classTeacherId: sec.classTeacherId },
        afterState: { classTeacherId },
        summary: `Assigned Class Teacher ${teacherLabel} to Section ${sec.name} (Sem ${sec.semester}).`,
      });

      res.json(updated);
    } catch (err) {
      console.error('Assign class teacher error:', err);
      res.status(500).json({ error: 'Unable to update Class Teacher for this section.' });
    }
  }
);

// ============================================================================
// 2. MENTOR CONFIGURATION & ASSIGNMENTS (AUTO, MANUAL, REBALANCE, SUGGEST)
// ============================================================================
router.get('/mentors/config', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const cfg = await getMentorConfig();
    res.json(cfg);
  } catch (err) {
    console.error('Get mentor config error:', err);
    res.status(500).json({ error: 'Unable to load mentor configuration.' });
  }
});

router.put('/mentors/config', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const current = await getMentorConfig();
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';

    const next: MentorConfigValue = {
      defaultMin: current.defaultMin,
      defaultMax: current.defaultMax,
      departmentOverrides: { ...current.departmentOverrides },
    };

    if (!isDeptScoped) {
      if (req.body?.defaultMin !== undefined) next.defaultMin = Math.max(1, Math.min(50, Number(req.body.defaultMin)));
      if (req.body?.defaultMax !== undefined) next.defaultMax = Math.max(next.defaultMin, Math.min(60, Number(req.body.defaultMax)));
    }

    if (req.body?.departmentId !== undefined) {
      const depId = Number(req.body.departmentId);
      if (isDeptScoped && actor.departmentId && depId !== actor.departmentId) {
        return res.status(403).json({ error: 'You can only update mentor limits for your own department.' });
      }
      const dMin = Math.max(1, Math.min(50, Number(req.body.min ?? next.defaultMin)));
      const dMax = Math.max(dMin, Math.min(60, Number(req.body.max ?? next.defaultMax)));
      next.departmentOverrides[String(depId)] = { min: dMin, max: dMax };
    }

    const [existing] = await db.select().from(campusSettings).where(eq(campusSettings.key, MENTOR_CONFIG_KEY)).limit(1);
    if (existing) {
      await db
        .update(campusSettings)
        .set({ value: next as unknown as Record<string, unknown>, updatedBy: actor.id, updatedAt: new Date() })
        .where(eq(campusSettings.key, MENTOR_CONFIG_KEY));
    } else {
      await db.insert(campusSettings).values({
        key: MENTOR_CONFIG_KEY,
        value: next as unknown as Record<string, unknown>,
        updatedBy: actor.id,
      });
    }

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'MENTOR_CONFIG_UPDATED',
      entityType: 'campus_settings',
      entityId: MENTOR_CONFIG_KEY,
      afterState: next as unknown as Record<string, unknown>,
      summary: `Updated mentor allocation limits (default ${next.defaultMin}–${next.defaultMax}).`,
    });

    res.json(next);
  } catch (err) {
    console.error('Update mentor config error:', err);
    res.status(500).json({ error: 'Unable to save mentor configuration.' });
  }
});

router.get('/mentors/assignments', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const reqDeptId = req.query.departmentId ? Number(req.query.departmentId) : null;
    const departmentId = isDeptScoped && actor.departmentId ? actor.departmentId : reqDeptId;
    const academicYear = String(req.query.academicYear || (await getCurrentAcademicYearLabel())).trim();

    const [cfg, allDepts, allSections, allFaculty, allStudents, activeAssigns] = await Promise.all([
      getMentorConfig(),
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(facultyProfiles).orderBy(asc(facultyProfiles.fullName)),
      db
        .select()
        .from(users)
        .where(and(inArray(users.role, ['STUDENT', 'CR']), eq(users.active, true), eq(users.accountStatus, 'ACTIVE')))
        .orderBy(asc(users.semester), asc(users.prn), asc(users.fullName)),
      db
        .select()
        .from(mentorAssignments)
        .where(and(eq(mentorAssignments.active, true), eq(mentorAssignments.academicYear, academicYear))),
    ]);

    const deptIdResolved = departmentId || allDepts[0]?.id || 1;
    const limits = getDeptLimits(cfg, deptIdResolved);
    const secById = new Map(allSections.map((s) => [s.id, s]));

    const deptFaculty = allFaculty.filter((f) => f.departmentId === deptIdResolved);
    const deptStudents = allStudents.filter((u) => u.departmentId === deptIdResolved);
    const deptAssigns = activeAssigns.filter(
      (a) => a.departmentId === deptIdResolved || deptStudents.some((s) => s.id === a.studentUserId)
    );

    const assignByStudent = new Map(deptAssigns.map((a) => [a.studentUserId, a]));
    const facById = new Map(deptFaculty.map((f) => [f.id, f]));

    const mentorSummary = deptFaculty.map((f) => {
      const myAssigns = deptAssigns.filter((a) => a.mentorFacultyId === f.id);
      const mentees = myAssigns
        .map((a) => {
          const st = deptStudents.find((s) => s.id === a.studentUserId);
          if (!st) return null;
          const sec = st.sectionId ? secById.get(st.sectionId) : null;
          return {
            assignmentId: a.id,
            studentUserId: st.id,
            fullName: st.fullName,
            prn: st.prn || '',
            semester: st.semester || sec?.semester || 0,
            sectionId: st.sectionId,
            sectionName: sec?.name || '',
            mode: a.mode,
            overrideReason: a.overrideReason,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      const sectionsCovered = Array.from(new Set(mentees.map((m) => `Sem ${m.semester}-${m.sectionName || 'A'}`)));
      return {
        facultyId: f.id,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        designation: f.designation,
        status: f.status,
        menteeCount: mentees.length,
        exceedsMax: mentees.length > limits.max,
        belowMin: mentees.length > 0 && mentees.length < limits.min,
        sectionsCovered,
        mentees,
      };
    });

    const unassignedStudents = deptStudents
      .filter((s) => !assignByStudent.has(s.id))
      .map((s) => {
        const sec = s.sectionId ? secById.get(s.sectionId) : null;
        return {
          studentUserId: s.id,
          fullName: s.fullName,
          prn: s.prn || '',
          semester: s.semester || sec?.semester || 0,
          sectionId: s.sectionId,
          sectionName: sec?.name || '',
        };
      });

    const enrichedAssignments = deptAssigns.map((a) => {
      const st = deptStudents.find((s) => s.id === a.studentUserId);
      const fac = facById.get(a.mentorFacultyId);
      const sec = st?.sectionId ? secById.get(st.sectionId) : null;
      return {
        ...a,
        studentName: st?.fullName || `Student #${a.studentUserId}`,
        studentPrn: st?.prn || '',
        sectionName: sec ? `Sem ${sec.semester}-${sec.name}` : '',
        mentorName: fac?.fullName || `Faculty #${a.mentorFacultyId}`,
      };
    });

    res.json({
      departmentId: deptIdResolved,
      academicYear,
      limits,
      config: cfg,
      totalStudents: deptStudents.length,
      assignedCount: deptStudents.length - unassignedStudents.length,
      unassignedCount: unassignedStudents.length,
      mentors: mentorSummary,
      unassignedStudents,
      assignments: enrichedAssignments,
    });
  } catch (err) {
    console.error('Get mentor assignments error:', err);
    res.status(500).json({ error: 'Unable to load mentor-mentee assignments.' });
  }
});

async function buildDeptAutoAllocation(departmentId: number, overrideMin?: number, overrideMax?: number) {
  const [cfg, allSections, allFaculty, allStudents] = await Promise.all([
    getMentorConfig(),
    db.select().from(sections).where(eq(sections.departmentId, departmentId)),
    db.select().from(facultyProfiles).where(eq(facultyProfiles.departmentId, departmentId)),
    db
      .select()
      .from(users)
      .where(
        and(
          eq(users.departmentId, departmentId),
          inArray(users.role, ['STUDENT', 'CR']),
          eq(users.active, true),
          eq(users.accountStatus, 'ACTIVE')
        )
      ),
  ]);

  const limits = getDeptLimits(cfg, departmentId);
  const mentorMin = overrideMin !== undefined ? Math.max(1, Number(overrideMin)) : limits.min;
  const mentorMax = overrideMax !== undefined ? Math.max(mentorMin, Number(overrideMax)) : limits.max;

  const secById = new Map(allSections.map((s) => [s.id, s]));
  const studentMap = new Map(allStudents.map((s) => [s.id, s]));

  const plan = computeAutoMentorAllocation({
    departmentId,
    mentorMin,
    mentorMax,
    students: allStudents.map((s) => {
      const sec = s.sectionId ? secById.get(s.sectionId) : null;
      return {
        userId: s.id,
        departmentId,
        sectionId: s.sectionId,
        sectionName: sec?.name || 'A',
        semester: s.semester || sec?.semester || 1,
        prn: s.prn || '',
        fullName: s.fullName,
      };
    }),
    mentors: allFaculty.map((f) => ({
      facultyId: f.id,
      departmentId: f.departmentId,
      fullName: f.fullName,
      active: f.status === 'ACTIVE',
    })),
  });

  const enrichedGroups = plan.groups.map((g) => ({
    ...g,
    count: g.studentUserIds.length,
    students: g.studentUserIds.map((uid) => {
      const st = studentMap.get(uid);
      const sec = st?.sectionId ? secById.get(st.sectionId) : null;
      return {
        userId: uid,
        fullName: st?.fullName || `Student #${uid}`,
        prn: st?.prn || '',
        sectionLabel: sec ? `Sem ${sec.semester}-${sec.name}` : `Sem ${st?.semester || '-'}`,
      };
    }),
  }));

  return { plan, enrichedGroups };
}

router.post('/mentors/auto-preview', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const departmentId = isDeptScoped && actor.departmentId ? actor.departmentId : Number(req.body?.departmentId);
    if (!Number.isInteger(departmentId) || departmentId <= 0) {
      return res.status(400).json({ error: 'Valid departmentId is required.' });
    }
    const { plan, enrichedGroups } = await buildDeptAutoAllocation(
      departmentId,
      req.body?.mentorMin,
      req.body?.mentorMax
    );
    res.json({
      departmentId,
      mentorsUsed: plan.mentorsUsed,
      minPerMentor: plan.minPerMentor,
      maxPerMentor: plan.maxPerMentor,
      warnings: plan.warnings,
      unassignedStudentIds: plan.unassignedStudentIds,
      groups: enrichedGroups,
    });
  } catch (err) {
    console.error('Mentor auto-preview error:', err);
    res.status(500).json({ error: 'Unable to compute mentor auto-allocation preview.' });
  }
});

router.post('/mentors/auto-commit', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const departmentId = isDeptScoped && actor.departmentId ? actor.departmentId : Number(req.body?.departmentId);
    const academicYear = String(req.body?.academicYear || (await getCurrentAcademicYearLabel())).trim();
    if (!Number.isInteger(departmentId) || departmentId <= 0) {
      return res.status(400).json({ error: 'Valid departmentId is required.' });
    }

    const { plan, enrichedGroups } = await buildDeptAutoAllocation(
      departmentId,
      req.body?.mentorMin,
      req.body?.mentorMax
    );

    const totalAssigned = plan.groups.reduce((acc, g) => acc + g.studentUserIds.length, 0);

    await db.transaction(async (tx) => {
      await tx
        .update(mentorAssignments)
        .set({ active: false, updatedAt: new Date() })
        .where(
          and(
            eq(mentorAssignments.departmentId, departmentId),
            eq(mentorAssignments.academicYear, academicYear),
            eq(mentorAssignments.active, true)
          )
        );

      const rowsToInsert = plan.groups.flatMap((g) =>
        g.studentUserIds.map((studentUserId) => ({
          academicYear,
          departmentId,
          mentorFacultyId: g.mentorFacultyId,
          studentUserId,
          assignedBy: actor.id,
          mode: 'AUTO' as const,
          active: true,
        }))
      );

      if (rowsToInsert.length > 0) {
        await tx.insert(mentorAssignments).values(rowsToInsert);
      }

      await tx.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'MENTOR_AUTO_ASSIGNED',
        entityType: 'mentor_assignment',
        entityId: `dept-${departmentId}-${academicYear}`,
        afterState: {
          departmentId,
          academicYear,
          mentorsUsed: plan.mentorsUsed,
          totalAssigned,
          warnings: plan.warnings,
        },
        summary: `Auto-assigned ${totalAssigned} students across ${plan.mentorsUsed} mentors (Dept #${departmentId}, ${academicYear}).`,
      });
    });

    res.json({
      committed: true,
      departmentId,
      academicYear,
      totalAssigned,
      mentorsUsed: plan.mentorsUsed,
      warnings: plan.warnings,
      groups: enrichedGroups,
    });
  } catch (err) {
    console.error('Mentor auto-commit error:', err);
    res.status(500).json({ error: 'Unable to save mentor auto-allocation.' });
  }
});

router.post('/mentors/manual-assign', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const mentorFacultyId = Number(req.body?.mentorFacultyId);
    const rawIds = Array.isArray(req.body?.studentUserIds)
      ? req.body.studentUserIds
      : req.body?.studentUserId
      ? [req.body.studentUserId]
      : [];
    const studentUserIds: number[] = Array.from(
      new Set(rawIds.map((id: unknown) => Number(id)).filter((n: number) => Number.isInteger(n) && n > 0))
    );
    const academicYear = String(req.body?.academicYear || (await getCurrentAcademicYearLabel())).trim();
    const overrideReason = typeof req.body?.overrideReason === 'string' ? req.body.overrideReason.trim() : '';

    if (!Number.isInteger(mentorFacultyId) || mentorFacultyId <= 0 || studentUserIds.length === 0) {
      return res.status(400).json({ error: 'Select a valid mentor and at least one student.' });
    }

    const [mentor] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, mentorFacultyId)).limit(1);
    if (!mentor || mentor.status !== 'ACTIVE') {
      return res.status(404).json({ error: 'Selected mentor faculty not found or inactive.' });
    }

    if (isDeptScoped && actor.departmentId && mentor.departmentId !== actor.departmentId) {
      return res.status(403).json({ error: 'You can only assign mentors within your own department.' });
    }

    const studentRows = await db.select().from(users).where(inArray(users.id, studentUserIds));
    if (studentRows.length !== studentUserIds.length) {
      return res.status(404).json({ error: 'One or more selected students were not found.' });
    }
    const crossDeptStudent = studentRows.find((s) => s.departmentId !== mentor.departmentId);
    if (crossDeptStudent) {
      return res.status(400).json({
        error: `Student ${crossDeptStudent.fullName} belongs to a different department than ${mentor.fullName}. Mentors must be in the same department.`,
      });
    }

    const cfg = await getMentorConfig();
    const limits = getDeptLimits(cfg, mentor.departmentId);

    const existingForMentor = await db
      .select()
      .from(mentorAssignments)
      .where(
        and(
          eq(mentorAssignments.mentorFacultyId, mentorFacultyId),
          eq(mentorAssignments.academicYear, academicYear),
          eq(mentorAssignments.active, true)
        )
      );
    const alreadyWithThisMentor = new Set(existingForMentor.map((e) => e.studentUserId));
    const newlyAddingCount = studentUserIds.filter((id) => !alreadyWithThisMentor.has(id)).length;
    const projectedCount = existingForMentor.length + newlyAddingCount;

    if (projectedCount > limits.max && overrideReason.length < 5) {
      return res.status(400).json({
        error: `This move brings ${mentor.fullName} to ${projectedCount} mentees (above max ${limits.max}). Please provide an override reason (min 5 characters).`,
        requiresOverrideReason: true,
        projectedCount,
        maxLimit: limits.max,
      });
    }

    await db.transaction(async (tx) => {
      await tx
        .update(mentorAssignments)
        .set({ active: false, updatedAt: new Date() })
        .where(
          and(
            inArray(mentorAssignments.studentUserId, studentUserIds),
            eq(mentorAssignments.academicYear, academicYear),
            eq(mentorAssignments.active, true)
          )
        );

      await tx.insert(mentorAssignments).values(
        studentUserIds.map((studentUserId) => ({
          academicYear,
          departmentId: mentor.departmentId,
          mentorFacultyId,
          studentUserId,
          assignedBy: actor.id,
          mode: 'MANUAL',
          overrideReason: projectedCount > limits.max ? overrideReason : overrideReason || null,
          active: true,
        }))
      );

      await tx.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: projectedCount > limits.max ? 'MENTOR_MANUAL_OVERRIDE' : 'MENTOR_MANUAL_ASSIGN',
        entityType: 'mentor_assignment',
        entityId: String(mentorFacultyId),
        afterState: {
          mentorFacultyId,
          mentorName: mentor.fullName,
          studentUserIds,
          projectedCount,
          maxLimit: limits.max,
          overrideReason: overrideReason || null,
        },
        summary: `Manually assigned ${studentUserIds.length} student(s) to mentor ${mentor.fullName} (new load: ${projectedCount}/${limits.max})${
          overrideReason ? `. Override reason: ${overrideReason}` : ''
        }.`,
      });
    });

    res.json({
      ok: true,
      mentorFacultyId,
      mentorName: mentor.fullName,
      projectedCount,
      maxLimit: limits.max,
      overrideLogged: projectedCount > limits.max,
    });
  } catch (err) {
    console.error('Manual mentor assign error:', err);
    res.status(500).json({ error: 'Unable to save manual mentor assignment.' });
  }
});

router.post('/mentors/rebalance', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const departmentId = isDeptScoped && actor.departmentId ? actor.departmentId : Number(req.body?.departmentId);
    const academicYear = String(req.body?.academicYear || (await getCurrentAcademicYearLabel())).trim();
    const commit = Boolean(req.body?.commit);
    if (!Number.isInteger(departmentId) || departmentId <= 0) {
      return res.status(400).json({ error: 'Valid departmentId is required.' });
    }

    const { plan, enrichedGroups } = await buildDeptAutoAllocation(departmentId);
    const totalAssigned = plan.groups.reduce((acc, g) => acc + g.studentUserIds.length, 0);

    if (commit) {
      await db.transaction(async (tx) => {
        await tx
          .update(mentorAssignments)
          .set({ active: false, updatedAt: new Date() })
          .where(
            and(
              eq(mentorAssignments.departmentId, departmentId),
              eq(mentorAssignments.academicYear, academicYear),
              eq(mentorAssignments.active, true)
            )
          );

        const rows = plan.groups.flatMap((g) =>
          g.studentUserIds.map((studentUserId) => ({
            academicYear,
            departmentId,
            mentorFacultyId: g.mentorFacultyId,
            studentUserId,
            assignedBy: actor.id,
            mode: 'AUTO',
            overrideReason: 'Rebalanced across active department mentors',
            active: true,
          }))
        );
        if (rows.length > 0) await tx.insert(mentorAssignments).values(rows);

        await tx.insert(auditLogs).values({
          actorId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'MENTOR_REBALANCED',
          entityType: 'mentor_assignment',
          entityId: `dept-${departmentId}-${academicYear}`,
          afterState: { departmentId, academicYear, mentorsUsed: plan.mentorsUsed, totalAssigned },
          summary: `Rebalanced ${totalAssigned} students across ${plan.mentorsUsed} active mentors in Dept #${departmentId}.`,
        });
      });
    }

    res.json({
      committed: commit,
      departmentId,
      academicYear,
      totalAssigned,
      mentorsUsed: plan.mentorsUsed,
      warnings: plan.warnings,
      groups: enrichedGroups,
    });
  } catch (err) {
    console.error('Rebalance mentors error:', err);
    res.status(500).json({ error: 'Unable to rebalance mentor groups.' });
  }
});

router.get('/mentors/suggest-for-student', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const studentUserId = Number(req.query.studentUserId);
    if (!Number.isInteger(studentUserId) || studentUserId <= 0) {
      return res.status(400).json({ error: 'Valid studentUserId is required.' });
    }
    const [student] = await db.select().from(users).where(eq(users.id, studentUserId)).limit(1);
    if (!student || !student.departmentId) {
      return res.status(404).json({ error: 'Student or student department not found.' });
    }

    const academicYear = String(req.query.academicYear || (await getCurrentAcademicYearLabel())).trim();
    const [cfg, deptFaculty, activeAssigns, deptStudents] = await Promise.all([
      getMentorConfig(),
      db.select().from(facultyProfiles).where(eq(facultyProfiles.departmentId, student.departmentId)),
      db
        .select()
        .from(mentorAssignments)
        .where(
          and(
            eq(mentorAssignments.departmentId, student.departmentId),
            eq(mentorAssignments.academicYear, academicYear),
            eq(mentorAssignments.active, true)
          )
        ),
      db.select({ id: users.id, sectionId: users.sectionId }).from(users).where(eq(users.departmentId, student.departmentId)),
    ]);

    const limits = getDeptLimits(cfg, student.departmentId);
    const studentSecMap = new Map(deptStudents.map((s) => [s.id, s.sectionId]));

    const suggestion = suggestMentorForNewStudent({
      departmentId: student.departmentId,
      sectionId: student.sectionId,
      mentorMax: limits.max,
      mentors: deptFaculty.map((f) => {
        const myAssigns = activeAssigns.filter((a) => a.mentorFacultyId === f.id);
        return {
          facultyId: f.id,
          departmentId: f.departmentId,
          fullName: f.fullName,
          active: f.status === 'ACTIVE',
          currentCount: myAssigns.length,
          sectionIds: myAssigns.map((a) => studentSecMap.get(a.studentUserId) ?? null),
        };
      }),
    });

    res.json({ studentUserId, departmentId: student.departmentId, maxLimit: limits.max, ...suggestion });
  } catch (err) {
    console.error('Suggest mentor error:', err);
    res.status(500).json({ error: 'Unable to suggest mentor for student.' });
  }
});

// ============================================================================
// 3. STUDENT ACADEMIC PROFILE (CLASS TEACHER, MENTOR, SUBJECTS & CREDITS, GUARDIAN)
// ============================================================================
router.get('/student/academic-profile', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const requestedStudentId = req.query.studentUserId ? Number(req.query.studentUserId) : actor.id;
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const targetUserId = isAdmin && Number.isInteger(requestedStudentId) && requestedStudentId > 0 ? requestedStudentId : actor.id;

    const [student] = await db.select().from(users).where(eq(users.id, targetUserId)).limit(1);
    if (!student) return res.status(404).json({ error: 'Student account not found.' });

    const academicYear = student.academicYear || (await getCurrentAcademicYearLabel());

    const [secRows, activeMentorRows, allRooms, allFaculty, activeCabins, allFacRooms, allUsers] = await Promise.all([
      student.sectionId ? db.select().from(sections).where(eq(sections.id, student.sectionId)).limit(1) : Promise.resolve([]),
      db
        .select()
        .from(mentorAssignments)
        .where(and(eq(mentorAssignments.studentUserId, student.id), eq(mentorAssignments.active, true)))
        .orderBy(desc(mentorAssignments.createdAt))
        .limit(1),
      db.select().from(rooms),
      db.select().from(facultyProfiles),
      db.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
      db.select().from(facultyRooms),
      db.select({ id: users.id, preferences: users.preferences }).from(users),
    ]);

    const sec = secRows[0] || null;
    const facById = new Map(allFaculty.map((f) => [f.id, f]));
    const cabinAllocByFac = new Map(activeCabins.map((a) => [a.facultyId, a]));
    const facRoomById = new Map(allFacRooms.map((r) => [r.id, r]));
    const userPhoneById = new Map(
      allUsers.map((u) => [u.id, (u.preferences as { phone?: string | null } | null)?.phone || null])
    );

    const buildFacultyCard = (facultyId: number | null | undefined) => {
      if (!facultyId) return null;
      const fac = facById.get(facultyId);
      if (!fac) return null;
      const alloc = cabinAllocByFac.get(fac.id);
      const rm = alloc ? facRoomById.get(alloc.roomId) : null;
      return {
        facultyId: fac.id,
        facultyCode: fac.facultyCode,
        fullName: fac.fullName,
        designation: fac.designation,
        email: fac.email,
        phone: fac.userId ? userPhoneById.get(fac.userId) ?? null : null,
        cabin: rm
          ? {
              roomNumber: rm.roomNumber,
              building: rm.building,
              floor: rm.floor,
              visitingHours: formatVisitingHours(fac.consultationHours) || fac.personalAvailabilityNote || 'By appointment',
            }
          : null,
      };
    };

    const classTeacher = buildFacultyCard(sec?.classTeacherId);
    const mentor = buildFacultyCard(activeMentorRows[0]?.mentorFacultyId);
    const homeRoom = sec?.homeRoomId ? allRooms.find((r) => r.id === sec.homeRoomId) || null : null;

    // Fetch subjects for student's department & semester
    const sem = student.semester || sec?.semester || null;
    const deptId = student.departmentId || sec?.departmentId || null;
    const [deptSubjects, secAssignments, secTt] = await Promise.all([
      deptId && sem
        ? db.select().from(subjects).where(and(eq(subjects.departmentId, deptId), eq(subjects.semester, sem))).orderBy(asc(subjects.code))
        : Promise.resolve([]),
      sec ? db.select().from(facultyAssignments).where(eq(facultyAssignments.sectionId, sec.id)) : Promise.resolve([]),
      sec ? db.select().from(timetableEntries).where(eq(timetableEntries.sectionId, sec.id)) : Promise.resolve([]),
    ]);

    const subjectRows = deptSubjects.map((sub) => {
      const fa = secAssignments.find((a) => a.subjectId === sub.id);
      const tt = secTt.find((t) => t.subjectId === sub.id && t.facultyId !== null);
      const handlingFacId = fa?.facultyId ?? tt?.facultyId ?? null;
      const fac = handlingFacId ? facById.get(handlingFacId) : null;
      const alloc = fac ? cabinAllocByFac.get(fac.id) : null;
      const rm = alloc ? facRoomById.get(alloc.roomId) : null;
      const subType =
        sub.weeklyLabHours > 0 && sub.weeklyTheoryHours > 0
          ? 'Integrated (Theory + Lab)'
          : sub.weeklyLabHours > 0
          ? 'Laboratory'
          : sub.weeklyTutorialHours > 0
          ? 'Theory + Tutorial'
          : 'Theory';
      return {
        subjectId: sub.id,
        code: sub.code,
        name: sub.name,
        credits: sub.credits,
        type: subType,
        weeklyTheoryHours: sub.weeklyTheoryHours,
        weeklyLabHours: sub.weeklyLabHours,
        weeklyTutorialHours: sub.weeklyTutorialHours,
        isAssigned: Boolean(fac),
        facultyName: fac?.fullName || 'Not assigned',
        facultyEmail: fac?.email || null,
        facultyCabin: rm ? `${rm.roomNumber} (${rm.building}, ${rm.floor})` : fac ? 'Cabin not assigned' : 'Not assigned',
      };
    });

    const totalCredits = subjectRows.reduce((sum, s) => sum + (Number(s.credits) || 0), 0);

    res.json({
      studentUserId: student.id,
      academicYear,
      semester: sem,
      section: sec ? { id: sec.id, name: sec.name, semester: sec.semester, timingGroup: sec.timingGroup } : null,
      homeRoom: homeRoom
        ? { id: homeRoom.id, roomNumber: homeRoom.roomNumber, building: homeRoom.building, floor: homeRoom.floor }
        : null,
      guardianName: student.guardianName || '',
      guardianPhone: student.guardianPhone || '',
      classTeacher,
      mentor,
      subjects: subjectRows,
      totalCredits,
    });
  } catch (err) {
    console.error('Student academic profile error:', err);
    res.status(500).json({ error: 'Unable to load student academic profile.' });
  }
});

router.patch('/profile/guardian', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const targetUserId =
      ADMIN_ROLES.includes(actor.role) && req.body?.userId ? Number(req.body.userId) : actor.id;
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }
    const guardianName = typeof req.body?.guardianName === 'string' ? req.body.guardianName.trim().slice(0, 120) : null;
    const guardianPhone = typeof req.body?.guardianPhone === 'string' ? req.body.guardianPhone.trim().slice(0, 30) : null;

    if (guardianPhone && !/^[0-9+\-\s()]{7,20}$/.test(guardianPhone)) {
      return res.status(400).json({ error: 'Enter a valid guardian phone number.' });
    }

    const [updated] = await db
      .update(users)
      .set({ guardianName: guardianName || null, guardianPhone: guardianPhone || null })
      .where(eq(users.id, targetUserId))
      .returning();

    if (!updated) return res.status(404).json({ error: 'User not found.' });

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'GUARDIAN_CONTACT_UPDATED',
      entityType: 'user',
      entityId: String(targetUserId),
      afterState: { guardianName: updated.guardianName, guardianPhone: updated.guardianPhone },
      summary: `Updated guardian contact details for ${updated.fullName}.`,
    });

    res.json({
      userId: updated.id,
      guardianName: updated.guardianName,
      guardianPhone: updated.guardianPhone,
    });
  } catch (err) {
    console.error('Update guardian info error:', err);
    res.status(500).json({ error: 'Unable to update guardian contact information.' });
  }
});

// ============================================================================
// 4. FACULTY "MY STUDENTS" (ELIGIBILITY, LISTS, CSV/PDF EXPORT)
// ============================================================================
async function loadFacultyMyStudentsData(actor: NonNullable<AuthRequest['authUser']>) {
  const fac = await findFacultyForUser(actor.id, actor.email);
  if (!fac) {
    return { fac: null, myClass: [], myMentees: [], classSections: [] };
  }

  const [myClassSections, myMentorAssigns, allSections, allFaculty, allStudents, allMentorAssigns, allIssues, allMeetings] =
    await Promise.all([
      db.select().from(sections).where(and(eq(sections.classTeacherId, fac.id), eq(sections.active, true))),
      db
        .select()
        .from(mentorAssignments)
        .where(and(eq(mentorAssignments.mentorFacultyId, fac.id), eq(mentorAssignments.active, true))),
      db.select().from(sections),
      db.select().from(facultyProfiles),
      db
        .select()
        .from(users)
        .where(and(inArray(users.role, ['STUDENT', 'CR']), eq(users.active, true))),
      db.select().from(mentorAssignments).where(eq(mentorAssignments.active, true)),
      db.select().from(studentIssues),
      db.select().from(mentorMeetings).orderBy(desc(mentorMeetings.meetingDate)),
    ]);

  const secById = new Map(allSections.map((s) => [s.id, s]));
  const facById = new Map(allFaculty.map((f) => [f.id, f]));
  const activeMentorByStudent = new Map(allMentorAssigns.map((a) => [a.studentUserId, a.mentorFacultyId]));

  const myClassSectionIds = new Set(myClassSections.map((s) => s.id));
  const myMenteeIds = new Set(myMentorAssigns.map((a) => a.studentUserId));

  const buildRow = (st: typeof allStudents[number]) => {
    const sec = st.sectionId ? secById.get(st.sectionId) : null;
    const ct = sec?.classTeacherId ? facById.get(sec.classTeacherId) : null;
    const mentorFacId = activeMentorByStudent.get(st.id) ?? null;
    const mentor = mentorFacId ? facById.get(mentorFacId) : null;
    const openIssuesCount = allIssues.filter(
      (iss) => iss.studentUserId === st.id && iss.status !== 'RESOLVED'
    ).length;
    const lastMeeting = allMeetings.find((m) => Array.isArray(m.menteeUserIds) && m.menteeUserIds.includes(st.id));

    const prefs = (st.preferences || {}) as { phone?: string | null };
    const safeContact = filterStudentContactForViewer({
      viewerRole: actor.role,
      viewerUserId: actor.id,
      isMentorOrClassTeacher: true,
      student: {
        userId: st.id,
        fullName: st.fullName,
        prn: st.prn,
        sectionName: sec ? `Sem ${sec.semester}-${sec.name}` : `Sem ${st.semester || '-'}`,
        email: st.email,
        phone: prefs.phone || null,
        guardianName: st.guardianName,
        guardianPhone: st.guardianPhone,
      },
    });

    return {
      userId: st.id,
      prn: st.prn || '—',
      fullName: st.fullName,
      semester: st.semester || sec?.semester || 0,
      sectionId: st.sectionId,
      sectionName: safeContact.sectionName || '—',
      phone: safeContact.phone || '—',
      guardianName: safeContact.guardianName || '—',
      guardianPhone: safeContact.guardianPhone || '—',
      email: safeContact.email || '—',
      classTeacherName: ct?.fullName || 'Not assigned',
      mentorName: mentor?.fullName || 'Not assigned',
      openIssuesCount,
      lastMeetingDate: lastMeeting?.meetingDate || null,
    };
  };

  const myClass = allStudents
    .filter((s) => s.sectionId !== null && myClassSectionIds.has(s.sectionId))
    .sort((a, b) => (a.prn || '').localeCompare(b.prn || '') || a.fullName.localeCompare(b.fullName))
    .map(buildRow);

  const myMentees = allStudents
    .filter((s) => myMenteeIds.has(s.id))
    .sort((a, b) => (a.prn || '').localeCompare(b.prn || '') || a.fullName.localeCompare(b.fullName))
    .map(buildRow);

  return { fac, myClass, myMentees, classSections: myClassSections };
}

router.get('/faculty/my-students/eligibility', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const fac = await findFacultyForUser(actor.id, actor.email);
    if (!fac) {
      return res.json({ hasStudents: false, isClassTeacher: false, classStudentCount: 0, menteeCount: 0 });
    }

    const [myClassSections, myMentees] = await Promise.all([
      db.select({ id: sections.id }).from(sections).where(and(eq(sections.classTeacherId, fac.id), eq(sections.active, true))),
      db
        .select({ id: mentorAssignments.id })
        .from(mentorAssignments)
        .where(and(eq(mentorAssignments.mentorFacultyId, fac.id), eq(mentorAssignments.active, true))),
    ]);

    let classStudentCount = 0;
    if (myClassSections.length > 0) {
      const secIds = myClassSections.map((s) => s.id);
      const classStudents = await db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.sectionId, secIds), inArray(users.role, ['STUDENT', 'CR']), eq(users.active, true)));
      classStudentCount = classStudents.length;
    }

    const isClassTeacher = myClassSections.length > 0;
    const menteeCount = myMentees.length;
    res.json({
      hasStudents: isClassTeacher || menteeCount > 0,
      isClassTeacher,
      classStudentCount,
      menteeCount,
    });
  } catch (err) {
    console.error('My students eligibility error:', err);
    res.status(500).json({ error: 'Unable to check My Students eligibility.' });
  }
});

router.get('/faculty/my-students', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const data = await loadFacultyMyStudentsData(actor);
    if (!data.fac || (data.classSections.length === 0 && data.myMentees.length === 0)) {
      return res.status(403).json({ error: 'My Students is only available to assigned Class Teachers and Mentors.' });
    }
    res.json({
      facultyId: data.fac.id,
      facultyName: data.fac.fullName,
      isClassTeacher: data.classSections.length > 0,
      classSections: data.classSections.map((s) => ({ id: s.id, name: s.name, semester: s.semester })),
      myClass: data.myClass,
      myMentees: data.myMentees,
    });
  } catch (err) {
    console.error('Get faculty my-students error:', err);
    res.status(500).json({ error: 'Unable to load My Students roster.' });
  }
});

router.get('/faculty/my-students/export', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const rl = await consumeRateLimit(`my_students_export:${actor.id}`, 15, 60 * 1000);
    if (!rl.allowed) {
      return res.status(429).json({ error: `Rate limit reached. Retry in ${rl.retrySec}s.` });
    }

    const data = await loadFacultyMyStudentsData(actor);
    if (!data.fac || (data.classSections.length === 0 && data.myMentees.length === 0)) {
      return res.status(403).json({ error: 'You can only export your own Class Teacher or Mentee list.' });
    }

    const tab = String(req.query.tab || 'mentees').toLowerCase() === 'class' ? 'class' : 'mentees';
    const format = String(req.query.format || 'csv').toLowerCase() === 'pdf' ? 'pdf' : 'csv';
    const list = tab === 'class' ? data.myClass : data.myMentees;
    const title = tab === 'class' ? 'My Class Roster' : 'My Mentees Roster';

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'MY_STUDENTS_EXPORTED',
      entityType: 'faculty_students',
      entityId: String(data.fac.id),
      summary: `${data.fac.fullName} exported ${title} (${list.length} students) as ${format.toUpperCase()}.`,
    });

    if (format === 'csv') {
      const headers = [
        'USN/PRN',
        'Student Name',
        'Section',
        'Phone',
        'Guardian Name',
        'Guardian Phone',
        'Email',
        'Class Teacher',
        'Mentor',
        'Open Issues',
        'Last Meeting',
      ];
      const csvRows = [
        headers.join(','),
        ...list.map((r) =>
          [
            r.prn,
            r.fullName,
            r.sectionName,
            r.phone,
            r.guardianName,
            r.guardianPhone,
            r.email,
            r.classTeacherName,
            r.mentorName,
            r.openIssuesCount,
            r.lastMeetingDate || '',
          ]
            .map(csvEscape)
            .join(',')
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="VVCE-${tab === 'class' ? 'My-Class' : 'My-Mentees'}.csv"`);
      return res.send(csvRows.join('\r\n'));
    }

    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(15, 41, 74);
    doc.text(`VVCE SmartCampus — ${title}`, 36, 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`Faculty: ${data.fac.fullName} (${data.fac.facultyCode})   |   Students: ${list.length}   |   Exported: ${new Date().toLocaleDateString('en-IN')}`, 36, 52);

    autoTable(doc, {
      startY: 66,
      margin: { left: 36, right: 36 },
      head: [['USN', 'Name', 'Section', 'Phone', 'Guardian Phone', 'Email', 'Class Teacher', 'Mentor', 'Issues', 'Last Meeting']],
      body: list.map((r) => [
        r.prn,
        r.fullName,
        r.sectionName,
        r.phone,
        r.guardianPhone,
        r.email,
        r.classTeacherName,
        r.mentorName,
        String(r.openIssuesCount),
        r.lastMeetingDate || '—',
      ]),
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [15, 41, 74], textColor: [255, 255, 255] },
    });

    const pdfBuf = Buffer.from(doc.output('arraybuffer'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="VVCE-${tab === 'class' ? 'My-Class' : 'My-Mentees'}.pdf"`);
    return res.send(pdfBuf);
  } catch (err) {
    console.error('Export my-students error:', err);
    res.status(500).json({ error: 'Unable to export student list.' });
  }
});

// ============================================================================
// 5. PRIVATE STUDENT ISSUES & ESCALATION (EVERY VIEW & EDIT AUDIT-LOGGED)
// ============================================================================
async function resolveIssueContext(issue: typeof studentIssues.$inferSelect) {
  const [student] = await db.select().from(users).where(eq(users.id, issue.studentUserId)).limit(1);
  const [sec] = student?.sectionId
    ? await db.select().from(sections).where(eq(sections.id, student.sectionId)).limit(1)
    : [];
  const [mentorRow] = await db
    .select()
    .from(mentorAssignments)
    .where(and(eq(mentorAssignments.studentUserId, issue.studentUserId), eq(mentorAssignments.active, true)))
    .limit(1);
  return {
    student: student || null,
    section: sec || null,
    departmentId: issue.departmentId ?? student?.departmentId ?? sec?.departmentId ?? 0,
    mentorFacultyId: mentorRow?.mentorFacultyId ?? null,
    classTeacherFacultyId: sec?.classTeacherId ?? null,
  };
}

router.get('/issues', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (actor.role === 'NON_FACULTY') {
      return res.status(403).json({ error: 'Private student issues are restricted to students, mentors, class teachers, HOD, and administration.' });
    }

    const viewerFac = await findFacultyForUser(actor.id, actor.email);
    const [allIssues, allUsers, allSections, allMentorAssigns, allFaculty, allUpdates] = await Promise.all([
      db.select().from(studentIssues).orderBy(desc(studentIssues.updatedAt)),
      db.select().from(users),
      db.select().from(sections),
      db.select().from(mentorAssignments).where(eq(mentorAssignments.active, true)),
      db.select().from(facultyProfiles),
      db.select().from(studentIssueUpdates),
    ]);

    const userById = new Map(allUsers.map((u) => [u.id, u]));
    const secById = new Map(allSections.map((s) => [s.id, s]));
    const mentorByStudent = new Map(allMentorAssigns.map((a) => [a.studentUserId, a.mentorFacultyId]));
    const facById = new Map(allFaculty.map((f) => [f.id, f]));
    const updateCountByIssue = new Map<number, number>();
    for (const u of allUpdates) {
      updateCountByIssue.set(u.issueId, (updateCountByIssue.get(u.issueId) || 0) + 1);
    }

    const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : null;
    const studentFilter = req.query.studentUserId ? Number(req.query.studentUserId) : null;

    const visible = allIssues
      .filter((iss) => {
        const st = userById.get(iss.studentUserId);
        const sec = st?.sectionId ? secById.get(st.sectionId) : null;
        const issueDeptId = iss.departmentId ?? st?.departmentId ?? sec?.departmentId ?? 0;
        const mentorFacId = mentorByStudent.get(iss.studentUserId) ?? null;
        const ctFacId = sec?.classTeacherId ?? null;
        return canViewStudentIssue({
          viewerUserId: actor.id,
          viewerRole: actor.role,
          viewerDepartmentId: actor.departmentId,
          viewerFacultyId: viewerFac?.id ?? null,
          issueStudentUserId: iss.studentUserId,
          issueDepartmentId: issueDeptId,
          studentMentorFacultyId: mentorFacId,
          studentClassTeacherFacultyId: ctFacId,
        });
      })
      .filter((iss) => (!statusFilter || statusFilter === 'ALL' ? true : iss.status === statusFilter))
      .filter((iss) => (!studentFilter ? true : iss.studentUserId === studentFilter))
      .map((iss) => {
        const st = userById.get(iss.studentUserId);
        const sec = st?.sectionId ? secById.get(st.sectionId) : null;
        const mentorFacId = mentorByStudent.get(iss.studentUserId) ?? null;
        const ctFacId = sec?.classTeacherId ?? null;
        return {
          ...iss,
          studentName: st?.fullName || `Student #${iss.studentUserId}`,
          studentPrn: st?.prn || '',
          sectionLabel: sec ? `Sem ${sec.semester}-${sec.name}` : `Sem ${st?.semester || '-'}`,
          mentorName: mentorFacId ? facById.get(mentorFacId)?.fullName || null : null,
          classTeacherName: ctFacId ? facById.get(ctFacId)?.fullName || null : null,
          updateCount: updateCountByIssue.get(iss.id) || 0,
          nextEscalationRole: getNextEscalationLevel(iss.escalatedToRole || 'MENTOR'),
        };
      });

    res.json({ issues: visible, escalationChain: ESCALATION_CHAIN });
  } catch (err) {
    console.error('List private issues error:', err);
    res.status(500).json({ error: 'Unable to load private student issues.' });
  }
});

router.post('/issues', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isStudent = actor.role === 'STUDENT' || actor.role === 'CR';
    const isFacultyOrAdmin = actor.role === 'FACULTY' || ADMIN_ROLES.includes(actor.role);
    if (!isStudent && !isFacultyOrAdmin) {
      return res.status(403).json({ error: 'You are not permitted to create student issues.' });
    }

    const targetStudentId = isStudent ? actor.id : Number(req.body?.studentUserId || 0);
    if (!Number.isInteger(targetStudentId) || targetStudentId <= 0) {
      return res.status(400).json({ error: 'Valid student is required.' });
    }

    const [student] = await db.select().from(users).where(eq(users.id, targetStudentId)).limit(1);
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    // If faculty creates on behalf of a student, verify they are the student's mentor or class teacher
    if (!isStudent && actor.role === 'FACULTY') {
      const fac = await findFacultyForUser(actor.id, actor.email);
      const [sec] = student.sectionId
        ? await db.select().from(sections).where(eq(sections.id, student.sectionId)).limit(1)
        : [];
      const [mRow] = await db
        .select()
        .from(mentorAssignments)
        .where(and(eq(mentorAssignments.studentUserId, student.id), eq(mentorAssignments.active, true)))
        .limit(1);
      const allowed =
        fac && (mRow?.mentorFacultyId === fac.id || sec?.classTeacherId === fac.id);
      if (!allowed) {
        return res.status(403).json({ error: 'Only the student’s Mentor or Class Teacher can log an issue for them.' });
      }
    }

    const allowedCategories = ['ACADEMIC', 'FINANCIAL', 'PERSONAL', 'TRANSPORT_HOSTEL', 'OTHER'];
    const category = allowedCategories.includes(String(req.body?.category || '').toUpperCase())
      ? String(req.body.category).toUpperCase()
      : 'ACADEMIC';
    const title = String(req.body?.title || '').trim().slice(0, 160);
    const details = String(req.body?.details || '').trim().slice(0, 2000);

    if (title.length < 3 || details.length < 5) {
      return res.status(400).json({ error: 'Please provide a clear title (min 3 chars) and details (min 5 chars).' });
    }

    const [created] = await db
      .insert(studentIssues)
      .values({
        studentUserId: student.id,
        departmentId: student.departmentId,
        raisedByUserId: actor.id,
        raisedByRole: actor.role,
        category,
        title,
        details,
        status: 'OPEN',
        visibility: 'PRIVATE_MENTOR_CHAIN',
        escalatedToRole: 'MENTOR',
      })
      .returning();

    await db.insert(studentIssueUpdates).values({
      issueId: created.id,
      actorUserId: actor.id,
      actorRole: actor.role,
      actorName: actor.fullName,
      action: 'NOTE',
      note: 'Issue logged privately in the Mentor-Class Teacher chain.',
      statusTo: 'OPEN',
      escalatedToRole: 'MENTOR',
    });

    // Notify active mentor or class teacher without exposing sensitive content in notification text
    const ctx = await resolveIssueContext(created);
    const notifyFacId = ctx.mentorFacultyId || ctx.classTeacherFacultyId;
    if (notifyFacId) {
      const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, notifyFacId)).limit(1);
      if (fac?.userId && fac.userId !== actor.id) {
        await db.insert(notifications).values({
          userId: fac.userId,
          category: 'MENTORING',
          priority: 'HIGH',
          title: `New Private Student Issue (${category})`,
          message: `A mentee/class student (${student.fullName}) raised a private ${category.toLowerCase()} issue. Open Student Issues to review.`,
          metadata: { actionView: 'issues', issueId: created.id },
          createdBy: actor.id,
        });
      }
    }

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'STUDENT_ISSUE_CREATED',
      entityType: 'student_issue',
      entityId: String(created.id),
      afterState: { issueId: created.id, studentUserId: student.id, category, status: 'OPEN' },
      summary: `Private student issue #${created.id} (${category}) created for ${student.fullName}.`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create private student issue error:', err);
    res.status(500).json({ error: 'Unable to submit student issue.' });
  }
});

router.get('/issues/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const issueId = Number(req.params.id);
    if (!Number.isInteger(issueId) || issueId <= 0) {
      return res.status(400).json({ error: 'Invalid issue ID.' });
    }

    const [issue] = await db.select().from(studentIssues).where(eq(studentIssues.id, issueId)).limit(1);
    if (!issue) return res.status(404).json({ error: 'Issue not found.' });

    const [viewerFac, ctx] = await Promise.all([
      findFacultyForUser(actor.id, actor.email),
      resolveIssueContext(issue),
    ]);

    const allowed = canViewStudentIssue({
      viewerUserId: actor.id,
      viewerRole: actor.role,
      viewerDepartmentId: actor.departmentId,
      viewerFacultyId: viewerFac?.id ?? null,
      issueStudentUserId: issue.studentUserId,
      issueDepartmentId: ctx.departmentId,
      studentMentorFacultyId: ctx.mentorFacultyId,
      studentClassTeacherFacultyId: ctx.classTeacherFacultyId,
    });

    if (!allowed) {
      return res.status(403).json({ error: 'Access denied. This student issue is strictly private.' });
    }

    const updates = await db
      .select()
      .from(studentIssueUpdates)
      .where(eq(studentIssueUpdates.issueId, issueId))
      .orderBy(asc(studentIssueUpdates.createdAt));

    // Mandatory audit log on EVERY view
    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'STUDENT_ISSUE_VIEWED',
      entityType: 'student_issue',
      entityId: String(issueId),
      summary: `${actor.fullName} (${actor.role}) viewed private student issue #${issueId}.`,
    });

    res.json({
      issue: {
        ...issue,
        studentName: ctx.student?.fullName || `Student #${issue.studentUserId}`,
        studentPrn: ctx.student?.prn || '',
        sectionLabel: ctx.section ? `Sem ${ctx.section.semester}-${ctx.section.name}` : '',
        nextEscalationRole: getNextEscalationLevel(issue.escalatedToRole || 'MENTOR'),
      },
      updates,
    });
  } catch (err) {
    console.error('View student issue error:', err);
    res.status(500).json({ error: 'Unable to load issue details.' });
  }
});

router.post('/issues/:id/updates', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const issueId = Number(req.params.id);
    if (!Number.isInteger(issueId) || issueId <= 0) {
      return res.status(400).json({ error: 'Invalid issue ID.' });
    }

    const [issue] = await db.select().from(studentIssues).where(eq(studentIssues.id, issueId)).limit(1);
    if (!issue) return res.status(404).json({ error: 'Issue not found.' });

    const [viewerFac, ctx] = await Promise.all([
      findFacultyForUser(actor.id, actor.email),
      resolveIssueContext(issue),
    ]);

    const allowed = canViewStudentIssue({
      viewerUserId: actor.id,
      viewerRole: actor.role,
      viewerDepartmentId: actor.departmentId,
      viewerFacultyId: viewerFac?.id ?? null,
      issueStudentUserId: issue.studentUserId,
      issueDepartmentId: ctx.departmentId,
      studentMentorFacultyId: ctx.mentorFacultyId,
      studentClassTeacherFacultyId: ctx.classTeacherFacultyId,
    });

    if (!allowed) {
      return res.status(403).json({ error: 'Access denied. You cannot modify this private student issue.' });
    }

    const isStudentOwner = actor.id === issue.studentUserId && (actor.role === 'STUDENT' || actor.role === 'CR');
    const note = String(req.body?.note || '').trim().slice(0, 1500);
    const requestedAction = String(req.body?.action || 'NOTE').toUpperCase();
    const requestedStatus = req.body?.status ? String(req.body.status).toUpperCase() : null;
    const escalate = Boolean(req.body?.escalate) || requestedAction === 'ESCALATION';

    if (note.length < 2 && !escalate && !requestedStatus) {
      return res.status(400).json({ error: 'Enter a note, status change, or escalation action.' });
    }

    let nextStatus = issue.status;
    let nextEscalatedRole = issue.escalatedToRole || 'MENTOR';
    let finalAction: 'NOTE' | 'STATUS_CHANGE' | 'ESCALATION' | 'RESOLUTION' = 'NOTE';

    if (!isStudentOwner) {
      if (escalate) {
        const nextLevel = getNextEscalationLevel(nextEscalatedRole);
        if (!nextLevel) {
          return res.status(400).json({ error: 'Issue is already at the highest escalation level (DEAN).' });
        }
        nextEscalatedRole = nextLevel;
        nextStatus = 'ESCALATED';
        finalAction = 'ESCALATION';
      } else if (requestedStatus && ['OPEN', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED'].includes(requestedStatus)) {
        nextStatus = requestedStatus;
        finalAction = requestedStatus === 'RESOLVED' ? 'RESOLUTION' : 'STATUS_CHANGE';
      }
    }

    const updatePayload: Partial<typeof studentIssues.$inferInsert> = {
      status: nextStatus,
      escalatedToRole: nextEscalatedRole,
      updatedAt: new Date(),
    };
    if (nextStatus === 'RESOLVED') {
      updatePayload.resolvedAt = new Date();
      updatePayload.resolutionNote = note || issue.resolutionNote;
    }

    const [updatedIssue] = await db
      .update(studentIssues)
      .set(updatePayload)
      .where(eq(studentIssues.id, issueId))
      .returning();

    const [timelineEntry] = await db
      .insert(studentIssueUpdates)
      .values({
        issueId,
        actorUserId: actor.id,
        actorRole: actor.role,
        actorName: actor.fullName,
        action: finalAction,
        note: note || (finalAction === 'ESCALATION' ? `Escalated to ${nextEscalatedRole}` : `Status updated to ${nextStatus}`),
        statusFrom: issue.status,
        statusTo: nextStatus,
        escalatedToRole: nextEscalatedRole,
      })
      .returning();

    // Notify student when staff updates/resolves
    if (!isStudentOwner && issue.studentUserId !== actor.id) {
      await db.insert(notifications).values({
        userId: issue.studentUserId,
        category: 'MENTORING',
        priority: 'NORMAL',
        title: `Update on Your Private Issue (#${issueId})`,
        message: `${actor.fullName} updated your issue status to ${nextStatus}${
          finalAction === 'ESCALATION' ? ` and escalated it to ${nextEscalatedRole}` : ''
        }.`,
        metadata: { actionView: 'issues', issueId },
        createdBy: actor.id,
      });
    }

    // Mandatory audit log on EVERY edit
    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'STUDENT_ISSUE_UPDATED',
      entityType: 'student_issue',
      entityId: String(issueId),
      beforeState: { status: issue.status, escalatedToRole: issue.escalatedToRole },
      afterState: { status: nextStatus, escalatedToRole: nextEscalatedRole, action: finalAction },
      summary: `${actor.fullName} (${actor.role}) performed ${finalAction} on private student issue #${issueId} (${issue.status} -> ${nextStatus}).`,
    });

    res.json({
      issue: {
        ...updatedIssue,
        nextEscalationRole: getNextEscalationLevel(updatedIssue.escalatedToRole || 'MENTOR'),
      },
      update: timelineEntry,
    });
  } catch (err) {
    console.error('Update student issue error:', err);
    res.status(500).json({ error: 'Unable to save issue update.' });
  }
});

// ============================================================================
// 6. MENTOR MEETINGS (PRIVATE LOGS)
// ============================================================================
router.get('/mentor-meetings', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isStudent = actor.role === 'STUDENT' || actor.role === 'CR';
    const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(actor.role);
    const isDeptAdmin = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const viewerFac = await findFacultyForUser(actor.id, actor.email);

    const [allMeetings, allFaculty, allUsers] = await Promise.all([
      db.select().from(mentorMeetings).orderBy(desc(mentorMeetings.meetingDate), desc(mentorMeetings.createdAt)),
      db.select().from(facultyProfiles),
      db.select({ id: users.id, fullName: users.fullName, prn: users.prn }).from(users),
    ]);

    const facById = new Map(allFaculty.map((f) => [f.id, f]));
    const userById = new Map(allUsers.map((u) => [u.id, u]));

    const filtered = allMeetings.filter((m) => {
      if (isTopAdmin) return true;
      if (isDeptAdmin) return actor.departmentId !== null && m.departmentId === actor.departmentId;
      if (isStudent) return Array.isArray(m.menteeUserIds) && m.menteeUserIds.includes(actor.id);
      if (viewerFac) return m.mentorFacultyId === viewerFac.id || m.createdBy === actor.id;
      return false;
    });

    res.json({
      meetings: filtered.map((m) => ({
        ...m,
        mentorName: facById.get(m.mentorFacultyId)?.fullName || `Faculty #${m.mentorFacultyId}`,
        mentees: (Array.isArray(m.menteeUserIds) ? m.menteeUserIds : []).map((uid) => ({
          userId: uid,
          fullName: userById.get(uid)?.fullName || `Student #${uid}`,
          prn: userById.get(uid)?.prn || '',
        })),
      })),
    });
  } catch (err) {
    console.error('List mentor meetings error:', err);
    res.status(500).json({ error: 'Unable to load mentor meetings.' });
  }
});

router.post('/mentor-meetings', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (actor.role === 'STUDENT' || actor.role === 'CR' || actor.role === 'NON_FACULTY') {
      return res.status(403).json({ error: 'Only Mentors, Class Teachers, HODs, and Admins can log mentor meetings.' });
    }

    const viewerFac = await findFacultyForUser(actor.id, actor.email);
    const mentorFacultyId = req.body?.mentorFacultyId
      ? Number(req.body.mentorFacultyId)
      : viewerFac?.id || 0;

    if (!Number.isInteger(mentorFacultyId) || mentorFacultyId <= 0) {
      return res.status(400).json({ error: 'Valid mentor faculty profile is required to log a meeting.' });
    }

    const [mentor] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, mentorFacultyId)).limit(1);
    if (!mentor) return res.status(404).json({ error: 'Mentor faculty not found.' });

    if (actor.role === 'FACULTY' && (!viewerFac || mentor.id !== viewerFac.id)) {
      return res.status(403).json({ error: 'Faculty members can only log mentor meetings for their own profile.' });
    }
    if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && (!actor.departmentId || mentor.departmentId !== actor.departmentId)) {
      return res.status(403).json({ error: 'Department Admins and HODs can only log mentor meetings for their own department.' });
    }

    const meetingDate = String(req.body?.meetingDate || new Date().toISOString().slice(0, 10)).trim();
    const mode = ['IN_PERSON', 'ONLINE', 'PHONE'].includes(String(req.body?.mode || '').toUpperCase())
      ? String(req.body.mode).toUpperCase()
      : 'IN_PERSON';
    const topics = String(req.body?.topics || '').trim().slice(0, 500);
    const actionItems = String(req.body?.actionItems || '').trim().slice(0, 1000);
    const notes = String(req.body?.notes || '').trim().slice(0, 1500);
    const menteeUserIds: number[] = Array.isArray(req.body?.menteeUserIds)
      ? Array.from(new Set(req.body.menteeUserIds.map((x: unknown) => Number(x)).filter((n: number) => Number.isInteger(n) && n > 0)))
      : [];

    if (topics.length < 3) {
      return res.status(400).json({ error: 'Meeting topics are required (min 3 characters).' });
    }
    if (menteeUserIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one student/mentee for the meeting.' });
    }

    const academicYear = String(req.body?.academicYear || (await getCurrentAcademicYearLabel())).trim();

    const [created] = await db
      .insert(mentorMeetings)
      .values({
        mentorFacultyId: mentor.id,
        departmentId: mentor.departmentId,
        academicYear,
        meetingDate,
        mode,
        topics,
        actionItems,
        menteeUserIds,
        notes,
        createdBy: actor.id,
      })
      .returning();

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'MENTOR_MEETING_LOGGED',
      entityType: 'mentor_meeting',
      entityId: String(created.id),
      afterState: { meetingId: created.id, mentorFacultyId: mentor.id, menteeCount: menteeUserIds.length, meetingDate },
      summary: `${actor.fullName} logged a ${mode} mentor meeting on ${meetingDate} with ${menteeUserIds.length} student(s).`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create mentor meeting error:', err);
    res.status(500).json({ error: 'Unable to log mentor meeting.' });
  }
});

export default router;
