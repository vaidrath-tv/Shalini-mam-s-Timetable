import { Router, type Response } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  campusSettings,
  departments,
  facultyAssignments,
  facultyProfiles,
  facultyRoomAllocations,
  facultyRooms,
  mentorAssignments,
  notifications,
  sections,
  timetableEntries,
  users,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  requireRoles,
  type AuthRequest,
  type UserRole,
} from './auth.ts';
import { filterFacultyDirectoryForStudent, type DirectoryFacultyRecord } from './mentorLogic.ts';

const router = Router();
const CABIN_EDIT_ROLES: UserRole[] = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'HOD'];

export const FACULTY_ROOM_TYPES = [
  'FACULTY_CABIN',
  'HOD_OFFICE',
  'DEAN_OFFICE',
  'SHARED_STAFF_ROOM',
  'RESEARCH_CABIN',
  'LAB_INCHARGE_ROOM',
] as const;

export const FACULTY_ROOM_STATUSES = ['AVAILABLE', 'UNAVAILABLE', 'MAINTENANCE'] as const;

export const ROOM_ALREADY_OCCUPIED_ERROR =
  'This room is already assigned to another faculty member. Please select an available room.';

const FACULTY_ROOM_SETTINGS_KEY = 'faculty_room_settings';

export interface FacultyRoomSettings {
  allowStudentDirectoryView: boolean;
}

export interface ActiveFacultyRoomSummary {
  allocationId: number;
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string;
  departmentId: number | null;
  departmentCode: string | null;
  departmentName: string | null;
  roomType: string;
  capacity: number;
  facilities: string[];
  allocationType: string;
  allocationDate: string;
  reason: string;
}

export interface AutoAllocationResult {
  allocated: boolean;
  allocationType?: 'AUTOMATIC' | 'MANUAL';
  reason?: 'ALLOCATED' | 'ALREADY_ASSIGNED' | 'NO_DEPARTMENTAL_ROOM' | 'NO_ROOMS_AVAILABLE' | 'ROOM_OCCUPIED' | 'SKIPPED';
  facultyId: number;
  facultyName: string;
  departmentName: string;
  room?: {
    id: number;
    roomNumber: string;
    building: string;
    floor: string;
    roomType: string;
    departmentId: number | null;
    departmentName: string | null;
    capacity: number;
    facilities: string[];
  };
  allocationId?: number;
  allocationDate?: string;
  confirmationMessage?: string;
  alertMessage?: string;
  otherAvailableRooms: Array<{
    id: number;
    roomNumber: string;
    building: string;
    floor: string;
    roomType: string;
    departmentId: number | null;
    departmentCode: string | null;
    departmentName: string | null;
    capacity: number;
    facilities: string[];
  }>;
}

function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  if (e.code === '23505' || e.cause?.code === '23505') return true;
  return Boolean(e.message && /unique constraint|duplicate key/i.test(e.message));
}

function roomSuitabilityScore(roomType: string, designation?: string | null): number {
  const desig = String(designation || '').toUpperCase();
  const rt = String(roomType || 'FACULTY_CABIN').toUpperCase();
  if (desig.includes('DEAN')) {
    if (rt === 'DEAN_OFFICE') return 0;
    if (rt === 'HOD_OFFICE') return 1;
    if (rt === 'FACULTY_CABIN') return 2;
    return 4;
  }
  if (desig.includes('HOD') || desig.includes('HEAD')) {
    if (rt === 'HOD_OFFICE') return 0;
    if (rt === 'FACULTY_CABIN') return 1;
    if (rt === 'RESEARCH_CABIN') return 2;
    return 4;
  }
  if (rt === 'FACULTY_CABIN') return 0;
  if (rt === 'RESEARCH_CABIN') return 1;
  if (rt === 'LAB_INCHARGE_ROOM') return 2;
  if (rt === 'SHARED_STAFF_ROOM') return 3;
  if (rt === 'HOD_OFFICE') return 5;
  if (rt === 'DEAN_OFFICE') return 6;
  return 4;
}

function isDeptScopedRole(role: UserRole): boolean {
  return role === 'DEPT_ADMIN' || role === 'HOD';
}

export async function getFacultyRoomSettings(): Promise<FacultyRoomSettings> {
  const [row] = await db
    .select()
    .from(campusSettings)
    .where(eq(campusSettings.key, FACULTY_ROOM_SETTINGS_KEY))
    .limit(1);
  const val = (row?.value || {}) as Partial<FacultyRoomSettings>;
  return {
    allowStudentDirectoryView: Boolean(val.allowStudentDirectoryView),
  };
}

export async function getActiveFacultyRoomMap(): Promise<Map<number, ActiveFacultyRoomSummary>> {
  const [activeAllocs, allRooms, allDepts] = await Promise.all([
    db.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
    db.select().from(facultyRooms),
    db.select().from(departments),
  ]);

  const roomById = new Map(allRooms.map((r) => [r.id, r]));
  const deptById = new Map(allDepts.map((d) => [d.id, d]));
  const result = new Map<number, ActiveFacultyRoomSummary>();

  for (const alloc of activeAllocs) {
    const rm = roomById.get(alloc.roomId);
    if (!rm) continue;
    const dept = rm.departmentId ? deptById.get(rm.departmentId) : null;
    result.set(alloc.facultyId, {
      allocationId: alloc.id,
      roomId: rm.id,
      roomNumber: rm.roomNumber,
      building: rm.building,
      floor: rm.floor,
      departmentId: rm.departmentId,
      departmentCode: dept?.code ?? null,
      departmentName: dept?.name ?? null,
      roomType: rm.roomType,
      capacity: rm.capacity,
      facilities: Array.isArray(rm.facilities) ? rm.facilities : [],
      allocationType: alloc.allocationType,
      allocationDate: alloc.allocationDate,
      reason: alloc.reason || '',
    });
  }

  return result;
}

