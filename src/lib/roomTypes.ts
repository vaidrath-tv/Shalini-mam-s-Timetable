export const SPACE_TYPE_OPTIONS = [
  { value: 'CLASSROOM', label: 'Classroom', schedulable: true },
  { value: 'LAB', label: 'Lab', schedulable: true },
  { value: 'COMPUTER_LAB', label: 'Computer Lab', schedulable: true },
  { value: 'FACULTY_CHAMBER', label: 'Faculty Chamber', schedulable: false },
  { value: 'OFFICE_ROOM', label: 'Office Room', schedulable: false },
  { value: 'HOD_CABIN', label: 'HOD Cabin', schedulable: false },
  { value: 'LIBRARY', label: 'Library', schedulable: false },
  { value: 'SEMINAR_HALL', label: 'Seminar Hall', schedulable: true },
  { value: 'STAFF_ROOM', label: 'Staff Room', schedulable: false },
  { value: 'WASHROOM', label: 'Washroom', schedulable: false },
  { value: 'OTHER', label: 'Other', schedulable: false },
] as const;

export type SpaceType = (typeof SPACE_TYPE_OPTIONS)[number]['value'];

export const LEGACY_SPACE_TYPE_LABELS: Record<string, string> = {
  PHYSICS_LAB: 'Physics Lab',
  CHEMISTRY_LAB: 'Chemistry Lab',
  ELECTRONICS_LAB: 'Electronics Lab',
  STUDY_ROOM: 'Study Room',
  AUDITORIUM: 'Auditorium',
  SPORTS_FACILITY: 'Sports Facility',
  FACULTY_CABIN: 'Faculty Chamber',
  HOD_OFFICE: 'HOD Cabin',
  DEAN_OFFICE: 'Office Room',
  SHARED_STAFF_ROOM: 'Staff Room',
  RESEARCH_CABIN: 'Faculty Chamber',
  LAB_INCHARGE_ROOM: 'Lab',
};

export const ALLOWED_SPACE_TYPES = new Set<string>([
  ...SPACE_TYPE_OPTIONS.map((o) => o.value),
  'PHYSICS_LAB',
  'CHEMISTRY_LAB',
  'ELECTRONICS_LAB',
  'STUDY_ROOM',
  'AUDITORIUM',
  'SPORTS_FACILITY',
]);

export const ROOM_STATUS_OPTIONS = [
  { value: 'AVAILABLE', label: 'Available' },
  { value: 'MAINTENANCE', label: 'Under Maintenance' },
  { value: 'UNAVAILABLE', label: 'Unavailable' },
  { value: 'INACTIVE', label: 'Inactive' },
] as const;

export type RoomStatus = (typeof ROOM_STATUS_OPTIONS)[number]['value'];

export const ROOM_MANAGE_ROLES = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEPT_ADMIN'] as const;

export function canManageRoomsAndBlocks(role?: string | null): boolean {
  if (!role) return false;
  return (ROOM_MANAGE_ROLES as readonly string[]).includes(String(role).toUpperCase());
}

