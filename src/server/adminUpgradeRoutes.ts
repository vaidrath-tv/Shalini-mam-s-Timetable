import { Router, type Response } from 'express';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  academicYears,
  auditLogs,
  calendarDayOverrides,
  campusSettings,
  changeRequests,
  departments,
  eventParticipationClaims,
  eventRegistrations,
  events,
  examSchedules,
  facultyAssignments,
  facultyLeaveRequests,
  facultyProfiles,
  notificationAcknowledgments,
  notifications,
  roomBookings,
  rooms,
  sections,
  subjects,
  timetableEntries,
  timetableVersions,
  timingConfigs,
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
import { ROOM_MANAGE_ROLES } from '../lib/roomTypes.ts';
import { getRoomDeleteCheck } from './roomsService.ts';
import {
  analyzeTimetableImpact,
  dateToDayCode,
  detectConflicts,
  getRequiredRoomCapacity,
  isRoomTypeCompatible,
  timesOverlapMinutes,
  validateTimetablePlacement,
  type SchedulerEntry,
  type TimingSlotDef,
} from './scheduler.ts';
import { getSchedulingBuildingSettings } from './improvementsRoutes.ts';
import {
  addDaysIso,
  isValidIsoDate,
  isWeekdayCode,
  resolveEffectiveDay,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules.ts';

const router = Router();
const SUPER_ADMIN_ONLY: UserRole[] = ['SUPER_ADMIN'];
const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

async function writeAdminAudit(params: {
  actor?: AuthRequest['authUser'];
  action: string;
  entityType: string;
  entityId?: string | number | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  summary: string;
}) {
  try {
    await db.insert(auditLogs).values({
      actorId: params.actor?.id ?? null,
      actorEmail: params.actor?.email ?? 'system',
      actorRole: params.actor?.role ?? 'SYSTEM',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : null,
      beforeState: params.beforeState ?? null,
      afterState: params.afterState ?? null,
      summary: params.summary,
    });
  } catch (e) {
    console.error('Admin audit log insert failed:', e);
  }
}

async function loadMaps() {
  const [allTimings, allSections, allFaculty, allRooms, allDepts, allSubjects] = await Promise.all([
    db.select().from(timingConfigs),
    db.select().from(sections),
    db.select().from(facultyProfiles),
    db.select().from(rooms),
    db.select().from(departments),
    db.select().from(subjects),
  ]);

  const slotsByGroup = new Map<string, TimingSlotDef[]>();
  for (const t of allTimings) {
    slotsByGroup.set(t.groupName, (t.slots || []) as TimingSlotDef[]);
  }
  const sectionGroupMap = new Map<number, string>();
  const sectionSizeMap = new Map<number, number>();
  const sectionBatchCountMap = new Map<number, number>();
  const sectionLabelMap = new Map<number, string>();
  const sectionInfoMap = new Map<number, { name: string; semester: number; studentCount: number; labBatches?: string[] }>();
  const sectionMap = new Map(allSections.map((s) => [s.id, s]));
  const deptLookup = new Map(allDepts.map((d) => [d.id, d]));
  for (const s of allSections) {
    sectionGroupMap.set(s.id, s.timingGroup || 'B');
    sectionSizeMap.set(s.id, s.studentCount || 60);
    sectionBatchCountMap.set(s.id, Math.max(2, (s.labBatches || []).length));
    sectionLabelMap.set(s.id, `${deptLookup.get(s.departmentId)?.code || ''} Sem ${s.semester}-${s.name}`.trim());
    sectionInfoMap.set(s.id, {
      name: s.name,
      semester: s.semester,
      studentCount: s.studentCount || 60,
      labBatches: s.labBatches || ['B1', 'B2'],
    });
  }
  const facultyMap = new Map(
    allFaculty.map((f) => [
      f.id,
      {
        id: f.id,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        departmentId: f.departmentId,
        maxWeeklyHours: f.maxWeeklyHours,
        maxDailyHours: f.maxDailyHours,
        maxSubjects: f.maxSubjects,
        crossDepartmentAllowed: f.crossDepartmentAllowed,
        eligibleSubjectIds: (f.eligibleSubjectIds || []) as number[],
        labCapabilities: (f.labCapabilities || []) as string[],
        availability: (f.availability || {}) as Record<string, number[]>,
        status: f.status,
      },
    ])
  );
  const roomMap = new Map(
    allRooms.map((r) => [
      r.id,
      {
        id: r.id,
        roomNumber: r.roomNumber,
        building: r.building,
        departmentId: r.departmentId,
        roomType: r.roomType,
        capacity: r.capacity,
        active: r.active,
      },
    ])
  );
  const deptMap = new Map(allDepts.map((d) => [d.id, d]));
  const subjectMap = new Map(allSubjects.map((s) => [s.id, s]));

  return {
    allTimings,
    allSections,
    allFaculty,
    allRooms,
    allDepts,
    allSubjects,
    slotsByGroup,
    sectionGroupMap,
    sectionSizeMap,
    sectionBatchCountMap,
    sectionLabelMap,
    sectionInfoMap,
    sectionMap,
    facultyMap,
    roomMap,
    deptMap,
    subjectMap,
  };
}

function getDayCodesInDateRange(startDate: string, endDate: string): string[] {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return ['MON'];
  const codeMap = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const out = new Set<string>();
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 31) {
    const c = codeMap[cur.getDay()];
    if (c !== 'SUN') out.add(c);
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return out.size > 0 ? Array.from(out) : ['MON'];
}

// ============================================================================
// 1. TIMETABLE VERSIONS & ROLLBACK (LIST, PUBLISH SNAPSHOT, COMPARE, RESTORE)
// ============================================================================

router.get('/admin/timetable-versions', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [versions, allUsers, allDepts, allSections] = await Promise.all([
      db.select().from(timetableVersions).orderBy(desc(timetableVersions.createdAt)).limit(50),
      db.select({ id: users.id, fullName: users.fullName, email: users.email, role: users.role }).from(users),
      db.select().from(departments),
      db.select().from(sections),
    ]);
    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));

    res.json(
      versions.map((v) => {
        const author = v.createdBy ? userMap.get(v.createdBy) : null;
        const dept = v.departmentId ? deptMap.get(v.departmentId) : null;
        const sec = v.sectionId ? secMap.get(v.sectionId) : null;
        const snap = Array.isArray(v.snapshot) ? v.snapshot : [];
        return {
          id: v.id,
          versionNumber: v.versionNumber,
          label: v.label,
          departmentId: v.departmentId,
          departmentCode: dept?.code || 'ALL',
          semester: v.semester,
          sectionId: v.sectionId,
          sectionLabel: sec ? `${dept?.code || ''} Sem ${sec.semester}-${sec.name}`.trim() : 'Campus-Wide',
          status: v.status,
          qualityScore: v.qualityScore,
          summary: v.summary || 'Published timetable snapshot',
          entryCount: snap.length,
          hasSnapshot: snap.length > 0,
          authorName: author?.fullName || 'VVCE Admin',
          authorEmail: author?.email || 'admin@vvce.ac.in',
          publishedAt: v.publishedAt || v.createdAt,
          createdAt: v.createdAt,
        };
      })
    );
  } catch (err) {
    console.error('Admin timetable versions error:', err);
    res.status(500).json({ error: 'Unable to load timetable versions.' });
  }
});

router.post('/admin/timetable-versions', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { label, summary, sectionId } = req.body || {};
    const targetSecId = sectionId ? Number(sectionId) : null;

    const currentEntries = targetSecId
      ? await db.select().from(timetableEntries).where(eq(timetableEntries.sectionId, targetSecId))
      : await db.select().from(timetableEntries);

    const existingVersions = await db
      .select({ versionNumber: timetableVersions.versionNumber })
      .from(timetableVersions)
      .orderBy(desc(timetableVersions.versionNumber))
      .limit(1);
    const nextVersionNumber = (existingVersions[0]?.versionNumber || 0) + 1;

    let deptId: number | null = null;
    let semester: number | null = null;
    if (targetSecId) {
      const [sec] = await db.select().from(sections).where(eq(sections.id, targetSecId)).limit(1);
      deptId = sec?.departmentId ?? null;
      semester = sec?.semester ?? null;
    }

    const [created] = await db
      .insert(timetableVersions)
      .values({
        versionNumber: nextVersionNumber,
        label: String(label || `Snapshot v${nextVersionNumber}`).trim(),
        departmentId: deptId,
        semester,
        sectionId: targetSecId,
        status: 'PUBLISHED',
        qualityScore: 100,
        summary: String(summary || `Manual snapshot capturing ${currentEntries.length} scheduled slots.`).trim(),
        snapshot: currentEntries as unknown[],
        createdBy: req.authUser!.id,
        publishedAt: new Date(),
      })
      .returning();

    await writeAdminAudit({
      actor: req.authUser,
      action: 'PUBLISH_TIMETABLE_VERSION',
      entityType: 'timetable_version',
      entityId: created.id,
      summary: `Published timetable version v${created.versionNumber}: ${created.label} (${currentEntries.length} slots).`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Publish version error:', err);
    res.status(500).json({ error: 'Failed to publish timetable snapshot.' });
  }
});

router.get('/admin/timetable-versions/compare', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const v1Id = Number(req.query.v1);
    const v2Id = Number(req.query.v2);
    if (!v1Id || !v2Id) {
      return res.status(400).json({ error: 'Both v1 and v2 version IDs are required.' });
    }

    const [ver1Rows, ver2Rows, maps] = await Promise.all([
      db.select().from(timetableVersions).where(eq(timetableVersions.id, v1Id)).limit(1),
      db.select().from(timetableVersions).where(eq(timetableVersions.id, v2Id)).limit(1),
      loadMaps(),
    ]);
    const v1 = ver1Rows[0];
    const v2 = ver2Rows[0];
    if (!v1 || !v2) {
      return res.status(404).json({ error: 'One or both timetable versions were not found.' });
    }

    const snap1 = (Array.isArray(v1.snapshot) ? v1.snapshot : []) as Array<Record<string, unknown>>;
    const snap2 = (Array.isArray(v2.snapshot) ? v2.snapshot : []) as Array<Record<string, unknown>>;

    const formatSlot = (e: Record<string, unknown>) => {
      const sec = maps.sectionMap.get(Number(e.sectionId));
      const dept = sec ? maps.deptMap.get(sec.departmentId) : null;
      const fac = e.facultyId ? maps.facultyMap.get(Number(e.facultyId)) : null;
      const rm = e.roomId ? maps.roomMap.get(Number(e.roomId)) : null;
      return {
        key: `${e.sectionId}|${e.dayOfWeek}|${e.slotIndex}|${e.labBatch || ''}`,
        sectionLabel: sec ? `${dept?.code || ''} S${sec.semester}-${sec.name}`.trim() : `Sec #${e.sectionId}`,
        dayOfWeek: String(e.dayOfWeek || ''),
        slotIndex: Number(e.slotIndex || 0),
        timeRange: `${e.startTime || ''}-${e.endTime || ''}`,
        title: String(e.title || ''),
        entryType: String(e.entryType || 'LECTURE'),
        facultyName: fac?.fullName || 'Unassigned',
        roomNumber: rm?.roomNumber || 'Unassigned',
        labBatch: e.labBatch ? String(e.labBatch) : null,
      };
    };

    const map1 = new Map(snap1.map((e) => {
      const f = formatSlot(e);
      return [f.key, f];
    }));
    const map2 = new Map(snap2.map((e) => {
      const f = formatSlot(e);
      return [f.key, f];
    }));

    const added: ReturnType<typeof formatSlot>[] = [];
    const removed: ReturnType<typeof formatSlot>[] = [];
    const modified: Array<{ before: ReturnType<typeof formatSlot>; after: ReturnType<typeof formatSlot> }> = [];
    let unchangedCount = 0;

    for (const [k, item1] of map1.entries()) {
      const item2 = map2.get(k);
      if (!item2) {
        removed.push(item1);
      } else if (
        item1.title !== item2.title ||
        item1.facultyName !== item2.facultyName ||
        item1.roomNumber !== item2.roomNumber ||
        item1.entryType !== item2.entryType
      ) {
        modified.push({ before: item1, after: item2 });
      } else {
        unchangedCount++;
      }
    }
    for (const [k, item2] of map2.entries()) {
      if (!map1.has(k)) {
        added.push(item2);
      }
    }

    res.json({
      v1: { id: v1.id, versionNumber: v1.versionNumber, label: v1.label, count: snap1.length, createdAt: v1.createdAt },
      v2: { id: v2.id, versionNumber: v2.versionNumber, label: v2.label, count: snap2.length, createdAt: v2.createdAt },
      summary: {
        added: added.length,
        removed: removed.length,
        modified: modified.length,
        unchanged: unchangedCount,
      },
      added,
      removed,
      modified,
    });
  } catch (err) {
    console.error('Compare timetable versions error:', err);
    res.status(500).json({ error: 'Unable to compare timetable versions.' });
  }
});