export async function autoAllocateFacultyRoom(params: {
  facultyId: number;
  departmentId: number;
  designation?: string | null;
  preferredRoomId?: number | null;
  skipAutoAllocation?: boolean;
  actor?: { id: number; email: string; role: string; fullName?: string } | null;
}): Promise<AutoAllocationResult> {
  const { facultyId, departmentId, designation, preferredRoomId, skipAutoAllocation, actor } = params;

  return db.transaction(async (tx) => {
    const [fac] = await tx
      .select()
      .from(facultyProfiles)
      .where(eq(facultyProfiles.id, facultyId))
      .limit(1);
    if (!fac) {
      throw new Error('Faculty profile not found for room allocation.');
    }

    const allDepts = await tx.select().from(departments);
    const deptById = new Map(allDepts.map((d) => [d.id, d]));
    const facDept = deptById.get(departmentId || fac.departmentId);
    const departmentName = facDept ? `${facDept.code} — ${facDept.name}` : 'Unassigned Department';

    // Check existing active allocation
    const [existingActive] = await tx
      .select()
      .from(facultyRoomAllocations)
      .where(and(eq(facultyRoomAllocations.facultyId, fac.id), eq(facultyRoomAllocations.status, 'ACTIVE')))
      .limit(1);

    if (existingActive) {
      const [existingRoom] = await tx
        .select()
        .from(facultyRooms)
        .where(eq(facultyRooms.id, existingActive.roomId))
        .limit(1);
      const rmDept = existingRoom?.departmentId ? deptById.get(existingRoom.departmentId) : null;
      return {
        allocated: true,
        allocationType: existingActive.allocationType === 'MANUAL' ? 'MANUAL' : 'AUTOMATIC',
        reason: 'ALREADY_ASSIGNED',
        facultyId: fac.id,
        facultyName: fac.fullName,
        departmentName,
        allocationId: existingActive.id,
        allocationDate: existingActive.allocationDate,
        room: existingRoom
          ? {
              id: existingRoom.id,
              roomNumber: existingRoom.roomNumber,
              building: existingRoom.building,
              floor: existingRoom.floor,
              roomType: existingRoom.roomType,
              departmentId: existingRoom.departmentId,
              departmentName: rmDept?.name ?? null,
              capacity: existingRoom.capacity,
              facilities: Array.isArray(existingRoom.facilities) ? existingRoom.facilities : [],
            }
          : undefined,
        confirmationMessage: existingRoom
          ? `Faculty: ${fac.fullName}\nDepartment: ${departmentName}\nAssigned Room: ${existingRoom.roomNumber}\nAllocation Type: ${existingActive.allocationType}`
          : undefined,
        otherAvailableRooms: [],
      };
    }

    // Load all rooms and active allocations inside transaction
    const [allRooms, activeAllocs] = await Promise.all([
      tx.select().from(facultyRooms),
      tx.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
    ]);

    const occupiedRoomIds = new Set(activeAllocs.map((a) => a.roomId));
    const vacantRooms = allRooms
      .filter((r) => r.status === 'AVAILABLE' && r.capacity >= 1 && !occupiedRoomIds.has(r.id))
      .sort((a, b) => {
        const sA = roomSuitabilityScore(a.roomType, designation || fac.designation);
        const sB = roomSuitabilityScore(b.roomType, designation || fac.designation);
        if (sA !== sB) return sA - sB;
        if (a.building !== b.building) return a.building.localeCompare(b.building);
        if (a.floor !== b.floor) return a.floor.localeCompare(b.floor);
        return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
      });

    const formatRoomSummary = (r: typeof facultyRooms.$inferSelect) => {
      const rd = r.departmentId ? deptById.get(r.departmentId) : null;
      return {
        id: r.id,
        roomNumber: r.roomNumber,
        building: r.building,
        floor: r.floor,
        roomType: r.roomType,
        departmentId: r.departmentId,
        departmentCode: rd?.code ?? null,
        departmentName: rd?.name ?? null,
        capacity: r.capacity,
        facilities: Array.isArray(r.facilities) ? r.facilities : [],
      };
    };

    // Optional manual override during faculty creation
    if (preferredRoomId && Number.isFinite(Number(preferredRoomId))) {
      const targetRoom = allRooms.find((r) => r.id === Number(preferredRoomId));
      if (!targetRoom) {
        return {
          allocated: false,
          reason: 'ROOM_OCCUPIED',
          facultyId: fac.id,
          facultyName: fac.fullName,
          departmentName,
          alertMessage: 'Selected faculty room does not exist. Please assign an available room manually.',
          otherAvailableRooms: vacantRooms.map(formatRoomSummary),
        };
      }
      if (targetRoom.status !== 'AVAILABLE' || occupiedRoomIds.has(targetRoom.id)) {
        return {
          allocated: false,
          reason: 'ROOM_OCCUPIED',
          facultyId: fac.id,
          facultyName: fac.fullName,
          departmentName,
          alertMessage: ROOM_ALREADY_OCCUPIED_ERROR,
          otherAvailableRooms: vacantRooms.map(formatRoomSummary),
        };
      }

      const allocDate = todayISO();
      const [inserted] = await tx
        .insert(facultyRoomAllocations)
        .values({
          facultyId: fac.id,
          roomId: targetRoom.id,
          allocationType: 'MANUAL',
          allocationDate: allocDate,
          allocatedBy: actor?.id ?? null,
          status: 'ACTIVE',
          reason: 'Manual room override selected during faculty account creation',
        })
        .returning();

      if (fac.userId) {
        await tx.insert(notifications).values({
          userId: fac.userId,
          category: 'ROOM_CHANGE',
          priority: 'NORMAL',
          title: `Faculty Room Assigned: ${targetRoom.roomNumber}`,
          message: `You have been assigned Room ${targetRoom.roomNumber} (${targetRoom.building}, ${targetRoom.floor}) via manual allocation.`,
          metadata: { actionView: 'profile', roomId: targetRoom.id, roomNumber: targetRoom.roomNumber },
          createdBy: actor?.id ?? null,
        });
      }

      await tx.insert(auditLogs).values({
        actorId: actor?.id ?? null,
        actorEmail: actor?.email ?? 'system@vvce.ac.in',
        actorRole: actor?.role ?? 'SYSTEM',
        action: 'FACULTY_ROOM_MANUAL_ALLOCATED',
        entityType: 'faculty_room_allocation',
        entityId: String(inserted.id),
        afterState: {
          facultyId: fac.id,
          facultyName: fac.fullName,
          roomId: targetRoom.id,
          roomNumber: targetRoom.roomNumber,
          allocationType: 'MANUAL',
          allocationDate: allocDate,
        },
        summary: `Manually assigned Room ${targetRoom.roomNumber} (${targetRoom.building}, ${targetRoom.floor}) to ${fac.fullName} during onboarding.`,
      });

      const targetSummary = formatRoomSummary(targetRoom);
      return {
        allocated: true,
        allocationType: 'MANUAL',
        reason: 'ALLOCATED',
        facultyId: fac.id,
        facultyName: fac.fullName,
        departmentName,
        allocationId: inserted.id,
        allocationDate: allocDate,
        room: targetSummary,
        confirmationMessage: `Faculty account created successfully.\n\nFaculty: ${fac.fullName}\nDepartment: ${departmentName}\nAssigned Room: ${targetRoom.roomNumber}\nAllocation Type: Manual`,
        otherAvailableRooms: [],
      };
    }

    if (skipAutoAllocation) {
      return {
        allocated: false,
        reason: 'SKIPPED',
        facultyId: fac.id,
        facultyName: fac.fullName,
        departmentName,
        alertMessage: `Faculty account created for ${fac.fullName} without a room assignment (manual assignment deferred).`,
        otherAvailableRooms: vacantRooms.map(formatRoomSummary),
      };
    }

    // Rule 1 & Rule 5: Prefer rooms belonging to the faculty member's department
    const targetDeptId = departmentId || fac.departmentId;
    const deptVacantRooms = vacantRooms.filter((r) => r.departmentId === targetDeptId);
    const otherVacantRooms = vacantRooms.filter((r) => r.departmentId !== targetDeptId);

    if (deptVacantRooms.length > 0) {
      const bestRoom = deptVacantRooms[0];
      const allocDate = todayISO();

      const [inserted] = await tx
        .insert(facultyRoomAllocations)
        .values({
          facultyId: fac.id,
          roomId: bestRoom.id,
          allocationType: 'AUTOMATIC',
          allocationDate: allocDate,
          allocatedBy: actor?.id ?? null,
          status: 'ACTIVE',
          reason: `Automatic departmental room allocation for ${facDept?.code || 'department'}`,
        })
        .returning();

      if (fac.userId) {
        await tx.insert(notifications).values({
          userId: fac.userId,
          category: 'ROOM_CHANGE',
          priority: 'NORMAL',
          title: `Faculty Room Assigned: ${bestRoom.roomNumber}`,
          message: `Welcome to VVCE! Room ${bestRoom.roomNumber} (${bestRoom.building}, ${bestRoom.floor}) has been automatically assigned to you.`,
          metadata: { actionView: 'profile', roomId: bestRoom.id, roomNumber: bestRoom.roomNumber },
          createdBy: actor?.id ?? null,
        });
      }

      await tx.insert(auditLogs).values({
        actorId: actor?.id ?? null,
        actorEmail: actor?.email ?? 'system@vvce.ac.in',
        actorRole: actor?.role ?? 'SYSTEM',
        action: 'FACULTY_ROOM_AUTO_ALLOCATED',
        entityType: 'faculty_room_allocation',
        entityId: String(inserted.id),
        afterState: {
          facultyId: fac.id,
          facultyName: fac.fullName,
          departmentId: targetDeptId,
          roomId: bestRoom.id,
          roomNumber: bestRoom.roomNumber,
          building: bestRoom.building,
          floor: bestRoom.floor,
          allocationType: 'AUTOMATIC',
          allocationDate: allocDate,
        },
        summary: `Automatically assigned departmental Room ${bestRoom.roomNumber} (${bestRoom.building}, ${bestRoom.floor}) to ${fac.fullName}.`,
      });

      const bestSummary = formatRoomSummary(bestRoom);
      return {
        allocated: true,
        allocationType: 'AUTOMATIC',
        reason: 'ALLOCATED',
        facultyId: fac.id,
        facultyName: fac.fullName,
        departmentName,
        allocationId: inserted.id,
        allocationDate: allocDate,
        room: bestSummary,
        confirmationMessage: `Faculty account created successfully.\n\nFaculty: ${fac.fullName}\nDepartment: ${departmentName}\nAssigned Room: ${bestRoom.roomNumber}\nAllocation Type: Automatic`,
        otherAvailableRooms: [],
      };
    }

    // Rule 6: No suitable departmental room available -> show other available rooms to Admin
    if (otherVacantRooms.length > 0) {
      return {
        allocated: false,
        reason: 'NO_DEPARTMENTAL_ROOM',
        facultyId: fac.id,
        facultyName: fac.fullName,
        departmentName,
        alertMessage: `Faculty account created for ${fac.fullName} (${departmentName}), but no vacant departmental room is available. ${otherVacantRooms.length} vacant room(s) in other blocks/departments are listed below for manual assignment.`,
        otherAvailableRooms: otherVacantRooms.map(formatRoomSummary),
      };
    }

    // Rule 7: No room available anywhere -> create account without room assignment and alert Admin
    return {
      allocated: false,
      reason: 'NO_ROOMS_AVAILABLE',
      facultyId: fac.id,
      facultyName: fac.fullName,
      departmentName,
      alertMessage: `Faculty account created for ${fac.fullName} (${departmentName}) without a room assignment because no vacant faculty rooms are currently available. Add a room in Faculty Room Allocation to assign one.`,
      otherAvailableRooms: [],
    };
  });
}

