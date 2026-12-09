import { Router, type Response } from 'express';
import { eq, asc } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  auditLogs,
  buildings,
  calendarDayOverrides,
  campusSettings,
  departments,
  events,
  examRoomPlans,
  examSchedules,
  examSeatAssignments,
  facultyLeaveRequests,
  facultyProfiles,
  roomBookings,
  rooms,
  sections,
  timetableEntries,
} from '../db/schema.ts';
import type { CalendarDayOverrideRecord } from '../lib/calendarRules.ts';
import {
  ADMIN_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  requireRoles,
  type AuthRequest,
  type AuthenticatedUser,
  type UserRole,
} from './auth.ts';
import {
  allocateExamRoomsAndSeats,
  computeBlockSummary,
  DEFAULT_EXAM_POLICY,
  dispatchExamNotifications,
  getExamPolicySettings,
} from './examService.ts';
import {
  autoAssignInvigilators,
  detectFreeRoomsForExam,
  naturalRoomCompare,
} from './examAllocationLogic.ts';
import type { ExamSeatAllocationRoom, ExamSeatSlipItem } from '../types.ts';

const router = Router();

const EXAM_MANAGE_ROLES: UserRole[] = [...ADMIN_ROLES];

function isTopExamAdmin(user: AuthenticatedUser): boolean {
  return TOP_ADMIN_ROLES.includes(user.role);
}

function assertExamDeptScope(user: AuthenticatedUser, departmentId: number | null | undefined): string | null {
  if (isTopExamAdmin(user)) return null;
  if (user.role === 'HOD' || user.role === 'DEPT_ADMIN') {
    if (!user.departmentId || !departmentId || Number(departmentId) !== Number(user.departmentId)) {
      return 'Department admins and HODs can only manage exam room plans and allocations for their own department.';
    }
    return null;
  }
  return 'You do not have permission to manage exam allocations.';
}

async function writeExamAudit(
  actor: AuthenticatedUser,
  action: string,
  entityType: string,
  entityId: string | number,
  summary: string,
  beforeState?: Record<string, unknown> | null,
  afterState?: Record<string, unknown> | null
) {
  await db.insert(auditLogs).values({
    actorId: actor.id,
    actorEmail: actor.email,
    actorRole: actor.role,
    action,
    entityType,
    entityId: String(entityId),
    summary,
    beforeState: beforeState ?? null,
    afterState: afterState ?? null,
  });
}

// ============================================================================
// 1. EXAM SEATING SETTINGS (min=25, max=30, invigilatorsPerRoom, includeLabs)
// ============================================================================
router.get(
  '/exams/settings',
  requireAuth,
  async (_req: AuthRequest, res: Response) => {
    try {
      const settings = await getExamPolicySettings();
      res.json({ settings });
    } catch (err) {
      console.error('GET /exams/settings error:', err);
      res.status(500).json({ error: 'Unable to load exam allocation settings.' });
    }
  }
);

router.put(
  '/exams/settings',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const prev = await getExamPolicySettings();
      const rawMax = Number(req.body?.examSeatsPerRoomMax ?? prev.examSeatsPerRoomMax);
      const rawMin = Number(req.body?.examSeatsPerRoomMin ?? prev.examSeatsPerRoomMin);
      const rawInv = Number(req.body?.invigilatorsPerRoom ?? prev.invigilatorsPerRoom);
      const includeLabsByDefault = Boolean(
        req.body?.includeLabsByDefault ?? prev.includeLabsByDefault
      );

      if (!Number.isFinite(rawMax) || rawMax < 10 || rawMax > 80) {
        return res.status(400).json({ error: 'Max seats per room must be between 10 and 80.' });
      }
      if (!Number.isFinite(rawMin) || rawMin < 5 || rawMin > rawMax) {
        return res.status(400).json({ error: 'Min seats per room must be between 5 and Max seats per room.' });
      }
      if (!Number.isFinite(rawInv) || rawInv < 1 || rawInv > 4) {
        return res.status(400).json({ error: 'Invigilators per room must be between 1 and 4.' });
      }

      const nextValue = {
        examSeatsPerRoomMin: Math.floor(rawMin),
        examSeatsPerRoomMax: Math.floor(rawMax),
        invigilatorsPerRoom: Math.floor(rawInv),
        includeLabsByDefault,
      };

      const [existing] = await db
        .select()
        .from(campusSettings)
        .where(eq(campusSettings.key, 'exam_allocation_policy'))
        .limit(1);

      if (existing) {
        await db
          .update(campusSettings)
          .set({ value: nextValue, updatedBy: actor.id, updatedAt: new Date() })
          .where(eq(campusSettings.id, existing.id));
      } else {
        await db.insert(campusSettings).values({
          key: 'exam_allocation_policy',
          value: nextValue,
          updatedBy: actor.id,
        });
      }

      await writeExamAudit(
        actor,
        'EXAM_POLICY_UPDATED',
        'campus_settings',
        'exam_allocation_policy',
        `Updated exam policy: ${nextValue.examSeatsPerRoomMin}–${nextValue.examSeatsPerRoomMax} seats/room, ${nextValue.invigilatorsPerRoom} invigilator(s)/room, includeLabs=${nextValue.includeLabsByDefault}`,
        prev as unknown as Record<string, unknown>,
        nextValue
      );

      res.json({ settings: nextValue });
    } catch (err) {
      console.error('PUT /exams/settings error:', err);
      res.status(500).json({ error: 'Unable to save exam allocation settings.' });
    }
  }
);