router.post('/admin/timetable-versions/:id/restore', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [ver] = await db.select().from(timetableVersions).where(eq(timetableVersions.id, id)).limit(1);
    if (!ver || !Array.isArray(ver.snapshot) || ver.snapshot.length === 0) {
      return res.status(400).json({ error: 'This version does not contain a restorable timetable snapshot.' });
    }

    // Create automatic safety snapshot before restoring
    const currentEntries = ver.sectionId
      ? await db.select().from(timetableEntries).where(eq(timetableEntries.sectionId, ver.sectionId))
      : await db.select().from(timetableEntries);

    const latestVer = await db
      .select({ versionNumber: timetableVersions.versionNumber })
      .from(timetableVersions)
      .orderBy(desc(timetableVersions.versionNumber))
      .limit(1);
    const nextVerNum = (latestVer[0]?.versionNumber || 0) + 1;

    if (currentEntries.length > 0) {
      await db.insert(timetableVersions).values({
        versionNumber: nextVerNum,
        label: `Pre-Restore Safety Backup (before v${ver.versionNumber})`,
        departmentId: ver.departmentId,
        semester: ver.semester,
        sectionId: ver.sectionId,
        status: 'PUBLISHED',
        qualityScore: 100,
        summary: `Automatic safety backup before restoring v${ver.versionNumber} (${ver.label}).`,
        snapshot: currentEntries as unknown[],
        createdBy: req.authUser!.id,
        publishedAt: new Date(),
      });
    }

    // Clear target scope and restore entries
    if (ver.sectionId) {
      await db.delete(timetableEntries).where(eq(timetableEntries.sectionId, ver.sectionId));
    } else {
      await db.delete(timetableEntries);
    }

    const restored = ver.snapshot as Array<Record<string, unknown>>;
    for (const item of restored) {
      await db.insert(timetableEntries).values({
        versionId: ver.id,
        departmentId: Number(item.departmentId),
        semester: Number(item.semester),
        sectionId: Number(item.sectionId),
        labBatch: (item.labBatch as string) || null,
        dayOfWeek: String(item.dayOfWeek),
        slotIndex: Number(item.slotIndex),
        startTime: String(item.startTime),
        endTime: String(item.endTime),
        durationSlots: Number(item.durationSlots) || 1,
        entryType: String(item.entryType || 'LECTURE'),
        subjectId: item.subjectId ? Number(item.subjectId) : null,
        facultyId: item.facultyId ? Number(item.facultyId) : null,
        roomId: item.roomId ? Number(item.roomId) : null,
        title: String(item.title || 'Restored Class'),
        notes: item.notes ? String(item.notes) : null,
        isLocked: Boolean(item.isLocked),
        isCancelled: Boolean(item.isCancelled),
        substitutionReason: item.substitutionReason ? String(item.substitutionReason) : null,
        updatedBy: req.authUser!.id,
      });
    }

    await writeAdminAudit({
      actor: req.authUser,
      action: 'RESTORE_TIMETABLE_VERSION',
      entityType: 'timetable_version',
      entityId: id,
      summary: `Restored timetable version v${ver.versionNumber} ("${ver.label}") with ${restored.length} slots (safety backup v${nextVerNum} saved).`,
    });

    res.json({ restored: true, restoredCount: restored.length, safetyVersionNumber: nextVerNum });
  } catch (err) {
    console.error('Restore timetable version error:', err);
    res.status(500).json({ error: 'Unable to restore timetable version.' });
  }
});

// ============================================================================
// 2. CONFLICT RESOLUTION CENTER (LIVE CLASHES + SUGGESTED FIXES + APPLY FIX)
// ============================================================================

router.get('/admin/conflicts', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [allEntries, existingAssignments, maps, schedSettings] = await Promise.all([
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(facultyAssignments),
      loadMaps(),
      getSchedulingBuildingSettings(),
    ]);

    const rawConflicts = detectConflicts(
      allEntries as unknown as SchedulerEntry[],
      maps.slotsByGroup,
      maps.sectionGroupMap,
      maps.facultyMap,
      maps.roomMap,
      maps.sectionSizeMap,
      schedSettings.buildingTravelTimeMinutes,
      {
        subjectMap: maps.subjectMap,
        sectionBatchCountMap: maps.sectionBatchCountMap,
        sectionLabelMap: maps.sectionLabelMap,
        defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      }
    );

    const existingFacSubjs = new Map<number, Set<number>>();
    for (const a of existingAssignments) {
      if (!existingFacSubjs.has(a.facultyId)) existingFacSubjs.set(a.facultyId, new Set());
      existingFacSubjs.get(a.facultyId)!.add(a.subjectId);
    }
    for (const e of allEntries) {
      if (e.facultyId && e.subjectId && !e.specificDate) {
        if (!existingFacSubjs.has(e.facultyId)) existingFacSubjs.set(e.facultyId, new Set());
        existingFacSubjs.get(e.facultyId)!.add(e.subjectId);
      }
    }

    const entryById = new Map(allEntries.map((e) => [e.id, e]));

    const enriched = rawConflicts.map((c, idx) => {
      const affectedEntries = (c.entryIds || [])
        .map((eid) => entryById.get(eid))
        .filter((e): e is typeof allEntries[number] => Boolean(e));

      const movable =
        affectedEntries.find((e) => !e.isLocked && affectedEntries.indexOf(e) > 0) ||
        affectedEntries.find((e) => !e.isLocked) ||
        affectedEntries[0];

      const suggestedFixes: Array<{
        fixId: string;
        fixType: 'MOVE_SLOT' | 'CHANGE_ROOM' | 'REASSIGN_FACULTY';
        label: string;
        targetEntryId: number;
        patch: Record<string, unknown>;
        impact: {
          affectedSection: string;
          newHardConflicts: number;
          summary: string;
        };
      }> = [];

      if (movable) {
        const sec = maps.sectionMap.get(movable.sectionId);
        const dept = sec ? maps.deptMap.get(sec.departmentId) : null;
        const secLabel = sec ? `${dept?.code || ''} Sem ${sec.semester}-${sec.name}`.trim() : `Section #${movable.sectionId}`;
        const group = maps.sectionGroupMap.get(movable.sectionId) || 'B';
        const teachingSlots = (maps.slotsByGroup.get(group) || []).filter((s) => !s.isBreak);
        const subj = movable.subjectId ? maps.subjectMap.get(movable.subjectId) : undefined;

        // 1. If room clash, capacity issue, room type mismatch, or building travel gap, suggest free compatible rooms using real time overlap
        if (
          c.code === 'ROOM_CLASH' ||
          c.code === 'ROOM_CAPACITY' ||
          c.code === 'CAPACITY_EXCEEDED' ||
          c.code === 'ROOM_TYPE_MISMATCH' ||
          c.code === 'BUILDING_TRAVEL_GAP'
        ) {
          const busyRoomIds = new Set(
            allEntries
              .filter(
                (e) =>
                  e.id !== movable.id &&
                  !e.specificDate &&
                  e.dayOfWeek === movable.dayOfWeek &&
                  timesOverlapMinutes(e.startTime, e.endTime, movable.startTime, movable.endTime)
              )
              .map((e) => e.roomId)
              .filter(Boolean)
          );
          const neededCap = getRequiredRoomCapacity(sec?.studentCount || 60, movable.labBatch, sec?.labBatches);
          const anchorEntry = affectedEntries.find((e) => e.id !== movable.id);
          const preferredBuilding =
            c.code === 'BUILDING_TRAVEL_GAP'
              ? (anchorEntry?.roomId ? maps.roomMap.get(anchorEntry.roomId)?.building : null) || dept?.building || null
              : dept?.building || null;
          const freeRooms = maps.allRooms
            .filter(
              (r) =>
                r.active &&
                r.id !== movable.roomId &&
                !busyRoomIds.has(r.id) &&
                r.capacity >= neededCap &&
                isRoomTypeCompatible(movable.entryType, subj?.requiredRoomType, r.roomType).ok
            )
            .sort((a, b) => {
              const aPref = preferredBuilding && a.building.toLowerCase() === preferredBuilding.toLowerCase() ? 0 : 1;
              const bPref = preferredBuilding && b.building.toLowerCase() === preferredBuilding.toLowerCase() ? 0 : 1;
              if (aPref !== bPref) return aPref - bPref;
              return a.capacity - b.capacity;
            })
            .slice(0, 2);

          for (const rm of freeRooms) {
            const beforeEntry = movable as unknown as SchedulerEntry;
            const impact = analyzeTimetableImpact({
              beforeEntry,
              afterEntry: { ...beforeEntry, roomId: rm.id },
              allEntries: allEntries as unknown as SchedulerEntry[],
              slotsByGroup: maps.slotsByGroup,
              sectionGroupMap: maps.sectionGroupMap,
              sectionInfoMap: maps.sectionInfoMap,
              facultyMap: maps.facultyMap,
              roomMap: maps.roomMap,
              subjectMap: maps.subjectMap,
              defaultMaxSubjects: schedSettings.defaultMaxSubjects,
              buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
            });
            suggestedFixes.push({
              fixId: `room-${movable.id}-${rm.id}`,
              fixType: 'CHANGE_ROOM',
              label: `Move to Room ${rm.roomNumber} (${rm.building}, Cap ${rm.capacity})`,
              targetEntryId: movable.id,
              patch: { roomId: rm.id },
              impact: {
                affectedSection: secLabel,
                newHardConflicts: impact.hardConflicts.length + impact.workloadViolations.length,
                summary:
                  c.code === 'BUILDING_TRAVEL_GAP'
                    ? `Moves "${movable.title}" into ${rm.building} (${rm.roomNumber}) to eliminate cross-building travel rush on ${movable.dayOfWeek} ${movable.startTime}.`
                    : `Reassigns "${movable.title}" to ${rm.roomNumber} on ${movable.dayOfWeek} ${movable.startTime}. Zero schedule disruption for students.`,
              },
            });
          }
        }

        // 2. If workload overflow, max subjects, or faculty clash, suggest alternative free faculty strictly within ALL hard limits
        if (
          c.code === 'FACULTY_CLASH' ||
          c.code === 'FACULTY_OVERLOAD' ||
          c.code === 'FACULTY_DAILY_LIMIT' ||
          c.code === 'FACULTY_MAX_SUBJECTS'
        ) {
          const busyFacultyIds = new Set(
            allEntries
              .filter(
                (e) =>
                  e.id !== movable.id &&
                  !e.specificDate &&
                  e.dayOfWeek === movable.dayOfWeek &&
                  timesOverlapMinutes(e.startTime, e.endTime, movable.startTime, movable.endTime)
              )
              .map((e) => e.facultyId)
              .filter(Boolean)
          );
          const candidateFaculty = maps.allFaculty
            .filter((f) => {
              if (f.status !== 'ACTIVE' || f.id === movable.facultyId || busyFacultyIds.has(f.id)) return false;
              const hrs = allEntries.filter((e) => !e.specificDate && e.facultyId === f.id).reduce((s, e) => s + e.durationSlots, 0);
              if (hrs + movable.durationSlots > f.maxWeeklyHours) return false;
              const dayHrs = allEntries
                .filter((e) => !e.specificDate && e.facultyId === f.id && e.dayOfWeek === movable.dayOfWeek)
                .reduce((s, e) => s + e.durationSlots, 0);
              if (dayHrs + movable.durationSlots > f.maxDailyHours) return false;
              const maxS = f.maxSubjects > 0 ? f.maxSubjects : schedSettings.defaultMaxSubjects;
              const subjSet = new Set(existingFacSubjs.get(f.id) ?? []);
              if (movable.subjectId && !subjSet.has(movable.subjectId) && subjSet.size >= maxS) return false;
              const eligible = Array.isArray(f.eligibleSubjectIds) && movable.subjectId ? f.eligibleSubjectIds.includes(movable.subjectId) : false;
              return eligible || f.departmentId === movable.departmentId || f.crossDepartmentAllowed;
            })
            .slice(0, 2);

          for (const fac of candidateFaculty) {
            const beforeEntry = movable as unknown as SchedulerEntry;
            const impact = analyzeTimetableImpact({
              beforeEntry,
              afterEntry: { ...beforeEntry, facultyId: fac.id },
              allEntries: allEntries as unknown as SchedulerEntry[],
              slotsByGroup: maps.slotsByGroup,
              sectionGroupMap: maps.sectionGroupMap,
              sectionInfoMap: maps.sectionInfoMap,
              facultyMap: maps.facultyMap,
              roomMap: maps.roomMap,
              subjectMap: maps.subjectMap,
              defaultMaxSubjects: schedSettings.defaultMaxSubjects,
              buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
            });
            suggestedFixes.push({
              fixId: `fac-${movable.id}-${fac.id}`,
              fixType: 'REASSIGN_FACULTY',
              label: `Reassign to ${fac.fullName} (${fac.designation})`,
              targetEntryId: movable.id,
              patch: { facultyId: fac.id },
              impact: {
                affectedSection: secLabel,
                newHardConflicts: impact.hardConflicts.length + impact.workloadViolations.length,
                summary: `Transfers "${movable.title}" (${movable.dayOfWeek} ${movable.startTime}) to ${fac.fullName}, who is free and within subject/hour limits.`,
              },
            });
          }
        }

        // 3. Always search up to 2 conflict-free alternative time slots (using exact minute overlap across Group A & B)
        outer: for (const day of DAYS) {
          for (const slot of teachingSlots) {
            if (day === movable.dayOfWeek && slot.index === movable.slotIndex) continue;
            if (day === 'SAT' && slot.index > 3) continue;
            const endSlot = (maps.slotsByGroup.get(group) || []).find(
              (s) => s.index === slot.index + Math.max(1, movable.durationSlots) - 1
            );
            if (!endSlot || endSlot.isBreak) continue;
            const candStart = slot.startTime;
            const candEnd = endSlot.endTime;

            const secBusy = allEntries.some(
              (e) =>
                e.id !== movable.id &&
                !e.specificDate &&
                e.sectionId === movable.sectionId &&
                e.dayOfWeek === day &&
                timesOverlapMinutes(e.startTime, e.endTime, candStart, candEnd) &&
                (!e.labBatch || !movable.labBatch || e.labBatch === movable.labBatch)
            );
            if (secBusy) continue;
            const facBusy =
              movable.facultyId &&
              allEntries.some(
                (e) =>
                  e.id !== movable.id &&
                  !e.specificDate &&
                  e.facultyId === movable.facultyId &&
                  e.dayOfWeek === day &&
                  timesOverlapMinutes(e.startTime, e.endTime, candStart, candEnd)
              );
            if (facBusy) continue;
            const rmBusy =
              movable.roomId &&
              allEntries.some(
                (e) =>
                  e.id !== movable.id &&
                  !e.specificDate &&
                  e.roomId === movable.roomId &&
                  e.dayOfWeek === day &&
                  timesOverlapMinutes(e.startTime, e.endTime, candStart, candEnd)
              );
            if (rmBusy) continue;

            const beforeEntry = movable as unknown as SchedulerEntry;
            const impact = analyzeTimetableImpact({
              beforeEntry,
              afterEntry: {
                ...beforeEntry,
                dayOfWeek: day,
                slotIndex: slot.index,
                startTime: candStart,
                endTime: candEnd,
              },
              allEntries: allEntries as unknown as SchedulerEntry[],
              slotsByGroup: maps.slotsByGroup,
              sectionGroupMap: maps.sectionGroupMap,
              sectionInfoMap: maps.sectionInfoMap,
              facultyMap: maps.facultyMap,
              roomMap: maps.roomMap,
              subjectMap: maps.subjectMap,
              defaultMaxSubjects: schedSettings.defaultMaxSubjects,
              buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
            });
            if (impact.hardConflicts.length === 0 && impact.workloadViolations.length === 0) {
              suggestedFixes.push({
                fixId: `slot-${movable.id}-${day}-${slot.index}`,
                fixType: 'MOVE_SLOT',
                label: `Move to ${day} ${candStart}–${candEnd} (${slot.label})`,
                targetEntryId: movable.id,
                patch: { dayOfWeek: day, slotIndex: slot.index, startTime: candStart, endTime: candEnd },
                impact: {
                  affectedSection: secLabel,
                  newHardConflicts: 0,
                  summary: `Moves "${movable.title}" from ${movable.dayOfWeek} ${movable.startTime} to ${day} ${candStart}–${candEnd} with zero faculty, room, or section clashes.`,
                },
              });
              if (suggestedFixes.filter((f) => f.fixType === 'MOVE_SLOT').length >= 2) break outer;
            }
          }
        }
      }

      return {
        id: `conflict-${idx}-${c.code}`,
        severity: c.severity,
        code: c.code,
        category: c.code.includes('FACULTY')
          ? c.code.includes('OVERLOAD') || c.code.includes('DAILY') || c.code.includes('MAX_SUBJECTS')
            ? 'WORKLOAD'
            : 'FACULTY'
          : c.code.includes('ROOM') || c.code.includes('CAPACITY') || c.code === 'BUILDING_TRAVEL_GAP'
          ? 'ROOM'
          : 'SECTION_LAB',
        message: c.message,
        entryIds: c.entryIds || [],
        affectedEntries: affectedEntries.map((e) => {
          const sec = maps.sectionMap.get(e.sectionId);
          const dept = sec ? maps.deptMap.get(sec.departmentId) : null;
          return {
            id: e.id,
            title: e.title,
            dayOfWeek: e.dayOfWeek,
            timeRange: `${e.startTime}-${e.endTime}`,
            sectionLabel: sec ? `${dept?.code || ''} S${sec.semester}-${sec.name}`.trim() : `Sec #${e.sectionId}`,
            facultyName: e.facultyId ? maps.facultyMap.get(e.facultyId)?.fullName || 'Unassigned' : 'Unassigned',
            roomNumber: e.roomId ? maps.roomMap.get(e.roomId)?.roomNumber || 'Unassigned' : 'Unassigned',
            labBatch: e.labBatch,
            isLocked: e.isLocked,
          };
        }),
        suggestedFixes,
      };
    });

    res.json({
      total: enriched.length,
      hardCount: enriched.filter((c) => c.severity === 'ERROR').length,
      softCount: enriched.filter((c) => c.severity === 'WARNING').length,
      conflicts: enriched,
    });
  } catch (err) {
    console.error('Conflict center error:', err);
    res.status(500).json({ error: 'Unable to analyze campus timetable conflicts.' });
  }
});