// ============================================================================
// 1. ADMIN OVERVIEW + ANALYTICS + ROOM INVENTORY + HISTORY
// ============================================================================
router.get('/faculty-rooms/overview', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const deptScopeId = isDeptScopedRole(actor.role) && actor.departmentId ? actor.departmentId : null;

    const [allRooms, allAllocs, allFaculty, allDepts, allUsers, settings] = await Promise.all([
      db.select().from(facultyRooms).orderBy(facultyRooms.building, facultyRooms.floor, facultyRooms.roomNumber),
      db.select().from(facultyRoomAllocations).orderBy(desc(facultyRoomAllocations.createdAt)),
      db.select().from(facultyProfiles).orderBy(facultyProfiles.fullName),
      db.select().from(departments).orderBy(departments.code),
      db.select({ id: users.id, fullName: users.fullName, email: users.email, role: users.role }).from(users),
      getFacultyRoomSettings(),
    ]);

    const deptById = new Map(allDepts.map((d) => [d.id, d]));
    const facById = new Map(allFaculty.map((f) => [f.id, f]));
    const roomById = new Map(allRooms.map((r) => [r.id, r]));
    const userById = new Map(allUsers.map((u) => [u.id, u]));

    const activeByRoomId = new Map<number, typeof facultyRoomAllocations.$inferSelect>();
    const activeByFacultyId = new Map<number, typeof facultyRoomAllocations.$inferSelect>();
    const historyCountByFacultyId = new Map<number, number>();

    for (const a of allAllocs) {
      historyCountByFacultyId.set(a.facultyId, (historyCountByFacultyId.get(a.facultyId) || 0) + 1);
      if (a.status === 'ACTIVE') {
        activeByRoomId.set(a.roomId, a);
        activeByFacultyId.set(a.facultyId, a);
      }
    }

    const scopedRooms = deptScopeId
      ? allRooms.filter((r) => r.departmentId === deptScopeId || r.departmentId === null)
      : allRooms;

    const scopedFaculty = deptScopeId
      ? allFaculty.filter((f) => f.departmentId === deptScopeId)
      : allFaculty;

    const enrichedRooms = scopedRooms.map((r) => {
      const dept = r.departmentId ? deptById.get(r.departmentId) : null;
      const activeAlloc = activeByRoomId.get(r.id) || null;
      const occupantFac = activeAlloc ? facById.get(activeAlloc.facultyId) || null : null;
      const occupantDept = occupantFac ? deptById.get(occupantFac.departmentId) || null : null;
      const allocationStatus: 'OCCUPIED' | 'VACANT' | 'UNAVAILABLE' =
        r.status !== 'AVAILABLE' ? 'UNAVAILABLE' : activeAlloc ? 'OCCUPIED' : 'VACANT';

      return {
        id: r.id,
        roomNumber: r.roomNumber,
        building: r.building,
        floor: r.floor,
        departmentId: r.departmentId,
        departmentCode: dept?.code ?? null,
        departmentName: dept?.name ?? 'General / Shared Block',
        roomType: r.roomType,
        capacity: r.capacity,
        facilities: Array.isArray(r.facilities) ? r.facilities : [],
        status: r.status,
        allocationStatus,
        notes: r.notes || '',
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        occupant:
          activeAlloc && occupantFac
            ? {
                allocationId: activeAlloc.id,
                facultyId: occupantFac.id,
                facultyCode: occupantFac.facultyCode,
                facultyName: occupantFac.fullName,
                email: occupantFac.email,
                designation: occupantFac.designation,
                departmentId: occupantFac.departmentId,
                departmentCode: occupantDept?.code ?? null,
                departmentName: occupantDept?.name ?? null,
                allocationType: activeAlloc.allocationType,
                allocationDate: activeAlloc.allocationDate,
                reason: activeAlloc.reason || '',
              }
            : null,
      };
    });

    const enrichedFaculty = scopedFaculty.map((f) => {
      const dept = deptById.get(f.departmentId) || null;
      const activeAlloc = activeByFacultyId.get(f.id) || null;
      const rm = activeAlloc ? roomById.get(activeAlloc.roomId) || null : null;
      const rmDept = rm?.departmentId ? deptById.get(rm.departmentId) || null : null;
      return {
        id: f.id,
        userId: f.userId,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        email: f.email,
        departmentId: f.departmentId,
        departmentCode: dept?.code ?? null,
        departmentName: dept?.name ?? '',
        designation: f.designation,
        status: f.status,
        allocationHistoryCount: historyCountByFacultyId.get(f.id) || 0,
        assignedRoom:
          activeAlloc && rm
            ? {
                allocationId: activeAlloc.id,
                roomId: rm.id,
                roomNumber: rm.roomNumber,
                building: rm.building,
                floor: rm.floor,
                roomType: rm.roomType,
                departmentId: rm.departmentId,
                departmentCode: rmDept?.code ?? null,
                departmentName: rmDept?.name ?? null,
                capacity: rm.capacity,
                facilities: Array.isArray(rm.facilities) ? rm.facilities : [],
                allocationType: activeAlloc.allocationType,
                allocationDate: activeAlloc.allocationDate,
                reason: activeAlloc.reason || '',
              }
            : null,
      };
    });

    const scopedFacIds = new Set(scopedFaculty.map((f) => f.id));
    const scopedRoomIds = new Set(scopedRooms.map((r) => r.id));

    const history = allAllocs
      .filter((a) => !deptScopeId || scopedFacIds.has(a.facultyId) || scopedRoomIds.has(a.roomId))
      .map((a) => {
        const fac = facById.get(a.facultyId);
        const rm = roomById.get(a.roomId);
        const facDept = fac ? deptById.get(fac.departmentId) : null;
        const allocatedByUser = a.allocatedBy ? userById.get(a.allocatedBy) : null;
        const releasedByUser = a.releasedBy ? userById.get(a.releasedBy) : null;
        return {
          id: a.id,
          facultyId: a.facultyId,
          facultyCode: fac?.facultyCode || '',
          facultyName: fac?.fullName || `Faculty #${a.facultyId}`,
          facultyEmail: fac?.email || '',
          designation: fac?.designation || '',
          departmentId: fac?.departmentId ?? null,
          departmentCode: facDept?.code ?? null,
          departmentName: facDept?.name ?? '',
          roomId: a.roomId,
          roomNumber: rm?.roomNumber || `Room #${a.roomId}`,
          building: rm?.building || '',
          floor: rm?.floor || '',
          roomType: rm?.roomType || 'FACULTY_CABIN',
          allocationType: a.allocationType,
          allocationDate: a.allocationDate,
          status: a.status,
          reason: a.reason || '',
          allocatedByName: allocatedByUser?.fullName || 'System',
          releasedByName: releasedByUser?.fullName || null,
          releasedAt: a.releasedAt,
          createdAt: a.createdAt,
        };
      });

    // Analytics
    const totalRooms = enrichedRooms.length;
    const occupiedRooms = enrichedRooms.filter((r) => r.allocationStatus === 'OCCUPIED').length;
    const vacantRooms = enrichedRooms.filter((r) => r.allocationStatus === 'VACANT').length;
    const unavailableRooms = enrichedRooms.filter((r) => r.allocationStatus === 'UNAVAILABLE').length;
    const activeFacultyList = enrichedFaculty.filter((f) => f.status !== 'INACTIVE');
    const unassignedFaculty = activeFacultyList.filter((f) => !f.assignedRoom);

    const visibleDepts = deptScopeId ? allDepts.filter((d) => d.id === deptScopeId) : allDepts;
    const departmentBreakdown = visibleDepts.map((d) => {
      const dRooms = enrichedRooms.filter((r) => r.departmentId === d.id);
      const dFac = activeFacultyList.filter((f) => f.departmentId === d.id);
      const dOccupied = dRooms.filter((r) => r.allocationStatus === 'OCCUPIED').length;
      const dVacant = dRooms.filter((r) => r.allocationStatus === 'VACANT').length;
      const dUnavail = dRooms.filter((r) => r.allocationStatus === 'UNAVAILABLE').length;
      const dAssignedFac = dFac.filter((f) => Boolean(f.assignedRoom)).length;
      return {
        departmentId: d.id,
        departmentCode: d.code,
        departmentName: d.name,
        totalRooms: dRooms.length,
        occupiedRooms: dOccupied,
        vacantRooms: dVacant,
        unavailableRooms: dUnavail,
        facultyCount: dFac.length,
        assignedFacultyCount: dAssignedFac,
        unassignedFacultyCount: dFac.length - dAssignedFac,
      };
    });

    res.json({
      rooms: enrichedRooms,
      faculty: enrichedFaculty,
      history,
      settings,
      analytics: {
        totalRooms,
        occupiedRooms,
        vacantRooms,
        unavailableRooms,
        totalFaculty: activeFacultyList.length,
        assignedFacultyCount: activeFacultyList.length - unassignedFaculty.length,
        unassignedFacultyCount: unassignedFaculty.length,
        unassignedFaculty,
        departmentBreakdown,
      },
    });
  } catch (err) {
    console.error('Faculty rooms overview error:', err);
    res.status(500).json({ error: 'Unable to load Faculty Room Allocation workspace.' });
  }
});

