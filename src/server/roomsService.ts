import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  buildingFloors,
  buildings,
  departmentBuildingAccess,
  departments,
  examRoomPlans,
  examSchedules,
  examSeatAssignments,
  facultyRoomAllocations,
  facultyRooms,
  roomBookings,
  rooms,
  sections,
  timetableEntries,
} from '../db/schema.ts';
import {
  ALLOWED_SPACE_TYPES,
  ROOM_STATUS_OPTIONS,
  describeUsageBlockers,
  findMatchingBuilding,
  formatFloorName,
  isRoomAutoSchedulable,
  normalizeBuildingMatchKey,
  normalizeRoomNumberKey,
  parseFloorLevelOrder,
  type UsageBlockerCounts,
} from '../lib/roomTypes.ts';

export type BuildingRow = typeof buildings.$inferSelect;
export type BuildingFloorRow = typeof buildingFloors.$inferSelect;
export type RoomRow = typeof rooms.$inferSelect;

export interface EnrichedRoom extends RoomRow {
  departmentCode: string | null;
  departmentName: string | null;
  isAutoSchedulable: boolean;
  usage: {
    timetableEntries: number;
    bookings: number;
    facultyAllocations: number;
    sectionHomeRooms: number;
    examSchedules: number;
    examSeatAssignments: number;
  };
}

export function normalizeFacilitiesInput(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .slice(0, 30);
  }
  if (typeof input === 'string') {
    return input
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 30);
  }
  return [];
}

export function validateSpaceType(raw: unknown): string | null {
  const val = String(raw || 'CLASSROOM').trim().toUpperCase();
  if (!ALLOWED_SPACE_TYPES.has(val)) return null;
  return val;
}

export function validateRoomStatus(raw: unknown): string | null {
  const val = String(raw || 'AVAILABLE').trim().toUpperCase();
  if (!ROOM_STATUS_OPTIONS.some((o) => o.value === val)) return null;
  return val;
}

export function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  if (e.code === '23505' || e.cause?.code === '23505') return true;
  return Boolean(e.message && /unique constraint|duplicate key/i.test(e.message));
}

/**
 * Ensures a building has floor records starting at Ground Floor (levelOrder = 0).
 * Never deletes or renames existing floors.
 */
export async function ensureBuildingFloorsExist(
  buildingId: number,
  targetFloorCount: number
): Promise<BuildingFloorRow[]> {
  const count = Math.max(1, Math.min(20, Math.floor(targetFloorCount || 1)));
  const existing = await db
    .select()
    .from(buildingFloors)
    .where(eq(buildingFloors.buildingId, buildingId))
    .orderBy(asc(buildingFloors.levelOrder), asc(buildingFloors.id));

  if (existing.length === 0) {
    for (let level = 0; level < count; level++) {
      await db
        .insert(buildingFloors)
        .values({
          buildingId,
          name: formatFloorName(level),
          levelOrder: level,
          active: true,
        })
        .onConflictDoNothing();
    }
  } else {
    // Ensure Ground Floor or additional numbered levels exist if admin increased floor count
    const existingOrders = new Set(existing.map((f) => f.levelOrder));
    for (let level = 0; level < count; level++) {
      if (!existingOrders.has(level)) {
        const name = formatFloorName(level);
        const dupName = existing.some((f) => f.name.trim().toLowerCase() === name.toLowerCase());
        if (!dupName) {
          await db
            .insert(buildingFloors)
            .values({
              buildingId,
              name,
              levelOrder: level,
              active: true,
            })
            .onConflictDoNothing();
        }
      }
    }
  }

  return db
    .select()
    .from(buildingFloors)
    .where(eq(buildingFloors.buildingId, buildingId))
    .orderBy(asc(buildingFloors.levelOrder), asc(buildingFloors.id));
}

/**
 * Finds or creates a floor record inside a building by name.
 */