router.post('/admin/conflicts/apply-fix', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { entryId, patch, summary, overrideReason } = req.body || {};
    const targetId = Number(entryId);
    if (!targetId || !patch || typeof patch !== 'object') {
      return res.status(400).json({ error: 'entryId and patch payload are required.' });
    }

    const [allEntries, existingAssignments, allExams, allEvents, maps, schedSettings] = await Promise.all([
      db.select().from(timetableEntries),
      db.select().from(facultyAssignments),
      db.select().from(examSchedules),
      db.select().from(events),
      loadMaps(),
      getSchedulingBuildingSettings(),
    ]);

    const existing = allEntries.find((e) => e.id === targetId);
    if (!existing) {
      return res.status(404).json({ error: 'Target timetable slot not found.' });
    }

    const candidate: SchedulerEntry = {
      ...existing,
      dayOfWeek: patch.dayOfWeek ? String(patch.dayOfWeek).toUpperCase() : existing.dayOfWeek,
      slotIndex: patch.slotIndex !== undefined ? Number(patch.slotIndex) : existing.slotIndex,
      startTime: patch.startTime ? String(patch.startTime) : existing.startTime,
      endTime: patch.endTime ? String(patch.endTime) : existing.endTime,
      roomId: patch.roomId !== undefined ? (patch.roomId ? Number(patch.roomId) : null) : existing.roomId,
      facultyId: patch.facultyId !== undefined ? (patch.facultyId ? Number(patch.facultyId) : null) : existing.facultyId,
    };

    const existingFacSubjs = new Map<number, Set<number>>();
    for (const a of existingAssignments) {
      if (!existingFacSubjs.has(a.facultyId)) existingFacSubjs.set(a.facultyId, new Set());
      existingFacSubjs.get(a.facultyId)!.add(a.subjectId);
    }

    const validation = validateTimetablePlacement({
      candidate,
      allEntries: allEntries as unknown as SchedulerEntry[],
      slotsByGroup: maps.slotsByGroup,
      sectionGroupMap: maps.sectionGroupMap,
      facultyMap: maps.facultyMap,
      roomMap: maps.roomMap,
      sectionSizeMap: maps.sectionSizeMap,
      sectionBatchCountMap: maps.sectionBatchCountMap,
      sectionLabelMap: maps.sectionLabelMap,
      subjectMap: maps.subjectMap,
      existingFacultyAssignmentSubjects: existingFacSubjs,
      datedExams: allExams,
      datedEvents: allEvents,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
    });

    if (validation.hardConflicts.length > 0) {
      return res.status(409).json({
        error: `Fix blocked by hard conflict: ${validation.hardConflicts[0].message}`,
        hardConflicts: validation.hardConflicts,
        overridable: false,
      });
    }

    const reasonText = typeof overrideReason === 'string' ? overrideReason.trim() : '';
    if (validation.workloadViolations.length > 0 && reasonText.length < 5) {
      return res.status(409).json({
        error: `${validation.workloadViolations[0].message} Provide an admin override reason to apply this fix.`,
        workloadViolations: validation.workloadViolations,
        requiresOverride: true,
      });
    }

    const updateValues: Partial<typeof timetableEntries.$inferInsert> = {
      dayOfWeek: candidate.dayOfWeek,
      slotIndex: candidate.slotIndex,
      startTime: candidate.startTime,
      endTime: candidate.endTime,
      roomId: candidate.roomId ?? null,
      facultyId: candidate.facultyId ?? null,
      updatedBy: req.authUser!.id,
      updatedAt: new Date(),
    };

    const [updated] = await db
      .update(timetableEntries)
      .set(updateValues)
      .where(eq(timetableEntries.id, targetId))
      .returning();

    await db.insert(notifications).values({
      targetSectionId: existing.sectionId,
      targetDepartmentId: existing.departmentId,
      category: 'TIMETABLE_CHANGE',
      priority: 'HIGH',
      title: `Conflict Resolved: ${existing.title}`,
      message:
        String(summary || '').trim() ||
        `${existing.title} was updated to ${updated.dayOfWeek} ${updated.startTime}–${updated.endTime} to resolve a scheduling clash.`,
      createdBy: req.authUser!.id,
      isDemo: false,
    });

    await writeAdminAudit({
      actor: req.authUser,
      action: validation.workloadViolations.length > 0 ? 'APPLY_CONFLICT_FIX_WITH_OVERRIDE' : 'APPLY_CONFLICT_FIX',
      entityType: 'timetable_entry',
      entityId: targetId,
      beforeState: {
        dayOfWeek: existing.dayOfWeek,
        slotIndex: existing.slotIndex,
        roomId: existing.roomId,
        facultyId: existing.facultyId,
      },
      afterState: {
        dayOfWeek: updated.dayOfWeek,
        slotIndex: updated.slotIndex,
        roomId: updated.roomId,
        facultyId: updated.facultyId,
        overrideReason: reasonText || null,
      },
      summary: `Applied conflict fix for "${existing.title}" (slot #${targetId}): ${summary || 'Slot reassigned'}${reasonText ? ` (Override: ${reasonText})` : ''}.`,
    });

    res.json({ applied: true, entry: updated });
  } catch (err) {
    console.error('Apply conflict fix error:', err);
    res.status(500).json({ error: 'Unable to apply conflict fix.' });
  }
});

