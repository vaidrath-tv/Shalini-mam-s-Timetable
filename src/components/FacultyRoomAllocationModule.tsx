import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  DoorOpen,
  Edit3,
  History,
  Lock,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, AutoRoomAllocationResult, FacultyRoomSummary, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';
import { can } from '../lib/permissions';
import { AnimatedModal, AnimatedTabs, useToast } from './MotionPrimitives';

interface FacultyRoomAllocationModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  canManage?: boolean;
  onRefreshWorkspace: () => void;
}

interface FacultyRoomItem {
  id: number;
  roomNumber: string;
  building: string;
  floor: string;
  departmentId: number | null;
  departmentCode: string | null;
  departmentName: string;
  roomType: string;
  capacity: number;
  facilities: string[];
  status: 'AVAILABLE' | 'UNAVAILABLE' | 'MAINTENANCE';
  allocationStatus: 'OCCUPIED' | 'VACANT' | 'UNAVAILABLE';
  notes: string;
  occupant: {
    allocationId: number;
    facultyId: number;
    facultyCode: string;
    facultyName: string;
    email: string;
    designation: string;
    departmentId: number;
    departmentCode: string | null;
    departmentName: string | null;
    allocationType: string;
    allocationDate: string;
    reason: string;
  } | null;
}

interface FacultyRow {
  id: number;
  userId: number | null;
  facultyCode: string;
  fullName: string;
  email: string;
  departmentId: number;
  departmentCode: string | null;
  departmentName: string;
  designation: string;
  status: string;
  allocationHistoryCount: number;
  assignedRoom: FacultyRoomSummary | null;
}

interface HistoryRow {
  id: number;
  facultyId: number;
  facultyCode: string;
  facultyName: string;
  facultyEmail: string;
  designation: string;
  departmentId: number | null;
  departmentCode: string | null;
  departmentName: string;
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string;
  roomType: string;
  allocationType: string;
  allocationDate: string;
  status: string;
  reason: string;
  allocatedByName: string;
  releasedByName: string | null;
  releasedAt: string | null;
  createdAt: string;
}

interface DeptBreakdownRow {
  departmentId: number;
  departmentCode: string;
  departmentName: string;
  totalRooms: number;
  occupiedRooms: number;
  vacantRooms: number;
  unavailableRooms: number;
  facultyCount: number;
  assignedFacultyCount: number;
  unassignedFacultyCount: number;
}

interface OverviewPayload {
  rooms: FacultyRoomItem[];
  faculty: FacultyRow[];
  history: HistoryRow[];
  settings: { allowStudentDirectoryView: boolean };
  analytics: {
    totalRooms: number;
    occupiedRooms: number;
    vacantRooms: number;
    unavailableRooms: number;
    totalFaculty: number;
    assignedFacultyCount: number;
    unassignedFacultyCount: number;
    unassignedFaculty: FacultyRow[];
    departmentBreakdown: DeptBreakdownRow[];
  };
}

interface DirectoryRow {
  allocationId: number;
  facultyId: number;
  facultyCode: string;
  facultyName: string;
  email: string;
  phone?: string | null;
  designation: string;
  departmentId: number;
  departmentCode: string;
  departmentName: string;
  relationLabels?: string[];
  roomId: number;
  roomNumber: string;
  building: string;
  floor: string;
  roomType: string;
  visitingHours?: string | null;
  facilities: string[];
  allocationType: string;
  allocationDate: string;
}

const ROOM_TYPE_LABELS: Record<string, string> = {
  FACULTY_CABIN: 'Faculty Cabin',
  HOD_OFFICE: 'HOD Office',
  DEAN_OFFICE: 'Dean Office',
  SHARED_STAFF_ROOM: 'Shared Staff Room',
  RESEARCH_CABIN: 'Research Cabin',
  LAB_INCHARGE_ROOM: 'Lab In-charge Room',
};

const FACILITY_PRESETS = [
  'AC',
  'Wi-Fi / LAN',
  'Desktop PC',
  'Whiteboard',
  'Intercom',
  'Bookshelf',
  'Printer Access',
  'Visitor Seating',
];