export async function findOrCreateFloorByName(
  buildingId: number,
  floorName: string
): Promise<BuildingFloorRow> {
  const cleanName = String(floorName || 'Ground Floor').trim() || 'Ground Floor';
  const existing = await db
    .select()
    .from(buildingFloors)
    .where(
      and(
        eq(buildingFloors.buildingId, buildingId),
        sql`LOWER(TRIM(${buildingFloors.name})) = LOWER(TRIM(${cleanName}))`
      )
    )
    .limit(1);
  if (existing[0]) return existing[0];

  const [created] = await db
    .insert(buildingFloors)
    .values({
      buildingId,
      name: cleanName,
      levelOrder: parseFloorLevelOrder(cleanName),
      active: true,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [retry] = await db
    .select()
    .from(buildingFloors)
    .where(
      and(
        eq(buildingFloors.buildingId, buildingId),
        sql`LOWER(TRIM(${buildingFloors.name})) = LOWER(TRIM(${cleanName}))`
      )
    )
    .limit(1);
  return retry;
}

/**
 * Builds usage counts map across timetableEntries, roomBookings, facultyRoomAllocations,
 * sections.homeRoomId, examSchedules, and examSeatAssignments.
 */
export async function buildUsageMapsForRooms(targetRooms: RoomRow[]) {
  const roomIds = targetRooms.map((r) => r.id);
  const usageByRoomId = new Map<
    number,
    {
      timetableEntries: number;
      bookings: number;
      facultyAllocations: number;
      sectionHomeRooms: number;
      examSchedules: number;
      examSeatAssignments: number;
    }
  >();

  for (const r of targetRooms) {
    usageByRoomId.set(r.id, {
      timetableEntries: 0,
      bookings: 0,
      facultyAllocations: 0,
      sectionHomeRooms: 0,
      examSchedules: 0,
      examSeatAssignments: 0,
    });
  }

  if (roomIds.length === 0) {
    return usageByRoomId;
  }

  const [ttRows, bookingRows, sectionRows, examRows, seatRows, facRoomRows, activeFacAllocs] =
    await Promise.all([
      db
        .select({ roomId: timetableEntries.roomId })
        .from(timetableEntries)
        .where(inArray(timetableEntries.roomId, roomIds)),
      db
        .select({ roomId: roomBookings.roomId, status: roomBookings.status })
        .from(roomBookings)
        .where(inArray(roomBookings.roomId, roomIds)),
      db
        .select({ homeRoomId: sections.homeRoomId })
        .from(sections)
        .where(inArray(sections.homeRoomId, roomIds)),
      db
        .select({ id: examSchedules.id, roomId: examSchedules.roomId, seatAllocations: examSchedules.seatAllocations })
        .from(examSchedules),
      db
        .select({ roomId: examSeatAssignments.roomId })
        .from(examSeatAssignments)
        .where(inArray(examSeatAssignments.roomId, roomIds)),
      db.select().from(facultyRooms),
      db.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
    ]);

  for (const row of ttRows) {
    if (row.roomId && usageByRoomId.has(row.roomId)) {
      usageByRoomId.get(row.roomId)!.timetableEntries += 1;
    }
  }

  for (const row of bookingRows) {
    if (row.roomId && usageByRoomId.has(row.roomId) && row.status !== 'CANCELLED' && row.status !== 'REJECTED') {
      usageByRoomId.get(row.roomId)!.bookings += 1;
    }
  }

  for (const row of sectionRows) {
    if (row.homeRoomId && usageByRoomId.has(row.homeRoomId)) {
      usageByRoomId.get(row.homeRoomId)!.sectionHomeRooms += 1;
    }
  }

  const targetRoomIdSet = new Set(roomIds);
  for (const ex of examRows) {
    const matched = new Set<number>();
    if (ex.roomId && targetRoomIdSet.has(ex.roomId)) matched.add(ex.roomId);
    if (Array.isArray(ex.seatAllocations)) {
      for (const sa of ex.seatAllocations as Array<{ roomId?: number }>) {
        if (sa?.roomId && targetRoomIdSet.has(Number(sa.roomId))) {
          matched.add(Number(sa.roomId));
        }
      }
    }
    for (const rid of matched) {
      usageByRoomId.get(rid)!.examSchedules += 1;
    }
  }

  for (const row of seatRows) {
    if (row.roomId && usageByRoomId.has(row.roomId)) {
      usageByRoomId.get(row.roomId)!.examSeatAssignments += 1;
    }
  }

  // Match active facultyRoomAllocations via facultyRooms(roomNumber + building)
  const allocCountByFacRoomId = new Map<number, number>();
  for (const a of activeFacAllocs) {
    allocCountByFacRoomId.set(a.roomId, (allocCountByFacRoomId.get(a.roomId) || 0) + 1);
  }
  const facRoomKeyToCount = new Map<string, number>();
  for (const fr of facRoomRows) {
    const cnt = allocCountByFacRoomId.get(fr.id) || 0;
    if (cnt > 0) {
      const key = `${normalizeBuildingMatchKey(fr.building)}::${normalizeRoomNumberKey(fr.roomNumber)}`;
      facRoomKeyToCount.set(key, (facRoomKeyToCount.get(key) || 0) + cnt);
    }
  }
  for (const r of targetRooms) {
    const key = `${normalizeBuildingMatchKey(r.building)}::${normalizeRoomNumberKey(r.roomNumber)}`;
    const cnt = facRoomKeyToCount.get(key) || 0;
    if (cnt > 0) {
      usageByRoomId.get(r.id)!.facultyAllocations += cnt;
    }
  }

  return usageByRoomId;
}

export async function getRoomDeleteCheck(roomId: number): Promise<{
  room: RoomRow | null;
  blockers: ReturnType<typeof describeUsageBlockers>;
  counts: UsageBlockerCounts;
}> {
  const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
  if (!room) {
    return {
      room: null,
      blockers: describeUsageBlockers({}),
      counts: {},
    };
  }
  const usageMap = await buildUsageMapsForRooms([room]);
  const counts = usageMap.get(room.id) || {
    timetableEntries: 0,
    bookings: 0,
    facultyAllocations: 0,
    sectionHomeRooms: 0,
    examSchedules: 0,
    examSeatAssignments: 0,
  };
  return {
    room,
    counts,
    blockers: describeUsageBlockers(counts),
  };
}

export async function getFloorDeleteCheck(buildingId: number, floorId: number) {
  const [floor] = await db
    .select()
    .from(buildingFloors)
    .where(and(eq(buildingFloors.id, floorId), eq(buildingFloors.buildingId, buildingId)))
    .limit(1);
  if (!floor) {
    return { floor: null, blockers: describeUsageBlockers({}), counts: {} as UsageBlockerCounts };
  }

  const allBuildingRooms = await db.select().from(rooms);
  const floorRooms = allBuildingRooms.filter(
    (r) =>
      r.floorId === floor.id ||
      (r.buildingId === buildingId &&
        r.floorId == null &&
        r.floor.trim().toLowerCase() === floor.name.trim().toLowerCase())
  );

  const usageMap = await buildUsageMapsForRooms(floorRooms);
  const counts: UsageBlockerCounts = {
    rooms: floorRooms.length,
    roomNumbers: floorRooms.map((r) => r.roomNumber),
    timetableEntries: 0,
    bookings: 0,
    facultyAllocations: 0,
    sectionHomeRooms: 0,
    examSchedules: 0,
    examSeatAssignments: 0,
  };
  for (const r of floorRooms) {
    const u = usageMap.get(r.id);
    if (!u) continue;
    counts.timetableEntries = (counts.timetableEntries || 0) + u.timetableEntries;
    counts.bookings = (counts.bookings || 0) + u.bookings;
    counts.facultyAllocations = (counts.facultyAllocations || 0) + u.facultyAllocations;
    counts.sectionHomeRooms = (counts.sectionHomeRooms || 0) + u.sectionHomeRooms;
    counts.examSchedules = (counts.examSchedules || 0) + u.examSchedules;
    counts.examSeatAssignments = (counts.examSeatAssignments || 0) + u.examSeatAssignments;
  }

  // Also check faculty room allocations matching this building name/code + floor name
  const [bld] = await db.select().from(buildings).where(eq(buildings.id, buildingId)).limit(1);
  if (bld) {
    const [facRoomRows, activeFacAllocs] = await Promise.all([
      db.select().from(facultyRooms),
      db.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
    ]);
    const activeIds = new Set(activeFacAllocs.map((a) => a.roomId));
    const bName = normalizeBuildingMatchKey(bld.name);
    const bCode = normalizeBuildingMatchKey(bld.code);
    const fName = floor.name.trim().toLowerCase();
    const extraFacAllocs = facRoomRows.filter((fr) => {
      if (!activeIds.has(fr.id)) return false;
      const frB = normalizeBuildingMatchKey(fr.building);
      return (frB === bName || frB === bCode) && fr.floor.trim().toLowerCase() === fName;
    }).length;
    if (extraFacAllocs > (counts.facultyAllocations || 0)) {
      counts.facultyAllocations = extraFacAllocs;
    }
  }

  return {
    floor,
    counts,
    blockers: describeUsageBlockers(counts),
  };
}

export async function getBlockDeleteCheck(buildingId: number) {
  const [bld] = await db.select().from(buildings).where(eq(buildings.id, buildingId)).limit(1);
  if (!bld) {
    return { building: null, blockers: describeUsageBlockers({}), counts: {} as UsageBlockerCounts };
  }

  const [allRooms, examPlanRows, facRoomRows, activeFacAllocs] = await Promise.all([
    db.select().from(rooms),
    db.select({ id: examRoomPlans.id }).from(examRoomPlans).where(eq(examRoomPlans.buildingId, buildingId)),
    db.select().from(facultyRooms),
    db.select().from(facultyRoomAllocations).where(eq(facultyRoomAllocations.status, 'ACTIVE')),
  ]);

  const bName = normalizeBuildingMatchKey(bld.name);
  const bCode = normalizeBuildingMatchKey(bld.code);
  const blockRooms = allRooms.filter((r) => {
    if (r.buildingId === bld.id) return true;
    if (r.buildingId == null) {
      const rb = normalizeBuildingMatchKey(r.building);
      return rb === bName || rb === bCode;
    }
    return false;
  });

  const usageMap = await buildUsageMapsForRooms(blockRooms);
  const counts: UsageBlockerCounts = {
    rooms: blockRooms.length,
    roomNumbers: blockRooms.map((r) => r.roomNumber),
    timetableEntries: 0,
    bookings: 0,
    facultyAllocations: 0,
    sectionHomeRooms: 0,
    examSchedules: 0,
    examSeatAssignments: 0,
    examRoomPlans: examPlanRows.length,
  };
  for (const r of blockRooms) {
    const u = usageMap.get(r.id);
    if (!u) continue;
    counts.timetableEntries = (counts.timetableEntries || 0) + u.timetableEntries;
    counts.bookings = (counts.bookings || 0) + u.bookings;
    counts.facultyAllocations = (counts.facultyAllocations || 0) + u.facultyAllocations;
    counts.sectionHomeRooms = (counts.sectionHomeRooms || 0) + u.sectionHomeRooms;
    counts.examSchedules = (counts.examSchedules || 0) + u.examSchedules;
    counts.examSeatAssignments = (counts.examSeatAssignments || 0) + u.examSeatAssignments;
  }

  const activeFacRoomIds = new Set(activeFacAllocs.map((a) => a.roomId));
  const extraFacAllocs = facRoomRows.filter((fr) => {
    if (!activeFacRoomIds.has(fr.id)) return false;
    const frB = normalizeBuildingMatchKey(fr.building);
    return frB === bName || frB === bCode;
  }).length;
  if (extraFacAllocs > (counts.facultyAllocations || 0)) {
    counts.facultyAllocations = extraFacAllocs;
  }

  return {
    building: bld,
    counts,
    blockers: describeUsageBlockers(counts),
  };
}

export async function getEnrichedBuildingsAndUnassigned() {
  const [allBuildings, allFloors, allAccess, allDepts, allRooms] = await Promise.all([
    db.select().from(buildings).orderBy(asc(buildings.code)),
    db.select().from(buildingFloors).orderBy(asc(buildingFloors.levelOrder), asc(buildingFloors.id)),
    db.select().from(departmentBuildingAccess),
    db.select().from(departments).orderBy(asc(departments.code)),
    db.select().from(rooms).orderBy(asc(rooms.building), asc(rooms.roomNumber)),
  ]);

  const usageMap = await buildUsageMapsForRooms(allRooms);
  const deptMap = new Map(allDepts.map((d) => [d.id, d]));

  const enrichRoom = (r: RoomRow): EnrichedRoom => {
    const dept = r.departmentId ? deptMap.get(r.departmentId) || null : null;
    const u = usageMap.get(r.id) || {
      timetableEntries: 0,
      bookings: 0,
      facultyAllocations: 0,
      sectionHomeRooms: 0,
      examSchedules: 0,
      examSeatAssignments: 0,
    };
    return {
      ...r,
      departmentCode: dept?.code ?? null,
      departmentName: dept?.name ?? null,
      isAutoSchedulable: isRoomAutoSchedulable(r),
      usage: u,
    };
  };

  const roomsByBuildingId = new Map<number, EnrichedRoom[]>();
  const unassignedByName = new Map<string, EnrichedRoom[]>();

  for (const r of allRooms) {
    const enriched = enrichRoom(r);
    const matchedBuilding = findMatchingBuilding(r, allBuildings);
    if (matchedBuilding) {
      const list = roomsByBuildingId.get(matchedBuilding.id) || [];
      list.push(enriched);
      roomsByBuildingId.set(matchedBuilding.id, list);
    } else {
      const groupName = String(r.building || 'Unassigned').trim() || 'Unassigned';
      const list = unassignedByName.get(groupName) || [];
      list.push(enriched);
      unassignedByName.set(groupName, list);
    }
  }

  const enrichedBuildings = allBuildings.map((b) => {
    const accessRows = allAccess
      .filter((a) => a.buildingId === b.id)
      .map((a) => ({
        ...a,
        departmentCode: deptMap.get(a.departmentId)?.code || '',
        departmentName: deptMap.get(a.departmentId)?.name || '',
      }));
    const homeDepartmentIds = accessRows
      .filter((a) => a.accessType === 'HOME')
      .map((a) => a.departmentId);

    const bRooms = roomsByBuildingId.get(b.id) || [];
    const bFloors = allFloors
      .filter((f) => f.buildingId === b.id)
      .map((f) => ({
        ...f,
        roomCount: bRooms.filter(
          (r) =>
            r.floorId === f.id ||
            (r.floorId == null && r.floor.trim().toLowerCase() === f.name.trim().toLowerCase())
        ).length,
      }));

    return {
      ...b,
      floors: Math.max(b.floors, bFloors.length),
      floorsList: bFloors,
      departments: accessRows,
      homeDepartmentIds,
      roomCount: bRooms.length,
    };
  });

  const unassignedGroups = Array.from(unassignedByName.entries())
    .map(([buildingName, grpRooms]) => ({
      buildingName,
      roomCount: grpRooms.length,
      rooms: grpRooms,
    }))
    .sort((a, b) => b.roomCount - a.roomCount || a.buildingName.localeCompare(b.buildingName));

  return {
    buildings: enrichedBuildings,
    access: allAccess,
    unassignedGroups,
    unassignedRoomCount: unassignedGroups.reduce((acc, g) => acc + g.roomCount, 0),
    allRooms: allRooms.map(enrichRoom),
  };
}