// ============================================================================
// 2. ROOM INVENTORY CRUD (ADD / EDIT / MARK UNAVAILABLE / DELETE IF UNALLOCATED)
// ============================================================================
router.post('/faculty-rooms', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { roomNumber, building, floor, departmentId, roomType, capacity, facilities, status, notes } = req.body || {};

    const cleanRoomNo = typeof roomNumber === 'string' ? roomNumber.trim().toUpperCase() : '';
    const cleanBuilding = typeof building === 'string' ? building.trim() : '';
    const cleanFloor = typeof floor === 'string' ? floor.trim() : '';

    if (!cleanRoomNo || cleanRoomNo.length < 2) {
      return res.status(400).json({ error: 'Room number is required (e.g., A101, B205).' });
    }
    if (!cleanBuilding) {
      return res.status(400).json({ error: 'Building / Block is required.' });
    }
    if (!cleanFloor) {
      return res.status(400).json({ error: 'Floor is required.' });
    }

    if (actor.role === 'HOD' && departmentId !== undefined && departmentId !== null && departmentId !== '' && Number(departmentId) !== actor.departmentId) {
      return res.status(403).json({ error: 'HOD can only create faculty rooms for their own department.' });
    }

    const resolvedDeptId =
      actor.role === 'HOD' && actor.departmentId
        ? actor.departmentId
        : departmentId !== undefined && departmentId !== null && departmentId !== ''
        ? Number(departmentId)
        : null;

    if (resolvedDeptId !== null && (!Number.isInteger(resolvedDeptId) || resolvedDeptId <= 0)) {
      return res.status(400).json({ error: 'Invalid department selected.' });
    }

    const resolvedType = String(roomType || 'FACULTY_CABIN').toUpperCase();
    if (!FACULTY_ROOM_TYPES.includes(resolvedType as (typeof FACULTY_ROOM_TYPES)[number])) {
      return res.status(400).json({ error: 'Invalid faculty room type.' });
    }

    const resolvedStatus = String(status || 'AVAILABLE').toUpperCase();
    if (!FACULTY_ROOM_STATUSES.includes(resolvedStatus as (typeof FACULTY_ROOM_STATUSES)[number])) {
      return res.status(400).json({ error: 'Invalid availability status.' });
    }

    const resolvedCapacity = capacity !== undefined && capacity !== '' ? Number(capacity) : 1;
    if (!Number.isInteger(resolvedCapacity) || resolvedCapacity < 1 || resolvedCapacity > 50) {
      return res.status(400).json({ error: 'Seating capacity must be a whole number between 1 and 50.' });
    }

    const cleanFacilities = Array.isArray(facilities)
      ? facilities.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 20)
      : typeof facilities === 'string'
      ? facilities
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 20)
      : [];

    // Check case-insensitive duplicate room number
    const [existing] = await db
      .select({ id: facultyRooms.id })
      .from(facultyRooms)
      .where(sql`UPPER(${facultyRooms.roomNumber}) = ${cleanRoomNo}`)
      .limit(1);
    if (existing) {
      return res.status(409).json({ error: `Faculty room "${cleanRoomNo}" already exists in the inventory.` });
    }

    const [created] = await db
      .insert(facultyRooms)
      .values({
        roomNumber: cleanRoomNo,
        building: cleanBuilding,
        floor: cleanFloor,
        departmentId: resolvedDeptId,
        roomType: resolvedType,
        capacity: resolvedCapacity,
        facilities: cleanFacilities,
        status: resolvedStatus,
        notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
        isDemo: false,
      })
      .returning();

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'FACULTY_ROOM_CREATED',
      entityType: 'faculty_room',
      entityId: String(created.id),
      afterState: created as unknown as Record<string, unknown>,
      summary: `Registered faculty room ${created.roomNumber} (${created.building}, ${created.floor}, capacity ${created.capacity}).`,
    });

    res.status(201).json(created);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: 'A faculty room with this room number already exists.' });
    }
    console.error('Create faculty room error:', err);
    res.status(500).json({ error: 'Unable to create faculty room.' });
  }
});

router.patch('/faculty-rooms/:id', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'Invalid room ID.' });
    }

    const [existing] = await db.select().from(facultyRooms).where(eq(facultyRooms.id, roomId)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Faculty room not found.' });
    }

    if (actor.role === 'HOD' && (!actor.departmentId || existing.departmentId !== actor.departmentId)) {
      return res.status(403).json({ error: 'HOD can only edit faculty cabins belonging to their own department.' });
    }

    const { roomNumber, building, floor, departmentId, roomType, capacity, facilities, status, notes } = req.body || {};
    const patch: Partial<typeof facultyRooms.$inferInsert> = { updatedAt: new Date() };

    if (roomNumber !== undefined) {
      const cleanRoomNo = String(roomNumber).trim().toUpperCase();
      if (!cleanRoomNo || cleanRoomNo.length < 2) {
        return res.status(400).json({ error: 'Room number must be at least 2 characters.' });
      }
      if (cleanRoomNo !== existing.roomNumber.toUpperCase()) {
        const [dup] = await db
          .select({ id: facultyRooms.id })
          .from(facultyRooms)
          .where(sql`UPPER(${facultyRooms.roomNumber}) = ${cleanRoomNo}`)
          .limit(1);
        if (dup) {
          return res.status(409).json({ error: `Room number "${cleanRoomNo}" is already in use.` });
        }
      }
      patch.roomNumber = cleanRoomNo;
    }

    if (building !== undefined) {
      const b = String(building).trim();
      if (!b) return res.status(400).json({ error: 'Building / Block cannot be empty.' });
      patch.building = b;
    }
    if (floor !== undefined) {
      const fl = String(floor).trim();
      if (!fl) return res.status(400).json({ error: 'Floor cannot be empty.' });
      patch.floor = fl;
    }
    if (departmentId !== undefined) {
      if (isDeptScopedRole(actor.role) && actor.departmentId) {
        patch.departmentId = actor.departmentId;
      } else {
        patch.departmentId = departmentId === null || departmentId === '' ? null : Number(departmentId);
      }
    }
    if (roomType !== undefined) {
      const rt = String(roomType).toUpperCase();
      if (!FACULTY_ROOM_TYPES.includes(rt as (typeof FACULTY_ROOM_TYPES)[number])) {
        return res.status(400).json({ error: 'Invalid faculty room type.' });
      }
      patch.roomType = rt;
    }
    if (capacity !== undefined) {
      const cap = Number(capacity);
      if (!Number.isInteger(cap) || cap < 1 || cap > 50) {
        return res.status(400).json({ error: 'Seating capacity must be between 1 and 50.' });
      }
      patch.capacity = cap;
    }
    if (facilities !== undefined) {
      patch.facilities = Array.isArray(facilities)
        ? facilities.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 20)
        : typeof facilities === 'string'
        ? facilities
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 20)
        : [];
    }
    if (notes !== undefined) {
      patch.notes = typeof notes === 'string' ? notes.trim().slice(0, 500) : '';
    }

    if (status !== undefined) {
      const nextStatus = String(status).toUpperCase();
      if (!FACULTY_ROOM_STATUSES.includes(nextStatus as (typeof FACULTY_ROOM_STATUSES)[number])) {
        return res.status(400).json({ error: 'Invalid availability status.' });
      }
      if (nextStatus !== 'AVAILABLE') {
        const [activeAlloc] = await db
          .select()
          .from(facultyRoomAllocations)
          .where(and(eq(facultyRoomAllocations.roomId, roomId), eq(facultyRoomAllocations.status, 'ACTIVE')))
          .limit(1);
        if (activeAlloc) {
          const [occ] = await db
            .select({ fullName: facultyProfiles.fullName })
            .from(facultyProfiles)
            .where(eq(facultyProfiles.id, activeAlloc.facultyId))
            .limit(1);
          return res.status(409).json({
            error: `Room ${existing.roomNumber} is currently assigned to ${occ?.fullName || 'a faculty member'}. Transfer or release the faculty member before marking it ${nextStatus.toLowerCase()}.`,
          });
        }
      }
      patch.status = nextStatus;
    }

    const [updated] = await db.update(facultyRooms).set(patch).where(eq(facultyRooms.id, roomId)).returning();

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'FACULTY_ROOM_UPDATED',
      entityType: 'faculty_room',
      entityId: String(roomId),
      beforeState: existing as unknown as Record<string, unknown>,
      afterState: updated as unknown as Record<string, unknown>,
      summary: `Updated faculty room ${updated.roomNumber} (status: ${updated.status}, ${updated.building}, ${updated.floor}).`,
    });

    res.json(updated);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: 'A faculty room with this room number already exists.' });
    }
    console.error('Update faculty room error:', err);
    res.status(500).json({ error: 'Unable to update faculty room.' });
  }
});

