import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Building2,
  DoorOpen,
  Edit3,
  Layers,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  BuildingFloorItem,
  BuildingItem,
  NavSection,
  ReferenceData,
  Room,
  TimetableEntry,
  UnassignedRoomGroup,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  ROOM_STATUS_OPTIONS,
  SPACE_TYPE_OPTIONS,
  canManageRoomsAndBlocks,
  getRoomStatusLabel,
  getSpaceTypeLabel,
  isAutoSchedulableRoomType,
  parseFloorLevelOrder,
} from '../lib/roomTypes';

interface RoomsAndLabsModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  entries: TimetableEntry[];
  onRefresh: () => void;
  onNavigate?: (sec: NavSection) => void;
}

interface FloorWithRooms extends BuildingFloorItem {
  rooms: Room[];
}

interface BlockDetailResponse {
  building: BuildingItem;
  floors: FloorWithRooms[];
  ungroupedRooms: Room[];
  totalRooms: number;
  canManage: boolean;
  deleteCheck: {
    blocked: boolean;
    summary: string;
    items: string[];
  };
}

interface BuildingsResponse {
  buildings: BuildingItem[];
  unassignedGroups: UnassignedRoomGroup[];
  unassignedRoomCount: number;
  canManage: boolean;
}

interface DeleteModalState {
  kind: 'BLOCK' | 'FLOOR' | 'ROOM';
  id: number;
  buildingId?: number;
  title: string;
  subtitle: string;
  error?: string | null;
  blockers?: string[];
  submitting?: boolean;
}

function getStatusClasses(status?: string, active?: boolean): string {
  const s = active === false ? 'INACTIVE' : String(status || 'AVAILABLE').toUpperCase();
  if (s === 'AVAILABLE') {
    return 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/70';
  }
  if (s === 'MAINTENANCE') {
    return 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/70';
  }
  return 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/70';
}