// ============================================================================
// 2. EXAM ROOM PLANS (Numeric Range e.g. 505-515 or Explicit Checklist)
// ============================================================================
router.get(
  '/exams/room-plans',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const deptFilter = req.query.departmentId ? Number(req.query.departmentId) : null;

      const [plans, allDepts] = await Promise.all([
        db.select().from(examRoomPlans).orderBy(asc(examRoomPlans.priority), asc(examRoomPlans.id)),
        db.select().from(departments),
      ]);
      const deptMap = new Map(allDepts.map((d) => [d.id, d]));

      const filtered = plans.filter((p) => {
        if (!isTopExamAdmin(actor) && actor.role === 'HOD') {
          if (p.departmentId !== actor.departmentId) return false;
        }
        if (deptFilter && p.departmentId !== deptFilter) return false;
        return true;
      });

      res.json({
        plans: filtered.map((p) => {
          const dept = deptMap.get(p.departmentId);
          return {
            ...p,
            departmentCode: dept?.code ?? '',
            departmentName: dept?.name ?? '',
          };
        }),
      });
    } catch (err) {
      console.error('GET /exams/room-plans error:', err);
      res.status(500).json({ error: 'Unable to load exam room plans.' });
    }
  }
);

router.post(
  '/exams/room-plans',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        departmentId,
        yearOrSemester = 'ALL',
        examType = 'ALL',
        buildingId = null,
        buildingName,
        floor = '',
        roomFrom = null,
        roomTo = null,
        explicitRoomIds = [],
        priority = 1,
        active = true,
      } = req.body || {};

      const targetDeptId = Number(departmentId || actor.departmentId);
      if (!Number.isFinite(targetDeptId) || targetDeptId <= 0) {
        return res.status(400).json({ error: 'A valid departmentId is required.' });
      }
      const scopeErr = assertExamDeptScope(actor, targetDeptId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      let resolvedBuildingName = String(buildingName || '').trim();
      let resolvedBuildingId: number | null = buildingId ? Number(buildingId) : null;
      if (resolvedBuildingId) {
        const [bld] = await db
          .select()
          .from(buildings)
          .where(eq(buildings.id, resolvedBuildingId))
          .limit(1);
        if (bld && !resolvedBuildingName) resolvedBuildingName = bld.name;
      }

      const cleanExplicitIds = Array.isArray(explicitRoomIds)
        ? explicitRoomIds.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : [];

      const parsedFrom =
        roomFrom !== null && roomFrom !== undefined && String(roomFrom).trim() !== ''
          ? Math.floor(Number(roomFrom))
          : null;
      const parsedTo =
        roomTo !== null && roomTo !== undefined && String(roomTo).trim() !== ''
          ? Math.floor(Number(roomTo))
          : null;

      if (!resolvedBuildingName && cleanExplicitIds.length === 0) {
        return res.status(400).json({
          error: 'Provide either a building name (with optional numeric room range) or explicit room selections.',
        });
      }
      if ((parsedFrom !== null && !Number.isFinite(parsedFrom)) || (parsedTo !== null && !Number.isFinite(parsedTo))) {
        return res.status(400).json({ error: 'Room range From/To must be valid numbers (e.g., 505 and 515).' });
      }
      if ((parsedFrom !== null && parsedTo === null) || (parsedFrom === null && parsedTo !== null)) {
        return res.status(400).json({ error: 'Both roomFrom and roomTo are required when specifying a range.' });
      }

      const [created] = await db
        .insert(examRoomPlans)
        .values({
          departmentId: targetDeptId,
          yearOrSemester: String(yearOrSemester || 'ALL').trim().slice(0, 32),
          examType: String(examType || 'ALL').trim().toUpperCase().slice(0, 16),
          buildingId: resolvedBuildingId,
          buildingName: resolvedBuildingName || 'Selected Rooms',
          floor: String(floor || '').trim().slice(0, 40),
          roomFrom: parsedFrom !== null && parsedTo !== null ? Math.min(parsedFrom, parsedTo) : null,
          roomTo: parsedFrom !== null && parsedTo !== null ? Math.max(parsedFrom, parsedTo) : null,
          explicitRoomIds: cleanExplicitIds,
          priority: Math.max(1, Math.min(99, Math.floor(Number(priority) || 1))),
          active: Boolean(active),
          createdBy: actor.id,
        })
        .returning();

      await writeExamAudit(
        actor,
        'EXAM_ROOM_PLAN_CREATED',
        'exam_room_plan',
        created.id,
        `Created exam room plan for dept #${targetDeptId}: ${created.buildingName}${
          created.roomFrom !== null ? ` Rooms ${created.roomFrom}–${created.roomTo}` : ''
        }${cleanExplicitIds.length > 0 ? ` + ${cleanExplicitIds.length} explicit room(s)` : ''}`,
        null,
        created as unknown as Record<string, unknown>
      );

      res.status(201).json({ plan: created });
    } catch (err) {
      console.error('POST /exams/room-plans error:', err);
      res.status(500).json({ error: 'Unable to create exam room plan.' });
    }
  }
);