export const FacultyRoomAllocationModule: React.FC<FacultyRoomAllocationModuleProps> = ({
  user,
  reference,
  canManage,
  onRefreshWorkspace,
}) => {
  const isAdmin = canManage ?? can(user, 'cabin.edit');
  const isTopAdmin = isAdmin && ['SUPER_ADMIN', 'COLLEGE_ADMIN'].includes(user.role);
  const isFaculty = user.role === 'FACULTY' || user.role === 'HOD' || user.role === 'DEAN';
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const toast = useToast();

  // Admin state
  const [activeTab, setActiveTab] = useState<'INVENTORY' | 'ASSIGNMENTS' | 'DIRECTORY' | 'ANALYTICS'>('INVENTORY');
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);

  // Non-admin directory & self-room state
  const [directoryAllowed, setDirectoryAllowed] = useState(true);
  const [directoryMessage, setDirectoryMessage] = useState<string | null>(null);
  const [directoryRows, setDirectoryRows] = useState<DirectoryRow[]>([]);
  const [myRoom, setMyRoom] = useState<FacultyRoomSummary | null>(null);
  const [showPhoneToStudents, setShowPhoneToStudents] = useState(false);
  const [savingPhoneToggle, setSavingPhoneToggle] = useState(false);

  // Filters
  const [roomSearch, setRoomSearch] = useState('');
  const [roomDeptFilter, setRoomDeptFilter] = useState('ALL');
  const [roomBuildingFilter, setRoomBuildingFilter] = useState('ALL');
  const [roomStatusFilter, setRoomStatusFilter] = useState<'ALL' | 'VACANT' | 'OCCUPIED' | 'UNAVAILABLE'>('ALL');
  const [facSearch, setFacSearch] = useState('');
  const [facFilter, setFacFilter] = useState<'ALL' | 'ASSIGNED' | 'UNASSIGNED'>('ALL');
  const [dirSearch, setDirSearch] = useState('');
  const [dirDeptFilter, setDirDeptFilter] = useState('ALL');
  const [historyFilter, setHistoryFilter] = useState<'ALL' | 'ACTIVE' | 'TRANSFERRED' | 'RELEASED'>('ALL');

  // Add / Edit Room Modal
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<FacultyRoomItem | null>(null);
  const [roomForm, setRoomForm] = useState({
    roomNumber: '',
    building: 'Block A',
    floor: '1st Floor',
    departmentId: String(user.departmentId || reference.departments[0]?.id || ''),
    roomType: 'FACULTY_CABIN',
    capacity: '1',
    facilities: ['Wi-Fi / LAN', 'Desktop PC'] as string[],
    customFacility: '',
    status: 'AVAILABLE' as 'AVAILABLE' | 'UNAVAILABLE' | 'MAINTENANCE',
    notes: '',
  });
  const [savingRoom, setSavingRoom] = useState(false);
  const [roomFormError, setRoomFormError] = useState<string | null>(null);

  // Manual Allocation Modal ("Assign Room Manually")
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualFacultyId, setManualFacultyId] = useState('');
  const [manualRoomId, setManualRoomId] = useState('');
  const [manualReason, setManualReason] = useState('');
  const [manualDeptFilter, setManualDeptFilter] = useState('ALL');
  const [manualBuildingFilter, setManualBuildingFilter] = useState('ALL');
  const [manualFloorFilter, setManualFloorFilter] = useState('ALL');
  const [manualShowAllRooms, setManualShowAllRooms] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Transfer ("Change Room") Modal
  const [transferTarget, setTransferTarget] = useState<FacultyRow | null>(null);
  const [transferNewRoomId, setTransferNewRoomId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferDeptFilter, setTransferDeptFilter] = useState('ALL');
  const [transferBuildingFilter, setTransferBuildingFilter] = useState('ALL');
  const [transferSaving, setTransferSaving] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);

  // Release Room Modal
  const [releaseTarget, setReleaseTarget] = useState<FacultyRow | null>(null);
  const [releaseReason, setReleaseReason] = useState('');
  const [releaseSaving, setReleaseSaving] = useState(false);

  // Delete Room Confirm Modal
  const [deleteTarget, setDeleteTarget] = useState<FacultyRoomItem | null>(null);
  const [deletingRoom, setDeletingRoom] = useState(false);

  // Auto-allocate fallback modal (when no departmental room exists, shows other vacant rooms)
  const [autoFallback, setAutoFallback] = useState<AutoRoomAllocationResult | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      if (isAdmin) {
        const data = await apiFetch<OverviewPayload>('/api/faculty-rooms/overview');
        setOverview(data);
        setDirectoryAllowed(true);
        setDirectoryRows(
          data.rooms
            .filter((r) => r.occupant)
            .map((r) => ({
              allocationId: r.occupant!.allocationId,
              facultyId: r.occupant!.facultyId,
              facultyCode: r.occupant!.facultyCode,
              facultyName: r.occupant!.facultyName,
              email: r.occupant!.email,
              designation: r.occupant!.designation,
              departmentId: r.occupant!.departmentId,
              departmentCode: r.occupant!.departmentCode || '',
              departmentName: r.occupant!.departmentName || '',
              roomId: r.id,
              roomNumber: r.roomNumber,
              building: r.building,
              floor: r.floor,
              roomType: r.roomType,
              facilities: r.facilities,
              allocationType: r.occupant!.allocationType,
              allocationDate: r.occupant!.allocationDate,
            }))
        );
      } else {
        const [dirRes, myRes] = await Promise.all([
          apiFetch<{ allowed: boolean; message?: string; entries: DirectoryRow[] }>('/api/faculty-rooms/directory'),
          isFaculty
            ? apiFetch<{ assignedRoom: FacultyRoomSummary | null; faculty?: { showPhoneToStudents?: boolean } }>('/api/faculty-rooms/my-room').catch(() => ({
                assignedRoom: null,
                faculty: undefined,
              }))
            : Promise.resolve({ assignedRoom: null, faculty: undefined }),
        ]);
        setDirectoryAllowed(dirRes.allowed);
        setDirectoryMessage(dirRes.message || null);
        setDirectoryRows(dirRes.entries || []);
        setMyRoom(myRes.assignedRoom || null);
        if (myRes.faculty && typeof myRes.faculty.showPhoneToStudents === 'boolean') {
          setShowPhoneToStudents(myRes.faculty.showPhoneToStudents);
        }
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load faculty room data.',
      });
    } finally {
      setLoading(false);
    }
  }, [isAdmin, isFaculty]);

  const handleTogglePhoneVisibility = async () => {
    setSavingPhoneToggle(true);
    try {
      const next = !showPhoneToStudents;
      await apiFetch('/api/faculty-rooms/my-phone-visibility', {
        method: 'PATCH',
        body: JSON.stringify({ showPhoneToStudents: next }),
      });
      setShowPhoneToStudents(next);
      toast.success(
        next
          ? 'Your phone number is now visible to students in your assigned sections.'
          : 'Your phone number is now hidden from section students (still visible to your mentees and class).'
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update phone visibility.');
    } finally {
      setSavingPhoneToggle(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Distinct buildings & floors for dropdown filters
  const buildingsList = useMemo(() => {
    const set = new Set<string>();
    (overview?.rooms || []).forEach((r) => {
      if (r.building) set.add(r.building);
    });
    return Array.from(set).sort();
  }, [overview]);

  const floorsList = useMemo(() => {
    const set = new Set<string>();
    (overview?.rooms || []).forEach((r) => {
      if (r.floor) set.add(r.floor);
    });
    return Array.from(set).sort();
  }, [overview]);

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    return (overview?.rooms || []).filter((r) => {
      if (roomDeptFilter !== 'ALL' && String(r.departmentId ?? 'GENERAL') !== roomDeptFilter) return false;
      if (roomBuildingFilter !== 'ALL' && r.building !== roomBuildingFilter) return false;
      if (roomStatusFilter !== 'ALL' && r.allocationStatus !== roomStatusFilter) return false;
      if (!q) return true;
      return (
        r.roomNumber.toLowerCase().includes(q) ||
        r.building.toLowerCase().includes(q) ||
        r.floor.toLowerCase().includes(q) ||
        r.departmentName.toLowerCase().includes(q) ||
        (r.departmentCode || '').toLowerCase().includes(q) ||
        (r.occupant?.facultyName || '').toLowerCase().includes(q)
      );
    });
  }, [overview, roomSearch, roomDeptFilter, roomBuildingFilter, roomStatusFilter]);

  const filteredFaculty = useMemo(() => {
    const q = facSearch.trim().toLowerCase();
    return (overview?.faculty || []).filter((f) => {
      if (facFilter === 'ASSIGNED' && !f.assignedRoom) return false;
      if (facFilter === 'UNASSIGNED' && f.assignedRoom) return false;
      if (!q) return true;
      return (
        f.fullName.toLowerCase().includes(q) ||
        f.facultyCode.toLowerCase().includes(q) ||
        f.email.toLowerCase().includes(q) ||
        (f.departmentCode || '').toLowerCase().includes(q) ||
        f.departmentName.toLowerCase().includes(q) ||
        (f.assignedRoom?.roomNumber || '').toLowerCase().includes(q)
      );
    });
  }, [overview, facSearch, facFilter]);

  const filteredDirectory = useMemo(() => {
    const q = dirSearch.trim().toLowerCase();
    return directoryRows.filter((e) => {
      if (dirDeptFilter !== 'ALL' && String(e.departmentId) !== dirDeptFilter) return false;
      if (!q) return true;
      return (
        e.facultyName.toLowerCase().includes(q) ||
        e.facultyCode.toLowerCase().includes(q) ||
        e.departmentCode.toLowerCase().includes(q) ||
        e.departmentName.toLowerCase().includes(q) ||
        e.roomNumber.toLowerCase().includes(q) ||
        e.building.toLowerCase().includes(q)
      );
    });
  }, [directoryRows, dirSearch, dirDeptFilter]);

  const filteredHistory = useMemo(() => {
    return (overview?.history || []).filter((h) => {
      if (historyFilter !== 'ALL' && h.status !== historyFilter) return false;
      return true;
    });
  }, [overview, historyFilter]);

  // Manual modal filtered rooms
  const manualCandidateRooms = useMemo(() => {
    return (overview?.rooms || []).filter((r) => {
      if (!manualShowAllRooms && r.allocationStatus !== 'VACANT') return false;
      if (manualDeptFilter !== 'ALL' && String(r.departmentId ?? 'GENERAL') !== manualDeptFilter) return false;
      if (manualBuildingFilter !== 'ALL' && r.building !== manualBuildingFilter) return false;
      if (manualFloorFilter !== 'ALL' && r.floor !== manualFloorFilter) return false;
      return true;
    });
  }, [overview, manualShowAllRooms, manualDeptFilter, manualBuildingFilter, manualFloorFilter]);

  // Transfer modal filtered rooms
  const transferCandidateRooms = useMemo(() => {
    return (overview?.rooms || []).filter((r) => {
      if (transferTarget?.assignedRoom && r.id === transferTarget.assignedRoom.roomId) return false;
      if (r.allocationStatus !== 'VACANT') return false;
      if (transferDeptFilter !== 'ALL' && String(r.departmentId ?? 'GENERAL') !== transferDeptFilter) return false;
      if (transferBuildingFilter !== 'ALL' && r.building !== transferBuildingFilter) return false;
      return true;
    });
  }, [overview, transferTarget, transferDeptFilter, transferBuildingFilter]);

  // Open Add / Edit room modal
  const openAddRoom = () => {
    setEditingRoom(null);
    setRoomForm({
      roomNumber: '',
      building: reference.departments[0]?.building || 'Block A',
      floor: '1st Floor',
      departmentId: String(user.departmentId || reference.departments[0]?.id || ''),
      roomType: 'FACULTY_CABIN',
      capacity: '1',
      facilities: ['Wi-Fi / LAN', 'Desktop PC'],
      customFacility: '',
      status: 'AVAILABLE',
      notes: '',
    });
    setRoomFormError(null);
    setRoomModalOpen(true);
  };

  const openEditRoom = (rm: FacultyRoomItem) => {
    setEditingRoom(rm);
    setRoomForm({
      roomNumber: rm.roomNumber,
      building: rm.building,
      floor: rm.floor,
      departmentId: rm.departmentId ? String(rm.departmentId) : '',
      roomType: rm.roomType,
      capacity: String(rm.capacity),
      facilities: rm.facilities || [],
      customFacility: '',
      status: rm.status,
      notes: rm.notes || '',
    });
    setRoomFormError(null);
    setRoomModalOpen(true);
  };

  const handleSaveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setRoomFormError(null);
    setSavingRoom(true);
    try {
      const extraFacilities = roomForm.customFacility
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const facilities = Array.from(new Set([...roomForm.facilities, ...extraFacilities]));
      const payload = {
        roomNumber: roomForm.roomNumber.trim().toUpperCase(),
        building: roomForm.building.trim(),
        floor: roomForm.floor.trim(),
        departmentId: roomForm.departmentId ? Number(roomForm.departmentId) : null,
        roomType: roomForm.roomType,
        capacity: Number(roomForm.capacity) || 1,
        facilities,
        status: roomForm.status,
        notes: roomForm.notes.trim(),
      };

      if (editingRoom) {
        await apiFetch(`/api/faculty-rooms/${editingRoom.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast.success(`Updated faculty room ${payload.roomNumber}.`);
      } else {
        await apiFetch('/api/faculty-rooms', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.success(`Added faculty room ${payload.roomNumber} (${payload.building}, ${payload.floor}).`);
      }
      setRoomModalOpen(false);
      await loadData();
      onRefreshWorkspace();
    } catch (err) {
      setRoomFormError(err instanceof Error ? err.message : 'Unable to save faculty room.');
    } finally {
      setSavingRoom(false);
    }
  };

  const handleToggleRoomStatus = async (rm: FacultyRoomItem) => {
    const nextStatus = rm.status === 'AVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE';
    try {
      await apiFetch(`/api/faculty-rooms/${rm.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      toast.success(`Room ${rm.roomNumber} marked ${nextStatus.toLowerCase()}.`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update room status.');
    }
  };

  const handleConfirmDeleteRoom = async () => {
    if (!deleteTarget) return;
    setDeletingRoom(true);
    try {
      await apiFetch(`/api/faculty-rooms/${deleteTarget.id}`, { method: 'DELETE' });
      toast.success(`Deleted faculty room ${deleteTarget.roomNumber}.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete room.');
    } finally {
      setDeletingRoom(false);
    }
  };

  // Manual Allocation
  const openManualModal = (prefillFacultyId?: number, prefillRoomId?: number) => {
    const firstUnassigned = overview?.faculty.find((f) => !f.assignedRoom);
    setManualFacultyId(prefillFacultyId ? String(prefillFacultyId) : firstUnassigned ? String(firstUnassigned.id) : '');
    setManualRoomId(prefillRoomId ? String(prefillRoomId) : '');
    setManualReason('');
    setManualDeptFilter('ALL');
    setManualBuildingFilter('ALL');
    setManualFloorFilter('ALL');
    setManualShowAllRooms(false);
    setManualError(null);
    setManualModalOpen(true);
  };

  const handleManualAllocate = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    if (!manualFacultyId || !manualRoomId) {
      setManualError('Please select both a faculty member and a room.');
      return;
    }

    // Immediate client-side occupancy check (also strictly enforced on server in DB transaction)
    const chosenRoom = overview?.rooms.find((r) => String(r.id) === manualRoomId);
    if (chosenRoom && chosenRoom.allocationStatus === 'OCCUPIED') {
      setManualError('This room is already assigned to another faculty member. Please select an available room.');
      return;
    }

    setManualSaving(true);
    try {
      const res = await apiFetch<{ confirmationMessage?: string }>('/api/faculty-rooms/allocate', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: Number(manualFacultyId),
          roomId: Number(manualRoomId),
          reason: manualReason.trim() || undefined,
        }),
      });
      setManualModalOpen(false);
      setBanner({
        type: 'success',
        text: res.confirmationMessage || 'Room allocated successfully and faculty member notified.',
      });
      toast.success('Faculty room assigned manually.');
      await loadData();
      onRefreshWorkspace();
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Unable to assign room.');
    } finally {
      setManualSaving(false);
    }
  };

  // On-demand Auto-Allocation for unassigned faculty
  const handleAutoAllocateFaculty = async (fac: FacultyRow) => {
    try {
      const res = await apiFetch<AutoRoomAllocationResult>(`/api/faculty-rooms/auto-allocate/${fac.id}`, {
        method: 'POST',
      });
      if (res.allocated && res.room) {
        setBanner({
          type: 'success',
          text:
            res.confirmationMessage ||
            `Automatically assigned Room ${res.room.roomNumber} (${res.room.building}) to ${fac.fullName}.`,
        });
        toast.success(`Assigned Room ${res.room.roomNumber} to ${fac.fullName}.`);
        await loadData();
        onRefreshWorkspace();
      } else if (res.otherAvailableRooms && res.otherAvailableRooms.length > 0) {
        setAutoFallback(res);
      } else {
        setBanner({
          type: 'warning',
          text: res.alertMessage || `No vacant faculty rooms are currently available for ${fac.fullName}.`,
        });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Auto-allocation failed.');
    }
  };

  const handleAssignFallbackRoom = async (facultyId: number, roomId: number) => {
    try {
      const res = await apiFetch<{ confirmationMessage?: string }>('/api/faculty-rooms/allocate', {
        method: 'POST',
        body: JSON.stringify({
          facultyId,
          roomId,
          reason: 'Assigned from other available blocks (no departmental room vacant)',
        }),
      });
      setAutoFallback(null);
      setBanner({ type: 'success', text: res.confirmationMessage || 'Room allocated successfully.' });
      toast.success('Faculty room assigned.');
      await loadData();
      onRefreshWorkspace();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to assign room.');
    }
  };

  // Transfer Room
  const openTransferModal = (fac: FacultyRow) => {
    setTransferTarget(fac);
    setTransferNewRoomId('');
    setTransferReason('');
    setTransferDeptFilter('ALL');
    setTransferBuildingFilter('ALL');
    setTransferError(null);
  };

  const handleConfirmTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTarget) return;
    setTransferError(null);
    if (!transferNewRoomId) {
      setTransferError('Select a new vacant room for the transfer.');
      return;
    }
    if (transferReason.trim().length < 3) {
      setTransferError('Enter a reason for the room transfer (e.g., Departmental room reallocation).');
      return;
    }
    setTransferSaving(true);
    try {
      const res = await apiFetch<{ message?: string }>('/api/faculty-rooms/transfer', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: transferTarget.id,
          newRoomId: Number(transferNewRoomId),
          reason: transferReason.trim(),
        }),
      });
      setTransferTarget(null);
      setBanner({
        type: 'success',
        text: res.message || 'Faculty room transferred and previous room released.',
      });
      toast.success('Faculty room transferred successfully.');
      await loadData();
      onRefreshWorkspace();
    } catch (err) {
      setTransferError(err instanceof Error ? err.message : 'Unable to transfer room.');
    } finally {
      setTransferSaving(false);
    }
  };

  // Release Room
  const handleConfirmRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!releaseTarget) return;
    setReleaseSaving(true);
    try {
      const res = await apiFetch<{ message?: string }>('/api/faculty-rooms/release', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: releaseTarget.id,
          reason: releaseReason.trim() || 'Room released by Administration',
        }),
      });
      setReleaseTarget(null);
      setReleaseReason('');
      setBanner({ type: 'success', text: res.message || 'Faculty room released.' });
      toast.success('Room released and marked vacant.');
      await loadData();
      onRefreshWorkspace();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to release room.');
    } finally {
      setReleaseSaving(false);
    }
  };

  // Toggle Student Directory Permission
  const handleToggleStudentDirectory = async (allow: boolean) => {
    setSavingSettings(true);
    try {
      await apiFetch('/api/faculty-rooms/settings', {
        method: 'PUT',
        body: JSON.stringify({ allowStudentDirectoryView: allow }),
      });
      toast.success(allow ? 'Students can now view the Faculty Room Directory.' : 'Faculty Room Directory restricted from students.');
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update directory visibility.');
    } finally {
      setSavingSettings(false);
    }
  };

  // ============================================================================
  // NON-ADMIN READ-ONLY VIEW (FACULTY / NON-FACULTY / PERMITTED STUDENTS)
  // ============================================================================
  if (!isAdmin) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <DoorOpen className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
              Faculty Room Directory
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Search assigned faculty cabins and offices by faculty name, ID, department, or room number.
            </p>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer self-start"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Faculty own assigned room card (read-only) */}
        {isFaculty && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  My Assigned Faculty Room
                </div>
                {myRoom ? (
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <span className="text-2xl font-bold font-mono text-[#0F294A] dark:text-amber-400">
                      {myRoom.roomNumber}
                    </span>
                    <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      {myRoom.building} · {myRoom.floor}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {ROOM_TYPE_LABELS[myRoom.roomType] || myRoom.roomType} · Assigned {myRoom.allocationDate} ({myRoom.allocationType})
                    </span>
                  </div>
                ) : (
                  <p className="mt-1.5 text-sm text-amber-700 dark:text-amber-400">
                    No faculty cabin has been assigned to your profile yet. Please contact VVCE Administration or your HOD.
                  </p>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 shrink-0">
                <Lock className="w-3.5 h-3.5" />
                Read-only (Managed by Admin / HOD)
              </span>
            </div>
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <span className="text-slate-600 dark:text-slate-300">
                Share my phone number with students I teach (Class Teacher &amp; Mentor phone is always shared with their own students).
              </span>
              <button
                type="button"
                disabled={savingPhoneToggle}
                onClick={handleTogglePhoneVisibility}
                className={`px-3 py-1.5 rounded-lg font-semibold text-xs border transition-colors cursor-pointer shrink-0 ${
                  showPhoneToStudents
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300'
                    : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                {savingPhoneToggle ? 'Saving...' : showPhoneToStudents ? 'Phone Visible to Subject Students' : 'Phone Hidden from Subject Students'}
              </button>
            </div>
          </div>
        )}

        {isStudentOrCr && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
            Showing only your assigned <strong>Class Teacher</strong>, <strong>Mentor</strong>, and <strong>section Subject Teachers</strong> with cabin details and visiting hours. Phone numbers appear for your Class Teacher, Mentor, or faculty who opted in.
          </div>
        )}

        {!directoryAllowed ? (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/20 p-6 flex items-start gap-3">
            <Lock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-bold text-amber-900 dark:text-amber-200">Directory Restricted</h2>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">
                {directoryMessage || 'Faculty room locations are currently restricted by VVCE Administration.'}
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={dirSearch}
                  onChange={(e) => setDirSearch(e.target.value)}
                  placeholder="Search by faculty name, ID, department, cabin number, or block..."
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              {!isStudentOrCr && (
                <select
                  value={dirDeptFilter}
                  onChange={(e) => setDirDeptFilter(e.target.value)}
                  className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="ALL">All Departments</option>
                  {reference.departments.map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.code} — {d.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Faculty</th>
                    <th className="py-3 px-4">{isStudentOrCr ? 'Role & Contact' : 'Department & Email'}</th>
                    <th className="py-3 px-4">Cabin / Room</th>
                    <th className="py-3 px-4">Block, Floor &amp; Visiting Hours</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-xs text-slate-400">
                        Loading directory...
                      </td>
                    </tr>
                  ) : filteredDirectory.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-xs text-slate-500">
                        {isStudentOrCr
                          ? 'No Class Teacher, Mentor, or Subject Teachers are assigned to your section yet.'
                          : 'No matching faculty room assignments found.'}
                      </td>
                    </tr>
                  ) : (
                    filteredDirectory.map((row) => (
                      <tr key={`${row.facultyId}-${row.allocationId}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-white">{row.facultyName}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            {row.facultyCode} · {row.designation}
                          </div>
                          {row.relationLabels && row.relationLabels.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {row.relationLabels.map((lbl) => (
                                <span
                                  key={lbl}
                                  className="text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded bg-[#0F294A]/10 dark:bg-amber-500/20 text-[#0F294A] dark:text-amber-300"
                                >
                                  {lbl}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          <div className="font-semibold text-xs">{row.departmentCode}{row.departmentName ? ` — ${row.departmentName}` : ''}</div>
                          <div className="text-xs text-slate-600 dark:text-slate-300 font-mono mt-0.5">{row.email}</div>
                          {row.phone && (
                            <div className="text-xs text-emerald-700 dark:text-emerald-400 font-mono mt-0.5">
                              {row.phone}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-mono font-bold text-[#0F294A] dark:text-amber-400">{row.roomNumber}</span>
                          <span className="block text-[11px] text-slate-500">
                            {ROOM_TYPE_LABELS[row.roomType] || row.roomType}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          <div>{row.building}{row.floor ? ` · ${row.floor}` : ''}</div>
                          {row.visitingHours && (
                            <div className="text-xs text-slate-500 mt-0.5">Visiting: {row.visitingHours}</div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // ADMIN FULL FACULTY ROOM ALLOCATION & MANAGEMENT WORKSPACE
  // ============================================================================
  const analytics = overview?.analytics;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <DoorOpen className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
            Faculty Room Allocation
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Manage faculty cabin inventory, automatic departmental onboarding allocation, manual assignment, room transfers, and allocation history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openManualModal()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400 hover:bg-[#0F294A]/5 dark:hover:bg-amber-500/10 text-xs font-semibold cursor-pointer"
          >
            <UserCheck className="w-4 h-4" />
            Assign Room Manually
          </button>
          <button
            type="button"
            onClick={openAddRoom}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Faculty Room
          </button>
          <button
            type="button"
            onClick={loadData}
            title="Refresh room inventory and allocations"
            className="inline-flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Confirmation / Alert Banner */}
      {banner && (
        <div
          className={`rounded-xl border p-4 flex items-start justify-between gap-3 ${
            banner.type === 'success'
              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
              : banner.type === 'warning'
              ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
              : 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-start gap-2.5 text-xs whitespace-pre-line leading-relaxed">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Analytics Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Faculty Rooms
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {analytics?.totalRooms ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Registered cabins &amp; offices</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Occupied Rooms
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#0F294A] dark:text-amber-400">
            {analytics?.occupiedRooms ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {analytics && analytics.totalRooms > 0
              ? `${Math.round((analytics.occupiedRooms / analytics.totalRooms) * 100)}% occupancy`
              : '0% occupancy'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Vacant Rooms
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {analytics?.vacantRooms ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Ready for auto/manual allocation</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Unavailable Rooms
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {analytics?.unavailableRooms ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Maintenance / blocked</div>
        </div>
        <div className="col-span-2 md:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Unassigned Faculty
          </div>
          <div
            className={`mt-1.5 text-2xl font-bold font-mono tabular-nums ${
              (analytics?.unassignedFacultyCount ?? 0) > 0
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {analytics?.unassignedFacultyCount ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            of {analytics?.totalFaculty ?? 0} active faculty
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <AnimatedTabs
        layoutId="faculty-room-tabs"
        active={activeTab}
        onChange={(id) => setActiveTab(id as typeof activeTab)}
        tabs={[
          { id: 'INVENTORY', label: `Room Inventory (${overview?.rooms.length ?? 0})` },
          { id: 'ASSIGNMENTS', label: `Faculty Assignments (${overview?.faculty.length ?? 0})` },
          { id: 'DIRECTORY', label: `Faculty Room Directory (${directoryRows.length})` },
          { id: 'ANALYTICS', label: `Department Analytics & History (${overview?.history.length ?? 0})` },
        ]}
      />

      {/* ==================================================================== */}
      {/* TAB 1: ROOM INVENTORY                                                */}
      {/* ==================================================================== */}
      {activeTab === 'INVENTORY' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={roomSearch}
                onChange={(e) => setRoomSearch(e.target.value)}
                placeholder="Search rooms by number, department, building, or assigned faculty..."
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={roomDeptFilter}
                onChange={(e) => setRoomDeptFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Departments</option>
                <option value="GENERAL">General / Shared</option>
                {reference.departments.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.code} — {d.name}
                  </option>
                ))}
              </select>
              <select
                value={roomBuildingFilter}
                onChange={(e) => setRoomBuildingFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Buildings</option>
                {buildingsList.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <select
                value={roomStatusFilter}
                onChange={(e) => setRoomStatusFilter(e.target.value as typeof roomStatusFilter)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="VACANT">Vacant Only</option>
                <option value="OCCUPIED">Occupied Only</option>
                <option value="UNAVAILABLE">Unavailable / Maintenance</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">Room &amp; Type</th>
                  <th className="py-3 px-4">Block &amp; Floor</th>
                  <th className="py-3 px-4">Department</th>
                  <th className="py-3 px-4">Capacity &amp; Facilities</th>
                  <th className="py-3 px-4">Status &amp; Occupant</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-xs text-slate-400">
                      Loading faculty rooms...
                    </td>
                  </tr>
                ) : filteredRooms.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center">
                      <Building2 className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                        No faculty rooms found
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        Click &ldquo;Add Faculty Room&rdquo; to register faculty cabins and enable automatic allocation on faculty creation.
                      </p>
                    </td>
                  </tr>
                ) : (
                  filteredRooms.map((rm) => {
                    const occupantFac = rm.occupant
                      ? overview?.faculty.find((f) => f.id === rm.occupant!.facultyId) || null
                      : null;
                    return (
                      <tr key={rm.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-[#0F294A] dark:text-amber-400">
                            {rm.roomNumber}
                          </div>
                          <div className="text-xs text-slate-500">
                            {ROOM_TYPE_LABELS[rm.roomType] || rm.roomType}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          <div className="font-medium">{rm.building}</div>
                          <div className="text-xs text-slate-500">{rm.floor}</div>
                        </td>
                        <td className="py-3 px-4">
                          {rm.departmentCode ? (
                            <>
                              <span className="font-semibold text-slate-900 dark:text-white">{rm.departmentCode}</span>
                              <span className="block text-xs text-slate-500">{rm.departmentName}</span>
                            </>
                          ) : (
                            <span className="text-xs text-slate-500">General / Shared</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-xs font-mono text-slate-700 dark:text-slate-300">
                            Seats: {rm.capacity}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 max-w-[220px] truncate" title={rm.facilities.join(', ')}>
                            {rm.facilities.length > 0 ? rm.facilities.join(' · ') : 'Standard fixtures'}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {rm.allocationStatus === 'OCCUPIED' && rm.occupant ? (
                            <div>
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F294A] dark:text-amber-400">
                                <span className="w-2 h-2 rounded-full bg-[#0F294A] dark:bg-amber-400" />
                                Occupied
                              </span>
                              <div className="text-xs font-semibold text-slate-900 dark:text-white mt-0.5">
                                {rm.occupant.facultyName}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono">
                                {rm.occupant.facultyCode} · {rm.occupant.allocationType} ({rm.occupant.allocationDate})
                              </div>
                            </div>
                          ) : rm.allocationStatus === 'VACANT' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                              <span className="w-2 h-2 rounded-full bg-emerald-500" />
                              Vacant &amp; Available
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
                              <span className="w-2 h-2 rounded-full bg-rose-500" />
                              {rm.status === 'MAINTENANCE' ? 'Maintenance' : 'Unavailable'}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                            {rm.allocationStatus === 'VACANT' && (
                              <button
                                type="button"
                                onClick={() => openManualModal(undefined, rm.id)}
                                className="px-2.5 py-1 rounded-md border border-[#0F294A] dark:border-amber-500 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:bg-[#0F294A]/5 cursor-pointer"
                              >
                                Assign
                              </button>
                            )}
                            {rm.allocationStatus === 'OCCUPIED' && occupantFac && (
                              <button
                                type="button"
                                onClick={() => openTransferModal(occupantFac)}
                                className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                Transfer
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditRoom(rm)}
                              title="Edit room details"
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {rm.allocationStatus !== 'OCCUPIED' && (
                              <button
                                type="button"
                                onClick={() => handleToggleRoomStatus(rm)}
                                className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                {rm.status === 'AVAILABLE' ? 'Mark Unavailable' : 'Mark Available'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={rm.allocationStatus === 'OCCUPIED'}
                              onClick={() => setDeleteTarget(rm)}
                              title={
                                rm.allocationStatus === 'OCCUPIED'
                                  ? 'Cannot delete an occupied room. Transfer or release the faculty first.'
                                  : 'Delete unallocated room'
                              }
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: FACULTY ASSIGNMENTS                                           */}
      {/* ==================================================================== */}
      {activeTab === 'ASSIGNMENTS' && (
        <div className="space-y-4">
          {/* Unassigned Faculty Quick Action Panel */}
          {analytics && analytics.unassignedFacultyCount > 0 && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 p-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  {analytics.unassignedFacultyCount} Faculty Member(s) Without an Assigned Room
                </div>
                <span className="text-xs text-amber-800 dark:text-amber-300">
                  Use Auto-Assign (prefers same department) or Assign Manually
                </span>
              </div>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {analytics.unassignedFaculty.slice(0, 6).map((f) => (
                  <div
                    key={f.id}
                    className="rounded-lg border border-amber-200/80 dark:border-amber-800/60 bg-white dark:bg-slate-900 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{f.fullName}</div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {f.facultyCode} · {f.departmentCode || 'No Dept'} · {f.designation}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleAutoAllocateFaculty(f)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0F294A] dark:bg-amber-600 text-white text-[11px] font-semibold hover:opacity-90 cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        Auto
                      </button>
                      <button
                        type="button"
                        onClick={() => openManualModal(f.id)}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Manual
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={facSearch}
                  onChange={(e) => setFacSearch(e.target.value)}
                  placeholder="Search faculty by name, code, email, department, or room number..."
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <select
                value={facFilter}
                onChange={(e) => setFacFilter(e.target.value as typeof facFilter)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Faculty</option>
                <option value="ASSIGNED">With Assigned Room</option>
                <option value="UNASSIGNED">Without Room</option>
              </select>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Faculty</th>
                    <th className="py-3 px-4">Department &amp; Designation</th>
                    <th className="py-3 px-4">Assigned Room</th>
                    <th className="py-3 px-4">Allocation Details</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredFaculty.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-xs text-slate-500">
                        No faculty members match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredFaculty.map((fac) => (
                      <tr key={fac.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-white">{fac.fullName}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            {fac.facultyCode} · {fac.email}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {fac.departmentCode || '—'} {fac.departmentName ? `— ${fac.departmentName}` : ''}
                          </div>
                          <div className="text-xs text-slate-500">{fac.designation}</div>
                        </td>
                        <td className="py-3 px-4">
                          {fac.assignedRoom ? (
                            <div>
                              <span className="font-mono font-bold text-[#0F294A] dark:text-amber-400">
                                {fac.assignedRoom.roomNumber}
                              </span>
                              <div className="text-xs text-slate-500">
                                {fac.assignedRoom.building} · {fac.assignedRoom.floor}
                              </div>
                            </div>
                          ) : (
                            <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                              Unassigned
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                          {fac.assignedRoom ? (
                            <>
                              <div className="font-semibold">
                                {fac.assignedRoom.allocationType === 'AUTOMATIC'
                                  ? 'Automatic'
                                  : fac.assignedRoom.allocationType === 'TRANSFER'
                                  ? 'Transferred'
                                  : 'Manual'}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono">
                                {fac.assignedRoom.allocationDate}
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                            {fac.assignedRoom ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openTransferModal(fac)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#0F294A] dark:border-amber-500 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:bg-[#0F294A]/5 cursor-pointer"
                                >
                                  <ArrowLeftRight className="w-3 h-3" />
                                  Change Room
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReleaseTarget(fac);
                                    setReleaseReason('');
                                  }}
                                  className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                                >
                                  Release
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleAutoAllocateFaculty(fac)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#0F294A] dark:bg-amber-600 text-white text-[11px] font-semibold hover:opacity-90 cursor-pointer"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  Auto-Assign
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openManualModal(fac.id)}
                                  className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  Assign Manually
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: SEARCHABLE FACULTY ROOM DIRECTORY                             */}
      {/* ==================================================================== */}
      {activeTab === 'DIRECTORY' && (
        <div className="space-y-4">
          {isTopAdmin && overview && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[#0F294A] dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Student Directory Visibility Permission
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Students can only view faculty cabin locations if institutional visibility is enabled here.
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  disabled={savingSettings}
                  checked={overview.settings.allowStudentDirectoryView}
                  onChange={(e) => handleToggleStudentDirectory(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#0F294A]"
                />
                Allow Students to View Directory
              </label>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={dirSearch}
                  onChange={(e) => setDirSearch(e.target.value)}
                  placeholder="Search directory by faculty name, ID, department, room number, or block..."
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <select
                value={dirDeptFilter}
                onChange={(e) => setDirDeptFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Departments</option>
                {reference.departments.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.code} — {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Faculty</th>
                    <th className="py-3 px-4">Department</th>
                    <th className="py-3 px-4">Room</th>
                    <th className="py-3 px-4">Block</th>
                    <th className="py-3 px-4">Allocation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredDirectory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-xs text-slate-500">
                        No assigned faculty rooms match your search.
                      </td>
                    </tr>
                  ) : (
                    filteredDirectory.map((row) => (
                      <tr key={row.allocationId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-white">{row.facultyName}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            {row.facultyCode} · {row.designation}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          <span className="font-semibold">{row.departmentCode}</span>
                          {row.departmentName ? <span className="text-xs text-slate-500 block">{row.departmentName}</span> : null}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-[#0F294A] dark:text-amber-400">
                          {row.roomNumber}
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          <div>{row.building}</div>
                          <div className="text-xs text-slate-500">{row.floor}</div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500 font-mono">
                          {row.allocationType} · {row.allocationDate}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 4: DEPARTMENT ANALYTICS & ALLOCATION HISTORY                     */}
      {/* ==================================================================== */}
      {activeTab === 'ANALYTICS' && (
        <div className="space-y-6">
          {/* Department-wise breakdown */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Department-wise Faculty Room Allocation
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Occupancy and faculty room coverage across departments
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Department</th>
                    <th className="py-3 px-4 text-right">Total Rooms</th>
                    <th className="py-3 px-4 text-right">Occupied</th>
                    <th className="py-3 px-4 text-right">Vacant</th>
                    <th className="py-3 px-4 text-right">Unavailable</th>
                    <th className="py-3 px-4 text-right">Unassigned Faculty</th>
                    <th className="py-3 px-4 w-44">Occupancy</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(analytics?.departmentBreakdown || []).map((row) => {
                    const pct = row.totalRooms > 0 ? Math.round((row.occupiedRooms / row.totalRooms) * 100) : 0;
                    return (
                      <tr key={row.departmentId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4">
                          <span className="font-semibold text-slate-900 dark:text-white">{row.departmentCode}</span>
                          <span className="block text-xs text-slate-500">{row.departmentName}</span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono">{row.totalRooms}</td>
                        <td className="py-3 px-4 text-right font-mono font-semibold text-[#0F294A] dark:text-amber-400">
                          {row.occupiedRooms}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-emerald-700 dark:text-emerald-400">
                          {row.vacantRooms}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-500">{row.unavailableRooms}</td>
                        <td className="py-3 px-4 text-right font-mono">
                          <span
                            className={
                              row.unassignedFacultyCount > 0
                                ? 'font-bold text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }
                          >
                            {row.unassignedFacultyCount}
                          </span>
                          <span className="text-xs text-slate-400"> / {row.facultyCount}</span>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-[#0F294A] dark:bg-amber-500 rounded-full"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-xs font-mono text-slate-600 dark:text-slate-300 w-9 text-right">
                              {pct}%
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Historical Allocation Log */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <History className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                  Historical Room Allocation Records
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Complete immutable audit trail of automatic allocations, manual assignments, room transfers, and releases.
                </p>
              </div>
              <select
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value as typeof historyFilter)}
                className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Records</option>
                <option value="ACTIVE">Active Only</option>
                <option value="TRANSFERRED">Transferred</option>
                <option value="RELEASED">Released</option>
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Faculty</th>
                    <th className="py-3 px-4">Room &amp; Block</th>
                    <th className="py-3 px-4">Type &amp; Status</th>
                    <th className="py-3 px-4">Reason &amp; Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-xs text-slate-500">
                        No allocation history records yet.
                      </td>
                    </tr>
                  ) : (
                    filteredHistory.map((h) => (
                      <tr key={h.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {h.allocationDate}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-white">{h.facultyName}</div>
                          <div className="text-xs text-slate-500">
                            {h.facultyCode} · {h.departmentCode || '—'}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-mono font-bold text-[#0F294A] dark:text-amber-400">{h.roomNumber}</span>
                          <span className="block text-xs text-slate-500">
                            {h.building} · {h.floor}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <div className="font-semibold text-slate-800 dark:text-slate-200">{h.allocationType}</div>
                          <span
                            className={`text-[11px] font-semibold ${
                              h.status === 'ACTIVE'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : h.status === 'TRANSFERRED'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500'
                            }`}
                          >
                            {h.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                          <div>{h.reason || '—'}</div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            By {h.allocatedByName}
                            {h.releasedByName ? ` · Closed by ${h.releasedByName}` : ''}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 1: ADD / EDIT FACULTY ROOM                                     */}
      {/* ==================================================================== */}
      <AnimatedModal open={roomModalOpen} onClose={() => setRoomModalOpen(false)} maxWidthClass="max-w-lg">
        <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {editingRoom ? `Edit Faculty Room ${editingRoom.roomNumber}` : 'Add New Faculty Room'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Register room number, block, floor, department, type, seating capacity, and facilities.
            </p>
          </div>
          <button type="button" onClick={() => setRoomModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={handleSaveRoom} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {roomFormError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300">
              {roomFormError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Room Number *
              </label>
              <input
                type="text"
                required
                value={roomForm.roomNumber}
                onChange={(e) => setRoomForm((f) => ({ ...f, roomNumber: e.target.value }))}
                placeholder="e.g., A101, B205"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Building / Block *
              </label>
              <input
                type="text"
                required
                value={roomForm.building}
                onChange={(e) => setRoomForm((f) => ({ ...f, building: e.target.value }))}
                placeholder="e.g., Block A, CSE Block"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Floor *
              </label>
              <input
                type="text"
                required
                value={roomForm.floor}
                onChange={(e) => setRoomForm((f) => ({ ...f, floor: e.target.value }))}
                placeholder="e.g., Ground Floor, 1st Floor"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Department
              </label>
              <select
                value={roomForm.departmentId}
                onChange={(e) => setRoomForm((f) => ({ ...f, departmentId: e.target.value }))}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="">General / Unassigned Block</option>
                {reference.departments.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.code} — {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Room Type
              </label>
              <select
                value={roomForm.roomType}
                onChange={(e) => setRoomForm((f) => ({ ...f, roomType: e.target.value }))}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                {Object.entries(ROOM_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Seating Capacity
              </label>
              <input
                type="number"
                min={1}
                max={50}
                required
                value={roomForm.capacity}
                onChange={(e) => setRoomForm((f) => ({ ...f, capacity: e.target.value }))}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Availability Status
            </label>
            <select
              value={roomForm.status}
              onChange={(e) => setRoomForm((f) => ({ ...f, status: e.target.value as typeof roomForm.status }))}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="AVAILABLE">Available for Allocation</option>
              <option value="UNAVAILABLE">Unavailable</option>
              <option value="MAINTENANCE">Under Maintenance</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Room Facilities
            </label>
            <div className="flex flex-wrap gap-2">
              {FACILITY_PRESETS.map((fac) => {
                const active = roomForm.facilities.includes(fac);
                return (
                  <button
                    key={fac}
                    type="button"
                    onClick={() =>
                      setRoomForm((f) => ({
                        ...f,
                        facilities: active ? f.facilities.filter((x) => x !== fac) : [...f.facilities, fac],
                      }))
                    }
                    className={`px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                      active
                        ? 'border-[#0F294A] bg-[#0F294A] text-white dark:border-amber-500 dark:bg-amber-600'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {fac}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={roomForm.customFacility}
              onChange={(e) => setRoomForm((f) => ({ ...f, customFacility: e.target.value }))}
              placeholder="Add additional facilities (comma-separated, optional)"
              className="mt-2 w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={roomForm.notes}
              onChange={(e) => setRoomForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder="e.g., Corner cabin near CSE Lab 2"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRoomModalOpen(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingRoom}
              className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              {savingRoom ? 'Saving...' : editingRoom ? 'Save Changes' : 'Add Faculty Room'}
            </button>
          </div>
        </form>
      </AnimatedModal>

      {/* ==================================================================== */}
      {/* MODAL 2: ASSIGN ROOM MANUALLY                                        */}
      {/* ==================================================================== */}
      <AnimatedModal open={manualModalOpen} onClose={() => setManualModalOpen(false)} maxWidthClass="max-w-lg">
        <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Assign Room Manually</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select a faculty member, filter rooms by department/building/floor, and confirm allocation.
            </p>
          </div>
          <button type="button" onClick={() => setManualModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={handleManualAllocate} className="p-5 space-y-4">
          {manualError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs font-medium text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{manualError}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              1. Select Faculty Member *
            </label>
            <select
              required
              value={manualFacultyId}
              onChange={(e) => {
                setManualFacultyId(e.target.value);
                setManualError(null);
              }}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="">-- Choose Faculty --</option>
              {(overview?.faculty || []).map((f) => (
                <option key={f.id} value={String(f.id)}>
                  {f.fullName} ({f.facultyCode} · {f.departmentCode || 'N/A'})
                  {f.assignedRoom ? ` — Already in ${f.assignedRoom.roomNumber}` : ' — Unassigned'}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Filter Dept</label>
              <select
                value={manualDeptFilter}
                onChange={(e) => setManualDeptFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Depts</option>
                {reference.departments.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Filter Building</label>
              <select
                value={manualBuildingFilter}
                onChange={(e) => setManualBuildingFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Blocks</option>
                {buildingsList.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Filter Floor</label>
              <select
                value={manualFloorFilter}
                onChange={(e) => setManualFloorFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Floors</option>
                {floorsList.map((fl) => (
                  <option key={fl} value={fl}>
                    {fl}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                2. Select Room * ({manualCandidateRooms.length} shown)
              </label>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualShowAllRooms}
                  onChange={(e) => setManualShowAllRooms(e.target.checked)}
                />
                Show occupied rooms too
              </label>
            </div>
            <select
              required
              value={manualRoomId}
              onChange={(e) => {
                setManualRoomId(e.target.value);
                setManualError(null);
              }}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="">-- Choose Room --</option>
              {manualCandidateRooms.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.roomNumber} · {r.building}, {r.floor} ({r.departmentCode || 'General'}) —{' '}
                  {r.allocationStatus === 'OCCUPIED'
                    ? `OCCUPIED by ${r.occupant?.facultyName || 'Faculty'}`
                    : r.allocationStatus === 'UNAVAILABLE'
                    ? r.status
                    : 'Vacant'}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Allocation Note / Reason (Optional)
            </label>
            <input
              type="text"
              value={manualReason}
              onChange={(e) => setManualReason(e.target.value)}
              placeholder="e.g., Assigned adjacent to AI & ML Research Lab"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setManualModalOpen(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={manualSaving}
              className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              {manualSaving ? 'Assigning...' : 'Confirm Manual Allocation'}
            </button>
          </div>
        </form>
      </AnimatedModal>

      {/* ==================================================================== */}
      {/* MODAL 3: CHANGE / TRANSFER FACULTY ROOM                              */}
      {/* ==================================================================== */}
      <AnimatedModal open={Boolean(transferTarget)} onClose={() => setTransferTarget(null)} maxWidthClass="max-w-lg">
        {transferTarget && (
          <>
            <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Change Faculty Room</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Releases previous room, allocates new room, notifies faculty, and preserves full history.
                </p>
              </div>
              <button type="button" onClick={() => setTransferTarget(null)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmTransfer} className="p-5 space-y-4">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1">
                <div>
                  <span className="text-slate-500">Faculty:</span>{' '}
                  <strong className="text-slate-900 dark:text-white">{transferTarget.fullName}</strong> ({transferTarget.facultyCode})
                </div>
                <div>
                  <span className="text-slate-500">Current Room:</span>{' '}
                  <strong className="font-mono text-[#0F294A] dark:text-amber-400">
                    {transferTarget.assignedRoom?.roomNumber}
                  </strong>{' '}
                  ({transferTarget.assignedRoom?.building}, {transferTarget.assignedRoom?.floor})
                </div>
              </div>

              {transferError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300">
                  {transferError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={transferDeptFilter}
                  onChange={(e) => setTransferDeptFilter(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="ALL">All Departments</option>
                  {reference.departments.map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.code}
                    </option>
                  ))}
                </select>
                <select
                  value={transferBuildingFilter}
                  onChange={(e) => setTransferBuildingFilter(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="ALL">All Buildings</option>
                  {buildingsList.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  New Vacant Room * ({transferCandidateRooms.length} available)
                </label>
                <select
                  required
                  value={transferNewRoomId}
                  onChange={(e) => setTransferNewRoomId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">-- Choose New Room --</option>
                  {transferCandidateRooms.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.roomNumber} · {r.building}, {r.floor} ({r.departmentCode || 'General'})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Reason for Reallocation *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder="e.g., Departmental room reallocation"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTransferTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferSaving}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {transferSaving ? 'Transferring...' : 'Confirm Room Transfer'}
                </button>
              </div>
            </form>
          </>
        )}
      </AnimatedModal>

      {/* ==================================================================== */}
      {/* MODAL 4: RELEASE ROOM                                                */}
      {/* ==================================================================== */}
      <AnimatedModal open={Boolean(releaseTarget)} onClose={() => setReleaseTarget(null)} maxWidthClass="max-w-md">
        {releaseTarget && (
          <form onSubmit={handleConfirmRelease} className="p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Release Room {releaseTarget.assignedRoom?.roomNumber}?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              This will release <strong>{releaseTarget.assignedRoom?.roomNumber}</strong> from{' '}
              <strong>{releaseTarget.fullName}</strong> so the room becomes vacant. The allocation record is preserved in history.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Reason (Optional)
              </label>
              <input
                type="text"
                value={releaseReason}
                onChange={(e) => setReleaseReason(e.target.value)}
                placeholder="e.g., Faculty on sabbatical / department reorganization"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReleaseTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={releaseSaving}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {releaseSaving ? 'Releasing...' : 'Confirm Release'}
              </button>
            </div>
          </form>
        )}
      </AnimatedModal>

      {/* ==================================================================== */}
      {/* MODAL 5: DELETE UNALLOCATED ROOM                                     */}
      {/* ==================================================================== */}
      <AnimatedModal open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} maxWidthClass="max-w-md">
        {deleteTarget && (
          <div className="p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Delete Faculty Room {deleteTarget.roomNumber}?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Permanently remove unallocated room <strong>{deleteTarget.roomNumber}</strong> ({deleteTarget.building},{' '}
              {deleteTarget.floor}) from the faculty room inventory?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingRoom}
                onClick={handleConfirmDeleteRoom}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {deletingRoom ? 'Deleting...' : 'Delete Room'}
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* ==================================================================== */}
      {/* MODAL 6: OTHER AVAILABLE ROOMS PICKER (RULE 6 FALLBACK)              */}
      {/* ==================================================================== */}
      <AnimatedModal open={Boolean(autoFallback)} onClose={() => setAutoFallback(null)} maxWidthClass="max-w-lg">
        {autoFallback && (
          <div className="p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  No Vacant Room in {autoFallback.departmentName}
                </h3>
                <p className="text-xs text-slate-500 mt-1">{autoFallback.alertMessage}</p>
              </div>
              <button type="button" onClick={() => setAutoFallback(null)} className="p-1 text-slate-400 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {autoFallback.otherAvailableRooms.map((r) => (
                <div key={r.id} className="p-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold font-mono text-[#0F294A] dark:text-amber-400">
                      {r.roomNumber} · {r.building}, {r.floor}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {r.departmentCode ? `${r.departmentCode} — ${r.departmentName}` : 'General Block'} ·{' '}
                      {ROOM_TYPE_LABELS[r.roomType] || r.roomType}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAssignFallbackRoom(autoFallback.facultyId, r.id)}
                    className="px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold hover:opacity-90 cursor-pointer shrink-0"
                  >
                    Assign Room
                  </button>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setAutoFallback(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Leave Unassigned for Now
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
};