// ============================================================================
// 3. LEAVE & SUBSTITUTE MANAGER
// ============================================================================

router.get('/leaves', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isAdmin = ADMIN_ROLES.includes(actor.role);

    const [allLeaves, allFaculty, allDepts, allUsers] = await Promise.all([
      db.select().from(facultyLeaveRequests).orderBy(desc(facultyLeaveRequests.createdAt)),
      db.select().from(facultyProfiles),
      db.select().from(departments),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
    ]);

    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const userMap = new Map(allUsers.map((u) => [u.id, u.fullName]));

    const myFaculty = allFaculty.find((f) => f.userId === actor.id || f.email.toLowerCase() === actor.email.toLowerCase());
    const scoped = isAdmin
      ? allLeaves
      : allLeaves.filter((l) => l.userId === actor.id || (myFaculty && l.facultyId === myFaculty.id));

    res.json(
      scoped.map((l) => {
        const fac = facMap.get(l.facultyId);
        const dept = fac ? deptMap.get(fac.departmentId) : null;
        return {
          ...l,
          facultyName: fac?.fullName || 'Faculty Member',
          facultyCode: fac?.facultyCode || '',
          departmentCode: dept?.code || '',
          reviewedByName: l.reviewedBy ? userMap.get(l.reviewedBy) || 'Admin' : null,
        };
      })
    );
  } catch (err) {
    console.error('Get leaves error:', err);
    res.status(500).json({ error: 'Unable to load faculty leave requests.' });
  }
});

router.post('/leaves', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const { facultyId, startDate, endDate, leaveType, reason } = req.body || {};

    if (!startDate || !endDate || !reason?.trim()) {
      return res.status(400).json({ error: 'Start date, end date, and reason are required.' });
    }
    if (String(endDate) < String(startDate)) {
      return res.status(400).json({ error: 'End date must be on or after start date.' });
    }

    let resolvedFacultyId = isAdmin && facultyId ? Number(facultyId) : 0;
    if (!resolvedFacultyId) {
      const [fac] = await db
        .select()
        .from(facultyProfiles)
        .where(or(eq(facultyProfiles.userId, actor.id), ilike(facultyProfiles.email, actor.email)))
        .limit(1);
      if (!fac) {
        return res.status(400).json({ error: 'No faculty profile linked to this request.' });
      }
      resolvedFacultyId = fac.id;
    }

    const [facRow] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, resolvedFacultyId)).limit(1);
    if (!facRow) return res.status(404).json({ error: 'Faculty profile not found.' });

    const [created] = await db
      .insert(facultyLeaveRequests)
      .values({
        facultyId: facRow.id,
        userId: facRow.userId ?? actor.id,
        startDate: String(startDate),
        endDate: String(endDate),
        leaveType: String(leaveType || 'CASUAL').toUpperCase(),
        reason: String(reason).trim(),
        status: 'PENDING',
        substituteAssignments: [],
      })
      .returning();

    await writeAdminAudit({
      actor,
      action: 'SUBMIT_FACULTY_LEAVE',
      entityType: 'faculty_leave',
      entityId: created.id,
      summary: `Submitted ${created.leaveType} leave request for ${facRow.fullName} (${created.startDate} to ${created.endDate}).`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create leave error:', err);
    res.status(500).json({ error: 'Failed to submit leave request.' });
  }
});

router.get('/admin/leaves/:id/suggestions', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [leave] = await db.select().from(facultyLeaveRequests).where(eq(facultyLeaveRequests.id, id)).limit(1);
    if (!leave) return res.status(404).json({ error: 'Leave request not found.' });

    const [allEntries, allExams, maps, allOverridesRaw, allBlocks] = await Promise.all([
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(examSchedules),
      loadMaps(),
      db.select().from(calendarDayOverrides),
      db.select().from(academicCalendarBlocks),
    ]);

    const overrides: CalendarDayOverrideRecord[] = allOverridesRaw.map((o) => ({
      id: o.id,
      academicYear: o.academicYear,
      date: o.date,
      kind: o.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY',
      followsDay: isWeekdayCode(o.followsDay) ? o.followsDay : null,
      scope: o.scope === 'DEPARTMENT' || o.scope === 'SEMESTER' ? o.scope : 'COLLEGE',
      semester: o.semester ?? null,
      departmentId: o.departmentId ?? null,
      reason: o.reason ?? null,
    }));

    // Walk every calendar date in [leave.startDate, leave.endDate] and resolve effective teaching days per entry
    const leaveDates: string[] = [];
    if (isValidIsoDate(leave.startDate) && isValidIsoDate(leave.endDate) && leave.startDate <= leave.endDate) {
      let cur = leave.startDate;
      let guard = 0;
      while (cur <= leave.endDate && guard < 60) {
        leaveDates.push(cur);
        cur = addDaysIso(cur, 1);
        guard++;
      }
    }

    const affectedDaySet = new Set<string>();
    const affectedEntries = allEntries.filter((e) => {
      if (e.specificDate || e.facultyId !== leave.facultyId) return false;
      for (const dt of leaveDates) {
        const eff = resolveEffectiveDay(
          dt,
          { semester: e.semester, departmentId: e.departmentId },
          overrides,
          allBlocks
        );
        if (eff.isWorking && eff.effectiveDay === e.dayOfWeek) {
          affectedDaySet.add(eff.effectiveDay);
          return true;
        }
      }
      return false;
    });
    const affectedDays = Array.from(affectedDaySet);

    const activeExamsInWindow = allExams.filter(
      (ex) => ex.status !== 'CANCELLED' && ex.examDate >= leave.startDate && ex.examDate <= leave.endDate
    );

    const suggestions = affectedEntries.map((entry) => {
      const sec = maps.sectionMap.get(entry.sectionId);
      const dept = sec ? maps.deptMap.get(sec.departmentId) : null;

      // Exact time-overlap check across ALL departments, semesters, and Group A/B timings!
      const busyIds = new Set<number>();
      for (const e of allEntries) {
        if (!e.facultyId || e.specificDate) continue;
        if (e.dayOfWeek === entry.dayOfWeek && timesOverlapMinutes(e.startTime, e.endTime, entry.startTime, entry.endTime)) {
          busyIds.add(e.facultyId);
        }
      }
      // Also exclude faculty who are invigilating an exam on the matching weekday during the leave window
      for (const ex of activeExamsInWindow) {
        if (dateToDayCode(ex.examDate) !== entry.dayOfWeek) continue;
        if (!timesOverlapMinutes(ex.startTime, ex.endTime, entry.startTime, entry.endTime)) continue;
        if (ex.invigilatorFacultyId) busyIds.add(ex.invigilatorFacultyId);
        for (const sa of (ex.seatAllocations as Array<{ invigilatorId?: number | null }>) || []) {
          if (sa.invigilatorId) busyIds.add(sa.invigilatorId);
        }
      }

      const candidates = maps.allFaculty
        .filter((f) => f.status === 'ACTIVE' && f.id !== leave.facultyId && !busyIds.has(f.id))
        .map((f) => {
          const currentHours = allEntries
            .filter((e) => !e.specificDate && e.facultyId === f.id)
            .reduce((s, e) => s + e.durationSlots, 0);
          const currentDailyHours = allEntries
            .filter((e) => !e.specificDate && e.facultyId === f.id && e.dayOfWeek === entry.dayOfWeek)
            .reduce((s, e) => s + e.durationSlots, 0);
          const exceedsWeeklyLimit = currentHours + entry.durationSlots > f.maxWeeklyHours;
          const exceedsDailyLimit = currentDailyHours + entry.durationSlots > f.maxDailyHours;
          const teachesSubject = Boolean(entry.subjectId && Array.isArray(f.eligibleSubjectIds) && f.eligibleSubjectIds.includes(entry.subjectId));
          const sameDept = f.departmentId === entry.departmentId;
          const penalty = (exceedsWeeklyLimit ? -40 : 0) + (exceedsDailyLimit ? -40 : 0);
          const score = (teachesSubject ? 60 : 0) + (sameDept ? 25 : 0) + Math.max(0, f.maxWeeklyHours - currentHours) + penalty;
          return {
            facultyId: f.id,
            fullName: f.fullName,
            designation: f.designation,
            departmentCode: maps.deptMap.get(f.departmentId)?.code || '',
            teachesSubject,
            sameDept,
            currentWeeklyHours: currentHours,
            maxWeeklyHours: f.maxWeeklyHours,
            currentDailyHours,
            maxDailyHours: f.maxDailyHours,
            exceedsWeeklyLimit,
            exceedsDailyLimit,
            score,
          };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 6);

      return {
        entryId: entry.id,
        dayOfWeek: entry.dayOfWeek,
        slotIndex: entry.slotIndex,
        startTime: entry.startTime,
        endTime: entry.endTime,
        sectionId: entry.sectionId,
        sectionLabel: sec ? `${dept?.code || ''} Sem ${sec.semester}-${sec.name}`.trim() : `Sec #${entry.sectionId}`,
        subjectTitle: entry.title,
        roomNumber: entry.roomId ? maps.roomMap.get(entry.roomId)?.roomNumber || 'TBA' : 'TBA',
        candidates,
      };
    });

    res.json({ leaveId: leave.id, affectedDays, affectedPeriods: suggestions });
  } catch (err) {
    console.error('Leave substitute suggestions error:', err);
    res.status(500).json({ error: 'Unable to compute substitute suggestions.' });
  }
});