router.delete('/faculty-rooms/:id', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'Invalid room ID.' });
    }

    const [existing] = await db.select().from(facultyRooms).where(eq(facultyRooms.id, roomId)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Faculty room not found.' });
    }

    if (actor.role === 'HOD' && (!actor.departmentId || existing.departmentId !== actor.departmentId)) {
      return res.status(403).json({ error: 'HOD can only delete faculty cabins belonging to their own department.' });
    }

    // Never allow deleting an allocated room
    const [activeAlloc] = await db
      .select()
      .from(facultyRoomAllocations)
      .where(and(eq(facultyRoomAllocations.roomId, roomId), eq(facultyRoomAllocations.status, 'ACTIVE')))
      .limit(1);

    if (activeAlloc) {
      const [occ] = await db
        .select({ fullName: facultyProfiles.fullName })
        .from(facultyProfiles)
        .where(eq(facultyProfiles.id, activeAlloc.facultyId))
        .limit(1);
      return res.status(409).json({
        error: `Cannot delete room ${existing.roomNumber} because it is currently assigned to ${occ?.fullName || 'a faculty member'}. Transfer or release the room first.`,
      });
    }

    await db.delete(facultyRooms).where(eq(facultyRooms.id, roomId));

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'FACULTY_ROOM_DELETED',
      entityType: 'faculty_room',
      entityId: String(roomId),
      beforeState: existing as unknown as Record<string, unknown>,
      summary: `Deleted unallocated faculty room ${existing.roomNumber} (${existing.building}, ${existing.floor}).`,
    });

    res.json({ deleted: true, id: roomId, roomNumber: existing.roomNumber });
  } catch (err) {
    console.error('Delete faculty room error:', err);
    res.status(500).json({ error: 'Unable to delete faculty room.' });
  }
});

// ============================================================================
// 3. MANUAL ROOM ALLOCATION (TRANSACTIONAL + ZERO CONFLICT)
// ============================================================================
router.post('/faculty-rooms/allocate', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { facultyId, roomId, reason } = req.body || {};
    const facId = Number(facultyId);
    const rmId = Number(roomId);

    if (!Number.isInteger(facId) || facId <= 0 || !Number.isInteger(rmId) || rmId <= 0) {
      return res.status(400).json({ error: 'Select both a faculty member and a faculty room.' });
    }

    const result = await db.transaction(async (tx) => {
      const [fac] = await tx.select().from(facultyProfiles).where(eq(facultyProfiles.id, facId)).limit(1);
      if (!fac) return { status: 404 as const, body: { error: 'Faculty member not found.' } };

      if (actor.role === 'HOD' && (!actor.departmentId || fac.departmentId !== actor.departmentId)) {
        return { status: 403 as const, body: { error: 'HOD can only assign cabins to faculty in their own department.' } };
      }

      const [rm] = await tx.select().from(facultyRooms).where(eq(facultyRooms.id, rmId)).limit(1);
      if (!rm) return { status: 404 as const, body: { error: 'Faculty room not found.' } };
      if (actor.role === 'HOD' && rm.departmentId && actor.departmentId && rm.departmentId !== actor.departmentId) {
        return { status: 403 as const, body: { error: 'HOD cannot allocate cabins belonging to another department.' } };
      }

      if (rm.status !== 'AVAILABLE') {
        return {
          status: 409 as const,
          body: { error: `Room ${rm.roomNumber} is currently marked ${rm.status.toLowerCase()} and cannot be assigned.` },
        };
      }

      // Check room occupancy first — exact error message required
      const [roomOccupied] = await tx
        .select()
        .from(facultyRoomAllocations)
        .where(and(eq(facultyRoomAllocations.roomId, rmId), eq(facultyRoomAllocations.status, 'ACTIVE')))
        .limit(1);

      if (roomOccupied) {
        return {
          status: 409 as const,
          body: {
            error: ROOM_ALREADY_OCCUPIED_ERROR,
            code: 'ROOM_ALREADY_OCCUPIED',
          },
        };
      }

      // Check if faculty already has an active room
      const [facActive] = await tx
        .select()
        .from(facultyRoomAllocations)
        .where(and(eq(facultyRoomAllocations.facultyId, facId), eq(facultyRoomAllocations.status, 'ACTIVE')))
        .limit(1);

      if (facActive) {
        const [curRm] = await tx
          .select({ roomNumber: facultyRooms.roomNumber })
          .from(facultyRooms)
          .where(eq(facultyRooms.id, facActive.roomId))
          .limit(1);
        return {
          status: 409 as const,
          body: {
            error: `${fac.fullName} is already assigned to Room ${curRm?.roomNumber || facActive.roomId}. Use "Change Room" to transfer them.`,
            code: 'FACULTY_ALREADY_ASSIGNED',
          },
        };
      }

      const allocDate = todayISO();
      const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : 'Manual room allocation by Administration';

      const [inserted] = await tx
        .insert(facultyRoomAllocations)
        .values({
          facultyId: fac.id,
          roomId: rm.id,
          allocationType: 'MANUAL',
          allocationDate: allocDate,
          allocatedBy: actor.id,
          status: 'ACTIVE',
          reason: cleanReason,
        })
        .returning();

      if (fac.userId) {
        await tx.insert(notifications).values({
          userId: fac.userId,
          category: 'ROOM_CHANGE',
          priority: 'HIGH',
          title: `Faculty Room Assigned: ${rm.roomNumber}`,
          message: `Administration has assigned Room ${rm.roomNumber} (${rm.building}, ${rm.floor}) to you. Effective ${allocDate}.`,
          metadata: { actionView: 'profile', roomId: rm.id, roomNumber: rm.roomNumber },
          createdBy: actor.id,
        });
      }

      await tx.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'FACULTY_ROOM_MANUAL_ALLOCATED',
        entityType: 'faculty_room_allocation',
        entityId: String(inserted.id),
        afterState: {
          facultyId: fac.id,
          facultyName: fac.fullName,
          roomId: rm.id,
          roomNumber: rm.roomNumber,
          building: rm.building,
          floor: rm.floor,
          allocationType: 'MANUAL',
          allocationDate: allocDate,
          reason: cleanReason,
        },
        summary: `Manually allocated Room ${rm.roomNumber} (${rm.building}, ${rm.floor}) to ${fac.fullName}.`,
      });

      const [dept] = await tx.select().from(departments).where(eq(departments.id, fac.departmentId)).limit(1);
      return {
        status: 201 as const,
        body: {
          allocation: inserted,
          room: rm,
          facultyName: fac.fullName,
          departmentName: dept ? `${dept.code} — ${dept.name}` : '',
          confirmationMessage: `Room allocated successfully.\n\nFaculty: ${fac.fullName}\nDepartment: ${dept ? `${dept.code} — ${dept.name}` : 'N/A'}\nAssigned Room: ${rm.roomNumber} (${rm.building}, ${rm.floor})\nAllocation Type: Manual`,
        },
      };
    });

    return res.status(result.status).json(result.body);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: ROOM_ALREADY_OCCUPIED_ERROR, code: 'ROOM_ALREADY_OCCUPIED' });
    }
    console.error('Manual room allocation error:', err);
    res.status(500).json({ error: 'Unable to complete manual room allocation.' });
  }
});

// ============================================================================
// 4. ON-DEMAND AUTOMATIC ROOM ALLOCATION FOR EXISTING UNASSIGNED FACULTY
// ============================================================================
router.post('/faculty-rooms/auto-allocate/:facultyId', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const facId = Number(req.params.facultyId);
    if (!Number.isInteger(facId) || facId <= 0) {
      return res.status(400).json({ error: 'Invalid faculty ID.' });
    }

    const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, facId)).limit(1);
    if (!fac) return res.status(404).json({ error: 'Faculty member not found.' });

    if (actor.role === 'HOD' && (!actor.departmentId || fac.departmentId !== actor.departmentId)) {
      return res.status(403).json({ error: 'HOD can only allocate cabins for faculty in their own department.' });
    }

    const result = await autoAllocateFacultyRoom({
      facultyId: fac.id,
      departmentId: fac.departmentId,
      designation: fac.designation,
      actor: { id: actor.id, email: actor.email, role: actor.role, fullName: actor.fullName },
    });

    res.json(result);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: ROOM_ALREADY_OCCUPIED_ERROR });
    }
    console.error('Auto-allocate faculty room error:', err);
    res.status(500).json({ error: 'Unable to run automatic room allocation.' });
  }
});