router.patch(
  '/exams/room-plans/:id',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid plan ID.' });

      const [existing] = await db
        .select()
        .from(examRoomPlans)
        .where(eq(examRoomPlans.id, id))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Exam room plan not found.' });

      const scopeErr = assertExamDeptScope(actor, existing.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const patch: Partial<typeof examRoomPlans.$inferInsert> = { updatedAt: new Date() };
      if (req.body?.yearOrSemester !== undefined) patch.yearOrSemester = String(req.body.yearOrSemester).trim();
      if (req.body?.examType !== undefined) patch.examType = String(req.body.examType).trim().toUpperCase();
      if (req.body?.buildingName !== undefined) patch.buildingName = String(req.body.buildingName).trim();
      if (req.body?.floor !== undefined) patch.floor = String(req.body.floor).trim();
      if (req.body?.roomFrom !== undefined) {
        patch.roomFrom = req.body.roomFrom === null || req.body.roomFrom === '' ? null : Math.floor(Number(req.body.roomFrom));
      }
      if (req.body?.roomTo !== undefined) {
        patch.roomTo = req.body.roomTo === null || req.body.roomTo === '' ? null : Math.floor(Number(req.body.roomTo));
      }
      if (Array.isArray(req.body?.explicitRoomIds)) {
        patch.explicitRoomIds = req.body.explicitRoomIds.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
      }
      if (req.body?.priority !== undefined) {
        patch.priority = Math.max(1, Math.min(99, Math.floor(Number(req.body.priority) || 1)));
      }
      if (req.body?.active !== undefined) patch.active = Boolean(req.body.active);

      const [updated] = await db
        .update(examRoomPlans)
        .set(patch)
        .where(eq(examRoomPlans.id, id))
        .returning();

      await writeExamAudit(
        actor,
        'EXAM_ROOM_PLAN_UPDATED',
        'exam_room_plan',
        id,
        `Updated exam room plan #${id} (${updated.buildingName})`,
        existing as unknown as Record<string, unknown>,
        updated as unknown as Record<string, unknown>
      );

      res.json({ plan: updated });
    } catch (err) {
      console.error('PATCH /exams/room-plans/:id error:', err);
      res.status(500).json({ error: 'Unable to update exam room plan.' });
    }
  }
);

router.delete(
  '/exams/room-plans/:id',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid plan ID.' });

      const [existing] = await db
        .select()
        .from(examRoomPlans)
        .where(eq(examRoomPlans.id, id))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Exam room plan not found.' });

      const scopeErr = assertExamDeptScope(actor, existing.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      await db.delete(examRoomPlans).where(eq(examRoomPlans.id, id));
      await writeExamAudit(
        actor,
        'EXAM_ROOM_PLAN_DELETED',
        'exam_room_plan',
        id,
        `Deleted exam room plan #${id} (${existing.buildingName})`,
        existing as unknown as Record<string, unknown>,
        null
      );

      res.json({ deleted: true, id });
    } catch (err) {
      console.error('DELETE /exams/room-plans/:id error:', err);
      res.status(500).json({ error: 'Unable to delete exam room plan.' });
    }
  }
);

// ============================================================================
// 3. AUTO-ALLOCATE PREVIEW (respects exam room plans, 25–30 seating & locked rooms)
// ============================================================================
router.post(
  '/exams/auto-allocate-preview',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        examScheduleId = null,
        departmentId,
        semester,
        examType = 'CIE',
        examDate,
        startTime = '09:00',
        endTime = '10:30',
        subjectId = null,
        subjectCode = '',
        subjectName = '',
        blockPriority = [],
        roomIds = [],
        roomSeatOverrides = {},
        minSeatsPerRoom,
        maxSeatsPerRoom,
        invigilatorsPerRoom,
        includeLabs,
        avoidSameSubjectAdjacent = false,
      } = req.body || {};

      const deptId = Number(departmentId || actor.departmentId);
      const scopeErr = assertExamDeptScope(actor, deptId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const semNum = Number(semester);
      if (!semNum || !examDate) {
        return res.status(400).json({ error: 'Department, semester, and examDate are required.' });
      }

      // If previewing reallocation on an existing exam, load its locked rooms & slips
      let lockedAllocations: ExamSeatAllocationRoom[] = [];
      let lockedSeatSlips: ExamSeatSlipItem[] = [];
      const excludeExamId = examScheduleId ? Number(examScheduleId) : null;

      if (excludeExamId) {
        const [existing] = await db
          .select()
          .from(examSchedules)
          .where(eq(examSchedules.id, excludeExamId))
          .limit(1);
        if (existing) {
          lockedAllocations = (existing.seatAllocations || []).filter((a) => Boolean(a.locked));
          if (lockedAllocations.length > 0) {
            const lockedRoomIdSet = new Set(lockedAllocations.map((a) => a.roomId));
            const allSlips = await db
              .select()
              .from(examSeatAssignments)
              .where(eq(examSeatAssignments.examScheduleId, excludeExamId));
            lockedSeatSlips = allSlips
              .filter((s) => s.roomId !== null && lockedRoomIdSet.has(s.roomId))
              .map((s) => ({
                id: s.id,
                examScheduleId: s.examScheduleId,
                studentUserId: s.studentUserId,
                studentName: s.studentName,
                prn: s.prn,
                sectionId: s.sectionId,
                sectionName: s.sectionName || '',
                subjectCode: s.subjectCode || '',
                subjectName: s.subjectName || '',
                building: s.building,
                floor: s.floor || undefined,
                roomId: s.roomId,
                roomNumber: s.roomNumber,
                seatNumber: s.seatNumber,
                seatIndex: s.seatIndex,
                invigilatorFacultyId: s.invigilatorFacultyId,
                invigilatorName: s.invigilatorName || 'TBA',
              }));
          }
        }
      }

      const preview = await allocateExamRoomsAndSeats({
        departmentId: deptId,
        semester: semNum,
        examType: String(examType).toUpperCase(),
        examDate: String(examDate),
        startTime: String(startTime),
        endTime: String(endTime),
        subjectId: subjectId ? Number(subjectId) : null,
        subjectCode: String(subjectCode || ''),
        subjectName: String(subjectName || ''),
        blockPriority: Array.isArray(blockPriority) ? blockPriority.map(String) : [],
        roomIds: Array.isArray(roomIds) ? roomIds.map(Number).filter(Boolean) : [],
        roomSeatOverrides:
          roomSeatOverrides && typeof roomSeatOverrides === 'object' ? roomSeatOverrides : {},
        minSeatsPerRoom: minSeatsPerRoom ? Number(minSeatsPerRoom) : undefined,
        maxSeatsPerRoom: maxSeatsPerRoom ? Number(maxSeatsPerRoom) : undefined,
        invigilatorsPerRoom: invigilatorsPerRoom ? Number(invigilatorsPerRoom) : undefined,
        includeLabs: includeLabs !== undefined ? Boolean(includeLabs) : undefined,
        avoidSameSubjectAdjacent: Boolean(avoidSameSubjectAdjacent),
        excludeExamId,
        lockedAllocations,
        lockedSeatSlips,
      });

      res.json(preview);
    } catch (err) {
      console.error('POST /exams/auto-allocate-preview error:', err);
      res.status(500).json({ error: 'Unable to compute exam room allocation preview.' });
    }
  }
);