router.patch('/admin/leaves/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { status, reviewNotes, substituteAssignments, overrideReason } = req.body || {};
    if (!['APPROVED', 'REJECTED'].includes(String(status))) {
      return res.status(400).json({ error: 'Status must be APPROVED or REJECTED.' });
    }

    const [leave] = await db.select().from(facultyLeaveRequests).where(eq(facultyLeaveRequests.id, id)).limit(1);
    if (!leave) return res.status(404).json({ error: 'Leave request not found.' });

    const [fac, allEntries, allExams, allFaculty] = await Promise.all([
      db.select().from(facultyProfiles).where(eq(facultyProfiles.id, leave.facultyId)).limit(1).then((r) => r[0]),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(examSchedules),
      db.select().from(facultyProfiles),
    ]);
    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const entryMap = new Map(allEntries.map((e) => [e.id, e]));
    const subs = Array.isArray(substituteAssignments) ? substituteAssignments : [];
    const notifiedSections = new Set<number>();

    if (status === 'APPROVED' && subs.length > 0) {
      // HARD VALIDATION PASS BEFORE WRITING ANY SUBSTITUTION:
      // 1. No faculty time conflicts across ALL sections/semesters/departments/Group A & B/exams/duplicate subs
      // 2. Enforce daily & weekly hour caps (require overrideReason if exceeded)
      const activeExamsInWindow = allExams.filter(
        (ex) => ex.status !== 'CANCELLED' && ex.examDate >= leave.startDate && ex.examDate <= leave.endDate
      );
      const plannedSubs: Array<{ entry: typeof allEntries[number]; subFac: typeof allFaculty[number] }> = [];
      const workloadIssues: string[] = [];

      for (const s of subs) {
        const entryId = Number(s.entryId);
        const subFacultyId = Number(s.substituteFacultyId);
        if (!entryId || !subFacultyId) continue;

        const entry = entryMap.get(entryId);
        const subFac = facMap.get(subFacultyId);
        if (!entry || !subFac) continue;

        // Check clash with existing regular classes across ALL sections & Group A/B
        const classClash = allEntries.find(
          (e) =>
            e.id !== entry.id &&
            !e.specificDate &&
            e.facultyId === subFac.id &&
            e.dayOfWeek === entry.dayOfWeek &&
            timesOverlapMinutes(e.startTime, e.endTime, entry.startTime, entry.endTime)
        );
        if (classClash) {
          return res.status(409).json({
            error: `Substitute clash: ${subFac.fullName} is already teaching "${classClash.title}" on ${classClash.dayOfWeek} (${classClash.startTime}–${classClash.endTime}).`,
            overridable: false,
          });
        }

        // Check clash with another substitute assignment in the same approval batch
        const batchClash = plannedSubs.find(
          (p) =>
            p.subFac.id === subFac.id &&
            p.entry.dayOfWeek === entry.dayOfWeek &&
            timesOverlapMinutes(p.entry.startTime, p.entry.endTime, entry.startTime, entry.endTime)
        );
        if (batchClash) {
          return res.status(409).json({
            error: `Substitute clash: ${subFac.fullName} cannot cover two overlapping classes on ${entry.dayOfWeek} (${entry.startTime}–${entry.endTime}).`,
            overridable: false,
          });
        }

        // Check clash with exam invigilation during the leave window
        for (const ex of activeExamsInWindow) {
          if (dateToDayCode(ex.examDate) !== entry.dayOfWeek) continue;
          if (!timesOverlapMinutes(ex.startTime, ex.endTime, entry.startTime, entry.endTime)) continue;
          const invIds = new Set<number>([
            ...(ex.invigilatorFacultyId ? [ex.invigilatorFacultyId] : []),
            ...((ex.seatAllocations as Array<{ invigilatorId?: number | null }>) || [])
              .map((sa) => Number(sa.invigilatorId))
              .filter(Boolean),
          ]);
          if (invIds.has(subFac.id)) {
            return res.status(409).json({
              error: `Substitute clash: ${subFac.fullName} is invigilating exam "${ex.title}" on ${ex.examDate} (${ex.startTime}–${ex.endTime}).`,
              overridable: false,
            });
          }
        }

        // Check daily & weekly hour caps for substitute faculty
        const baseWeekly = allEntries
          .filter((e) => !e.specificDate && e.facultyId === subFac.id)
          .reduce((acc, e) => acc + e.durationSlots, 0);
        const batchWeekly = plannedSubs
          .filter((p) => p.subFac.id === subFac.id)
          .reduce((acc, p) => acc + p.entry.durationSlots, 0);
        if (baseWeekly + batchWeekly + entry.durationSlots > subFac.maxWeeklyHours) {
          workloadIssues.push(
            `${subFac.fullName} would reach ${baseWeekly + batchWeekly + entry.durationSlots}/${subFac.maxWeeklyHours} weekly hours.`
          );
        }

        const baseDaily = allEntries
          .filter((e) => !e.specificDate && e.facultyId === subFac.id && e.dayOfWeek === entry.dayOfWeek)
          .reduce((acc, e) => acc + e.durationSlots, 0);
        const batchDaily = plannedSubs
          .filter((p) => p.subFac.id === subFac.id && p.entry.dayOfWeek === entry.dayOfWeek)
          .reduce((acc, p) => acc + p.entry.durationSlots, 0);
        if (baseDaily + batchDaily + entry.durationSlots > subFac.maxDailyHours) {
          workloadIssues.push(
            `${subFac.fullName} would reach ${baseDaily + batchDaily + entry.durationSlots}/${subFac.maxDailyHours} hours on ${entry.dayOfWeek}.`
          );
        }

        plannedSubs.push({ entry, subFac });
      }

      const reasonText = typeof overrideReason === 'string' ? overrideReason.trim() : '';
      if (workloadIssues.length > 0 && reasonText.length < 5) {
        return res.status(409).json({
          error: `Substitution exceeds faculty hour limit: ${workloadIssues[0]} Provide an admin override reason to proceed.`,
          workloadViolations: workloadIssues,
          requiresOverride: true,
        });
      }

      if (workloadIssues.length > 0) {
        await writeAdminAudit({
          actor: req.authUser,
          action: 'SUBSTITUTION_WORKLOAD_OVERRIDE',
          entityType: 'faculty_leave',
          entityId: leave.id,
          afterState: { workloadIssues, overrideReason: reasonText },
          summary: `Admin override on leave #${leave.id} substitution: ${workloadIssues.join('; ')} Reason: ${reasonText}`,
        });
      }

      for (const { entry, subFac } of plannedSubs) {
        await db
          .update(timetableEntries)
          .set({
            facultyId: subFac.id,
            entryType: 'SUBSTITUTION',
            substitutionReason: `Substituting for ${fac?.fullName || 'Faculty'} (${leave.startDate} to ${leave.endDate})`,
            updatedBy: req.authUser!.id,
            updatedAt: new Date(),
          })
          .where(eq(timetableEntries.id, entry.id));

        if (!notifiedSections.has(entry.sectionId)) {
          notifiedSections.add(entry.sectionId);
          await db.insert(notifications).values({
            targetSectionId: entry.sectionId,
            targetDepartmentId: entry.departmentId,
            category: 'SUBSTITUTION',
            priority: 'HIGH',
            title: `Substitute Faculty Assigned: ${entry.title}`,
            message: `${subFac.fullName} will handle ${entry.title} (${entry.dayOfWeek} ${entry.startTime}–${entry.endTime}) during ${fac?.fullName || 'faculty'}'s approved leave (${leave.startDate} to ${leave.endDate}).`,
            metadata: { requiresAck: true, leaveId: leave.id, entryId: entry.id },
            createdBy: req.authUser!.id,
            isDemo: false,
          });
        }

        if (subFac.userId) {
          await db.insert(notifications).values({
            userId: subFac.userId,
            category: 'SUBSTITUTION',
            priority: 'HIGH',
            title: `Substitute Assignment: ${entry.title}`,
            message: `You have been assigned as substitute for ${fac?.fullName || 'Faculty'} on ${entry.dayOfWeek} ${entry.startTime}–${entry.endTime} (${leave.startDate} to ${leave.endDate}).`,
            createdBy: req.authUser!.id,
            isDemo: false,
          });
        }
      }
    }

    const [updated] = await db
      .update(facultyLeaveRequests)
      .set({
        status,
        reviewNotes: reviewNotes ? String(reviewNotes).trim() : null,
        substituteAssignments: status === 'APPROVED' ? subs : [],
        reviewedBy: req.authUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(facultyLeaveRequests.id, id))
      .returning();

    if (leave.userId) {
      await db.insert(notifications).values({
        userId: leave.userId,
        category: 'OFFICIAL_NOTICE',
        priority: status === 'APPROVED' ? 'NORMAL' : 'HIGH',
        title: `Leave Request ${status === 'APPROVED' ? 'Approved' : 'Rejected'}`,
        message: `Your leave request (${leave.startDate} to ${leave.endDate}) was ${status.toLowerCase()}${reviewNotes ? `: ${reviewNotes}` : ''}.`,
        createdBy: req.authUser!.id,
        isDemo: false,
      });
    }

    await writeAdminAudit({
      actor: req.authUser,
      action: status === 'APPROVED' ? 'APPROVE_FACULTY_LEAVE' : 'REJECT_FACULTY_LEAVE',
      entityType: 'faculty_leave',
      entityId: id,
      summary: `${status === 'APPROVED' ? 'Approved' : 'Rejected'} leave for ${fac?.fullName || 'Faculty'} (${leave.startDate}–${leave.endDate}) with ${subs.length} substitute assignment(s).`,
    });

    res.json(updated);
  } catch (err) {
    console.error('Review leave error:', err);
    res.status(500).json({ error: 'Unable to update leave request.' });
  }
});

// ============================================================================
// 4. ACADEMIC SETUP (YEARS, SEMESTERS, TIMINGS, HOLIDAYS & EXAM WEEKS)
// ============================================================================

router.get('/calendar-blocks', requireAuth, async (_req, res: Response) => {
  try {
    const [blocks, allDepts] = await Promise.all([
      db.select().from(academicCalendarBlocks).orderBy(academicCalendarBlocks.startDate),
      db.select().from(departments),
    ]);
    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));
    res.json(
      blocks.map((b) => ({
        ...b,
        departmentCode: b.departmentId ? deptMap.get(b.departmentId) || null : null,
      }))
    );
  } catch (err) {
    console.error('Get calendar blocks error:', err);
    res.status(500).json({ error: 'Unable to load academic calendar blocks.' });
  }
});

router.get('/admin/academic-setup', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [years, timings, blocks, allSections, allDepts, schedulingSettings] = await Promise.all([
      db.select().from(academicYears).orderBy(desc(academicYears.createdAt)),
      db.select().from(timingConfigs),
      db.select().from(academicCalendarBlocks).orderBy(academicCalendarBlocks.startDate),
      db.select().from(sections),
      db.select().from(departments),
      getSchedulingBuildingSettings(),
    ]);
    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));

    const semestersSummary = [1, 2, 3, 4, 5, 6, 7, 8].map((sem) => {
      const semSections = allSections.filter((s) => s.semester === sem);
      return {
        semester: sem,
        timingGroup: sem <= 2 ? 'A' : 'B',
        sectionCount: semSections.length,
        totalStudents: semSections.reduce((sum, s) => sum + s.studentCount, 0),
      };
    });

    res.json({
      academicYears: years,
      semestersSummary,
      timings,
      schedulingSettings,
      calendarBlocks: blocks.map((b) => ({
        ...b,
        departmentCode: b.departmentId ? deptMap.get(b.departmentId) || null : null,
      })),
    });
  } catch (err) {
    console.error('Academic setup fetch error:', err);
    res.status(500).json({ error: 'Unable to load academic setup.' });
  }
});

router.post('/admin/academic-years', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { label, startDate, endDate, isCurrent, currentTerm } = req.body || {};
    if (!label?.trim() || !startDate || !endDate) {
      return res.status(400).json({ error: 'Label, start date, and end date are required.' });
    }
    const safeTerm = String(currentTerm || 'ODD').trim().toUpperCase() === 'EVEN' ? 'EVEN' : 'ODD';
    if (isCurrent) {
      await db.update(academicYears).set({ isCurrent: false });
    }
    const [created] = await db
      .insert(academicYears)
      .values({
        label: String(label).trim(),
        startDate: String(startDate),
        endDate: String(endDate),
        currentTerm: safeTerm,
        isCurrent: Boolean(isCurrent),
      })
      .returning();

    await writeAdminAudit({
      actor: req.authUser,
      action: 'CREATE_ACADEMIC_YEAR',
      entityType: 'academic_year',
      entityId: created.id,
      summary: `Created academic year ${created.label} (${created.startDate} to ${created.endDate}, ${created.currentTerm} term).`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create academic year error:', err);
    res.status(400).json({ error: 'Failed to create academic year. Ensure label is unique.' });
  }
});

router.patch('/admin/academic-years/:id', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { label, startDate, endDate, isCurrent, currentTerm } = req.body || {};
    const safeTerm =
      currentTerm !== undefined
        ? String(currentTerm).trim().toUpperCase() === 'EVEN'
          ? 'EVEN'
          : 'ODD'
        : undefined;
    if (isCurrent) {
      await db.update(academicYears).set({ isCurrent: false });
    }
    const [updated] = await db
      .update(academicYears)
      .set({
        ...(label ? { label: String(label).trim() } : {}),
        ...(startDate ? { startDate: String(startDate) } : {}),
        ...(endDate ? { endDate: String(endDate) } : {}),
        ...(safeTerm !== undefined ? { currentTerm: safeTerm } : {}),
        ...(isCurrent !== undefined ? { isCurrent: Boolean(isCurrent) } : {}),
      })
      .where(eq(academicYears.id, id))
      .returning();
    if (!updated) return res.status(404).json({ error: 'Academic year not found.' });

    await writeAdminAudit({
      actor: req.authUser,
      action: 'UPDATE_ACADEMIC_YEAR',
      entityType: 'academic_year',
      entityId: id,
      summary: `Updated academic year ${updated.label} (${updated.currentTerm} term)${updated.isCurrent ? ' (set as current)' : ''}.`,
    });

    res.json(updated);
  } catch (err) {
    console.error('Update academic year error:', err);
    res.status(500).json({ error: 'Unable to update academic year.' });
  }
});