// ============================================================================
// 5. CHANGE / TRANSFER EXISTING FACULTY ROOM (PRESERVES FULL HISTORY)
// ============================================================================
router.post('/faculty-rooms/transfer', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { facultyId, newRoomId, reason } = req.body || {};
    const facId = Number(facultyId);
    const nextRoomId = Number(newRoomId);
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';

    if (!Number.isInteger(facId) || facId <= 0 || !Number.isInteger(nextRoomId) || nextRoomId <= 0) {
      return res.status(400).json({ error: 'Select both a faculty member and a new room.' });
    }
    if (cleanReason.length < 3) {
      return res.status(400).json({ error: 'Please enter a reason for changing the faculty room (min 3 characters).' });
    }

    const result = await db.transaction(async (tx) => {
      const [fac] = await tx.select().from(facultyProfiles).where(eq(facultyProfiles.id, facId)).limit(1);
      if (!fac) return { status: 404 as const, body: { error: 'Faculty member not found.' } };

      if (actor.role === 'HOD' && (!actor.departmentId || fac.departmentId !== actor.departmentId)) {
        return { status: 403 as const, body: { error: 'HOD can only transfer cabins for faculty in their own department.' } };
      }

      const [currentAlloc] = await tx
        .select()
        .from(facultyRoomAllocations)
        .where(and(eq(facultyRoomAllocations.facultyId, facId), eq(facultyRoomAllocations.status, 'ACTIVE')))
        .limit(1);

      if (!currentAlloc) {
        return {
          status: 400 as const,
          body: { error: `${fac.fullName} does not currently have an assigned room. Use "Assign Room Manually" instead.` },
        };
      }

      if (currentAlloc.roomId === nextRoomId) {
        return {
          status: 400 as const,
          body: { error: 'New room must be different from the current assigned room.' },
        };
      }

      const [oldRoom] = await tx.select().from(facultyRooms).where(eq(facultyRooms.id, currentAlloc.roomId)).limit(1);
      const [newRoom] = await tx.select().from(facultyRooms).where(eq(facultyRooms.id, nextRoomId)).limit(1);

      if (!newRoom) {
        return { status: 404 as const, body: { error: 'Selected new room not found.' } };
      }
      if (newRoom.status !== 'AVAILABLE') {
        return {
          status: 409 as const,
          body: { error: `Room ${newRoom.roomNumber} is currently marked ${newRoom.status.toLowerCase()} and cannot be assigned.` },
        };
      }

      // Check occupancy of newRoom
      const [newRoomOccupied] = await tx
        .select()
        .from(facultyRoomAllocations)
        .where(and(eq(facultyRoomAllocations.roomId, nextRoomId), eq(facultyRoomAllocations.status, 'ACTIVE')))
        .limit(1);

      if (newRoomOccupied) {
        return {
          status: 409 as const,
          body: {
            error: ROOM_ALREADY_OCCUPIED_ERROR,
            code: 'ROOM_ALREADY_OCCUPIED',
          },
        };
      }

      const now = new Date();
      const allocDate = todayISO();

      // 1. Mark previous allocation as TRANSFERRED (never overwrite or delete history!)
      await tx
        .update(facultyRoomAllocations)
        .set({
          status: 'TRANSFERRED',
          releasedAt: now,
          releasedBy: actor.id,
        })
        .where(eq(facultyRoomAllocations.id, currentAlloc.id));

      // 2. Insert new ACTIVE allocation record
      const [newAlloc] = await tx
        .insert(facultyRoomAllocations)
        .values({
          facultyId: fac.id,
          roomId: newRoom.id,
          allocationType: 'TRANSFER',
          allocationDate: allocDate,
          allocatedBy: actor.id,
          status: 'ACTIVE',
          reason: cleanReason.slice(0, 300),
        })
        .returning();

      // 3. Notify faculty member
      if (fac.userId) {
        await tx.insert(notifications).values({
          userId: fac.userId,
          category: 'ROOM_CHANGE',
          priority: 'HIGH',
          title: `Faculty Room Changed: ${oldRoom?.roomNumber || 'Previous'} → ${newRoom.roomNumber}`,
          message: `Your faculty room has been reallocated from ${oldRoom?.roomNumber || 'your previous room'} to ${newRoom.roomNumber} (${newRoom.building}, ${newRoom.floor}). Reason: ${cleanReason}`,
          metadata: {
            actionView: 'profile',
            previousRoomId: oldRoom?.id ?? null,
            previousRoomNumber: oldRoom?.roomNumber ?? null,
            newRoomId: newRoom.id,
            newRoomNumber: newRoom.roomNumber,
            reason: cleanReason,
          },
          createdBy: actor.id,
        });
      }

      // 4. Write audit log
      await tx.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'FACULTY_ROOM_TRANSFERRED',
        entityType: 'faculty_room_allocation',
        entityId: String(newAlloc.id),
        beforeState: {
          allocationId: currentAlloc.id,
          facultyId: fac.id,
          facultyName: fac.fullName,
          roomId: oldRoom?.id ?? currentAlloc.roomId,
          roomNumber: oldRoom?.roomNumber ?? null,
        },
        afterState: {
          allocationId: newAlloc.id,
          facultyId: fac.id,
          facultyName: fac.fullName,
          roomId: newRoom.id,
          roomNumber: newRoom.roomNumber,
          building: newRoom.building,
          floor: newRoom.floor,
          allocationType: 'TRANSFER',
          allocationDate: allocDate,
          reason: cleanReason,
        },
        summary: `Transferred ${fac.fullName} from Room ${oldRoom?.roomNumber || currentAlloc.roomId} to Room ${newRoom.roomNumber} (${newRoom.building}, ${newRoom.floor}). Reason: ${cleanReason}`,
      });

      return {
        status: 200 as const,
        body: {
          transferred: true,
          previousRoom: oldRoom
            ? { id: oldRoom.id, roomNumber: oldRoom.roomNumber, building: oldRoom.building, floor: oldRoom.floor }
            : null,
          newRoom: { id: newRoom.id, roomNumber: newRoom.roomNumber, building: newRoom.building, floor: newRoom.floor },
          allocation: newAlloc,
          message: `${fac.fullName} transferred from ${oldRoom?.roomNumber || 'previous room'} to ${newRoom.roomNumber}. Previous room is now vacant.`,
        },
      };
    });

    return res.status(result.status).json(result.body);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: ROOM_ALREADY_OCCUPIED_ERROR, code: 'ROOM_ALREADY_OCCUPIED' });
    }
    console.error('Transfer faculty room error:', err);
    res.status(500).json({ error: 'Unable to transfer faculty room.' });
  }
});

// ============================================================================
// 6. RELEASE FACULTY ROOM (MAKES ROOM VACANT + PRESERVES HISTORY)
// ============================================================================
router.post('/faculty-rooms/release', requireAuth, requireRoles(...CABIN_EDIT_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { facultyId, reason } = req.body || {};
    const facId = Number(facultyId);
    if (!Number.isInteger(facId) || facId <= 0) {
      return res.status(400).json({ error: 'Invalid faculty ID.' });
    }

    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : 'Room released by Administration';

    const result = await db.transaction(async (tx) => {
      const [fac] = await tx.select().from(facultyProfiles).where(eq(facultyProfiles.id, facId)).limit(1);
      if (!fac) return { status: 404 as const, body: { error: 'Faculty member not found.' } };

      if (actor.role === 'HOD' && (!actor.departmentId || fac.departmentId !== actor.departmentId)) {
        return { status: 403 as const, body: { error: 'HOD can only release cabins for faculty in their own department.' } };
      }

      const [activeAlloc] = await tx
        .select()
        .from(facultyRoomAllocations)
        .where(and(eq(facultyRoomAllocations.facultyId, facId), eq(facultyRoomAllocations.status, 'ACTIVE')))
        .limit(1);

      if (!activeAlloc) {
        return { status: 400 as const, body: { error: `${fac.fullName} does not have an active room assignment.` } };
      }

      const [rm] = await tx.select().from(facultyRooms).where(eq(facultyRooms.id, activeAlloc.roomId)).limit(1);

      await tx
        .update(facultyRoomAllocations)
        .set({
          status: 'RELEASED',
          reason: activeAlloc.reason ? `${activeAlloc.reason} | Released: ${cleanReason}` : cleanReason,
          releasedAt: new Date(),
          releasedBy: actor.id,
        })
        .where(eq(facultyRoomAllocations.id, activeAlloc.id));

      if (fac.userId) {
        await tx.insert(notifications).values({
          userId: fac.userId,
          category: 'ROOM_CHANGE',
          priority: 'NORMAL',
          title: `Faculty Room Released: ${rm?.roomNumber || ''}`,
          message: `Your assignment for Room ${rm?.roomNumber || ''} has been released by Administration. Note: ${cleanReason}`,
          metadata: { actionView: 'profile', roomId: rm?.id ?? null },
          createdBy: actor.id,
        });
      }

      await tx.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'FACULTY_ROOM_RELEASED',
        entityType: 'faculty_room_allocation',
        entityId: String(activeAlloc.id),
        beforeState: {
          facultyId: fac.id,
          facultyName: fac.fullName,
          roomId: rm?.id ?? activeAlloc.roomId,
          roomNumber: rm?.roomNumber ?? null,
        },
        afterState: { status: 'RELEASED', reason: cleanReason },
        summary: `Released Room ${rm?.roomNumber || activeAlloc.roomId} from ${fac.fullName}. Room is now vacant.`,
      });

      return {
        status: 200 as const,
        body: {
          released: true,
          roomNumber: rm?.roomNumber || null,
          message: `Room ${rm?.roomNumber || ''} released from ${fac.fullName} and is now vacant.`,
        },
      };
    });

    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('Release faculty room error:', err);
    res.status(500).json({ error: 'Unable to release faculty room.' });
  }
});