// ============================================================================
// 4. RE-RUN AUTO ALLOCATION ON EXISTING EXAM (NEVER TOUCHES LOCKED ROOMS)
// ============================================================================
router.post(
  '/exams/:id/reallocate',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid exam ID.' });

      const [exam] = await db
        .select()
        .from(examSchedules)
        .where(eq(examSchedules.id, id))
        .limit(1);
      if (!exam) return res.status(404).json({ error: 'Exam schedule not found.' });

      const scopeErr = assertExamDeptScope(actor, exam.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });
      if (!exam.departmentId || !exam.semester) {
        return res.status(400).json({ error: 'Exam is missing department or semester.' });
      }

      const lockedAllocations = (exam.seatAllocations || []).filter((a) => Boolean(a.locked));
      const lockedRoomIdSet = new Set(lockedAllocations.map((a) => a.roomId));
      const existingSlips = await db
        .select()
        .from(examSeatAssignments)
        .where(eq(examSeatAssignments.examScheduleId, id));

      const lockedSeatSlips: ExamSeatSlipItem[] = existingSlips
        .filter((s) => s.roomId !== null && lockedRoomIdSet.has(s.roomId))
        .map((s) => ({
          id: s.id,
          examScheduleId: s.examScheduleId,
          studentUserId: s.studentUserId,
          studentName: s.studentName,
          prn: s.prn,
          sectionId: s.sectionId,
          sectionName: s.sectionName || '',
          subjectCode: s.subjectCode || '',
          subjectName: s.subjectName || '',
          building: s.building,
          floor: s.floor || undefined,
          roomId: s.roomId,
          roomNumber: s.roomNumber,
          seatNumber: s.seatNumber,
          seatIndex: s.seatIndex,
          invigilatorFacultyId: s.invigilatorFacultyId,
          invigilatorName: s.invigilatorName || 'TBA',
        }));

      const result = await allocateExamRoomsAndSeats({
        departmentId: exam.departmentId,
        semester: exam.semester,
        examType: exam.examType,
        examDate: exam.examDate,
        startTime: exam.startTime,
        endTime: exam.endTime,
        subjectId: exam.subjectId,
        blockPriority: Array.isArray(req.body?.blockPriority)
          ? req.body.blockPriority.map(String)
          : exam.blockPriority || [],
        roomSeatOverrides:
          req.body?.roomSeatOverrides && typeof req.body.roomSeatOverrides === 'object'
            ? req.body.roomSeatOverrides
            : exam.roomSeatOverrides || {},
        includeLabs: req.body?.includeLabs !== undefined ? Boolean(req.body.includeLabs) : undefined,
        avoidSameSubjectAdjacent:
          req.body?.avoidSameSubjectAdjacent !== undefined
            ? Boolean(req.body.avoidSameSubjectAdjacent)
            : Boolean(exam.avoidSameSubjectAdjacent),
        excludeExamId: id,
        lockedAllocations,
        lockedSeatSlips,
      });

      const [updatedExam] = await db
        .update(examSchedules)
        .set({
          roomId: result.seatAllocations[0]?.roomId ?? exam.roomId,
          invigilatorFacultyId: result.seatAllocations[0]?.invigilatorId ?? exam.invigilatorFacultyId,
          seatAllocations: result.seatAllocations,
          blockSummary: result.blockSummary,
        })
        .where(eq(examSchedules.id, id))
        .returning();

      await db.delete(examSeatAssignments).where(eq(examSeatAssignments.examScheduleId, id));
      if (result.seatSlips.length > 0) {
        await db.insert(examSeatAssignments).values(
          result.seatSlips.map((slip) => ({
            examScheduleId: id,
            studentUserId: slip.studentUserId,
            studentName: slip.studentName,
            prn: slip.prn,
            sectionId: slip.sectionId,
            sectionName: slip.sectionName,
            subjectCode: slip.subjectCode,
            subjectName: slip.subjectName,
            building: slip.building,
            floor: slip.floor || '',
            roomId: slip.roomId,
            roomNumber: slip.roomNumber,
            seatNumber: slip.seatNumber,
            seatIndex: slip.seatIndex,
            invigilatorFacultyId: slip.invigilatorFacultyId,
            invigilatorName: slip.invigilatorName,
          }))
        );
      }

      await writeExamAudit(
        actor,
        'EXAM_REALLOCATED_WITH_LOCKS',
        'exam_schedule',
        id,
        `Re-allocated exam "${exam.title}" preserving ${lockedAllocations.length} locked room(s); seated ${result.totalAllocated}/${result.totalStudents} across ${result.seatAllocations.length} room(s).`,
        { seatAllocations: exam.seatAllocations },
        { seatAllocations: result.seatAllocations }
      );

      if (updatedExam.status === 'PUBLISHED') {
        await dispatchExamNotifications({
          exam: updatedExam,
          eventKind: 'UPDATED',
          whatChanged: [
            `Room seating plan updated (${result.seatAllocations.length} hall(s); ${lockedAllocations.length} locked room(s) preserved).`,
          ],
          actor,
        });
      }

      res.json({ exam: updatedExam, preview: result });
    } catch (err) {
      console.error('POST /exams/:id/reallocate error:', err);
      res.status(500).json({ error: 'Unable to reallocate exam rooms.' });
    }
  }
);