router.post('/admin/calendar-blocks', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { academicYear, title, blockType, startDate, endDate, departmentId, description } = req.body || {};
    if (!title?.trim() || !startDate || !endDate) {
      return res.status(400).json({ error: 'Title, start date, and end date are required.' });
    }
    if (String(endDate) < String(startDate)) {
      return res.status(400).json({ error: 'End date must be on or after start date.' });
    }

    const safeType = ['HOLIDAY', 'EXAM_WEEK', 'EVENT_BLOCK'].includes(String(blockType))
      ? String(blockType)
      : 'HOLIDAY';

    const [created] = await db
      .insert(academicCalendarBlocks)
      .values({
        academicYear: String(academicYear || '2026-27'),
        title: String(title).trim(),
        blockType: safeType,
        startDate: String(startDate),
        endDate: String(endDate),
        departmentId: departmentId ? Number(departmentId) : null,
        affectsAll: !departmentId,
        description: description ? String(description).trim() : '',
        createdBy: req.authUser!.id,
      })
      .returning();

    // Also mirror into official events so Academic Calendar automatically displays & blocks these dates
    await db.insert(events).values({
      title: `${safeType === 'EXAM_WEEK' ? '[Exam Week] ' : ''}${created.title}`,
      description:
        created.description ||
        `${safeType === 'HOLIDAY' ? 'Official VVCE Holiday' : 'Scheduled Examination Period'} (${created.startDate} to ${created.endDate}). Regular classes blocked automatically.`,
      organizer: 'VVCE Office of the Principal / Academic Council',
      category: safeType === 'EXAM_WEEK' ? 'EXAM' : 'HOLIDAY',
      eventDate: created.startDate,
      startTime: '08:00',
      endTime: '17:00',
      venue: 'VVCE Campus, Mysuru',
      targetAudience: created.departmentId ? 'DEPARTMENT' : 'COLLEGE_WIDE',
      departmentId: created.departmentId,
      status: 'UPCOMING',
      showOnTimetable: true,
      createdBy: req.authUser!.id,
      isDemo: false,
    });

    await writeAdminAudit({
      actor: req.authUser,
      action: 'CREATE_CALENDAR_BLOCK',
      entityType: 'academic_calendar_block',
      entityId: created.id,
      summary: `Blocked academic calendar dates (${created.startDate} to ${created.endDate}) for ${created.blockType}: "${created.title}".`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create calendar block error:', err);
    res.status(500).json({ error: 'Failed to create calendar block.' });
  }
});

router.delete('/admin/calendar-blocks/:id', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [deleted] = await db.delete(academicCalendarBlocks).where(eq(academicCalendarBlocks.id, id)).returning();
    if (!deleted) return res.status(404).json({ error: 'Calendar block not found.' });

    await writeAdminAudit({
      actor: req.authUser,
      action: 'DELETE_CALENDAR_BLOCK',
      entityType: 'academic_calendar_block',
      entityId: id,
      summary: `Removed ${deleted.blockType} calendar block: "${deleted.title}" (${deleted.startDate} to ${deleted.endDate}).`,
    });

    res.json({ deleted: true });
  } catch (err) {
    console.error('Delete calendar block error:', err);
    res.status(500).json({ error: 'Failed to delete calendar block.' });
  }
});

// ============================================================================
// 5. ANNOUNCEMENTS BROADCASTER (TARGETING + SCHEDULING + EXPIRY + READ STATS)
// ============================================================================

router.get('/admin/announcements', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [allNotices, allUsers, allDepts, allSections, allAcks] = await Promise.all([
      db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(60),
      db
        .select({
          id: users.id,
          role: users.role,
          departmentId: users.departmentId,
          semester: users.semester,
          sectionId: users.sectionId,
          active: users.active,
          preferences: users.preferences,
        })
        .from(users),
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(notificationAcknowledgments),
    ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));
    const activeUsers = allUsers.filter((u) => u.active);
    const now = Date.now();

    const broadcasts = allNotices
      .filter((n) => n.userId === null)
      .map((n) => {
        const meta = (n.metadata as Record<string, unknown>) || {};
        const targetSemester = meta.targetSemester ? Number(meta.targetSemester) : null;
        const scheduledFor = typeof meta.scheduledFor === 'string' && meta.scheduledFor ? meta.scheduledFor : null;
        const expiresAt = typeof meta.expiresAt === 'string' && meta.expiresAt ? meta.expiresAt : null;

        const recipients = activeUsers.filter((u) => {
          if (n.targetRole && u.role !== n.targetRole) return false;
          if (n.targetDepartmentId && u.departmentId !== n.targetDepartmentId) return false;
          if (targetSemester && u.semester !== targetSemester) return false;
          if (n.targetSectionId && u.sectionId !== n.targetSectionId) return false;
          return true;
        });

        let readCount = 0;
        for (const r of recipients) {
          const readIds = Array.isArray(r.preferences?.readNotificationIds) ? r.preferences.readNotificationIds : [];
          if (readIds.includes(n.id)) readCount++;
        }
        const ackCount = allAcks.filter((a) => a.notificationId === n.id).length;

        let deliveryStatus: 'ACTIVE' | 'SCHEDULED' | 'EXPIRED' = 'ACTIVE';
        if (scheduledFor && new Date(scheduledFor).getTime() > now) deliveryStatus = 'SCHEDULED';
        else if (expiresAt && new Date(expiresAt).getTime() < now) deliveryStatus = 'EXPIRED';

        const sec = n.targetSectionId ? secMap.get(n.targetSectionId) : null;
        return {
          id: n.id,
          title: n.title,
          message: n.message,
          category: n.category,
          priority: n.priority,
          targetRole: n.targetRole,
          targetDepartmentId: n.targetDepartmentId,
          targetDepartmentCode: n.targetDepartmentId ? deptMap.get(n.targetDepartmentId) || null : null,
          targetSemester,
          targetSectionId: n.targetSectionId,
          targetSectionLabel: sec ? `Sem ${sec.semester}-${sec.name}` : null,
          scheduledFor,
          expiresAt,
          deliveryStatus,
          totalRecipients: recipients.length,
          readCount,
          unreadCount: Math.max(0, recipients.length - readCount),
          ackCount,
          createdAt: n.createdAt,
        };
      });

    res.json(broadcasts);
  } catch (err) {
    console.error('Admin announcements error:', err);
    res.status(500).json({ error: 'Unable to load announcement broadcasts.' });
  }
});

router.post('/admin/announcements', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const {
      title,
      message,
      category,
      priority,
      targetRole,
      targetDepartmentId,
      targetSemester,
      targetSectionId,
      scheduledFor,
      expiresAt,
      requiresAck,
    } = req.body || {};

    if (!title?.trim() || !message?.trim()) {
      return res.status(400).json({ error: 'Announcement title and message are required.' });
    }

    const safePriority = ['NORMAL', 'URGENT', 'HIGH', 'LOW'].includes(String(priority))
      ? String(priority)
      : 'NORMAL';

    const metadata: Record<string, unknown> = {
      ...(targetSemester ? { targetSemester: Number(targetSemester) } : {}),
      ...(scheduledFor ? { scheduledFor: String(scheduledFor) } : {}),
      ...(expiresAt ? { expiresAt: String(expiresAt) } : {}),
      ...(requiresAck ? { requiresAck: true } : {}),
      broadcastedBy: req.authUser!.fullName,
    };

    const [created] = await db
      .insert(notifications)
      .values({
        title: String(title).trim(),
        message: String(message).trim(),
        category: String(category || 'OFFICIAL_NOTICE'),
        priority: safePriority,
        targetRole: targetRole ? String(targetRole) : null,
        targetDepartmentId: targetDepartmentId ? Number(targetDepartmentId) : null,
        targetSectionId: targetSectionId ? Number(targetSectionId) : null,
        metadata,
        createdBy: req.authUser!.id,
        isDemo: false,
      })
      .returning();

    await writeAdminAudit({
      actor: req.authUser,
      action: 'BROADCAST_ANNOUNCEMENT',
      entityType: 'notification',
      entityId: created.id,
      summary: `Broadcasted ${safePriority} announcement "${created.title}"${scheduledFor ? ` (scheduled for ${scheduledFor})` : ''}.`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Broadcast announcement error:', err);
    res.status(500).json({ error: 'Failed to broadcast announcement.' });
  }
});

// ============================================================================
// 6. REPORTS & ANALYTICS (WORKLOAD, ROOM UTIL, FREE PERIODS, EVENTS)
// ============================================================================

router.get('/admin/reports', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const deptFilter = req.query.departmentId ? Number(req.query.departmentId) : null;
    const startDate = typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : null;
    const endDate = typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : null;

    const [
      allDepts,
      allSections,
      allFaculty,
      allRooms,
      allEntries,
      allEvents,
      allRegs,
      allClaims,
    ] = await Promise.all([
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(facultyProfiles),
      db.select().from(rooms),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(events),
      db.select().from(eventRegistrations),
      db.select().from(eventParticipationClaims),
    ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));

    const scopedFaculty = deptFilter ? allFaculty.filter((f) => f.departmentId === deptFilter) : allFaculty;
    const scopedRooms = deptFilter ? allRooms.filter((r) => !r.departmentId || r.departmentId === deptFilter) : allRooms;
    const scopedDepts = deptFilter ? allDepts.filter((d) => d.id === deptFilter) : allDepts.filter((d) => d.active);
    const scopedSections = deptFilter ? allSections.filter((s) => s.departmentId === deptFilter) : allSections;

    // 1. Faculty Workload Report
    const facultyWorkload = scopedFaculty.map((f) => {
      const myEntries = allEntries.filter((e) => e.facultyId === f.id);
      const allocatedHours = myEntries.reduce((s, e) => s + e.durationSlots, 0);
      const labHours = myEntries.filter((e) => e.entryType === 'LAB').reduce((s, e) => s + e.durationSlots, 0);
      const theoryHours = allocatedHours - labHours;
      const utilPct = f.maxWeeklyHours > 0 ? Math.round((allocatedHours / f.maxWeeklyHours) * 100) : 0;
      return {
        facultyId: f.id,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        departmentCode: deptMap.get(f.departmentId)?.code || '',
        designation: f.designation,
        theoryHours,
        labHours,
        allocatedHours,
        maxWeeklyHours: f.maxWeeklyHours,
        utilizationPct: utilPct,
        status: allocatedHours > f.maxWeeklyHours ? 'OVERLOADED' : utilPct < 45 ? 'UNDERUTILIZED' : 'BALANCED',
      };
    });

    // 2. Room & Lab Utilization Report (36 teaching slots per week baseline)
    const roomUtilization = scopedRooms.map((r) => {
      const usedEntries = allEntries.filter((e) => e.roomId === r.id);
      const usedHours = usedEntries.reduce((s, e) => s + e.durationSlots, 0);
      const utilizationPct = Math.min(100, Math.round((usedHours / 36) * 100));
      return {
        roomId: r.id,
        roomNumber: r.roomNumber,
        building: r.building,
        roomType: r.roomType,
        capacity: r.capacity,
        usedHours,
        freeHours: Math.max(0, 36 - usedHours),
        utilizationPct,
      };
    });

    // 3. Department-wise Free Periods Report
    const departmentFreePeriods = scopedDepts.map((d) => {
      const deptSecs = scopedSections.filter((s) => s.departmentId === d.id);
      const totalWeeklyCapacitySlots = deptSecs.length * 33; // ~33 teaching periods/week per section
      const scheduledSlots = allEntries
        .filter((e) => e.departmentId === d.id && !e.labBatch)
        .reduce((s, e) => s + e.durationSlots, 0);
      const labBlocks = Math.ceil(
        allEntries.filter((e) => e.departmentId === d.id && Boolean(e.labBatch)).reduce((s, e) => s + e.durationSlots, 0) / 2
      );
      const occupied = scheduledSlots + labBlocks;
      const freePeriods = Math.max(0, totalWeeklyCapacitySlots - occupied);
      return {
        departmentId: d.id,
        departmentCode: d.code,
        departmentName: d.name,
        sections: deptSecs.length,
        scheduledPeriods: occupied,
        freePeriods,
        avgFreePerSection: deptSecs.length > 0 ? Math.round((freePeriods / deptSecs.length) * 10) / 10 : 0,
      };
    });

    // 4. Event Participation Report
    const filteredEvents = allEvents.filter((e) => {
      if (startDate && e.eventDate < startDate) return false;
      if (endDate && e.eventDate > endDate) return false;
      if (deptFilter && e.departmentId && e.departmentId !== deptFilter) return false;
      return true;
    });

    const eventParticipation = filteredEvents.map((e) => {
      const regs = allRegs.filter((r) => r.eventId === e.id && r.registered).length;
      const bookmarks = allRegs.filter((r) => r.eventId === e.id && r.saved).length;
      const claims = allClaims.filter((c) => c.eventName.toLowerCase() === e.title.toLowerCase()).length;
      return {
        eventId: e.id,
        title: e.title,
        category: e.category,
        eventDate: e.eventDate,
        venue: e.venue,
        status: e.status,
        registrations: regs,
        bookmarks,
        claimsCount: claims,
      };
    });

    res.json({
      generatedAt: new Date().toISOString(),
      filters: { departmentId: deptFilter, startDate, endDate },
      summary: {
        totalFaculty: facultyWorkload.length,
        overloadedFaculty: facultyWorkload.filter((f) => f.status === 'OVERLOADED').length,
        avgRoomUtilizationPct:
          roomUtilization.length > 0
            ? Math.round(roomUtilization.reduce((s, r) => s + r.utilizationPct, 0) / roomUtilization.length)
            : 0,
        totalEvents: eventParticipation.length,
        totalRegistrations: eventParticipation.reduce((s, e) => s + e.registrations, 0),
        totalClaims: allClaims.length,
      },
      facultyWorkload,
      roomUtilization,
      departmentFreePeriods,
      eventParticipation,
    });
  } catch (err) {
    console.error('Admin reports error:', err);
    res.status(500).json({ error: 'Unable to generate campus reports.' });
  }
});