// ============================================================================
// 7. SEARCHABLE FACULTY ROOM DIRECTORY (SCOPED FOR STUDENTS, READ-ONLY FOR FACULTY)
// ============================================================================
function formatConsultationHours(
  hours: Array<{ day: string; startTime: string; endTime: string; mode?: string; note?: string }> | null | undefined
): string | null {
  if (!Array.isArray(hours) || hours.length === 0) return null;
  return hours
    .slice(0, 4)
    .map((h) => `${h.day} ${h.startTime}–${h.endTime}`)
    .join(', ');
}

router.get('/faculty-rooms/directory', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const settings = await getFacultyRoomSettings();
    const isStudentRole = actor.role === 'STUDENT' || actor.role === 'CR';

    const q = String(req.query.q || '').trim().toLowerCase();
    const deptFilter = req.query.departmentId ? Number(req.query.departmentId) : null;
    const buildingFilter = String(req.query.building || '').trim().toLowerCase();

    const [activeAllocs, allRooms, allFaculty, allDepts, allUsers] = await Promise.all([
      db.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
      db.select().from(facultyRooms),
      db.select().from(facultyProfiles),
      db.select().from(departments),
      db.select({ id: users.id, preferences: users.preferences }).from(users),
    ]);

    const roomById = new Map(allRooms.map((r) => [r.id, r]));
    const allocByFacId = new Map(activeAllocs.map((a) => [a.facultyId, a]));
    const deptById = new Map(allDepts.map((d) => [d.id, d]));
    const userPhoneById = new Map(
      allUsers.map((u) => [u.id, (u.preferences as { phone?: string | null } | null)?.phone || null])
    );

    if (isStudentRole) {
      // Strictly scoped to Student's Class Teacher, active Mentor, and Section Subject Teachers
      const [secRows, mentorRows, assignRows, ttRows] = await Promise.all([
        actor.sectionId ? db.select().from(sections).where(eq(sections.id, actor.sectionId)).limit(1) : Promise.resolve([]),
        db
          .select()
          .from(mentorAssignments)
          .where(and(eq(mentorAssignments.studentUserId, actor.id), eq(mentorAssignments.active, true)))
          .limit(1),
        actor.sectionId
          ? db.select().from(facultyAssignments).where(eq(facultyAssignments.sectionId, actor.sectionId))
          : Promise.resolve([]),
        actor.sectionId
          ? db.select().from(timetableEntries).where(eq(timetableEntries.sectionId, actor.sectionId))
          : Promise.resolve([]),
      ]);

      const classTeacherFacultyId = secRows[0]?.classTeacherId ?? null;
      const mentorFacultyId = mentorRows[0]?.mentorFacultyId ?? null;
      const subjectTeacherIds = Array.from(
        new Set([
          ...assignRows.map((a) => a.facultyId),
          ...ttRows.map((t) => t.facultyId).filter((id): id is number => id !== null),
        ])
      );

      const directoryRecords: DirectoryFacultyRecord[] = allFaculty.map((fac) => {
        const alloc = allocByFacId.get(fac.id);
        const rm = alloc ? roomById.get(alloc.roomId) : null;
        const dept = deptById.get(fac.departmentId);
        return {
          facultyId: fac.id,
          fullName: fac.fullName,
          designation: fac.designation,
          departmentId: fac.departmentId,
          departmentCode: dept?.code || '',
          email: fac.email,
          phone: fac.userId ? userPhoneById.get(fac.userId) ?? null : null,
          showPhoneToStudents: Boolean(fac.showPhoneToStudents),
          building: rm?.building ?? null,
          floor: rm?.floor ?? null,
          cabinNumber: rm?.roomNumber ?? null,
          visitingHours: formatConsultationHours(fac.consultationHours) || fac.personalAvailabilityNote || null,
        };
      });

      let scoped = filterFacultyDirectoryForStudent({
        allFaculty: directoryRecords,
        classTeacherFacultyId,
        mentorFacultyId,
        subjectTeacherFacultyIds: subjectTeacherIds,
      }).map((entry) => {
        const fac = allFaculty.find((f) => f.id === entry.facultyId);
        const alloc = allocByFacId.get(entry.facultyId);
        const rm = alloc ? roomById.get(alloc.roomId) : null;
        const dept = fac ? deptById.get(fac.departmentId) : null;
        return {
          allocationId: alloc?.id ?? 0,
          facultyId: entry.facultyId,
          facultyCode: fac?.facultyCode || '',
          facultyName: entry.fullName,
          email: entry.email,
          phone: entry.phone,
          designation: entry.designation,
          departmentId: fac?.departmentId ?? 0,
          departmentCode: entry.departmentCode,
          departmentName: dept?.name || '',
          relationLabels: entry.relationLabels,
          roomId: rm?.id ?? 0,
          roomNumber: entry.cabinNumber || 'Not assigned',
          building: entry.building || 'Not assigned',
          floor: entry.floor || '',
          roomType: rm?.roomType || 'FACULTY_CABIN',
          visitingHours: entry.visitingHours || 'By appointment',
          facilities: Array.isArray(rm?.facilities) ? rm!.facilities : [],
          allocationType: alloc?.allocationType || 'ASSIGNED',
          allocationDate: alloc?.allocationDate || '',
        };
      });

      if (buildingFilter) {
        scoped = scoped.filter((e) => e.building.toLowerCase() === buildingFilter);
      }
      if (q) {
        scoped = scoped.filter(
          (e) =>
            e.facultyName.toLowerCase().includes(q) ||
            e.relationLabels.some((lbl) => lbl.toLowerCase().includes(q)) ||
            e.roomNumber.toLowerCase().includes(q) ||
            e.building.toLowerCase().includes(q) ||
            e.designation.toLowerCase().includes(q)
        );
      }

      return res.json({
        allowed: true,
        scopedToStudent: true,
        allowStudentDirectoryView: true,
        entries: scoped,
      });
    }

    // Colleague / Admin read-only directory (no personal private fields exposed)
    const facById = new Map(allFaculty.map((f) => [f.id, f]));
    let entries = activeAllocs
      .map((a) => {
        const fac = facById.get(a.facultyId);
        const rm = roomById.get(a.roomId);
        if (!fac || !rm) return null;
        const dept = deptById.get(fac.departmentId);
        return {
          allocationId: a.id,
          facultyId: fac.id,
          facultyCode: fac.facultyCode,
          facultyName: fac.fullName,
          email: fac.email,
          phone: null as string | null,
          designation: fac.designation,
          departmentId: fac.departmentId,
          departmentCode: dept?.code || '',
          departmentName: dept?.name || '',
          relationLabels: [] as string[],
          roomId: rm.id,
          roomNumber: rm.roomNumber,
          building: rm.building,
          floor: rm.floor,
          roomType: rm.roomType,
          visitingHours: formatConsultationHours(fac.consultationHours) || fac.personalAvailabilityNote || null,
          facilities: Array.isArray(rm.facilities) ? rm.facilities : [],
          allocationType: a.allocationType,
          allocationDate: a.allocationDate,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    if (deptFilter && Number.isInteger(deptFilter)) {
      entries = entries.filter((e) => e.departmentId === deptFilter);
    }
    if (buildingFilter) {
      entries = entries.filter((e) => e.building.toLowerCase() === buildingFilter);
    }
    if (q) {
      entries = entries.filter(
        (e) =>
          e.facultyName.toLowerCase().includes(q) ||
          e.facultyCode.toLowerCase().includes(q) ||
          e.departmentCode.toLowerCase().includes(q) ||
          e.departmentName.toLowerCase().includes(q) ||
          e.roomNumber.toLowerCase().includes(q) ||
          e.building.toLowerCase().includes(q) ||
          e.designation.toLowerCase().includes(q)
      );
    }

    entries.sort((a, b) => a.facultyName.localeCompare(b.facultyName));

    res.json({
      allowed: true,
      scopedToStudent: false,
      allowStudentDirectoryView: settings.allowStudentDirectoryView,
      entries,
    });
  } catch (err) {
    console.error('Faculty room directory error:', err);
    res.status(500).json({ error: 'Unable to load Faculty Room Directory.' });
  }
});

// ============================================================================
// 7B. FACULTY SELF-SERVICE PHONE VISIBILITY TOGGLE FOR STUDENTS
// ============================================================================
router.patch('/faculty-rooms/my-phone-visibility', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const [fac] = await db
      .select()
      .from(facultyProfiles)
      .where(
        sql`${facultyProfiles.userId} = ${actor.id} OR LOWER(${facultyProfiles.email}) = ${actor.email.toLowerCase()}`
      )
      .limit(1);

    if (!fac) {
      return res.status(404).json({ error: 'Faculty profile not found for this account.' });
    }

    const showPhoneToStudents = Boolean(req.body?.showPhoneToStudents);
    const [updated] = await db
      .update(facultyProfiles)
      .set({ showPhoneToStudents })
      .where(eq(facultyProfiles.id, fac.id))
      .returning();

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'FACULTY_PHONE_VISIBILITY_UPDATED',
      entityType: 'faculty_profile',
      entityId: String(fac.id),
      afterState: { showPhoneToStudents },
      summary: `${fac.fullName} ${showPhoneToStudents ? 'enabled' : 'disabled'} phone visibility to section students.`,
    });

    res.json({ facultyId: updated.id, showPhoneToStudents: updated.showPhoneToStudents });
  } catch (err) {
    console.error('Update phone visibility error:', err);
    res.status(500).json({ error: 'Unable to update phone visibility setting.' });
  }
});