// ============================================================================
// 5. LOCK / UNLOCK ROOM IN EXAM ALLOCATION
// ============================================================================
router.post(
  '/exams/:id/lock-room',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      const roomId = Number(req.body?.roomId);
      const locked = Boolean(req.body?.locked);
      if (!Number.isFinite(id) || !Number.isFinite(roomId)) {
        return res.status(400).json({ error: 'Valid exam id and roomId are required.' });
      }

      const [exam] = await db
        .select()
        .from(examSchedules)
        .where(eq(examSchedules.id, id))
        .limit(1);
      if (!exam) return res.status(404).json({ error: 'Exam schedule not found.' });

      const scopeErr = assertExamDeptScope(actor, exam.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const current = exam.seatAllocations || [];
      const found = current.find((sa) => sa.roomId === roomId);
      if (!found) {
        return res.status(404).json({ error: 'Room is not currently allocated to this exam.' });
      }

      const nextAllocations = current.map((sa) =>
        sa.roomId === roomId ? { ...sa, locked } : sa
      );

      const [updated] = await db
        .update(examSchedules)
        .set({ seatAllocations: nextAllocations })
        .where(eq(examSchedules.id, id))
        .returning();

      await writeExamAudit(
        actor,
        locked ? 'EXAM_ROOM_LOCKED' : 'EXAM_ROOM_UNLOCKED',
        'exam_schedule',
        id,
        `${locked ? 'Locked' : 'Unlocked'} Room ${found.roomNumber} (${found.building}) on exam "${exam.title}"`,
        { roomId, locked: Boolean(found.locked) },
        { roomId, locked }
      );

      res.json({ exam: updated, seatAllocations: nextAllocations });
    } catch (err) {
      console.error('POST /exams/:id/lock-room error:', err);
      res.status(500).json({ error: 'Unable to update room lock state.' });
    }
  }
);

// ============================================================================
// 6. MANUAL SWAP ROOM (live free/busy & capacity check + audit-logged override)
// ============================================================================
router.post(
  '/exams/:id/swap-room',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      const fromRoomId = Number(req.body?.fromRoomId);
      const toRoomId = Number(req.body?.toRoomId);
      const overrideReason = String(req.body?.overrideReason || '').trim();

      if (!Number.isFinite(id) || !Number.isFinite(fromRoomId) || !Number.isFinite(toRoomId)) {
        return res.status(400).json({ error: 'Valid exam id, fromRoomId, and toRoomId are required.' });
      }
      if (fromRoomId === toRoomId) {
        return res.status(400).json({ error: 'Choose a different target room to swap.' });
      }

      const [exam] = await db
        .select()
        .from(examSchedules)
        .where(eq(examSchedules.id, id))
        .limit(1);
      if (!exam) return res.status(404).json({ error: 'Exam schedule not found.' });

      const scopeErr = assertExamDeptScope(actor, exam.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const current = exam.seatAllocations || [];
      const sourceAlloc = current.find((sa) => sa.roomId === fromRoomId);
      if (!sourceAlloc) {
        return res.status(404).json({ error: 'Source room is not allocated to this exam.' });
      }
      if (sourceAlloc.locked) {
        return res.status(409).json({ error: 'Source room is locked. Unlock it before swapping.' });
      }
      if (current.some((sa) => sa.roomId === toRoomId)) {
        return res.status(409).json({ error: 'Target room is already allocated to this exam.' });
      }

      const [
        allRooms,
        allSections,
        allExams,
        allTimetable,
        allEvents,
        approvedBookings,
        allOverrides,
        allCalBlocks,
      ] = await Promise.all([
        db.select().from(rooms),
        db.select().from(sections),
        db.select().from(examSchedules),
        db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
        db.select().from(events),
        db.select().from(roomBookings).where(eq(roomBookings.status, 'APPROVED')),
        db.select().from(calendarDayOverrides),
        db.select().from(academicCalendarBlocks),
      ]);

      const targetRoom = allRooms.find((r) => r.id === toRoomId);
      if (!targetRoom) return res.status(404).json({ error: 'Target room not found.' });

      const semSectionIds = allSections
        .filter((s) => s.departmentId === exam.departmentId && s.semester === exam.semester && s.active)
        .map((s) => s.id);

      const { blockedRooms } = detectFreeRoomsForExam({
        rooms: allRooms.map((r) => ({
          id: r.id,
          roomNumber: r.roomNumber,
          building: r.building,
          floor: r.floor,
          departmentId: r.departmentId,
          roomType: r.roomType,
          capacity: r.capacity,
          active: r.active,
        })),
        examDate: exam.examDate,
        startTime: exam.startTime,
        endTime: exam.endTime,
        writingDepartmentId: exam.departmentId,
        writingSemester: exam.semester,
        writingSectionIds: semSectionIds,
        timetableEntries: allTimetable,
        existingExams: allExams,
        events: allEvents,
        approvedBookings,
        includeLabs: true,
        currentExamId: id,
        calendarDayOverrides: allOverrides as unknown as CalendarDayOverrideRecord[],
        calendarBlocks: allCalBlocks,
      });

      const conflictReasons: string[] = [];
      const blockedEntry = blockedRooms.find((b) => b.roomId === toRoomId);
      if (blockedEntry) {
        conflictReasons.push(`Room ${targetRoom.roomNumber} is busy: ${blockedEntry.reason}`);
      }
      if (targetRoom.capacity < sourceAlloc.allocatedSeats) {
        conflictReasons.push(
          `Room ${targetRoom.roomNumber} capacity (${targetRoom.capacity}) is smaller than seated students (${sourceAlloc.allocatedSeats}).`
        );
      }

      if (conflictReasons.length > 0 && overrideReason.length < 5) {
        return res.status(409).json({
          error: conflictReasons.join(' '),
          requiresOverride: true,
          conflicts: conflictReasons,
        });
      }

      const nextAllocations = current.map((sa) =>
        sa.roomId === fromRoomId
          ? {
              ...sa,
              roomId: targetRoom.id,
              roomNumber: targetRoom.roomNumber,
              building: targetRoom.building,
              floor: targetRoom.floor || undefined,
              roomCapacity: targetRoom.capacity,
              capacity: Math.max(sa.allocatedSeats, Math.min(targetRoom.capacity, sa.capacity)),
            }
          : sa
      );
      const nextBlockSummary = computeBlockSummary(nextAllocations);

      const [updatedExam] = await db
        .update(examSchedules)
        .set({
          roomId: exam.roomId === fromRoomId ? targetRoom.id : exam.roomId,
          seatAllocations: nextAllocations,
          blockSummary: nextBlockSummary,
        })
        .where(eq(examSchedules.id, id))
        .returning();

      const existingSlips = await db
        .select()
        .from(examSeatAssignments)
        .where(eq(examSeatAssignments.examScheduleId, id));

      for (const slip of existingSlips) {
        if (slip.roomId === fromRoomId) {
          await db
            .update(examSeatAssignments)
            .set({
              roomId: targetRoom.id,
              roomNumber: targetRoom.roomNumber,
              building: targetRoom.building,
              floor: targetRoom.floor || '',
            })
            .where(eq(examSeatAssignments.id, slip.id));
        }
      }

      await writeExamAudit(
        actor,
        conflictReasons.length > 0 ? 'EXAM_ROOM_SWAPPED_OVERRIDE' : 'EXAM_ROOM_SWAPPED',
        'exam_schedule',
        id,
        `Swapped exam room ${sourceAlloc.building} ${sourceAlloc.roomNumber} -> ${targetRoom.building} ${targetRoom.roomNumber} on "${exam.title}"${
          overrideReason ? ` (Override reason: ${overrideReason})` : ''
        }`,
        { fromRoomId, roomNumber: sourceAlloc.roomNumber },
        { toRoomId, roomNumber: targetRoom.roomNumber, overrideReason: overrideReason || null, conflicts: conflictReasons }
      );

      if (updatedExam.status === 'PUBLISHED') {
        await dispatchExamNotifications({
          exam: updatedExam,
          eventKind: 'UPDATED',
          whatChanged: [
            `Exam hall changed from ${sourceAlloc.building} Room ${sourceAlloc.roomNumber} to ${targetRoom.building} Room ${targetRoom.roomNumber}${targetRoom.floor ? ` (${targetRoom.floor})` : ''}.`,
          ],
          actor,
        });
      }

      res.json({ exam: updatedExam, seatAllocations: nextAllocations, blockSummary: nextBlockSummary });
    } catch (err) {
      console.error('POST /exams/:id/swap-room error:', err);
      res.status(500).json({ error: 'Unable to swap exam room.' });
    }
  }
);