export function getSpaceTypeLabel(roomType?: string | null): string {
  const key = String(roomType || 'CLASSROOM').toUpperCase();
  const match = SPACE_TYPE_OPTIONS.find((o) => o.value === key);
  if (match) return match.label;
  if (LEGACY_SPACE_TYPE_LABELS[key]) return LEGACY_SPACE_TYPE_LABELS[key];
  return key
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function getRoomStatusLabel(status?: string | null): string {
  const key = String(status || 'AVAILABLE').toUpperCase();
  const match = ROOM_STATUS_OPTIONS.find((o) => o.value === key);
  return match ? match.label : key;
}

/**
 * Only classrooms, labs (including specialized legacy lab types), and seminar halls
 * may be picked by the timetable auto-scheduler.
 */
export function isAutoSchedulableRoomType(roomType?: string | null): boolean {
  const rt = String(roomType || '').trim().toUpperCase();
  if (!rt) return false;
  if (rt === 'CLASSROOM' || rt === 'SEMINAR_HALL' || rt === 'LAB' || rt === 'COMPUTER_LAB') {
    return true;
  }
  if (
    rt === 'PHYSICS_LAB' ||
    rt === 'CHEMISTRY_LAB' ||
    rt === 'ELECTRONICS_LAB' ||
    rt === 'MECHANICAL_LAB' ||
    rt === 'CIVIL_LAB' ||
    rt === 'ELECTRICAL_LAB'
  ) {
    return true;
  }
  return false;
}

export function isRoomAutoSchedulable(room: {
  roomType?: string | null;
  active?: boolean | null;
  status?: string | null;
}): boolean {
  if (room.active === false) return false;
  const status = String(room.status || 'AVAILABLE').trim().toUpperCase();
  if (status !== 'AVAILABLE') return false;
  return isAutoSchedulableRoomType(room.roomType);
}

export function isLabSpaceType(roomType?: string | null): boolean {
  const rt = String(roomType || '').trim().toUpperCase();
  return (
    rt === 'LAB' ||
    rt === 'COMPUTER_LAB' ||
    rt === 'PHYSICS_LAB' ||
    rt === 'CHEMISTRY_LAB' ||
    rt === 'ELECTRONICS_LAB' ||
    rt === 'MECHANICAL_LAB' ||
    rt === 'CIVIL_LAB' ||
    rt === 'ELECTRICAL_LAB'
  );
}

export function formatFloorName(levelOrder: number): string {
  if (levelOrder < 0) {
    const depth = Math.abs(levelOrder);
    return depth === 1 ? 'Basement' : `Basement ${depth}`;
  }
  if (levelOrder === 0) return 'Ground Floor';
  const mod100 = levelOrder % 100;
  let suffix = 'th';
  if (mod100 < 11 || mod100 > 13) {
    if (levelOrder % 10 === 1) suffix = 'st';
    else if (levelOrder % 10 === 2) suffix = 'nd';
    else if (levelOrder % 10 === 3) suffix = 'rd';
  }
  return `${levelOrder}${suffix} Floor`;
}

export function parseFloorLevelOrder(name?: string | null): number {
  const raw = String(name || '').trim().toLowerCase();
  if (!raw || raw === 'g' || raw === 'gf' || raw.includes('ground')) return 0;
  if (raw.includes('basement') || raw === 'b1' || raw === 'b') {
    const m = raw.match(/(\d+)/);
    return m ? -Number(m[1]) : -1;
  }
  if (raw.includes('outdoor') || raw.includes('terrace') || raw.includes('roof')) {
    return 99;
  }
  const m = raw.match(/(-?\d+)/);
  if (m) return Number(m[1]);
  return 0;
}

export function normalizeRoomNumberKey(roomNumber?: string | null): string {
  return String(roomNumber || '').trim().toUpperCase();
}

export function normalizeBuildingMatchKey(name?: string | null): string {
  return String(name || '').trim().toLowerCase();
}

export function findMatchingBuilding<
  T extends { id: number; code: string; name: string }
>(
  room: { buildingId?: number | null; building?: string | null },
  buildingsList: T[]
): T | null {
  if (room.buildingId != null) {
    const byId = buildingsList.find((b) => b.id === room.buildingId);
    if (byId) return byId;
  }
  const roomKey = normalizeBuildingMatchKey(room.building);
  if (!roomKey) return null;
  return (
    buildingsList.find(
      (b) =>
        normalizeBuildingMatchKey(b.name) === roomKey ||
        normalizeBuildingMatchKey(b.code) === roomKey
    ) || null
  );
}

export function checkDuplicateRoomNumberInBlock(
  existingRooms: Array<{ id: number; roomNumber: string; buildingId?: number | null; building?: string | null }>,
  candidate: { roomNumber: string; buildingId?: number | null; building?: string | null },
  excludeRoomId?: number | null
): { duplicate: boolean; conflictRoom?: { id: number; roomNumber: string; building?: string | null } } {
  const targetKey = normalizeRoomNumberKey(candidate.roomNumber);
  if (!targetKey) return { duplicate: false };
  const targetBuildingKey = normalizeBuildingMatchKey(candidate.building);

  for (const r of existingRooms) {
    if (excludeRoomId != null && r.id === excludeRoomId) continue;
    const sameBlock =
      candidate.buildingId != null && r.buildingId != null
        ? r.buildingId === candidate.buildingId
        : candidate.buildingId == null && r.buildingId == null
        ? normalizeBuildingMatchKey(r.building) === targetBuildingKey
        : false;
    if (sameBlock && normalizeRoomNumberKey(r.roomNumber) === targetKey) {
      return { duplicate: true, conflictRoom: r };
    }
  }
  return { duplicate: false };
}

export interface UsageBlockerCounts {
  rooms?: number;
  roomNumbers?: string[];
  timetableEntries?: number;
  bookings?: number;
  facultyAllocations?: number;
  sectionHomeRooms?: number;
  examSchedules?: number;
  examSeatAssignments?: number;
  examRoomPlans?: number;
}

export function describeUsageBlockers(usage: UsageBlockerCounts): {
  blocked: boolean;
  items: string[];
  summary: string;
} {
  const items: string[] = [];
  if (usage.rooms && usage.rooms > 0) {
    const sample = usage.roomNumbers?.length
      ? ` (${usage.roomNumbers.slice(0, 5).join(', ')}${usage.roomNumbers.length > 5 ? ', ...' : ''})`
      : '';
    items.push(`${usage.rooms} room${usage.rooms === 1 ? '' : 's'}${sample}`);
  }
  if (usage.timetableEntries && usage.timetableEntries > 0) {
    items.push(`${usage.timetableEntries} timetable entr${usage.timetableEntries === 1 ? 'y' : 'ies'}`);
  }
  if (usage.bookings && usage.bookings > 0) {
    items.push(`${usage.bookings} room booking${usage.bookings === 1 ? '' : 's'}`);
  }
  if (usage.facultyAllocations && usage.facultyAllocations > 0) {
    items.push(`${usage.facultyAllocations} active faculty allocation${usage.facultyAllocations === 1 ? '' : 's'}`);
  }
  if (usage.sectionHomeRooms && usage.sectionHomeRooms > 0) {
    items.push(`${usage.sectionHomeRooms} section home room assignment${usage.sectionHomeRooms === 1 ? '' : 's'}`);
  }
  if (usage.examSchedules && usage.examSchedules > 0) {
    items.push(`${usage.examSchedules} exam schedule${usage.examSchedules === 1 ? '' : 's'}`);
  }
  if (usage.examSeatAssignments && usage.examSeatAssignments > 0) {
    items.push(`${usage.examSeatAssignments} exam seat assignment${usage.examSeatAssignments === 1 ? '' : 's'}`);
  }
  if (usage.examRoomPlans && usage.examRoomPlans > 0) {
    items.push(`${usage.examRoomPlans} exam room plan${usage.examRoomPlans === 1 ? '' : 's'}`);
  }

  return {
    blocked: items.length > 0,
    items,
    summary: items.join(', '),
  };
}