// ============================================================================
// 9. ROLES & PERMISSIONS MATRIX
// ============================================================================

const DEFAULT_PERMISSIONS_MATRIX: Record<
  UserRole,
  { label: string; view: boolean; edit: boolean; approve: boolean; export: boolean; modules: string[] }
> = {
  SUPER_ADMIN: {
    label: 'Super Admin',
    view: true,
    edit: true,
    approve: true,
    export: true,
    modules: ['All Campus Modules', 'Roles & Permissions', 'Backup & Data Health', 'Audit Logs'],
  },
  COLLEGE_ADMIN: {
    label: 'College Admin',
    view: true,
    edit: true,
    approve: true,
    export: true,
    modules: ['Users', 'Timetable & Auto Scheduler', 'Academic Setup', 'Reports', 'Broadcasts'],
  },
  DEAN: {
    label: 'Dean',
    view: true,
    edit: true,
    approve: true,
    export: true,
    modules: ['Academic Oversight', 'Faculty Workload', 'Approvals', 'Reports', 'Audit Logs'],
  },
  DEPT_ADMIN: {
    label: 'Department Admin',
    view: true,
    edit: true,
    approve: true,
    export: true,
    modules: ['Dept Users', 'Dept Subjects & Rooms', 'Auto Scheduler', 'Requests'],
  },
  HOD: {
    label: 'Head of Department (HOD)',
    view: true,
    edit: true,
    approve: true,
    export: true,
    modules: ['Dept Faculty & Workload', 'Timetable', 'Leave & Substitutes', 'Approvals'],
  },
  FACULTY: {
    label: 'Faculty',
    view: true,
    edit: false,
    approve: true,
    export: true,
    modules: ['Personal Timetable', 'My Students & Mentoring', 'Event Claims Review', 'Leave Requests'],
  },
  NON_FACULTY: {
    label: 'Non-Faculty Staff',
    view: true,
    edit: false,
    approve: false,
    export: false,
    modules: ['My Profile', 'Notices & Broadcasts', 'Academic Calendar', 'Own Requests'],
  },
  CR: {
    label: 'Class Representative (CR)',
    view: true,
    edit: false,
    approve: false,
    export: true,
    modules: ['Section Timetable', 'Room Change Proposals', 'Free Time Finder', 'Class Requests'],
  },
  STUDENT: {
    label: 'Student',
    view: true,
    edit: false,
    approve: false,
    export: false,
    modules: ['My Timetable', 'Free Time Finder', 'Personal Calendar', 'Events & Claims'],
  },
};

router.get('/admin/permissions-matrix', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [row] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'roles_permissions_matrix'))
      .limit(1);
    const matrix = (row?.value?.matrix as typeof DEFAULT_PERMISSIONS_MATRIX | undefined) || DEFAULT_PERMISSIONS_MATRIX;
    res.json({
      matrix,
      updatedAt: row?.updatedAt || null,
    });
  } catch (err) {
    console.error('Get permissions matrix error:', err);
    res.status(500).json({ error: 'Unable to load roles & permissions matrix.' });
  }
});

router.put('/admin/permissions-matrix', requireAuth, requireRoles(...SUPER_ADMIN_ONLY), async (req: AuthRequest, res: Response) => {
  try {
    const { matrix } = req.body || {};
    if (!matrix || typeof matrix !== 'object') {
      return res.status(400).json({ error: 'Valid permissions matrix object is required.' });
    }

    // Never allow locking out SUPER_ADMIN
    const sanitized: Record<string, unknown> = { ...DEFAULT_PERMISSIONS_MATRIX };
    for (const roleKey of Object.keys(DEFAULT_PERMISSIONS_MATRIX) as UserRole[]) {
      const incoming = (matrix as Record<string, Record<string, unknown>>)[roleKey];
      if (!incoming) continue;
      if (roleKey === 'SUPER_ADMIN') {
        sanitized[roleKey] = DEFAULT_PERMISSIONS_MATRIX.SUPER_ADMIN;
      } else {
        sanitized[roleKey] = {
          label: DEFAULT_PERMISSIONS_MATRIX[roleKey].label,
          view: Boolean(incoming.view),
          edit: Boolean(incoming.edit),
          approve: Boolean(incoming.approve),
          export: Boolean(incoming.export),
          modules: Array.isArray(incoming.modules)
            ? incoming.modules.map(String)
            : DEFAULT_PERMISSIONS_MATRIX[roleKey].modules,
        };
      }
    }

    const [existing] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'roles_permissions_matrix'))
      .limit(1);

    if (existing) {
      await db
        .update(campusSettings)
        .set({ value: { matrix: sanitized }, updatedBy: req.authUser!.id, updatedAt: new Date() })
        .where(eq(campusSettings.id, existing.id));
    } else {
      await db.insert(campusSettings).values({
        key: 'roles_permissions_matrix',
        value: { matrix: sanitized },
        updatedBy: req.authUser!.id,
      });
    }

    await writeAdminAudit({
      actor: req.authUser,
      action: 'UPDATE_PERMISSIONS_MATRIX',
      entityType: 'campus_settings',
      entityId: 'roles_permissions_matrix',
      summary: 'Updated VVCE institutional Roles & Permissions matrix.',
    });

    res.json({ matrix: sanitized, updatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('Update permissions matrix error:', err);
    res.status(500).json({ error: 'Failed to save permissions matrix.' });
  }
});

// ============================================================================
// 10. BACKUP & DATA HEALTH (SUPER ADMIN)
// ============================================================================

router.get('/admin/data-health', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [
      allSubjects,
      allFaculty,
      allAssignments,
      allSections,
      allRooms,
      allEntries,
      allDepts,
      backupSettingRows,
    ] = await Promise.all([
      db.select().from(subjects),
      db.select().from(facultyProfiles),
      db.select().from(facultyAssignments),
      db.select().from(sections),
      db.select().from(rooms),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(departments),
      db.select().from(campusSettings).where(eq(campusSettings.key, 'last_campus_backup')).limit(1),
    ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));

    // 1. Subjects with no faculty assigned (neither in facultyAssignments nor in timetableEntries nor eligibleSubjectIds)
    const assignedSubjectIds = new Set([
      ...allAssignments.map((a) => a.subjectId),
      ...allEntries.map((e) => e.subjectId).filter((x): x is number => x !== null),
    ]);
    const eligibleSubjectIds = new Set(allFaculty.flatMap((f) => f.eligibleSubjectIds || []));

    const subjectsWithoutFaculty = allSubjects
      .filter((s) => !assignedSubjectIds.has(s.id))
      .map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        semester: s.semester,
        departmentCode: deptMap.get(s.departmentId) || '',
        hasEligibleFaculty: eligibleSubjectIds.has(s.id),
      }));

    // 2. Sections with missing weekly hours compared to curriculum subjects
    const sectionsMissingHours = allSections
      .map((sec) => {
        const curriculumSubjects = allSubjects.filter(
          (s) => s.departmentId === sec.departmentId && s.semester === sec.semester
        );
        const requiredHours = curriculumSubjects.reduce(
          (sum, s) => sum + s.weeklyTheoryHours + s.weeklyLabHours + s.weeklyTutorialHours,
          0
        );
        const secEntries = allEntries.filter((e) => e.sectionId === sec.id);
        const nonBatchHours = secEntries.filter((e) => !e.labBatch).reduce((s, e) => s + e.durationSlots, 0);
        const batchHours = Math.ceil(
          secEntries.filter((e) => Boolean(e.labBatch)).reduce((s, e) => s + e.durationSlots, 0) /
            Math.max(1, (sec.labBatches || ['B1', 'B2']).length)
        );
        const scheduledHours = nonBatchHours + batchHours;
        const missingHours = Math.max(0, requiredHours - scheduledHours);
        return {
          sectionId: sec.id,
          sectionLabel: `${deptMap.get(sec.departmentId) || ''} Sem ${sec.semester}-${sec.name}`.trim(),
          requiredHours,
          scheduledHours,
          missingHours,
        };
      })
      .filter((x) => x.missingHours > 0);

    // 3. Rooms never used in published timetable
    const usedRoomIds = new Set(allEntries.map((e) => e.roomId).filter((x): x is number => x !== null));
    const unusedRooms = allRooms
      .filter((r) => r.active && !usedRoomIds.has(r.id))
      .map((r) => ({
        id: r.id,
        roomNumber: r.roomNumber,
        building: r.building,
        roomType: r.roomType,
        capacity: r.capacity,
      }));

    const totalIssues = subjectsWithoutFaculty.length + sectionsMissingHours.length + unusedRooms.length;
    const healthScore = Math.max(0, Math.min(100, 100 - subjectsWithoutFaculty.length * 5 - sectionsMissingHours.length * 6 - unusedRooms.length * 2));

    const lastBackup = backupSettingRows[0]?.value || null;

    res.json({
      healthScore,
      totalIssues,
      counts: {
        subjects: allSubjects.length,
        sections: allSections.length,
        rooms: allRooms.length,
        timetableEntries: allEntries.length,
      },
      subjectsWithoutFaculty,
      sectionsMissingHours,
      unusedRooms,
      lastBackup,
    });
  } catch (err) {
    console.error('Data health check error:', err);
    res.status(500).json({ error: 'Unable to run data health check.' });
  }
});

router.post('/admin/backup', requireAuth, requireRoles(...SUPER_ADMIN_ONLY), async (req: AuthRequest, res: Response) => {
  try {
    const [
      allDepts,
      allYears,
      allSections,
      allSubjects,
      allFaculty,
      allRooms,
      allTimings,
      allEntries,
      allVersions,
      allBlocks,
      allBookings,
    ] = await Promise.all([
      db.select().from(departments),
      db.select().from(academicYears),
      db.select().from(sections),
      db.select().from(subjects),
      db.select().from(facultyProfiles),
      db.select().from(rooms),
      db.select().from(timingConfigs),
      db.select().from(timetableEntries),
      db.select().from(timetableVersions),
      db.select().from(academicCalendarBlocks),
      db.select().from(roomBookings),
    ]);

    const backedUpAt = new Date().toISOString();
    const meta = {
      backedUpAt,
      backedUpBy: req.authUser!.fullName,
      backedUpByEmail: req.authUser!.email,
      format: req.body?.format === 'EXCEL' ? 'EXCEL' : 'JSON',
      totalEntries: allEntries.length,
    };

    const [existing] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'last_campus_backup'))
      .limit(1);

    if (existing) {
      await db
        .update(campusSettings)
        .set({ value: meta, updatedBy: req.authUser!.id, updatedAt: new Date() })
        .where(eq(campusSettings.id, existing.id));
    } else {
      await db.insert(campusSettings).values({
        key: 'last_campus_backup',
        value: meta,
        updatedBy: req.authUser!.id,
      });
    }

    await writeAdminAudit({
      actor: req.authUser,
      action: 'EXPORT_CAMPUS_BACKUP',
      entityType: 'backup',
      entityId: meta.format,
      summary: `Generated ${meta.format} backup of VVCE timetable & academic data (${allEntries.length} slots, ${allSubjects.length} subjects, ${allRooms.length} rooms).`,
    });

    res.json({
      meta,
      institution: 'Vidyavardhaka College of Engineering (VVCE), Mysuru',
      data: {
        departments: allDepts,
        academicYears: allYears,
        sections: allSections,
        subjects: allSubjects,
        faculty: allFaculty,
        rooms: allRooms,
        timings: allTimings,
        timetableEntries: allEntries,
        timetableVersions: allVersions,
        calendarBlocks: allBlocks,
        roomBookings: allBookings,
      },
    });
  } catch (err) {
    console.error('Campus backup error:', err);
    res.status(500).json({ error: 'Failed to generate campus backup.' });
  }
});