export const RoomsAndLabsModule: React.FC<RoomsAndLabsModuleProps> = ({
  user,
  reference,
  entries,
  onRefresh,
  onNavigate,
}) => {
  const canManage = canManageRoomsAndBlocks(user.role);

  const [buildings, setBuildings] = useState<BuildingItem[]>([]);
  const [unassignedGroups, setUnassignedGroups] = useState<UnassignedRoomGroup[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  const [allRooms, setAllRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Selected block detail view
  const [selectedBlockId, setSelectedBlockId] = useState<number | null>(null);
  const [blockDetail, setBlockDetail] = useState<BlockDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Filters
  const [overviewSearch, setOverviewSearch] = useState('');
  const [overviewTypeFilter, setOverviewTypeFilter] = useState('ALL');
  const [floorFilter, setFloorFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [roomSearch, setRoomSearch] = useState('');

  // Loading VVCE blocks
  const [loadingVvceBlocks, setLoadingVvceBlocks] = useState(false);

  // Block create/edit modal
  const [blockModal, setBlockModal] = useState<{
    mode: 'CREATE' | 'EDIT';
    id?: number;
    code: string;
    name: string;
    description: string;
    floors: number;
    homeDepartmentIds: number[];
    saving: boolean;
    error: string | null;
  } | null>(null);

  // Floor add/rename modal
  const [floorModal, setFloorModal] = useState<{
    mode: 'CREATE' | 'EDIT';
    buildingId: number;
    floorId?: number;
    name: string;
    levelOrder: number;
    saving: boolean;
    error: string | null;
  } | null>(null);

  // Room add/edit/move modal
  const [roomModal, setRoomModal] = useState<{
    mode: 'CREATE' | 'EDIT' | 'MOVE';
    id?: number;
    roomNumber: string;
    name: string;
    roomType: string;
    buildingId: string;
    buildingText: string;
    floorId: string;
    floorText: string;
    capacity: number;
    departmentId: string;
    facilities: string;
    status: string;
    notes: string;
    saving: boolean;
    error: string | null;
  } | null>(null);

  // Assign legacy unassigned room(s) modal
  const [assignModal, setAssignModal] = useState<{
    label: string;
    roomIds: number[];
    roomNumbers: string[];
    targetBuildingId: string;
    targetFloorId: string;
    saving: boolean;
    error: string | null;
  } | null>(null);

  // Delete confirmation modal
  const [deleteModal, setDeleteModal] = useState<DeleteModalState | null>(null);

  const occupancyMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const e of entries) {
      if (e.roomId && !e.isCancelled) {
        map.set(e.roomId, (map.get(e.roomId) || 0) + (e.durationSlots || 1));
      }
    }
    return map;
  }, [entries]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const [bldRes, roomsRes] = await Promise.all([
        apiFetch<BuildingsResponse>('/api/buildings'),
        apiFetch<{ rooms: Room[]; canManage: boolean }>('/api/rooms'),
      ]);
      setBuildings(bldRes.buildings || []);
      setUnassignedGroups(bldRes.unassignedGroups || []);
      setUnassignedCount(bldRes.unassignedRoomCount || 0);
      setAllRooms(roomsRes.rooms || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load blocks and rooms.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBlockDetail = useCallback(async (blockId: number) => {
    setLoadingDetail(true);
    try {
      const res = await apiFetch<BlockDetailResponse>(`/api/buildings/${blockId}`);
      setBlockDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load block details.');
      setSelectedBlockId(null);
      setBlockDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (selectedBlockId !== null) {
      setFloorFilter('ALL');
      setTypeFilter('ALL');
      setRoomSearch('');
      void loadBlockDetail(selectedBlockId);
    } else {
      setBlockDetail(null);
    }
  }, [selectedBlockId, loadBlockDetail]);

  const refreshAll = async () => {
    await loadOverview();
    if (selectedBlockId !== null) {
      await loadBlockDetail(selectedBlockId);
    }
    onRefresh();
  };

  const handleLoadVvceBlocks = async () => {
    setLoadingVvceBlocks(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/buildings/load-vvce-blocks', {
        method: 'POST',
      });
      setMessage(res.message);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load VVCE blocks.');
    } finally {
      setLoadingVvceBlocks(false);
    }
  };

  const openCreateBlockModal = () => {
    setBlockModal({
      mode: 'CREATE',
      code: '',
      name: '',
      description: '',
      floors: 4,
      homeDepartmentIds: [],
      saving: false,
      error: null,
    });
  };

  const openEditBlockModal = (b: BuildingItem) => {
    const homeIds =
      b.homeDepartmentIds ||
      (b.departments || []).filter((d) => d.accessType === 'HOME').map((d) => d.departmentId);
    setBlockModal({
      mode: 'EDIT',
      id: b.id,
      code: b.code,
      name: b.name,
      description: b.description || '',
      floors: Math.max(1, b.floors || 1),
      homeDepartmentIds: homeIds,
      saving: false,
      error: null,
    });
  };

  const handleSaveBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockModal) return;
    setBlockModal({ ...blockModal, saving: true, error: null });
    try {
      if (blockModal.mode === 'CREATE') {
        await apiFetch('/api/buildings', {
          method: 'POST',
          body: JSON.stringify({
            code: blockModal.code.trim(),
            name: blockModal.name.trim(),
            description: blockModal.description.trim(),
            floors: blockModal.floors,
            homeDepartmentIds: blockModal.homeDepartmentIds,
          }),
        });
        setMessage(`Block "${blockModal.name.trim()}" created with Ground Floor and upper floors.`);
      } else if (blockModal.id) {
        await apiFetch(`/api/buildings/${blockModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            code: blockModal.code.trim(),
            name: blockModal.name.trim(),
            description: blockModal.description.trim(),
            floors: blockModal.floors,
            homeDepartmentIds: blockModal.homeDepartmentIds,
          }),
        });
        setMessage(`Block "${blockModal.name.trim()}" updated.`);
      }
      setBlockModal(null);
      await refreshAll();
    } catch (err) {
      setBlockModal((prev) =>
        prev ? { ...prev, saving: false, error: err instanceof Error ? err.message : 'Unable to save block.' } : null
      );
    }
  };

  const handleSaveFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!floorModal) return;
    setFloorModal({ ...floorModal, saving: true, error: null });
    try {
      if (floorModal.mode === 'CREATE') {
        await apiFetch(`/api/buildings/${floorModal.buildingId}/floors`, {
          method: 'POST',
          body: JSON.stringify({
            name: floorModal.name.trim(),
            levelOrder: floorModal.levelOrder,
          }),
        });
        setMessage(`Added floor "${floorModal.name.trim()}".`);
      } else if (floorModal.floorId) {
        await apiFetch(`/api/buildings/${floorModal.buildingId}/floors/${floorModal.floorId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: floorModal.name.trim(),
            levelOrder: floorModal.levelOrder,
          }),
        });
        setMessage(`Updated floor "${floorModal.name.trim()}".`);
      }
      setFloorModal(null);
      await refreshAll();
    } catch (err) {
      setFloorModal((prev) =>
        prev ? { ...prev, saving: false, error: err instanceof Error ? err.message : 'Unable to save floor.' } : null
      );
    }
  };

  const openCreateRoomModal = (opts?: { buildingId?: number; floorId?: number; floorName?: string }) => {
    const defaultBuilding =
      (opts?.buildingId ? buildings.find((b) => b.id === opts.buildingId) : null) ||
      (selectedBlockId ? buildings.find((b) => b.id === selectedBlockId) : null) ||
      buildings[0] ||
      null;
    const defaultFloor =
      (opts?.floorId ? defaultBuilding?.floorsList?.find((f) => f.id === opts.floorId) : null) ||
      defaultBuilding?.floorsList?.[0] ||
      null;
    setRoomModal({
      mode: 'CREATE',
      roomNumber: '',
      name: '',
      roomType: 'CLASSROOM',
      buildingId: defaultBuilding ? String(defaultBuilding.id) : '',
      buildingText: defaultBuilding ? defaultBuilding.name : '',
      floorId: defaultFloor ? String(defaultFloor.id) : '',
      floorText: opts?.floorName || defaultFloor?.name || 'Ground Floor',
      capacity: 60,
      departmentId: '',
      facilities: '',
      status: 'AVAILABLE',
      notes: '',
      saving: false,
      error: null,
    });
  };

  const openEditOrMoveRoomModal = (r: Room, mode: 'EDIT' | 'MOVE') => {
    const matchedBld =
      (r.buildingId ? buildings.find((b) => b.id === r.buildingId) : null) ||
      buildings.find(
        (b) =>
          b.name.toLowerCase() === r.building.toLowerCase() ||
          b.code.toLowerCase() === r.building.toLowerCase()
      ) ||
      null;
    const matchedFloor =
      matchedBld?.floorsList?.find(
        (f) => f.id === r.floorId || f.name.toLowerCase() === r.floor.toLowerCase()
      ) || null;
    setRoomModal({
      mode,
      id: r.id,
      roomNumber: r.roomNumber,
      name: r.name || '',
      roomType: r.roomType || 'CLASSROOM',
      buildingId: matchedBld ? String(matchedBld.id) : '',
      buildingText: r.building,
      floorId: matchedFloor ? String(matchedFloor.id) : '',
      floorText: r.floor || 'Ground Floor',
      capacity: r.capacity ?? 0,
      departmentId: r.departmentId ? String(r.departmentId) : '',
      facilities: (r.equipment || []).join(', '),
      status: r.active === false ? 'INACTIVE' : String(r.status || 'AVAILABLE').toUpperCase(),
      notes: r.notes || '',
      saving: false,
      error: null,
    });
  };

  const handleSaveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomModal) return;
    setRoomModal({ ...roomModal, saving: true, error: null });
    try {
      const payload = {
        roomNumber: roomModal.roomNumber.trim(),
        name: roomModal.name.trim(),
        roomType: roomModal.roomType,
        buildingId: roomModal.buildingId ? Number(roomModal.buildingId) : null,
        building: roomModal.buildingId ? undefined : roomModal.buildingText.trim(),
        floorId: roomModal.floorId ? Number(roomModal.floorId) : null,
        floor: roomModal.floorId ? undefined : roomModal.floorText.trim() || 'Ground Floor',
        capacity: Number(roomModal.capacity) || 0,
        departmentId: roomModal.departmentId ? Number(roomModal.departmentId) : null,
        facilities: roomModal.facilities,
        status: roomModal.status,
        notes: roomModal.notes.trim(),
      };

      if (roomModal.mode === 'CREATE') {
        await apiFetch('/api/rooms', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage(`Space "${payload.roomNumber.toUpperCase()}" added.`);
      } else if (roomModal.id) {
        await apiFetch(`/api/rooms/${roomModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setMessage(
          roomModal.mode === 'MOVE'
            ? `Space "${payload.roomNumber.toUpperCase()}" moved.`
            : `Space "${payload.roomNumber.toUpperCase()}" updated.`
        );
      }
      setRoomModal(null);
      await refreshAll();
    } catch (err) {
      setRoomModal((prev) =>
        prev ? { ...prev, saving: false, error: err instanceof Error ? err.message : 'Unable to save space.' } : null
      );
    }
  };

  const handleConfirmAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModal) return;
    if (!assignModal.targetBuildingId) {
      setAssignModal({ ...assignModal, error: 'Please select a target block.' });
      return;
    }
    setAssignModal({ ...assignModal, saving: true, error: null });
    try {
      const res = await apiFetch<{ assignedCount: number; targetBuilding: { name: string } }>(
        '/api/rooms/assign-block',
        {
          method: 'POST',
          body: JSON.stringify({
            roomIds: assignModal.roomIds,
            buildingId: Number(assignModal.targetBuildingId),
            floorId: assignModal.targetFloorId ? Number(assignModal.targetFloorId) : null,
          }),
        }
      );
      setMessage(`Assigned ${res.assignedCount} room(s) to ${res.targetBuilding.name}.`);
      setAssignModal(null);
      await refreshAll();
    } catch (err) {
      setAssignModal((prev) =>
        prev ? { ...prev, saving: false, error: err instanceof Error ? err.message : 'Unable to assign rooms.' } : null
      );
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteModal) return;
    setDeleteModal({ ...deleteModal, submitting: true, error: null, blockers: undefined });
    try {
      if (deleteModal.kind === 'BLOCK') {
        await apiFetch(`/api/buildings/${deleteModal.id}`, { method: 'DELETE' });
        setMessage(`Deleted block "${deleteModal.title}".`);
        if (selectedBlockId === deleteModal.id) {
          setSelectedBlockId(null);
        }
      } else if (deleteModal.kind === 'FLOOR' && deleteModal.buildingId) {
        await apiFetch(`/api/buildings/${deleteModal.buildingId}/floors/${deleteModal.id}`, {
          method: 'DELETE',
        });
        setMessage(`Removed floor "${deleteModal.title}".`);
      } else if (deleteModal.kind === 'ROOM') {
        await apiFetch(`/api/rooms/${deleteModal.id}`, { method: 'DELETE' });
        setMessage(`Deleted space "${deleteModal.title}".`);
      }
      setDeleteModal(null);
      await refreshAll();
    } catch (err) {
      const errObj = err as Error & { blockers?: string[] };
      setDeleteModal((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              error: errObj.message || 'Delete failed because this item is in use.',
              blockers: errObj.blockers,
            }
          : null
      );
    }
  };

  const selectedModalBuildingFloors = useMemo(() => {
    if (!roomModal?.buildingId) return [];
    const b = buildings.find((x) => x.id === Number(roomModal.buildingId));
    return [...(b?.floorsList || [])].sort((a, c) => a.levelOrder - c.levelOrder || a.id - c.id);
  }, [roomModal?.buildingId, buildings]);

  const assignTargetFloors = useMemo(() => {
    if (!assignModal?.targetBuildingId) return [];
    const b = buildings.find((x) => x.id === Number(assignModal.targetBuildingId));
    return [...(b?.floorsList || [])].sort((a, c) => a.levelOrder - c.levelOrder || a.id - c.id);
  }, [assignModal?.targetBuildingId, buildings]);

  const renderSpaceCard = (r: Room, compact = false) => {
    const hrs = occupancyMap.get(r.id) || 0;
    const pct = Math.min(100, Math.round((hrs / 36) * 100));
    const statusKey = r.active === false ? 'INACTIVE' : r.status || 'AVAILABLE';
    const schedulable = r.isAutoSchedulable ?? (r.active !== false && statusKey === 'AVAILABLE' && isAutoSchedulableRoomType(r.roomType));
    const usageCount =
      (r.usage?.timetableEntries || 0) +
      (r.usage?.bookings || 0) +
      (r.usage?.facultyAllocations || 0) +
      (r.usage?.sectionHomeRooms || 0) +
      (r.usage?.examSchedules || 0);

    return (
      <div
        key={r.id}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col justify-between gap-3 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
      >
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-base font-bold text-slate-900 dark:text-white">
                  {r.roomNumber}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${getStatusClasses(
                    statusKey,
                    r.active
                  )}`}
                >
                  {getRoomStatusLabel(statusKey)}
                </span>
              </div>
              {r.name && (
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate mt-0.5">
                  {r.name}
                </p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {getSpaceTypeLabel(r.roomType)}
                {!compact ? ` · ${r.building} · ${r.floor}` : ''}
                {r.departmentCode ? ` · ${r.departmentCode}` : ''}
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Capacity
              </div>
              <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {r.capacity}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className={`px-2 py-0.5 rounded font-medium ${
                schedulable
                  ? 'bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-300'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              {schedulable ? 'Auto-scheduler eligible' : 'Not auto-scheduled'}
            </span>
            {usageCount > 0 && (
              <span className="text-slate-500 dark:text-slate-400">
                In use ({usageCount})
              </span>
            )}
          </div>

          {r.equipment && r.equipment.length > 0 && (
            <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
              {r.equipment.join(' · ')}
            </p>
          )}

          {r.notes && (
            <p className="text-xs italic text-slate-500 dark:text-slate-400 line-clamp-2">
              {r.notes}
            </p>
          )}
        </div>

        <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          {schedulable && (
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-slate-500 dark:text-slate-400">Weekly Utilization</span>
                <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                  {hrs} hrs ({pct}%)
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#0F294A] dark:bg-amber-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          {canManage && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => openEditOrMoveRoomModal(r, 'EDIT')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => openEditOrMoveRoomModal(r, 'MOVE')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                Move
              </button>
              <button
                type="button"
                onClick={() =>
                  setDeleteModal({
                    kind: 'ROOM',
                    id: r.id,
                    title: r.roomNumber,
                    subtitle: `${getSpaceTypeLabel(r.roomType)} in ${r.building}, ${r.floor}`,
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer ml-auto"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ============================================================================
  // SHARED MODALS
  // ============================================================================
  const modals = (
    <>
      {blockModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveBlock}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-5 sm:p-6 space-y-4 shadow-2xl my-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {blockModal.mode === 'CREATE' ? 'Add Academic Block' : 'Edit Academic Block'}
              </h3>
              <button
                type="button"
                onClick={() => setBlockModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {blockModal.error && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
                {blockModal.error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Block Code *
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. M-BLOCK"
                  value={blockModal.code}
                  onChange={(e) => setBlockModal({ ...blockModal, code: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Block Name *
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. M-Block"
                  value={blockModal.name}
                  onChange={(e) => setBlockModal({ ...blockModal, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Number of Floors (includes Ground Floor)
              </label>
              <input
                required
                type="number"
                min={1}
                max={20}
                value={blockModal.floors}
                onChange={(e) =>
                  setBlockModal({ ...blockModal, floors: Math.max(1, Number(e.target.value) || 1) })
                }
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description
              </label>
              <textarea
                rows={2}
                placeholder="Departments, labs, or campus landmarks in this block..."
                value={blockModal.description}
                onChange={(e) => setBlockModal({ ...blockModal, description: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                HOME Departments
              </label>
              <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2 bg-slate-50/70 dark:bg-slate-950/60">
                {reference.departments.map((d) => {
                  const checked = blockModal.homeDepartmentIds.includes(d.id);
                  return (
                    <label
                      key={d.id}
                      className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setBlockModal((prev) => {
                            if (!prev) return null;
                            const next = checked
                              ? prev.homeDepartmentIds.filter((id) => id !== d.id)
                              : [...prev.homeDepartmentIds, d.id];
                            return { ...prev, homeDepartmentIds: next };
                          });
                        }}
                      />
                      <span className="truncate">
                        <span className="font-semibold">{d.code}</span> — {d.name}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBlockModal(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={blockModal.saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 cursor-pointer disabled:opacity-60"
              >
                {blockModal.saving ? 'Saving...' : blockModal.mode === 'CREATE' ? 'Create Block' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {floorModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveFloor}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {floorModal.mode === 'CREATE' ? 'Add Floor' : 'Rename Floor'}
              </h3>
              <button
                type="button"
                onClick={() => setFloorModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {floorModal.error && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
                {floorModal.error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Floor Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Ground Floor, 4th Floor, Basement"
                value={floorModal.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setFloorModal({
                    ...floorModal,
                    name: val,
                    levelOrder:
                      floorModal.mode === 'CREATE' ? parseFloorLevelOrder(val) : floorModal.levelOrder,
                  });
                }}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Level Order (0 = Ground Floor, -1 = Basement, 1 = 1st Floor)
              </label>
              <input
                type="number"
                value={floorModal.levelOrder}
                onChange={(e) =>
                  setFloorModal({ ...floorModal, levelOrder: Number(e.target.value) || 0 })
                }
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFloorModal(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={floorModal.saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer disabled:opacity-60"
              >
                {floorModal.saving ? 'Saving...' : floorModal.mode === 'CREATE' ? 'Add Floor' : 'Save Name'}
              </button>
            </div>
          </form>
        </div>
      )}

      {roomModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveRoom}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-xl w-full p-5 sm:p-6 space-y-4 shadow-2xl my-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {roomModal.mode === 'CREATE'
                  ? 'Add Space / Room'
                  : roomModal.mode === 'MOVE'
                  ? `Move ${roomModal.roomNumber}`
                  : `Edit ${roomModal.roomNumber}`}
              </h3>
              <button
                type="button"
                onClick={() => setRoomModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {roomModal.error && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
                {roomModal.error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Room Number * (unique in block)
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. M-101, G-02"
                  value={roomModal.roomNumber}
                  onChange={(e) => setRoomModal({ ...roomModal, roomNumber: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Space Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. AI Research Lab, HOD Office"
                  value={roomModal.name}
                  onChange={(e) => setRoomModal({ ...roomModal, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Space Type *
                </label>
                <select
                  value={roomModal.roomType}
                  onChange={(e) => setRoomModal({ ...roomModal, roomType: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {SPACE_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}{opt.schedulable ? '' : ' (Non-schedulable)'}
                    </option>
                  ))}
                  {!SPACE_TYPE_OPTIONS.some((o) => o.value === roomModal.roomType) && (
                    <option value={roomModal.roomType}>{getSpaceTypeLabel(roomModal.roomType)} (Legacy)</option>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Status
                </label>
                <select
                  value={roomModal.status}
                  onChange={(e) => setRoomModal({ ...roomModal, status: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {ROOM_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Block *
                </label>
                <select
                  value={roomModal.buildingId}
                  onChange={(e) => {
                    const bid = e.target.value;
                    const b = buildings.find((x) => x.id === Number(bid));
                    const firstFloor = b?.floorsList?.[0];
                    setRoomModal({
                      ...roomModal,
                      buildingId: bid,
                      buildingText: b ? b.name : roomModal.buildingText,
                      floorId: firstFloor ? String(firstFloor.id) : '',
                      floorText: firstFloor ? firstFloor.name : 'Ground Floor',
                    });
                  }}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">
                    {roomModal.buildingText && !roomModal.buildingId
                      ? `Unassigned (${roomModal.buildingText})`
                      : 'Select a block...'}
                  </option>
                  {buildings.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Floor *
                </label>
                {selectedModalBuildingFloors.length > 0 ? (
                  <select
                    value={roomModal.floorId}
                    onChange={(e) => {
                      const fid = e.target.value;
                      const fl = selectedModalBuildingFloors.find((f) => f.id === Number(fid));
                      setRoomModal({
                        ...roomModal,
                        floorId: fid,
                        floorText: fl?.name || 'Ground Floor',
                      });
                    }}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {selectedModalBuildingFloors.map((fl) => (
                      <option key={fl.id} value={String(fl.id)}>
                        {fl.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    required
                    type="text"
                    placeholder="Ground Floor"
                    value={roomModal.floorText}
                    onChange={(e) => setRoomModal({ ...roomModal, floorText: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                )}
              </div>
            </div>

            {roomModal.mode !== 'MOVE' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Capacity
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={5000}
                      value={roomModal.capacity}
                      onChange={(e) =>
                        setRoomModal({ ...roomModal, capacity: Math.max(0, Number(e.target.value) || 0) })
                      }
                      className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Department
                    </label>
                    <select
                      value={roomModal.departmentId}
                      onChange={(e) => setRoomModal({ ...roomModal, departmentId: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">Shared / General</option>
                      {reference.departments.map((d) => (
                        <option key={d.id} value={String(d.id)}>
                          {d.code} — {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Facilities (comma-separated)
                  </label>
                  <input
                    type="text"
                    placeholder="Projector, Smart Board, AC, Wi-Fi, 36 Workstations"
                    value={roomModal.facilities}
                    onChange={(e) => setRoomModal({ ...roomModal, facilities: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Notes
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Optional notes, lab details, or access instructions..."
                    value={roomModal.notes}
                    onChange={(e) => setRoomModal({ ...roomModal, notes: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </>
            )}

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isAutoSchedulableRoomType(roomModal.roomType) && roomModal.status === 'AVAILABLE'
                ? 'This space can be picked by the timetable auto-scheduler.'
                : 'Only Available Classrooms, Labs, and Seminar Halls are picked by the timetable auto-scheduler.'}
            </p>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRoomModal(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={roomModal.saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer disabled:opacity-60"
              >
                {roomModal.saving
                  ? 'Saving...'
                  : roomModal.mode === 'CREATE'
                  ? 'Save Space'
                  : roomModal.mode === 'MOVE'
                  ? 'Move Space'
                  : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {assignModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmAssign}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Assign to Block
              </h3>
              <button
                type="button"
                onClick={() => setAssignModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">
              Assigning <span className="font-semibold">{assignModal.label}</span> (
              <span className="font-mono">{assignModal.roomNumbers.join(', ')}</span>) to a listed academic block.
            </p>

            {assignModal.error && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
                {assignModal.error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Target Block *
              </label>
              <select
                required
                value={assignModal.targetBuildingId}
                onChange={(e) =>
                  setAssignModal({ ...assignModal, targetBuildingId: e.target.value, targetFloorId: '' })
                }
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="">Select block...</option>
                {buildings.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>

            {assignTargetFloors.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Target Floor (optional)
                </label>
                <select
                  value={assignModal.targetFloorId}
                  onChange={(e) => setAssignModal({ ...assignModal, targetFloorId: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">Keep each room&apos;s existing floor name</option>
                  {assignTargetFloors.map((fl) => (
                    <option key={fl.id} value={String(fl.id)}>
                      {fl.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAssignModal(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={assignModal.saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer disabled:opacity-60"
              >
                {assignModal.saving ? 'Assigning...' : 'Assign Rooms'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Delete {deleteModal.kind === 'BLOCK' ? 'Block' : deleteModal.kind === 'FLOOR' ? 'Floor' : 'Space'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDeleteModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-sm text-slate-700 dark:text-slate-200 space-y-1">
              <p>
                Are you sure you want to delete <span className="font-bold">{deleteModal.title}</span>?
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{deleteModal.subtitle}</p>
            </div>

            {deleteModal.error && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 space-y-1.5">
                <p className="font-semibold">Deletion blocked</p>
                <p>{deleteModal.error}</p>
                {deleteModal.blockers && deleteModal.blockers.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5">
                    {deleteModal.blockers.map((b, idx) => (
                      <li key={idx}>{b}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModal(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteModal.submitting}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer disabled:opacity-60"
              >
                {deleteModal.submitting ? 'Checking...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  // ============================================================================
  // VIEW 1: BLOCK DETAIL PAGE (ROOMS GROUPED BY FLOOR)
  // ============================================================================
  if (selectedBlockId !== null) {
    const activeBlock = blockDetail?.building || buildings.find((b) => b.id === selectedBlockId);
    const floorsData = blockDetail?.floors || [];

    const matchesFilter = (r: Room) => {
      if (typeFilter !== 'ALL' && r.roomType.toUpperCase() !== typeFilter) return false;
      const q = roomSearch.trim().toLowerCase();
      if (q) {
        const hay = `${r.roomNumber} ${r.name || ''} ${r.roomType} ${r.departmentCode || ''} ${r.notes || ''} ${(r.equipment || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    };

    const visibleFloors = floorsData.filter((f) => {
      if (floorFilter !== 'ALL' && String(f.id) !== floorFilter) return false;
      return true;
    });

    return (
      <div className="space-y-6">
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setSelectedBlockId(null)}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#0F294A] dark:text-amber-400 hover:underline w-fit cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Blocks
          </button>

          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                  {activeBlock?.name || 'Block'}
                </h1>
                {activeBlock?.code && (
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    {activeBlock.code}
                  </span>
                )}
              </div>
              {activeBlock?.description && (
                <p className="text-sm text-slate-600 dark:text-slate-400">{activeBlock.description}</p>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-500 dark:text-slate-400">
                <span>{floorsData.length} floor(s)</span>
                <span>·</span>
                <span>{blockDetail?.totalRooms ?? 0} space(s)</span>
                {(activeBlock?.departments || [])
                  .filter((d) => d.accessType === 'HOME')
                  .map((d) => (
                    <span
                      key={d.departmentId}
                      className="px-2 py-0.5 rounded bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-300 font-semibold text-[11px]"
                    >
                      HOME: {d.departmentCode}
                    </span>
                  ))}
              </div>
            </div>

            {canManage && activeBlock && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openEditBlockModal(activeBlock)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Edit Block
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFloorModal({
                      mode: 'CREATE',
                      buildingId: activeBlock.id,
                      name: '',
                      levelOrder: floorsData.length,
                      saving: false,
                      error: null,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Add Floor
                </button>
                <button
                  type="button"
                  onClick={() => openCreateRoomModal({ buildingId: activeBlock.id })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Space
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDeleteModal({
                      kind: 'BLOCK',
                      id: activeBlock.id,
                      title: activeBlock.name,
                      subtitle: `${activeBlock.code} · ${floorsData.length} floor(s)`,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-900/70 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Block
                </button>
              </div>
            )}
          </div>
        </div>

        {!canManage && (
          <div className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs text-slate-600 dark:text-slate-300">
            <Lock className="w-4 h-4 shrink-0 text-slate-400" />
            View only — only Principal and Admin roles can add, edit, move, or delete blocks, floors, and spaces.
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-sm text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {message && (
          <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-sm text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
            <span>{message}</span>
            <button type="button" onClick={() => setMessage(null)} className="cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={roomSearch}
              onChange={(e) => setRoomSearch(e.target.value)}
              placeholder="Search room number, name, facilities..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-900 dark:text-white"
            />
          </div>
          <select
            value={floorFilter}
            onChange={(e) => setFloorFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-900 dark:text-white"
          >
            <option value="ALL">All Floors</option>
            {floorsData.map((f) => (
              <option key={f.id} value={String(f.id)}>
                {f.name} ({f.rooms.length})
              </option>
            ))}
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-900 dark:text-white"
          >
            <option value="ALL">All Space Types</option>
            {SPACE_TYPE_OPTIONS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        {loadingDetail && !blockDetail ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Loading floors and spaces...
          </div>
        ) : (
          <div className="space-y-6">
            {visibleFloors.map((floor) => {
              const filteredRooms = floor.rooms.filter(matchesFilter);
              return (
                <section
                  key={floor.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/30 p-4 sm:p-5 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                      <h2 className="text-base font-bold text-slate-900 dark:text-white">
                        {floor.name}
                      </h2>
                      <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                        ({filteredRooms.length} space{filteredRooms.length === 1 ? '' : 's'})
                      </span>
                    </div>
                    {canManage && activeBlock && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            openCreateRoomModal({
                              buildingId: activeBlock.id,
                              floorId: floor.id,
                              floorName: floor.name,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add Space
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setFloorModal({
                              mode: 'EDIT',
                              buildingId: activeBlock.id,
                              floorId: floor.id,
                              name: floor.name,
                              levelOrder: floor.levelOrder,
                              saving: false,
                              error: null,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Rename
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteModal({
                              kind: 'FLOOR',
                              id: floor.id,
                              buildingId: activeBlock.id,
                              title: floor.name,
                              subtitle: `Floor in ${activeBlock.name}`,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </div>
                    )}
                  </div>

                  {filteredRooms.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                      {floor.rooms.length === 0
                        ? `No spaces added on ${floor.name} yet.`
                        : 'No spaces match the active filters on this floor.'}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {filteredRooms.map((r) => renderSpaceCard(r, true))}
                    </div>
                  )}
                </section>
              );
            })}

            {blockDetail && blockDetail.ungroupedRooms.filter(matchesFilter).length > 0 && (
              <section className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/50 dark:bg-amber-950/20 p-4 sm:p-5 space-y-3">
                <h2 className="text-sm font-bold text-amber-900 dark:text-amber-300">
                  Other / Unmatched Floor Labels
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {blockDetail.ungroupedRooms.filter(matchesFilter).map((r) => renderSpaceCard(r, false))}
                </div>
              </section>
            )}
          </div>
        )}

        {modals}
      </div>
    );
  }

  // ============================================================================
  // VIEW 2: BLOCKS OVERVIEW + UNASSIGNED LEGACY ROOMS + DIRECTORY SEARCH
  // ============================================================================
  const filteredOverviewRooms = allRooms.filter((r) => {
    if (overviewTypeFilter !== 'ALL' && r.roomType.toUpperCase() !== overviewTypeFilter) return false;
    const q = overviewSearch.trim().toLowerCase();
    if (!q) return false; // only show flat directory results when searching/filtering on overview
    const hay = `${r.roomNumber} ${r.name || ''} ${r.building} ${r.floor} ${r.roomType} ${r.departmentCode || ''} ${(r.equipment || []).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  const showFilteredResults = overviewSearch.trim().length > 0 || overviewTypeFilter !== 'ALL';
  const overviewMatchRooms = showFilteredResults
    ? allRooms.filter((r) => {
        if (overviewTypeFilter !== 'ALL' && r.roomType.toUpperCase() !== overviewTypeFilter) return false;
        const q = overviewSearch.trim().toLowerCase();
        if (!q) return true;
        const hay = `${r.roomNumber} ${r.name || ''} ${r.building} ${r.floor} ${r.roomType} ${r.departmentCode || ''} ${(r.equipment || []).join(' ')}`.toLowerCase();
        return hay.includes(q);
      })
    : filteredOverviewRooms;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Campus Infrastructure
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Rooms &amp; Labs
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Select a block to view floors and manage classrooms, labs, seminar halls, offices, and facilities.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('faculty_rooms')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
            >
              <DoorOpen className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
              Faculty Room Allocation
            </button>
          )}
          {canManage && (
            <>
              <button
                type="button"
                disabled={loadingVvceBlocks}
                onClick={() => void handleLoadVvceBlocks()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-900 dark:text-amber-300 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-4 h-4" />
                {loadingVvceBlocks ? 'Loading...' : 'Load VVCE Blocks'}
              </button>
              <button
                type="button"
                onClick={openCreateBlockModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
              >
                <Building2 className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                Add Block
              </button>
              <button
                type="button"
                onClick={() => openCreateRoomModal()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Space
              </button>
            </>
          )}
        </div>
      </div>

      {!canManage && (
        <div className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs text-slate-600 dark:text-slate-300">
          <Lock className="w-4 h-4 shrink-0 text-slate-400" />
          View only — only Principal and Admin roles can add, edit, or delete blocks, floors, and spaces.
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-sm text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-sm text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Academic Blocks Grid */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Academic Blocks ({buildings.length})
          </h2>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Click a block to view floors and manage spaces
          </span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E]">
            Loading academic blocks...
          </div>
        ) : buildings.length === 0 ? (
          <div className="p-8 text-center space-y-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111C2E]">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              No academic blocks configured yet.
            </p>
            {canManage && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Use &ldquo;Load VVCE Blocks&rdquo; or &ldquo;Add Block&rdquo; to set up campus blocks.
              </p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {buildings.map((b) => {
              const homeDepts = (b.departments || []).filter((d) => d.accessType === 'HOME');
              return (
                <div
                  key={b.id}
                  onClick={() => setSelectedBlockId(b.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedBlockId(b.id);
                    }
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 flex flex-col justify-between gap-3 cursor-pointer hover:border-[#0F294A] dark:hover:border-amber-500 transition-colors focus:outline-none focus:ring-2 focus:ring-[#0F294A]/30 dark:focus:ring-amber-500/40"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          {b.code}
                        </span>
                        <h3 className="text-lg font-bold text-slate-900 dark:text-white leading-snug">
                          {b.name}
                        </h3>
                      </div>
                      <div className="text-right font-mono text-xs text-slate-600 dark:text-slate-300 shrink-0">
                        <div>{b.roomCount ?? 0} space{b.roomCount === 1 ? '' : 's'}</div>
                        <div className="text-[11px] text-slate-400">
                          {b.floorsList?.length || b.floors} floor{(b.floorsList?.length || b.floors) === 1 ? '' : 's'}
                        </div>
                      </div>
                    </div>

                    {b.description && (
                      <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                        {b.description}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-1 pt-1">
                      {homeDepts.length === 0 ? (
                        <span className="text-[11px] text-slate-400">No HOME departments linked</span>
                      ) : (
                        homeDepts.map((d) => (
                          <span
                            key={d.departmentId}
                            className="px-2 py-0.5 rounded bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-300 text-[11px] font-semibold"
                          >
                            {d.departmentCode}
                          </span>
                        ))
                      )}
                    </div>
                  </div>

                  {canManage && (
                    <div
                      className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => openEditBlockModal(b)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteModal({
                            kind: 'BLOCK',
                            id: b.id,
                            title: b.name,
                            subtitle: `${b.code} · ${b.roomCount ?? 0} space(s)`,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Unassigned / Legacy Block Rooms (e.g., Innovation & AI Block) */}
      {unassignedGroups.length > 0 && (
        <section className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 p-4 sm:p-5 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h2 className="text-sm font-bold text-amber-950 dark:text-amber-200">
                Unassigned / Legacy Block Rooms ({unassignedCount})
              </h2>
              <p className="text-xs text-amber-900/80 dark:text-amber-200/80">
                These existing rooms use legacy building names (such as &ldquo;Innovation &amp; AI Block&rdquo;) that do not match any block in the list above, which is why listed blocks show 0 rooms. They have not been moved automatically — assign them to a block when ready.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            {unassignedGroups.map((grp) => (
              <div
                key={grp.buildingName}
                className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-[#111C2E] p-4 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {grp.buildingName}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {grp.roomCount} room{grp.roomCount === 1 ? '' : 's'} not linked to a listed block
                    </p>
                  </div>
                  {canManage && buildings.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setAssignModal({
                          label: `all ${grp.roomCount} room(s) from "${grp.buildingName}"`,
                          roomIds: grp.rooms.map((r) => r.id),
                          roomNumbers: grp.rooms.map((r) => r.roomNumber),
                          targetBuildingId: '',
                          targetFloorId: '',
                          saving: false,
                          error: null,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer w-fit"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Assign Group to Block
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {grp.rooms.map((r) => (
                    <div
                      key={r.id}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900 dark:text-white">
                          {r.roomNumber}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 truncate">
                          {getSpaceTypeLabel(r.roomType)} · {r.floor} · Cap {r.capacity}
                        </div>
                      </div>
                      {canManage && buildings.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setAssignModal({
                              label: `room ${r.roomNumber}`,
                              roomIds: [r.id],
                              roomNumbers: [r.roomNumber],
                              targetBuildingId: '',
                              targetFloorId: '',
                              saving: false,
                              error: null,
                            })
                          }
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                        >
                          Assign
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Search & Type Filter across all spaces */}
      <section className="space-y-3">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
          Search All Spaces ({allRooms.length})
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="relative sm:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={overviewSearch}
              onChange={(e) => setOverviewSearch(e.target.value)}
              placeholder="Search any room number, name, block, floor, or facility..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-900 dark:text-white"
            />
          </div>
          <select
            value={overviewTypeFilter}
            onChange={(e) => setOverviewTypeFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-900 dark:text-white"
          >
            <option value="ALL">Filter by Type (All)</option>
            {SPACE_TYPE_OPTIONS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        {showFilteredResults && (
          <div className="space-y-3 pt-1">
            {overviewMatchRooms.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E]">
                No spaces match your search/filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {overviewMatchRooms.map((r) => renderSpaceCard(r, false))}
              </div>
            )}
          </div>
        )}
      </section>

      {modals}
    </div>
  );
};