// ============================================================================
// 8. FACULTY SELF-SERVICE READ-ONLY ASSIGNED ROOM VIEW
// ============================================================================
router.get('/faculty-rooms/my-room', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const [fac] = await db
      .select()
      .from(facultyProfiles)
      .where(
        sql`${facultyProfiles.userId} = ${actor.id} OR LOWER(${facultyProfiles.email}) = ${actor.email.toLowerCase()}`
      )
      .limit(1);

    if (!fac) {
      return res.json({ hasFacultyProfile: false, assignedRoom: null, history: [] });
    }

    const [allocs, allRooms, allDepts] = await Promise.all([
      db
        .select()
        .from(facultyRoomAllocations)
        .where(eq(facultyRoomAllocations.facultyId, fac.id))
        .orderBy(desc(facultyRoomAllocations.createdAt)),
      db.select().from(facultyRooms),
      db.select().from(departments),
    ]);

    const roomById = new Map(allRooms.map((r) => [r.id, r]));
    const deptById = new Map(allDepts.map((d) => [d.id, d]));
    const facDept = deptById.get(fac.departmentId);

    const active = allocs.find((a) => a.status === 'ACTIVE') || null;
    const activeRoom = active ? roomById.get(active.roomId) || null : null;

    res.json({
      hasFacultyProfile: true,
      faculty: {
        id: fac.id,
        facultyCode: fac.facultyCode,
        fullName: fac.fullName,
        email: fac.email,
        designation: fac.designation,
        departmentCode: facDept?.code || null,
        departmentName: facDept?.name || null,
        showPhoneToStudents: Boolean(fac.showPhoneToStudents),
      },
      assignedRoom:
        active && activeRoom
          ? {
              allocationId: active.id,
              roomId: activeRoom.id,
              roomNumber: activeRoom.roomNumber,
              building: activeRoom.building,
              floor: activeRoom.floor,
              roomType: activeRoom.roomType,
              capacity: activeRoom.capacity,
              facilities: Array.isArray(activeRoom.facilities) ? activeRoom.facilities : [],
              allocationType: active.allocationType,
              allocationDate: active.allocationDate,
              reason: active.reason || '',
            }
          : null,
      history: allocs.map((a) => {
        const rm = roomById.get(a.roomId);
        return {
          id: a.id,
          roomNumber: rm?.roomNumber || `Room #${a.roomId}`,
          building: rm?.building || '',
          floor: rm?.floor || '',
          allocationType: a.allocationType,
          allocationDate: a.allocationDate,
          status: a.status,
          reason: a.reason || '',
          releasedAt: a.releasedAt,
        };
      }),
    });
  } catch (err) {
    console.error('My faculty room error:', err);
    res.status(500).json({ error: 'Unable to load your assigned faculty room.' });
  }
});

// ============================================================================
// 9. DIRECTORY VISIBILITY SETTINGS (TOP ADMIN ONLY)
// ============================================================================
router.put('/faculty-rooms/settings', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const allowStudentDirectoryView = Boolean(req.body?.allowStudentDirectoryView);
    const nextVal: FacultyRoomSettings = { allowStudentDirectoryView };

    const [existing] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, FACULTY_ROOM_SETTINGS_KEY))
      .limit(1);

    if (existing) {
      await db
        .update(campusSettings)
        .set({ value: nextVal as unknown as Record<string, unknown>, updatedAt: new Date() })
        .where(eq(campusSettings.key, FACULTY_ROOM_SETTINGS_KEY));
    } else {
      await db.insert(campusSettings).values({
        key: FACULTY_ROOM_SETTINGS_KEY,
        value: nextVal as unknown as Record<string, unknown>,
      });
    }

    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'FACULTY_ROOM_SETTINGS_UPDATED',
      entityType: 'campus_settings',
      entityId: FACULTY_ROOM_SETTINGS_KEY,
      afterState: nextVal as unknown as Record<string, unknown>,
      summary: `${allowStudentDirectoryView ? 'Enabled' : 'Restricted'} student access to the Faculty Room Directory.`,
    });

    res.json(nextVal);
  } catch (err) {
    console.error('Update faculty room settings error:', err);
    res.status(500).json({ error: 'Unable to update faculty room directory settings.' });
  }
});

// ============================================================================
// 10. ALLOCATION HISTORY QUERY (OPTIONAL FILTER BY FACULTY OR ROOM)
// ============================================================================
router.get('/faculty-rooms/history', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const facId = req.query.facultyId ? Number(req.query.facultyId) : null;
    const rmId = req.query.roomId ? Number(req.query.roomId) : null;

    const conditions = [];
    if (facId && Number.isInteger(facId)) conditions.push(eq(facultyRoomAllocations.facultyId, facId));
    if (rmId && Number.isInteger(rmId)) conditions.push(eq(facultyRoomAllocations.roomId, rmId));

    const rows = conditions.length
      ? await db
          .select()
          .from(facultyRoomAllocations)
          .where(and(...conditions))
          .orderBy(desc(facultyRoomAllocations.createdAt))
      : await db.select().from(facultyRoomAllocations).orderBy(desc(facultyRoomAllocations.createdAt));

    const facIds = Array.from(new Set(rows.map((r) => r.facultyId)));
    const rmIds = Array.from(new Set(rows.map((r) => r.roomId)));

    const [facRows, rmRows] = await Promise.all([
      facIds.length ? db.select().from(facultyProfiles).where(inArray(facultyProfiles.id, facIds)) : Promise.resolve([]),
      rmIds.length ? db.select().from(facultyRooms).where(inArray(facultyRooms.id, rmIds)) : Promise.resolve([]),
    ]);

    const facById = new Map(facRows.map((f) => [f.id, f]));
    const rmById = new Map(rmRows.map((r) => [r.id, r]));

    res.json(
      rows.map((a) => ({
        ...a,
        facultyName: facById.get(a.facultyId)?.fullName || `Faculty #${a.facultyId}`,
        facultyCode: facById.get(a.facultyId)?.facultyCode || '',
        roomNumber: rmById.get(a.roomId)?.roomNumber || `Room #${a.roomId}`,
        building: rmById.get(a.roomId)?.building || '',
        floor: rmById.get(a.roomId)?.floor || '',
      }))
    );
  } catch (err) {
    console.error('Faculty room history error:', err);
    res.status(500).json({ error: 'Unable to fetch allocation history.' });
  }
});

export default router;