// ============================================================================
// 7. MOVE STUDENTS BETWEEN ROOMS (live capacity check + audit-logged override)
// ============================================================================
router.post(
  '/exams/:id/move-students',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      const targetRoomId = Number(req.body?.targetRoomId);
      const seatSlipIds = Array.isArray(req.body?.seatSlipIds)
        ? req.body.seatSlipIds.map(Number).filter(Boolean)
        : [];
      const overrideReason = String(req.body?.overrideReason || '').trim();

      if (!Number.isFinite(id) || !Number.isFinite(targetRoomId) || seatSlipIds.length === 0) {
        return res.status(400).json({ error: 'exam id, targetRoomId, and at least one seatSlipId are required.' });
      }

      const [exam] = await db
        .select()
        .from(examSchedules)
        .where(eq(examSchedules.id, id))
        .limit(1);
      if (!exam) return res.status(404).json({ error: 'Exam schedule not found.' });

      const scopeErr = assertExamDeptScope(actor, exam.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const currentAllocations = exam.seatAllocations || [];
      const targetAlloc = currentAllocations.find((a) => a.roomId === targetRoomId);
      if (!targetAlloc) {
        return res.status(404).json({ error: 'Target room must already be part of this exam allocation.' });
      }
      if (targetAlloc.locked) {
        return res.status(409).json({ error: 'Target room is locked. Unlock it before moving students into it.' });
      }

      const [allSlips, policy, allRooms] = await Promise.all([
        db.select().from(examSeatAssignments).where(eq(examSeatAssignments.examScheduleId, id)),
        getExamPolicySettings(),
        db.select().from(rooms),
      ]);

      const moveSet = new Set(seatSlipIds);
      const slipsToMove = allSlips.filter((s) => moveSet.has(s.id));
      if (slipsToMove.length === 0) {
        return res.status(404).json({ error: 'No matching student seat slips found.' });
      }

      // Prevent moving out of a locked room
      const lockedRoomIds = new Set(currentAllocations.filter((a) => a.locked).map((a) => a.roomId));
      const fromLocked = slipsToMove.find((s) => s.roomId !== null && lockedRoomIds.has(s.roomId));
      if (fromLocked) {
        return res.status(409).json({
          error: `Cannot move ${fromLocked.studentName} out of locked Room ${fromLocked.roomNumber}. Unlock the room first.`,
        });
      }

      const targetRoomObj = allRooms.find((r) => r.id === targetRoomId);
      const currentTargetCount = allSlips.filter((s) => s.roomId === targetRoomId).length;
      const incomingCount = slipsToMove.filter((s) => s.roomId !== targetRoomId).length;
      const projectedCount = currentTargetCount + incomingCount;
      const maxRecommended = targetAlloc.capacity || policy.examSeatsPerRoomMax || DEFAULT_EXAM_POLICY.examSeatsPerRoomMax;
      const physicalCap = targetRoomObj?.capacity || targetAlloc.roomCapacity || maxRecommended;

      const capWarnings: string[] = [];
      if (projectedCount > maxRecommended) {
        capWarnings.push(
          `Moving ${incomingCount} student(s) puts Room ${targetAlloc.roomNumber} at ${projectedCount} seats (recommended max: ${maxRecommended}).`
        );
      }
      if (projectedCount > physicalCap) {
        capWarnings.push(
          `Exceeds Room ${targetAlloc.roomNumber} physical capacity (${physicalCap}).`
        );
      }

      if (capWarnings.length > 0 && overrideReason.length < 5) {
        return res.status(409).json({
          error: capWarnings.join(' '),
          requiresOverride: true,
          conflicts: capWarnings,
        });
      }

      // Update moved slips in memory then re-number seats per room and recompute room summaries
      const updatedSlips = allSlips.map((s) =>
        moveSet.has(s.id)
          ? {
              ...s,
              roomId: targetRoomId,
              roomNumber: targetAlloc.roomNumber,
              building: targetAlloc.building,
              floor: targetAlloc.floor || targetRoomObj?.floor || '',
              invigilatorFacultyId: targetAlloc.invigilatorId ?? s.invigilatorFacultyId,
              invigilatorName: targetAlloc.invigilatorName || s.invigilatorName,
            }
          : s
      );

      // Re-index seat numbers per room cleanly
      const avoidAdj = Boolean(exam.avoidSameSubjectAdjacent);
      const slipsByRoom = new Map<number, typeof updatedSlips>();
      for (const s of updatedSlips) {
        const rid = s.roomId || 0;
        const arr = slipsByRoom.get(rid) || [];
        arr.push(s);
        slipsByRoom.set(rid, arr);
      }

      for (const [, list] of slipsByRoom.entries()) {
        list.sort((a, b) => naturalRoomCompare(a.prn, b.prn));
        for (let i = 0; i < list.length; i++) {
          const seatIndex = avoidAdj ? i * 2 + 1 : i + 1;
          const seatNumber = avoidAdj
            ? `B${String(i + 1).padStart(2, '0')}-A (Alt)`
            : `S-${String(i + 1).padStart(2, '0')}`;
          list[i].seatIndex = seatIndex;
          list[i].seatNumber = seatNumber;
          await db
            .update(examSeatAssignments)
            .set({
              roomId: list[i].roomId,
              roomNumber: list[i].roomNumber,
              building: list[i].building,
              floor: list[i].floor || '',
              seatIndex,
              seatNumber,
              invigilatorFacultyId: list[i].invigilatorFacultyId,
              invigilatorName: list[i].invigilatorName,
            })
            .where(eq(examSeatAssignments.id, list[i].id));
        }
      }

      // Recompute allocation room counts, PRN ranges, and sections
      const nextAllocations = currentAllocations.map((sa) => {
        const roomList = slipsByRoom.get(sa.roomId) || [];
        const secCounts = new Map<string, number>();
        for (const st of roomList) {
          const secLbl = st.sectionName || `Sem ${exam.semester}`;
          secCounts.set(secLbl, (secCounts.get(secLbl) ?? 0) + 1);
        }
        return {
          ...sa,
          allocatedSeats: roomList.length,
          capacity: Math.max(sa.capacity, roomList.length),
          prnFrom: roomList[0]?.prn ?? null,
          prnTo: roomList[roomList.length - 1]?.prn ?? null,
          sections: [...secCounts.entries()].map(([lbl, cnt]) => `${lbl} (${cnt})`),
        };
      });

      const nextBlockSummary = computeBlockSummary(nextAllocations);
      const [updatedExam] = await db
        .update(examSchedules)
        .set({ seatAllocations: nextAllocations, blockSummary: nextBlockSummary })
        .where(eq(examSchedules.id, id))
        .returning();

      await writeExamAudit(
        actor,
        capWarnings.length > 0 ? 'EXAM_STUDENTS_MOVED_OVERRIDE' : 'EXAM_STUDENTS_MOVED',
        'exam_schedule',
        id,
        `Moved ${incomingCount} student(s) into ${targetAlloc.building} Room ${targetAlloc.roomNumber} on "${exam.title}"${
          overrideReason ? ` (Override reason: ${overrideReason})` : ''
        }`,
        { movedPrns: slipsToMove.map((s) => s.prn) },
        { targetRoomId, targetRoomNumber: targetAlloc.roomNumber, overrideReason: overrideReason || null }
      );

      if (updatedExam.status === 'PUBLISHED') {
        await dispatchExamNotifications({
          exam: updatedExam,
          eventKind: 'UPDATED',
          whatChanged: [
            `Seating reassignment: ${incomingCount} student(s) moved to ${targetAlloc.building} Room ${targetAlloc.roomNumber}. Check your updated seat slip.`,
          ],
          actor,
        });
      }

      res.json({ exam: updatedExam, seatAllocations: nextAllocations, blockSummary: nextBlockSummary });
    } catch (err) {
      console.error('POST /exams/:id/move-students error:', err);
      res.status(500).json({ error: 'Unable to move students between rooms.' });
    }
  }
);