// ============================================================================
// 11. GLOBAL COMMAND SEARCH (CTRL+K — FACULTY, STUDENTS, SUBJECTS, ROOMS, SECTIONS)
// ============================================================================

router.get('/command-search', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isStaff = STAFF_ROLES.includes(actor.role);
    const q = String(req.query.q || '').trim();
    if (q.length < 1) return res.json({ results: [] });

    const pattern = `%${q}%`;

    const [foundSubjects, foundFaculty, foundRooms, foundSections, foundStudents, foundEvents, allDepts] =
      await Promise.all([
        db.select().from(subjects).where(or(ilike(subjects.name, pattern), ilike(subjects.code, pattern))).limit(6),
        db
          .select()
          .from(facultyProfiles)
          .where(or(ilike(facultyProfiles.fullName, pattern), ilike(facultyProfiles.email, pattern), ilike(facultyProfiles.facultyCode, pattern)))
          .limit(6),
        db.select().from(rooms).where(or(ilike(rooms.roomNumber, pattern), ilike(rooms.building, pattern))).limit(6),
        isStaff ? db.select().from(sections).limit(40) : Promise.resolve([]),
        isAdmin
          ? db
              .select({ id: users.id, fullName: users.fullName, prn: users.prn, email: users.email, role: users.role, semester: users.semester })
              .from(users)
              .where(
                and(
                  or(eq(users.role, 'STUDENT'), eq(users.role, 'CR')),
                  or(ilike(users.fullName, pattern), ilike(users.email, pattern), ilike(users.prn, pattern))
                )
              )
              .limit(6)
          : Promise.resolve([]),
        db.select().from(events).where(or(ilike(events.title, pattern), ilike(events.venue, pattern), ilike(events.category, pattern))).limit(6),
        db.select().from(departments),
      ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));
    const ql = q.toLowerCase();
    const matchedSections = foundSections
      .filter((s) => {
        const lbl = `${deptMap.get(s.departmentId) || ''} sem ${s.semester} ${s.name}`.toLowerCase();
        return lbl.includes(ql);
      })
      .slice(0, 6);

    const results = [
      ...foundFaculty.map((f) => ({
        type: 'FACULTY',
        id: f.id,
        title: f.fullName,
        subtitle: `${f.designation} · ${deptMap.get(f.departmentId) || ''} · ${f.email}`,
        targetView: isStaff ? 'faculty' : 'freetime',
      })),
      ...foundStudents.map((st) => ({
        type: 'STUDENT',
        id: st.id,
        title: st.fullName,
        subtitle: `${st.prn || st.email} · ${st.role}${st.semester ? ` · Sem ${st.semester}` : ''}`,
        targetView: 'users',
      })),
      ...foundSubjects.map((s) => ({
        type: 'SUBJECT',
        id: s.id,
        title: `${s.code} — ${s.name}`,
        subtitle: `${deptMap.get(s.departmentId) || ''} · Sem ${s.semester} · ${s.credits} Credits`,
        targetView: isStaff ? 'academics' : 'timetable',
      })),
      ...foundRooms.map((r) => ({
        type: 'ROOM',
        id: r.id,
        title: `${r.roomNumber} (${r.roomType.replace(/_/g, ' ')})`,
        subtitle: `${r.building} · Cap ${r.capacity}`,
        targetView: isStaff ? 'rooms' : 'freetime',
      })),
      ...matchedSections.map((s) => ({
        type: 'SECTION',
        id: s.id,
        title: `${deptMap.get(s.departmentId) || ''} Sem ${s.semester} — Section ${s.name}`,
        subtitle: `${s.studentCount} Students · Timing Group ${s.timingGroup}`,
        targetView: 'timetable',
      })),
      ...foundEvents
        .filter((e) => isStaff || !['PENDING_APPROVAL', 'REJECTED'].includes(e.status))
        .map((e) => ({
          type: 'EVENT',
          id: e.id,
          title: e.title,
          subtitle: `${e.eventDate} · ${e.venue}`,
          targetView: 'events',
        })),
    ];

    res.json({ results });
  } catch (err) {
    console.error('Command search error:', err);
    res.status(500).json({ error: 'Search failed.' });
  }
});

// ============================================================================
// 13. BULK TABLE ACTIONS (USERS, SUBJECTS, FACULTY, ROOMS)
// ============================================================================

router.post('/admin/bulk/users', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { action, ids } = req.body || {};
    const validIds = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!['ACTIVATE', 'DEACTIVATE', 'DELETE'].includes(String(action)) || validIds.length === 0) {
      return res.status(400).json({ error: 'Valid action (ACTIVATE/DEACTIVATE/DELETE) and user IDs are required.' });
    }

    const actor = req.authUser!;
    const targetRows = await db.select().from(users).where(inArray(users.id, validIds));
    const safeTargets = targetRows.filter((u) => {
      if (u.id === actor.id) return false; // Never modify self
      const lowerEmail = u.email.trim().toLowerCase();
      if (lowerEmail === 'principal@vvce.ac.in' || lowerEmail === 'dean@vvce.ac.in') return false; // Permanent Principal & Dean cannot be disabled or deleted
      if (u.role === 'SUPER_ADMIN') return false;
      if (ADMIN_ROLES.includes(u.role as UserRole) && actor.role !== 'SUPER_ADMIN') return false;
      if (!TOP_ADMIN_ROLES.includes(actor.role) && u.departmentId !== actor.departmentId) return false;
      return true;
    });
    const safeIds = safeTargets.map((u) => u.id);

    if (safeIds.length === 0) {
      return res.status(403).json({ error: 'No selected users are eligible for this bulk action (Principal, Dean, self, and admin accounts are protected).' });
    }

    const touchesAdmins = safeTargets.some((u) => ADMIN_ROLES.includes(u.role as UserRole));

    if (action === 'ACTIVATE') {
      await db.update(users).set({ active: true, accountStatus: 'ACTIVE' }).where(inArray(users.id, safeIds));
    } else if (action === 'DEACTIVATE') {
      await db
        .update(users)
        .set({ active: false, accountStatus: 'DISABLED', tokenVersion: sql`${users.tokenVersion} + 1` })
        .where(inArray(users.id, safeIds));
    } else if (action === 'DELETE') {
      if (touchesAdmins && actor.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'Only the Super Admin can remove administrator accounts.' });
      }
      if (!TOP_ADMIN_ROLES.includes(actor.role)) {
        return res.status(403).json({ error: 'Only College Admin or Super Admin can bulk delete accounts.' });
      }
      await db.delete(users).where(inArray(users.id, safeIds));
    }

    await writeAdminAudit({
      actor,
      action:
        touchesAdmins && action === 'DELETE'
          ? 'ADMIN_REMOVED'
          : touchesAdmins && action === 'DEACTIVATE'
          ? 'ADMIN_DISABLED'
          : `BULK_USERS_${action}`,
      entityType: 'user',
      entityId: safeIds.join(','),
      summary: `Performed bulk ${action.toLowerCase()} on ${safeIds.length} user account(s).`,
    });

    res.json({ affectedCount: safeIds.length, skippedCount: validIds.length - safeIds.length });
  } catch (err) {
    console.error('Bulk users error:', err);
    res.status(500).json({ error: 'Bulk user action failed.' });
  }
});

router.post('/admin/bulk/subjects', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { action, ids } = req.body || {};
    const validIds = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (action !== 'DELETE' || validIds.length === 0) {
      return res.status(400).json({ error: 'Valid action (DELETE) and subject IDs are required.' });
    }

    const deleted = await db.delete(subjects).where(inArray(subjects.id, validIds)).returning();
    await writeAdminAudit({
      actor: req.authUser,
      action: 'BULK_SUBJECTS_DELETE',
      entityType: 'subject',
      entityId: validIds.join(','),
      summary: `Bulk deleted ${deleted.length} subject(s).`,
    });

    res.json({ affectedCount: deleted.length });
  } catch (err) {
    console.error('Bulk subjects error:', err);
    res.status(500).json({ error: 'Bulk subject action failed.' });
  }
});

router.post('/admin/bulk/faculty', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { action, ids } = req.body || {};
    const validIds = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!['ACTIVATE', 'DEACTIVATE', 'DELETE'].includes(String(action)) || validIds.length === 0) {
      return res.status(400).json({ error: 'Valid action (ACTIVATE/DEACTIVATE/DELETE) and faculty IDs are required.' });
    }

    if (action === 'ACTIVATE') {
      await db.update(facultyProfiles).set({ status: 'ACTIVE' }).where(inArray(facultyProfiles.id, validIds));
    } else if (action === 'DEACTIVATE') {
      await db.update(facultyProfiles).set({ status: 'INACTIVE' }).where(inArray(facultyProfiles.id, validIds));
    } else if (action === 'DELETE') {
      await db.delete(facultyProfiles).where(inArray(facultyProfiles.id, validIds));
    }

    await writeAdminAudit({
      actor: req.authUser,
      action: `BULK_FACULTY_${action}`,
      entityType: 'faculty',
      entityId: validIds.join(','),
      summary: `Performed bulk ${action.toLowerCase()} on ${validIds.length} faculty profile(s).`,
    });

    res.json({ affectedCount: validIds.length });
  } catch (err) {
    console.error('Bulk faculty error:', err);
    res.status(500).json({ error: 'Bulk faculty action failed.' });
  }
});

router.post('/admin/bulk/rooms', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { action, ids } = req.body || {};
    const validIds = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!['ACTIVATE', 'DEACTIVATE', 'DELETE'].includes(String(action)) || validIds.length === 0) {
      return res.status(400).json({ error: 'Valid action (ACTIVATE/DEACTIVATE/DELETE) and room IDs are required.' });
    }

    if (action === 'ACTIVATE') {
      await db.update(rooms).set({ active: true, status: 'AVAILABLE' }).where(inArray(rooms.id, validIds));
    } else if (action === 'DEACTIVATE') {
      await db.update(rooms).set({ active: false, status: 'INACTIVE' }).where(inArray(rooms.id, validIds));
    } else if (action === 'DELETE') {
      const blockedReasons: string[] = [];
      for (const rid of validIds) {
        const check = await getRoomDeleteCheck(rid);
        if (check.room && check.blockers.blocked) {
          blockedReasons.push(`${check.room.roomNumber}: used by ${check.blockers.summary}`);
        }
      }
      if (blockedReasons.length > 0) {
        return res.status(409).json({
          error: `Cannot delete selected room(s) because they are in use. ${blockedReasons.join(' | ')}`,
          blockers: blockedReasons,
        });
      }
      await db.delete(rooms).where(inArray(rooms.id, validIds));
    }

    await writeAdminAudit({
      actor: req.authUser,
      action: `BULK_ROOMS_${action}`,
      entityType: 'room',
      entityId: validIds.join(','),
      summary: `Performed bulk ${action.toLowerCase()} on ${validIds.length} room(s).`,
    });

    res.json({ affectedCount: validIds.length });
  } catch (err) {
    console.error('Bulk rooms error:', err);
    res.status(500).json({ error: 'Bulk room action failed.' });
  }
});

export default router;