// ============================================================================
// 8. AUTO-ASSIGN BALANCED INVIGILATORS (free, not on leave, balanced duties)
// ============================================================================
router.post(
  '/exams/:id/auto-assign-invigilators',
  requireAuth,
  requireRoles(...EXAM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid exam ID.' });

      const [exam] = await db
        .select()
        .from(examSchedules)
        .where(eq(examSchedules.id, id))
        .limit(1);
      if (!exam) return res.status(404).json({ error: 'Exam schedule not found.' });

      const scopeErr = assertExamDeptScope(actor, exam.departmentId);
      if (scopeErr) return res.status(403).json({ error: scopeErr });

      const currentAllocations = exam.seatAllocations || [];
      if (currentAllocations.length === 0) {
        return res.status(400).json({ error: 'This exam has no allocated rooms yet.' });
      }

      const [
        allRooms,
        allSections,
        allFaculty,
        allExams,
        allTimetable,
        allEvents,
        approvedBookings,
        allLeaves,
        policy,
        allOverrides,
        allCalBlocks,
      ] = await Promise.all([
        db.select().from(rooms),
        db.select().from(sections),
        db.select().from(facultyProfiles),
        db.select().from(examSchedules),
        db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
        db.select().from(events),
        db.select().from(roomBookings).where(eq(roomBookings.status, 'APPROVED')),
        db.select().from(facultyLeaveRequests).where(eq(facultyLeaveRequests.status, 'APPROVED')),
        getExamPolicySettings(),
        db.select().from(calendarDayOverrides),
        db.select().from(academicCalendarBlocks),
      ]);

      const invPerRoom = Math.max(
        1,
        Math.min(4, Math.floor(Number(req.body?.invigilatorsPerRoom || policy.invigilatorsPerRoom)))
      );

      const semSectionIds = allSections
        .filter((s) => s.departmentId === exam.departmentId && s.semester === exam.semester && s.active)
        .map((s) => s.id);

      const { busyFacultyIds } = detectFreeRoomsForExam({
        rooms: allRooms.map((r) => ({
          id: r.id,
          roomNumber: r.roomNumber,
          building: r.building,
          floor: r.floor,
          departmentId: r.departmentId,
          roomType: r.roomType,
          capacity: r.capacity,
          active: r.active,
        })),
        examDate: exam.examDate,
        startTime: exam.startTime,
        endTime: exam.endTime,
        writingDepartmentId: exam.departmentId,
        writingSemester: exam.semester,
        writingSectionIds: semSectionIds,
        timetableEntries: allTimetable,
        existingExams: allExams,
        events: allEvents,
        approvedBookings,
        includeLabs: true,
        currentExamId: id,
        calendarDayOverrides: allOverrides as unknown as CalendarDayOverrideRecord[],
        calendarBlocks: allCalBlocks,
      });

      const onLeaveFacultyIds = new Set<number>();
      for (const lv of allLeaves) {
        if (lv.startDate <= exam.examDate && lv.endDate >= exam.examDate) {
          onLeaveFacultyIds.add(lv.facultyId);
        }
      }

      const dutyMap = new Map<number, number>();
      for (const ex of allExams) {
        if (ex.id === id || ex.status === 'CANCELLED') continue;
        const seen = new Set<number>();
        for (const sa of ex.seatAllocations || []) {
          if (sa.invigilatorId && !seen.has(sa.invigilatorId)) {
            seen.add(sa.invigilatorId);
            dutyMap.set(sa.invigilatorId, (dutyMap.get(sa.invigilatorId) ?? 0) + 1);
          }
          for (const inv of sa.invigilators || []) {
            if (inv.facultyId && !seen.has(inv.facultyId)) {
              seen.add(inv.facultyId);
              dutyMap.set(inv.facultyId, (dutyMap.get(inv.facultyId) ?? 0) + 1);
            }
          }
        }
      }

      const assigned = autoAssignInvigilators({
        roomsAllocated: currentAllocations,
        facultyList: allFaculty.map((f) => ({
          id: f.id,
          fullName: f.fullName,
          departmentId: f.departmentId,
          status: f.status,
          eligibleSubjectIds: f.eligibleSubjectIds,
        })),
        busyFacultyIds,
        onLeaveFacultyIds,
        existingDutyCountMap: dutyMap,
        examDepartmentId: exam.departmentId,
        examSubjectId: exam.subjectId,
        invigilatorsPerRoom: invPerRoom,
        preserveLockedRoomInvigilators: Boolean(req.body?.preserveLocked ?? true),
      });

      const [updatedExam] = await db
        .update(examSchedules)
        .set({
          invigilatorFacultyId: assigned.seatAllocations[0]?.invigilatorId ?? exam.invigilatorFacultyId,
          seatAllocations: assigned.seatAllocations,
        })
        .where(eq(examSchedules.id, id))
        .returning();

      // Sync invigilators onto examSeatAssignments
      const byRoom = new Map(assigned.seatAllocations.map((sa) => [sa.roomId, sa]));
      const slips = await db
        .select()
        .from(examSeatAssignments)
        .where(eq(examSeatAssignments.examScheduleId, id));

      for (const s of slips) {
        const alloc = s.roomId ? byRoom.get(s.roomId) : undefined;
        if (!alloc) continue;
        await db
          .update(examSeatAssignments)
          .set({
            invigilatorFacultyId: alloc.invigilatorId ?? null,
            invigilatorName: alloc.invigilatorName || 'TBA',
          })
          .where(eq(examSeatAssignments.id, s.id));
      }

      await writeExamAudit(
        actor,
        'EXAM_INVIGILATORS_AUTO_ASSIGNED',
        'exam_schedule',
        id,
        `Auto-assigned ${invPerRoom} invigilator(s)/room across ${assigned.seatAllocations.length} room(s) for "${exam.title}" (excluded ${onLeaveFacultyIds.size} faculty on leave).`,
        { previous: currentAllocations.map((a) => ({ room: a.roomNumber, invigilator: a.invigilatorName })) },
        { next: assigned.seatAllocations.map((a) => ({ room: a.roomNumber, invigilator: a.invigilatorName })) }
      );

      if (updatedExam.status === 'PUBLISHED') {
        await dispatchExamNotifications({
          exam: updatedExam,
          eventKind: 'UPDATED',
          whatChanged: [
            `Invigilation duties updated (${invPerRoom} invigilator(s) per hall). Check your assigned hall and room roster.`,
          ],
          actor,
        });
      }

      res.json({
        exam: updatedExam,
        seatAllocations: assigned.seatAllocations,
        unassignedRooms: assigned.unassignedRooms,
      });
    } catch (err) {
      console.error('POST /exams/:id/auto-assign-invigilators error:', err);
      res.status(500).json({ error: 'Unable to auto-assign invigilators.' });
    }
  }
);

export default router;
