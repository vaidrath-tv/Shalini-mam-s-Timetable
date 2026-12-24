import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  CheckCircle2,
  DoorOpen,
  FlaskConical,
  Lock,
  MapPin,
  Plus,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  Unlock,
  Users,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AuthUser,
  AutoRoomAllocationResult,
  BuildingItem,
  FacultyRoomSummary,
  NavSection,
  ReferenceData,
  SubjectAllotmentItem,
  TimetableEntry,
} from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedModal, AnimatedTabs, useToast } from './MotionPrimitives';
import { DepartmentDetailsView } from './DepartmentDetailsView';
import { FacultyProfileView } from './FacultyProfileView';
import { LabBatchAssignmentModal } from './LabBatchAssignmentModal';

interface AcademicsAndFacultyProps {
  user: AuthUser;
  reference: ReferenceData;
  entries: TimetableEntry[];
  view: 'faculty' | 'academics' | 'rooms';
  onRefresh: () => void;
  onNavigate?: (sec: NavSection) => void;
  initialDepartmentId?: number | null;
  initialFacultyId?: number | null;
  onDepartmentChange?: (deptId: number | null) => void;
  onFacultyChange?: (facultyId: number | null) => void;
  onClearSelection?: () => void;
}

interface WorkloadRow {
  facultyId: number;
  facultyCode: string;
  fullName: string;
  email: string;
  departmentCode: string;
  designation: string;
  status: string;
  scheduledHours: number;
  assignedHours: number;
  maxWeeklyHours: number;
  maxDailyHours: number;
  maxSubjects: number;
  distinctSubjectCount: number;
  remainingHours: number;
  utilizationPct: number;
  dailyBreakdown: Record<string, number>;
  subjectsAssigned: string[];
  sectionsAssigned: string[];
  crossDept: boolean;
  crossDepartmentAllowed?: boolean;
  overloaded: boolean;
  underallocated: boolean;
  exceedsMaxSubjects?: boolean;
  exceedsWeeklyHours?: boolean;
  exceedsDailyHours?: boolean;
  hasLimitOverride?: boolean;
  overrideReasons?: string[];
  assignedRoom?: FacultyRoomSummary | null;
}

interface AssignmentRow {
  id: number;
  facultyId: number;
  facultyName: string;
  subjectCode: string;
  subjectName: string;
  sectionLabel: string;
  labBatch: string | null;
  assignedHours: number;
  isLocked: boolean;
  isOverride?: boolean;
  overrideReason?: string | null;
}

interface UnassignedSubjectPreview {
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  requiredHours: number;
  reason: string;
  suggestions: string[];
  candidateOverrides?: Array<{
    facultyId: number;
    facultyName: string;
    facultyCode: string;
    currentDistinctSubjects: number;
    maxSubjects: number;
    currentWeeklyHours: number;
    maxWeeklyHours: number;
    breaches: string[];
  }>;
}

export const AcademicsAndFaculty: React.FC<AcademicsAndFacultyProps> = ({
  user,
  reference,
  entries,
  view,
  onRefresh,
  onNavigate,
  initialDepartmentId = null,
  initialFacultyId = null,
  onDepartmentChange,
  onFacultyChange,
  onClearSelection,
}) => {
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(user.role);
  const isStaff = isAdmin || user.role === 'FACULTY';

  const [selectedDeptId, setSelectedDeptId] = useState<number | null>(initialDepartmentId);
  const [selectedFacultyId, setSelectedFacultyId] = useState<number | null>(initialFacultyId);
  const [labBatchSectionId, setLabBatchSectionId] = useState<number | null>(null);

  useEffect(() => {
    setSelectedDeptId(initialDepartmentId ?? null);
  }, [initialDepartmentId]);

  useEffect(() => {
    setSelectedFacultyId(initialFacultyId ?? null);
  }, [initialFacultyId]);

  const [workload, setWorkload] = useState<WorkloadRow[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [defaultMaxSubjects, setDefaultMaxSubjects] = useState<number>(2);
  const [allocSectionId, setAllocSectionId] = useState<number>(reference.sections[0]?.id || 0);
  const [allocating, setAllocating] = useState(false);
  const [allocPreview, setAllocPreview] = useState<{
    sectionId: number;
    allocations: Array<{
      subjectId: number;
      subjectCode: string;
      subjectName: string;
      requiredHours: number;
      assignedFacultyName: string | null;
      status: string;
      reason?: string;
      isOverride?: boolean;
      overrideReason?: string | null;
    }>;
    unassignedSubjects: UnassignedSubjectPreview[];
  } | null>(null);
  const [overrideTarget, setOverrideTarget] = useState<{
    sectionId: number;
    subject: UnassignedSubjectPreview;
    facultyId: string;
    reason: string;
    saving: boolean;
  } | null>(null);
  const [editingLimits, setEditingLimits] = useState<{
    facultyId: number;
    fullName: string;
    maxSubjects: number;
    maxWeeklyHours: number;
    maxDailyHours: number;
    crossDepartmentAllowed: boolean;
    saving: boolean;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toast = useToast();
  // Academics sub-tabs
  const [acadTab, setAcadTab] = useState<'DEPARTMENTS' | 'SUBJECTS' | 'SECTIONS' | 'MODULES'>('DEPARTMENTS');
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [subjectSearch, setSubjectSearch] = useState<string>('');
  const [roomSearch, setRoomSearch] = useState<string>('');
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<Set<number>>(new Set());
  const [selectedRoomIds, setSelectedRoomIds] = useState<Set<number>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState<{
    entity: 'subjects' | 'rooms';
    action: 'DELETE' | 'ACTIVATE' | 'DEACTIVATE';
    ids: number[];
  } | null>(null);

  // Module Plan state
  const [allotments, setAllotments] = useState<SubjectAllotmentItem[]>([]);
  const [loadingModules, setLoadingModules] = useState(false);
  const [moduleForm, setModuleForm] = useState({
    subjectId: String(reference.subjects[0]?.id || ''),
    moduleNo: 1,
    title: '',
    hoursAllotted: 8,
    classType: 'LECTURE',
    facultyId: '',
  });
  const [savingModule, setSavingModule] = useState(false);

  // Modals
  const [showAddFaculty, setShowAddFaculty] = useState(false);
  const [facRoomModal, setFacRoomModal] = useState<{
    facultyId: number;
    facultyName: string;
    departmentName: string;
    result: AutoRoomAllocationResult;
  } | null>(null);
  const [assigningAltRoomId, setAssigningAltRoomId] = useState<number | null>(null);
  const [altRoomErr, setAltRoomErr] = useState<string | null>(null);
  const [showAddDept, setShowAddDept] = useState(false);
  const [showAddSubject, setShowAddSubject] = useState(false);
  const [showAddSection, setShowAddSection] = useState(false);
  const [showAddRoom, setShowAddRoom] = useState(false);
  const [buildingsList, setBuildingsList] = useState<BuildingItem[]>([]);
  const [loadingVvceBlocks, setLoadingVvceBlocks] = useState(false);
  const [showAddBlock, setShowAddBlock] = useState(false);
  const [blockForm, setBlockForm] = useState({ code: '', name: '', floorsCount: 4, description: '', isShared: false });
  const [autoAssigningHomeRooms, setAutoAssigningHomeRooms] = useState(false);
  const [updatingSectionId, setUpdatingSectionId] = useState<number | null>(null);

  const [facForm, setFacForm] = useState({
    facultyCode: '',
    fullName: '',
    email: '',
    departmentId: String(reference.departments[0]?.id || ''),
    designation: 'Assistant Professor',
    qualification: 'M.Tech',
    maxSubjects: 2,
    maxWeeklyHours: 16,
    maxDailyHours: 4,
    crossDepartmentAllowed: false,
  });

  const [deptForm, setDeptForm] = useState({ code: '', name: '', hodName: '', building: '' });
  const [subjForm, setSubjForm] = useState({
    code: '',
    name: '',
    departmentId: String(reference.departments[0]?.id || ''),
    semester: 3,
    credits: 3,
    weeklyTheoryHours: 3,
    weeklyLabHours: 0,
    weeklyTutorialHours: 0,
    requiredRoomType: 'CLASSROOM',
    consecutivePeriods: 1,
    labBatchSplit: false,
  });
  const [secForm, setSecForm] = useState({
    departmentId: String(reference.departments[0]?.id || ''),
    semester: 3,
    name: 'A',
    studentCount: 60,
  });
  const [roomForm, setRoomForm] = useState({
    roomNumber: '',
    building: 'Main Academic Block',
    floor: '1st Floor',
    departmentId: '',
    roomType: 'CLASSROOM',
    capacity: 60,
    equipment: 'Projector, Smart Board, Wi-Fi',
  });

  const loadWorkload = async () => {
    if (!isStaff) return;
    try {
      const res = await apiFetch<{
        workload: WorkloadRow[];
        assignments: AssignmentRow[];
        defaultMaxSubjects?: number;
      }>('/api/faculty/workload');
      setWorkload(res.workload || []);
      setAssignments(res.assignments || []);
      if (res.defaultMaxSubjects) {
        setDefaultMaxSubjects(res.defaultMaxSubjects);
        setFacForm((f) => ({ ...f, maxSubjects: res.defaultMaxSubjects || 2 }));
      }
    } catch {
      // Non-staff roles fall back to public faculty directory
    }
  };

  const loadSyllabusModules = async () => {
    setLoadingModules(true);
    try {
      const res = await apiFetch<{ allotments: SubjectAllotmentItem[] }>('/api/syllabus/allotments');
      setAllotments(res.allotments || []);
    } catch {
      // ignore
    } finally {
      setLoadingModules(false);
    }
  };

  useEffect(() => {
    if (view === 'faculty' && isStaff) {
      loadWorkload();
    }
    if (view === 'academics' && acadTab === 'MODULES') {
      loadSyllabusModules();
    }
  }, [view, isStaff, acadTab]);

  const handleAddModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moduleForm.subjectId || !moduleForm.title.trim()) return;
    setSavingModule(true);
    try {
      await apiFetch('/api/syllabus/modules', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: Number(moduleForm.subjectId),
          moduleNo: Number(moduleForm.moduleNo),
          title: moduleForm.title.trim(),
          hoursAllotted: Number(moduleForm.hoursAllotted),
          classType: moduleForm.classType,
          facultyId: moduleForm.facultyId ? Number(moduleForm.facultyId) : null,
        }),
      });
      setModuleForm((f) => ({ ...f, moduleNo: f.moduleNo + 1, title: '' }));
      toast.success('Module added to syllabus plan.');
      await loadSyllabusModules();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to add module.');
    } finally {
      setSavingModule(false);
    }
  };

  const handleToggleModuleDone = async (id: number, currentlyDone: boolean) => {
    try {
      await apiFetch(`/api/syllabus/modules/${id}/progress`, {
        method: 'PATCH',
        body: JSON.stringify({ completed: !currentlyDone }),
      });
      toast.success(!currentlyDone ? 'Marked module completed.' : 'Reopened module.');
      await loadSyllabusModules();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update module progress.');
    }
  };

  const handleDeleteModule = async (id: number) => {
    try {
      await apiFetch(`/api/syllabus/modules/${id}`, { method: 'DELETE' });
      toast.success('Deleted syllabus module.');
      await loadSyllabusModules();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete module.');
    }
  };

  const executeBulkAction = async () => {
    if (!bulkConfirm) return;
    try {
      await apiFetch(`/api/admin/bulk/${bulkConfirm.entity}`, {
        method: 'POST',
        body: JSON.stringify({ ids: bulkConfirm.ids, action: bulkConfirm.action }),
      });
      toast.success(`Bulk ${bulkConfirm.action.toLowerCase()} completed for ${bulkConfirm.ids.length} item(s).`);
      if (bulkConfirm.entity === 'subjects') setSelectedSubjectIds(new Set());
      if (bulkConfirm.entity === 'rooms') setSelectedRoomIds(new Set());
      setBulkConfirm(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bulk action failed.');
    }
  };

  const bulkConfirmModal = (
    <AnimatedModal
      open={!!bulkConfirm}
      onClose={() => setBulkConfirm(null)}
      title={`Confirm Bulk ${bulkConfirm?.action || ''}`}
      subtitle={`This will apply to ${bulkConfirm?.ids.length || 0} selected ${bulkConfirm?.entity || 'item(s)'}.`}
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Are you sure you want to{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">
            {bulkConfirm?.action.toLowerCase()}
          </strong>{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">
            {bulkConfirm?.ids.length}
          </strong>{' '}
          selected {bulkConfirm?.entity}? This action will be recorded in the institutional audit log.
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setBulkConfirm(null)}
            className="px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={executeBulkAction}
            className={`px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer ${
              bulkConfirm?.action === 'DELETE'
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-[#0F294A] hover:bg-[#1a3d6b] dark:bg-amber-600 dark:hover:bg-amber-700'
            }`}
          >
            Confirm {bulkConfirm?.action}
          </button>
        </div>
      </div>
    </AnimatedModal>
  );

  const handleAutoAllocate = async (commit = false) => {
    if (!allocSectionId) return;
    setAllocating(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{
        allocations: Array<{
          subjectId: number;
          subjectCode: string;
          subjectName: string;
          requiredHours: number;
          assignedFacultyName: string | null;
          status: string;
          reason?: string;
          isOverride?: boolean;
          overrideReason?: string | null;
        }>;
        unassignedSubjects: UnassignedSubjectPreview[];
      }>('/api/faculty/allocate', {
        method: 'POST',
        body: JSON.stringify({ sectionId: allocSectionId, commit }),
      });
      setAllocPreview({
        sectionId: allocSectionId,
        allocations: res.allocations || [],
        unassignedSubjects: res.unassignedSubjects || [],
      });
      if (commit) {
        setMessage(
          `Committed faculty allocation across ${res.allocations.length} subject(s) (preserving locks). Unassigned: ${res.unassignedSubjects.length}.`
        );
        await loadWorkload();
        onRefresh();
      } else {
        setMessage(
          `Preview ready: ${res.allocations.filter((a) => a.status !== 'UNASSIGNED').length} assigned, ${res.unassignedSubjects.length} unassigned under the hard subject/hour limits.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto allocation failed.');
    } finally {
      setAllocating(false);
    }
  };

  const handleSaveFacultyLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLimits) return;
    setEditingLimits((prev) => (prev ? { ...prev, saving: true } : null));
    setError(null);
    try {
      await apiFetch(`/api/faculty/${editingLimits.facultyId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          maxSubjects: editingLimits.maxSubjects,
          maxWeeklyHours: editingLimits.maxWeeklyHours,
          maxDailyHours: editingLimits.maxDailyHours,
          crossDepartmentAllowed: editingLimits.crossDepartmentAllowed,
        }),
      });
      toast.success(`Updated limits for ${editingLimits.fullName}.`);
      setEditingLimits(null);
      await loadWorkload();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update faculty limits.');
      setEditingLimits((prev) => (prev ? { ...prev, saving: false } : null));
    }
  };

  const handleSubmitOverrideAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideTarget || !overrideTarget.facultyId) return;
    setOverrideTarget((prev) => (prev ? { ...prev, saving: true } : null));
    setError(null);
    try {
      await apiFetch('/api/faculty/assignments', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: Number(overrideTarget.facultyId),
          subjectId: overrideTarget.subject.subjectId,
          sectionId: overrideTarget.sectionId,
          assignedHours: overrideTarget.subject.requiredHours,
          isLocked: true,
          overrideReason: overrideTarget.reason.trim() || undefined,
        }),
      });
      toast.success(`Assigned ${overrideTarget.subject.subjectCode} and logged in Audit Log.`);
      setOverrideTarget(null);
      await loadWorkload();
      await handleAutoAllocate(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save assignment.');
      setOverrideTarget((prev) => (prev ? { ...prev, saving: false } : null));
    }
  };

  const handleToggleLock = async (a: AssignmentRow) => {
    try {
      await apiFetch(`/api/faculty/assignments/${a.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isLocked: !a.isLocked }),
      });
      await loadWorkload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lock state.');
    }
  };

  const handleAddFaculty = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await apiFetch<{
        id: number;
        fullName: string;
        departmentId: number;
        roomAllocation?: AutoRoomAllocationResult | null;
      }>('/api/faculty', {
        method: 'POST',
        body: JSON.stringify({ ...facForm, departmentId: Number(facForm.departmentId) }),
      });
      setShowAddFaculty(false);
      if (created.roomAllocation) {
        const deptObj = reference.departments.find((d) => d.id === Number(facForm.departmentId));
        setAltRoomErr(null);
        setFacRoomModal({
          facultyId: created.id,
          facultyName: created.fullName || facForm.fullName,
          departmentName: deptObj ? `${deptObj.code} — ${deptObj.name}` : 'VVCE',
          result: created.roomAllocation,
        });
        setMessage(
          created.roomAllocation.confirmationMessage ||
            created.roomAllocation.alertMessage ||
            'Faculty profile added.'
        );
      } else {
        setMessage('Faculty profile added.');
      }
      onRefresh();
      await loadWorkload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add faculty.');
    }
  };

  const handleAddDept = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/departments', { method: 'POST', body: JSON.stringify(deptForm) });
      setShowAddDept(false);
      setDeptForm({ code: '', name: '', hodName: '', building: '' });
      setMessage('Department created.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create department.');
    }
  };

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/subjects', {
        method: 'POST',
        body: JSON.stringify({ ...subjForm, departmentId: Number(subjForm.departmentId) }),
      });
      setShowAddSubject(false);
      setMessage('Subject added to curriculum.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add subject.');
    }
  };

  const handleDeleteSubject = async (id: number) => {
    try {
      await apiFetch(`/api/subjects/${id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete subject.');
    }
  };

  const handleAddSection = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/sections', {
        method: 'POST',
        body: JSON.stringify({ ...secForm, departmentId: Number(secForm.departmentId) }),
      });
      setShowAddSection(false);
      setMessage('Section created and assigned to VVCE Timing Group.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create section.');
    }
  };

  const handleAddRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({
          ...roomForm,
          departmentId: roomForm.departmentId ? Number(roomForm.departmentId) : null,
        }),
      });
      setShowAddRoom(false);
      setMessage('Room added to campus directory.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create room.');
    }
  };

  const loadBuildings = async () => {
    try {
      const res = await apiFetch<{ buildings: BuildingItem[] }>('/api/buildings');
      setBuildingsList(res.buildings || []);
    } catch {
      // ignore if buildings not yet fetched
    }
  };

  useEffect(() => {
    if (view === 'rooms') {
      void loadBuildings();
    }
  }, [view]);

  const roomOccupancyMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const e of entries) {
      if (e.roomId && !e.isCancelled) {
        map.set(e.roomId, (map.get(e.roomId) || 0) + e.durationSlots);
      }
    }
    return map;
  }, [entries]);

  // =========================================================================
  // DRILL-DOWN VIEWS: FACULTY DETAILED PROFILE & DEPARTMENT DETAILS
  // =========================================================================
  if (selectedFacultyId !== null) {
    return (
      <FacultyProfileView
        facultyId={selectedFacultyId}
        user={user}
        reference={reference}
        onBack={() => {
          setSelectedFacultyId(null);
          if (onFacultyChange) {
            onFacultyChange(null);
          } else if (selectedDeptId === null) {
            onClearSelection?.();
          }
        }}
        onRefreshWorkspace={onRefresh}
        onNavigateDoubts={() => onNavigate?.('doubts')}
        onNavigateMeetings={() => onNavigate?.('meetings')}
      />
    );
  }

  if (view === 'academics' && selectedDeptId !== null) {
    return (
      <DepartmentDetailsView
        departmentId={selectedDeptId}
        user={user}
        reference={reference}
        onBack={() => {
          setSelectedDeptId(null);
          if (onDepartmentChange) {
            onDepartmentChange(null);
          } else {
            onClearSelection?.();
          }
        }}
        onSelectFaculty={(fid) => {
          setSelectedFacultyId(fid);
          onFacultyChange?.(fid);
        }}
        onRefreshWorkspace={onRefresh}
      />
    );
  }

  // =========================================================================
  // VIEW 1: FACULTY & WORKLOAD INTELLIGENCE
  // =========================================================================
  if (view === 'faculty') {
    const chartData = workload.map((w) => ({
      name: w.fullName.replace(' (DEMO)', '').split(' ').slice(0, 2).join(' '),
      Scheduled: w.scheduledHours,
      Max: w.maxWeeklyHours,
    }));

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Faculty Directory & Capacity Planning
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
              Faculty & Workload Intelligence
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Monitor weekly teaching hours, daily load balance, cross-department assignments, and automated allocation.
            </p>
          </div>
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('faculty_rooms')}
                  className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
                >
                  <DoorOpen className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                  Faculty Room Allocation
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAddFaculty(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-sm font-medium cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Faculty
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-sm text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
        {message && (
          <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-sm text-emerald-800 dark:text-emerald-300">
            {message}
          </div>
        )}

        {/* Auto-Allocate Bar (Admins) */}
        {isAdmin && (
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  Automatic Faculty Allocator
                </span>
                <span className="text-xs text-slate-500">
                  Hard limit: max <strong className="font-mono">{defaultMaxSubjects}</strong> distinct subjects (global default)
                </span>
                <select
                  value={allocSectionId}
                  onChange={(e) => {
                    setAllocSectionId(Number(e.target.value));
                    setAllocPreview(null);
                  }}
                  className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {reference.sections.map((s) => {
                    const d = reference.departments.find((x) => x.id === s.departmentId);
                    return (
                      <option key={s.id} value={s.id}>
                        {d?.code} · Sem {s.semester}-{s.name}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={allocating}
                  onClick={() => void handleAutoAllocate(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {allocating ? 'Checking...' : 'Preview Allocation'}
                </button>
                <button
                  type="button"
                  disabled={allocating}
                  onClick={() => void handleAutoAllocate(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {allocating ? 'Allocating...' : 'Commit Allocation (Keep Locks)'}
                </button>
              </div>
            </div>

            {allocPreview && allocPreview.unassignedSubjects.length > 0 && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-rose-800 dark:text-rose-300">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Unassigned Subjects ({allocPreview.unassignedSubjects.length}) — Hard Subject / Hour Limits Enforced
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddFaculty(true)}
                    className="text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    + Add Another Faculty
                  </button>
                </div>
                <div className="space-y-2">
                  {allocPreview.unassignedSubjects.map((u) => (
                    <div
                      key={u.subjectId}
                      className="rounded-lg border border-rose-200/80 dark:border-rose-800/60 bg-white dark:bg-slate-900 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          <span className="font-mono text-rose-700 dark:text-rose-400 mr-1.5">{u.subjectCode}</span>
                          {u.subjectName} ({u.requiredHours} hrs/wk)
                        </div>
                        <p className="text-rose-700 dark:text-rose-300 font-medium">{u.reason}</p>
                        {u.suggestions?.length > 0 && (
                          <p className="text-[11px] text-slate-500">
                            Suggestions: {u.suggestions.join(' · ')}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setOverrideTarget({
                            sectionId: allocPreview.sectionId,
                            subject: u,
                            facultyId: String(u.candidateOverrides?.[0]?.facultyId || reference.faculty[0]?.id || ''),
                            reason: '',
                            saving: false,
                          })
                        }
                        className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        Choose Faculty / Admin Override
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Workload Chart (Staff) */}
        {isStaff && chartData.length > 0 && (
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
              Weekly Scheduled Hours vs Maximum Capacity
            </h2>
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Bar dataKey="Scheduled" fill="#0F294A" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Max" fill="#C88A1E" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Workload Table */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                <th className="py-3 px-4">Faculty</th>
                <th className="py-3 px-4">Dept · Designation</th>
                <th className="py-3 px-4">Assigned Room</th>
                <th className="py-3 px-4">Distinct Subjects</th>
                <th className="py-3 px-4">Weekly Load</th>
                <th className="py-3 px-4">Daily (M–S)</th>
                <th className="py-3 px-4">Status</th>
                {isAdmin && <th className="py-3 px-4">Limits</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {(isStaff
                ? workload
                : reference.faculty.map<WorkloadRow>((f) => ({
                    facultyId: f.id,
                    facultyCode: f.facultyCode,
                    fullName: f.fullName,
                    email: f.email,
                    departmentCode: reference.departments.find((d) => d.id === f.departmentId)?.code ?? '',
                    designation: f.designation,
                    status: f.status,
                    scheduledHours: 0,
                    assignedHours: 0,
                    maxWeeklyHours: f.maxWeeklyHours,
                    maxDailyHours: f.maxDailyHours,
                    maxSubjects: f.maxSubjects || defaultMaxSubjects,
                    distinctSubjectCount: 0,
                    remainingHours: f.maxWeeklyHours,
                    utilizationPct: 0,
                    dailyBreakdown: { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0, SAT: 0 },
                    subjectsAssigned: [],
                    sectionsAssigned: [],
                    crossDept: f.crossDepartmentAllowed,
                    overloaded: false,
                    underallocated: false,
                    assignedRoom: f.assignedRoom || null,
                  }))
              ).map((w) => (
                <tr key={w.facultyId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFacultyId(w.facultyId);
                          onFacultyChange?.(w.facultyId);
                        }}
                        className="font-semibold text-slate-900 dark:text-white hover:text-[#0F294A] dark:hover:text-amber-400 hover:underline text-left cursor-pointer"
                      >
                        {w.fullName}
                      </button>
                      {w.hasLimitOverride && (
                        <span
                          title={w.overrideReasons?.join(' | ') || 'Admin override applied'}
                          className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        >
                          <AlertTriangle className="w-3 h-3" />
                          Admin Override
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 font-mono">{w.facultyCode} · {w.email}</div>
                    {w.hasLimitOverride && w.overrideReasons && w.overrideReasons.length > 0 && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                        Override reason: {w.overrideReasons[0]}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300">
                    <div>{w.departmentCode} · {w.designation}</div>
                    {w.crossDept && <div className="text-amber-700 dark:text-amber-400">Cross-Dept Enabled</div>}
                  </td>
                  <td className="py-3.5 px-4 text-xs">
                    {w.assignedRoom ? (
                      <div>
                        <div className="font-mono font-semibold text-[#0F294A] dark:text-amber-400">
                          Room {w.assignedRoom.roomNumber}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {w.assignedRoom.building} · {w.assignedRoom.floor}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">Unassigned</span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 font-mono tabular-nums text-xs">
                    <div
                      className={`font-semibold ${
                        w.exceedsMaxSubjects
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {w.distinctSubjectCount ?? w.subjectsAssigned.length} / {w.maxSubjects ?? defaultMaxSubjects} subjects
                    </div>
                    {w.subjectsAssigned.length > 0 && (
                      <div className="text-[11px] text-slate-500 font-sans truncate max-w-[180px]" title={w.subjectsAssigned.join(', ')}>
                        {w.subjectsAssigned.join(', ')}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 px-4 font-mono tabular-nums text-xs">
                    <div
                      className={`font-semibold ${
                        w.exceedsWeeklyHours
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {w.scheduledHours} / {w.maxWeeklyHours} hrs ({w.utilizationPct}%)
                    </div>
                    <div className="text-slate-500">
                      {w.remainingHours} hrs remaining · max {w.maxDailyHours}h/day
                    </div>
                  </td>
                  <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400">
                    {['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((d) => w.dailyBreakdown[d] ?? 0).join(' · ')}
                  </td>
                  <td className="py-3.5 px-4 text-xs font-semibold">
                    {w.exceedsMaxSubjects || w.exceedsWeeklyHours || w.exceedsDailyHours || w.overloaded ? (
                      <span className="text-rose-700 dark:text-rose-400">
                        {w.hasLimitOverride ? 'Over Limit (Overridden)' : 'Limit Exceeded'}
                      </span>
                    ) : w.underallocated ? (
                      <span className="text-amber-700 dark:text-amber-400">Available Capacity</span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">Balanced</span>
                    )}
                  </td>
                  {isAdmin && (
                    <td className="py-3.5 px-4 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          setEditingLimits({
                            facultyId: w.facultyId,
                            fullName: w.fullName,
                            maxSubjects: w.maxSubjects ?? defaultMaxSubjects,
                            maxWeeklyHours: w.maxWeeklyHours,
                            maxDailyHours: w.maxDailyHours,
                            crossDepartmentAllowed: Boolean(w.crossDept),
                            saving: false,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium cursor-pointer"
                      >
                        <Sliders className="w-3 h-3" />
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Locked / Manual Subject-Faculty Assignments */}
        {isAdmin && assignments.length > 0 && (
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Subject-Faculty Allocations &amp; Lock Controls
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Lock critical allocations so automated regeneration preserves them. Admin overrides are highlighted and logged.
              </p>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {assignments.map((a) => (
                <div key={a.id} className="px-5 py-3 flex items-center justify-between gap-4 text-sm">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {a.subjectCode} — {a.subjectName}
                      </span>
                      {a.isOverride && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          <AlertTriangle className="w-3 h-3" />
                          Admin Override
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      {a.facultyName} · {a.sectionLabel}
                      {a.labBatch ? ` · Batch ${a.labBatch}` : ''} · {a.assignedHours} hrs/wk
                      {a.overrideReason ? ` · Reason: ${a.overrideReason}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleLock(a)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      a.isLocked
                        ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {a.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    {a.isLocked ? 'Locked' : 'Unlocked'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Add Faculty Modal */}
        {showAddFaculty && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleAddFaculty}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Faculty Member</h3>
                <button type="button" onClick={() => setShowAddFaculty(false)} className="text-slate-400">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Faculty Code *
                  </label>
                  <input
                    required
                    type="text"
                    value={facForm.facultyCode}
                    onChange={(e) => setFacForm({ ...facForm, facultyCode: e.target.value })}
                    placeholder="VVCE-CSE-09"
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Department *
                  </label>
                  <select
                    value={facForm.departmentId}
                    onChange={(e) => setFacForm({ ...facForm, departmentId: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {reference.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Full Name *
                  </label>
                  <input
                    required
                    type="text"
                    value={facForm.fullName}
                    onChange={(e) => setFacForm({ ...facForm, fullName: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Institutional Email *
                  </label>
                  <input
                    required
                    type="email"
                    value={facForm.email}
                    onChange={(e) => setFacForm({ ...facForm, email: e.target.value })}
                    placeholder="name@vvce.ac.in"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="col-span-2 sm:col-span-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Designation
                  </label>
                  <input
                    type="text"
                    value={facForm.designation}
                    onChange={(e) => setFacForm({ ...facForm, designation: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Max Subjects
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={facForm.maxSubjects}
                    onChange={(e) => setFacForm({ ...facForm, maxSubjects: Math.max(1, Math.min(6, Number(e.target.value) || 2)) })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Max Hrs/Wk
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={facForm.maxWeeklyHours}
                    onChange={(e) => setFacForm({ ...facForm, maxWeeklyHours: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Max Hrs/Day
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={facForm.maxDailyHours}
                    onChange={(e) => setFacForm({ ...facForm, maxDailyHours: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddFaculty(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer"
                >
                  Save Faculty
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Edit Faculty Limits Modal */}
        {editingLimits && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleSaveFacultyLimits}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Faculty Limits</h3>
                  <p className="text-xs text-slate-500 mt-0.5">{editingLimits.fullName}</p>
                </div>
                <button type="button" onClick={() => setEditingLimits(null)} className="text-slate-400 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Max Subjects</label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={editingLimits.maxSubjects}
                    onChange={(e) =>
                      setEditingLimits((p) =>
                        p ? { ...p, maxSubjects: Math.max(1, Math.min(6, Number(e.target.value) || 1)) } : null
                      )
                    }
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Max Hrs/Wk</label>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={editingLimits.maxWeeklyHours}
                    onChange={(e) =>
                      setEditingLimits((p) =>
                        p ? { ...p, maxWeeklyHours: Math.max(1, Math.min(40, Number(e.target.value) || 1)) } : null
                      )
                    }
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Max Hrs/Day</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={editingLimits.maxDailyHours}
                    onChange={(e) =>
                      setEditingLimits((p) =>
                        p ? { ...p, maxDailyHours: Math.max(1, Math.min(10, Number(e.target.value) || 1)) } : null
                      )
                    }
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingLimits.crossDepartmentAllowed}
                  onChange={(e) =>
                    setEditingLimits((p) => (p ? { ...p, crossDepartmentAllowed: e.target.checked } : null))
                  }
                />
                Allow cross-department teaching assignments
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingLimits(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editingLimits.saving}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer disabled:opacity-60"
                >
                  {editingLimits.saving ? 'Saving...' : 'Save Limits'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Assign / Admin Override Modal for Unassigned Subject */}
        {overrideTarget && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleSubmitOverrideAssignment}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Assign Faculty / Admin Override
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {overrideTarget.subject.subjectCode} — {overrideTarget.subject.subjectName} ({overrideTarget.subject.requiredHours} hrs/wk)
                  </p>
                </div>
                <button type="button" onClick={() => setOverrideTarget(null)} className="text-slate-400 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-200">
                <strong>Why Unassigned:</strong> {overrideTarget.subject.reason}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Select Faculty Member
                </label>
                <select
                  required
                  value={overrideTarget.facultyId}
                  onChange={(e) => setOverrideTarget((p) => (p ? { ...p, facultyId: e.target.value } : null))}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">Choose faculty...</option>
                  {workload.map((w) => (
                    <option key={w.facultyId} value={w.facultyId}>
                      {w.fullName} ({w.departmentCode}) — {w.distinctSubjectCount}/{w.maxSubjects} subj, {w.scheduledHours}/{w.maxWeeklyHours} hrs
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Admin Override Reason (required if exceeding maxSubjects or maxWeeklyHours — logged in Audit Log)
                </label>
                <input
                  type="text"
                  value={overrideTarget.reason}
                  onChange={(e) => setOverrideTarget((p) => (p ? { ...p, reason: e.target.value } : null))}
                  placeholder="e.g., Temporary faculty shortage pending recruitment for Sem 5"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOverrideTarget(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={overrideTarget.saving}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white cursor-pointer disabled:opacity-60"
                >
                  {overrideTarget.saving ? 'Saving...' : 'Assign & Lock'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Faculty Automatic Room Allocation Result / Fallback Modal */}
        <AnimatedModal
          open={Boolean(facRoomModal)}
          onClose={() => setFacRoomModal(null)}
          title={
            facRoomModal?.result.allocated
              ? 'Faculty Room Automatically Assigned'
              : facRoomModal?.result.otherAvailableRooms && facRoomModal.result.otherAvailableRooms.length > 0
              ? 'No Departmental Room Vacant — Select Another Room'
              : 'Faculty Added Without Assigned Room'
          }
          subtitle={facRoomModal ? `${facRoomModal.facultyName} · ${facRoomModal.departmentName}` : ''}
          maxWidthClass="max-w-lg"
        >
          {facRoomModal && (
            <div className="space-y-4 text-xs">
              <div
                className={`rounded-lg border p-3.5 whitespace-pre-line leading-relaxed ${
                  facRoomModal.result.allocated
                    ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                    : 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                }`}
              >
                {facRoomModal.result.confirmationMessage ||
                  facRoomModal.result.alertMessage ||
                  (facRoomModal.result.allocated
                    ? `Faculty account created successfully.\n\nFaculty: ${facRoomModal.facultyName}\nDepartment: ${facRoomModal.departmentName}\nAssigned Room: ${facRoomModal.result.room?.roomNumber || ''}\nAllocation Type: Automatic`
                    : 'Faculty added without an automatically assigned room.')}
              </div>

              {altRoomErr && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-rose-700 dark:text-rose-300">
                  {altRoomErr}
                </div>
              )}

              {!facRoomModal.result.allocated &&
                facRoomModal.result.otherAvailableRooms &&
                facRoomModal.result.otherAvailableRooms.length > 0 && (
                  <div className="space-y-2">
                    <p className="font-semibold text-slate-800 dark:text-slate-200">
                      Available Vacant Faculty Rooms in Other Departments:
                    </p>
                    <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800">
                      {facRoomModal.result.otherAvailableRooms.map((r) => (
                        <div key={r.id} className="p-3 flex items-center justify-between gap-3">
                          <div>
                            <div className="font-mono font-bold text-slate-900 dark:text-white">
                              Room {r.roomNumber} · {r.building}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {r.floor} · {r.departmentCode || 'General'} · {r.roomType.replace(/_/g, ' ')} · Cap {r.capacity}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={assigningAltRoomId !== null}
                            onClick={async () => {
                              setAssigningAltRoomId(r.id);
                              setAltRoomErr(null);
                              try {
                                await apiFetch('/api/faculty-rooms/allocate', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    facultyId: facRoomModal.facultyId,
                                    roomId: r.id,
                                    reason: 'Admin selected alternate vacant room during faculty creation',
                                  }),
                                });
                                toast.success(`Assigned Room ${r.roomNumber} to ${facRoomModal.facultyName}.`);
                                setMessage(
                                  `Faculty account created successfully.\n\nFaculty: ${facRoomModal.facultyName}\nDepartment: ${facRoomModal.departmentName}\nAssigned Room: ${r.roomNumber} (${r.building}, ${r.floor})\nAllocation Type: Manual`
                                );
                                setFacRoomModal(null);
                                await loadWorkload();
                                onRefresh();
                              } catch (err) {
                                setAltRoomErr(
                                  err instanceof Error ? err.message : 'Unable to assign selected room.'
                                );
                              } finally {
                                setAssigningAltRoomId(null);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 text-white font-semibold cursor-pointer disabled:opacity-60 shrink-0"
                          >
                            {assigningAltRoomId === r.id ? 'Assigning...' : 'Assign Room'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              <div className="flex justify-end gap-2">
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => {
                      setFacRoomModal(null);
                      onNavigate('faculty_rooms');
                    }}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                  >
                    Open Faculty Room Allocation
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFacRoomModal(null)}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </AnimatedModal>
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: ROOMS & LABORATORIES
  // =========================================================================
  const handleLoadVvceBlocks = async () => {
    setLoadingVvceBlocks(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/buildings/load-vvce-blocks', { method: 'POST' });
      setMessage(res.message);
      await loadBuildings();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load VVCE blocks.');
    } finally {
      setLoadingVvceBlocks(false);
    }
  };

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/buildings', {
        method: 'POST',
        body: JSON.stringify(blockForm),
      });
      setShowAddBlock(false);
      setBlockForm({ code: '', name: '', floorsCount: 4, description: '', isShared: false });
      setMessage('New campus block added.');
      await loadBuildings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add campus block.');
    }
  };

  const handleUpdateSectionClassTeacher = async (sectionId: number, facultyId: string) => {
    setUpdatingSectionId(sectionId);
    setError(null);
    try {
      await apiFetch(`/api/sections/${sectionId}/class-teacher`, {
        method: 'PATCH',
        body: JSON.stringify({ classTeacherId: facultyId ? Number(facultyId) : null }),
      });
      setMessage('Class teacher assignment updated.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign class teacher.');
    } finally {
      setUpdatingSectionId(null);
    }
  };

  const handleUpdateSectionHomeRoom = async (sectionId: number, roomId: string) => {
    setUpdatingSectionId(sectionId);
    setError(null);
    try {
      await apiFetch(`/api/sections/${sectionId}/home-room`, {
        method: 'PATCH',
        body: JSON.stringify({ homeRoomId: roomId ? Number(roomId) : null }),
      });
      setMessage('Section home classroom updated.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign home classroom.');
    } finally {
      setUpdatingSectionId(null);
    }
  };

  const handleAutoAssignHomeRooms = async () => {
    setAutoAssigningHomeRooms(true);
    setError(null);
    try {
      const res = await apiFetch<{ assignedCount: number; totalSections: number }>('/api/sections/auto-assign-home-rooms', {
        method: 'POST',
        body: JSON.stringify({ commit: true }),
      });
      setMessage(`Auto-assigned home classrooms for ${res.assignedCount} of ${res.totalSections} section(s).`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to auto-assign home classrooms.');
    } finally {
      setAutoAssigningHomeRooms(false);
    }
  };

  if (view === 'rooms') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Campus Infrastructure
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
              Classrooms, Labs &amp; VVCE Blocks
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Manage VVCE academic blocks, department home buildings, room capacities, labs, and weekly occupancy.
            </p>
          </div>
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loadingVvceBlocks}
                onClick={() => void handleLoadVvceBlocks()}
                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-900 dark:text-amber-300 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-4 h-4" />
                {loadingVvceBlocks ? 'Loading VVCE Blocks...' : 'Load VVCE Blocks'}
              </button>
              <button
                type="button"
                onClick={() => setShowAddBlock(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
              >
                <Building2 className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                Add Block
              </button>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('faculty_rooms')}
                  className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
                >
                  <DoorOpen className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                  Faculty Room Allocation
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAddRoom(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-sm font-medium cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Room / Lab
              </button>
            </div>
          )}
        </div>

        {/* VVCE Blocks & Department Home Mapping Strip */}
        {buildingsList.length > 0 && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Campus Academic Blocks ({buildingsList.length})
              </h2>
              <span className="text-[11px] text-slate-500">
                HOME block mappings used by auto-scheduler &amp; exam allocation
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {buildingsList.map((b) => (
                <div
                  key={b.id}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">{b.name}</span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {b.floors} floors · {b.roomCount ?? reference.rooms.filter((r) => r.building?.toLowerCase() === b.name.toLowerCase() || r.building?.toLowerCase() === b.code.toLowerCase()).length} rooms
                    </span>
                  </div>
                  {b.description && <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1">{b.description}</p>}
                  <div className="flex flex-wrap gap-1 pt-1">
                    {(b.departments || []).length === 0 ? (
                      <span className="text-[10px] text-slate-400">General / Shared Block</span>
                    ) : (
                      (b.departments || []).map((dm) => (
                        <span
                          key={`${b.id}-${dm.departmentId}`}
                          className="px-1.5 py-0.5 rounded bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-300 text-[10px] font-semibold"
                        >
                          {dm.departmentCode} ({dm.accessType})
                        </span>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Add Campus Block Modal */}
        {showAddBlock && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleAddBlock}
              className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Academic Block / Building</h3>
                <button type="button" onClick={() => setShowAddBlock(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  required
                  placeholder="Code (e.g. P-BLOCK)"
                  value={blockForm.code}
                  onChange={(e) => setBlockForm({ ...blockForm, code: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  required
                  placeholder="Name (e.g. P-Block)"
                  value={blockForm.name}
                  onChange={(e) => setBlockForm({ ...blockForm, name: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <input
                type="number"
                min={1}
                max={12}
                value={blockForm.floorsCount}
                onChange={(e) => setBlockForm({ ...blockForm, floorsCount: Number(e.target.value) })}
                placeholder="Number of floors"
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <input
                placeholder="Description (optional)"
                value={blockForm.description}
                onChange={(e) => setBlockForm({ ...blockForm, description: e.target.value })}
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={blockForm.isShared}
                  onChange={(e) => setBlockForm({ ...blockForm, isShared: e.target.checked })}
                />
                Shared block (accessible across departments)
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowAddBlock(false)} className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950 cursor-pointer">
                  Save Block
                </button>
              </div>
            </form>
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-lg border border-rose-200 bg-rose-50 text-sm text-rose-700">{error}</div>
        )}
        {message && (
          <div className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-sm text-emerald-800">{message}</div>
        )}

        {/* Search & Bulk Actions for Rooms */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={roomSearch}
              onChange={(e) => setRoomSearch(e.target.value)}
              placeholder="Search room number, building, or lab..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          {isAdmin && selectedRoomIds.size > 0 && (
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">{selectedRoomIds.size} selected</span>
              <button
                type="button"
                onClick={() => setBulkConfirm({ entity: 'rooms', action: 'ACTIVATE', ids: Array.from(selectedRoomIds) })}
                className="px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 font-semibold cursor-pointer"
              >
                Activate
              </button>
              <button
                type="button"
                onClick={() => setBulkConfirm({ entity: 'rooms', action: 'DEACTIVATE', ids: Array.from(selectedRoomIds) })}
                className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 font-semibold cursor-pointer"
              >
                Deactivate
              </button>
              <button
                type="button"
                onClick={() => setBulkConfirm({ entity: 'rooms', action: 'DELETE', ids: Array.from(selectedRoomIds) })}
                className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer"
              >
                Delete
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {reference.rooms
            .filter((r) => {
              const q = roomSearch.trim().toLowerCase();
              if (!q) return true;
              return `${r.roomNumber} ${r.building} ${r.roomType}`.toLowerCase().includes(q);
            })
            .map((r) => {
            const hrs = roomOccupancyMap.get(r.id) || 0;
            const pct = Math.min(100, Math.round((hrs / 36) * 100));
            const checked = selectedRoomIds.has(r.id);
            return (
              <div
                key={r.id}
                className={`bg-white dark:bg-slate-900 rounded-xl border p-5 space-y-3 ${
                  checked ? 'border-[#0F294A] dark:border-amber-500 ring-1 ring-[#0F294A]/20' : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    {isAdmin && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedRoomIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(r.id)) next.delete(r.id);
                            else next.add(r.id);
                            return next;
                          })
                        }
                        className="mt-1"
                      />
                    )}
                    <div>
                      <div className="text-xs text-slate-500 uppercase font-semibold">
                        {r.roomType.replace(/_/g, ' ')} {!r.active ? '· INACTIVE' : ''}
                      </div>
                      <h3 className="text-lg font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                        {r.roomNumber}
                      </h3>
                      <p className="text-xs text-slate-500">
                        {r.building} · {r.floor}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-slate-500">Capacity</div>
                    <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {r.capacity} seats
                    </div>
                  </div>
                </div>

                {r.equipment && r.equipment.length > 0 && (
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {r.equipment.join(' · ')}
                  </p>
                )}

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="text-slate-500">Weekly Utilization</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                      {hrs} hrs ({pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full rounded-full bg-[#0F294A] dark:bg-amber-500" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {showAddRoom && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleAddRoom}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Classroom or Lab</h3>
                <button type="button" onClick={() => setShowAddRoom(false)} className="text-slate-400">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Room Number *
                  </label>
                  <input
                    required
                    type="text"
                    value={roomForm.roomNumber}
                    onChange={(e) => setRoomForm({ ...roomForm, roomNumber: e.target.value })}
                    placeholder="AI-304"
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Type</label>
                  <select
                    value={roomForm.roomType}
                    onChange={(e) => setRoomForm({ ...roomForm, roomType: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="CLASSROOM">Classroom</option>
                    <option value="STUDY_ROOM">Study Room</option>
                    <option value="COMPUTER_LAB">Computer Lab</option>
                    <option value="ELECTRONICS_LAB">Electronics Lab</option>
                    <option value="SEMINAR_HALL">Seminar Hall</option>
                    <option value="AUDITORIUM">Auditorium</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Building</label>
                  <input
                    type="text"
                    value={roomForm.building}
                    onChange={(e) => setRoomForm({ ...roomForm, building: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Floor</label>
                  <input
                    type="text"
                    value={roomForm.floor}
                    onChange={(e) => setRoomForm({ ...roomForm, floor: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Capacity</label>
                  <input
                    type="number"
                    value={roomForm.capacity}
                    onChange={(e) => setRoomForm({ ...roomForm, capacity: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddRoom(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white"
                >
                  Save Room
                </button>
              </div>
            </form>
          </div>
        )}
        {bulkConfirmModal}
      </div>
    );
  }

  // =========================================================================
  // VIEW 3: ACADEMICS (DEPARTMENTS, SUBJECTS, SECTIONS, MODULE PLAN)
  // =========================================================================
  const filteredSubjects = reference.subjects.filter((s) => {
    if (deptFilter !== 'ALL' && s.departmentId !== Number(deptFilter)) return false;
    const q = subjectSearch.trim().toLowerCase();
    if (q && !`${s.code} ${s.name}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            VVCE Academic Structure
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Departments, Subjects & Sections
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Manage engineering departments, semester subjects, theory/lab hours, and timing-group sections.
          </p>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-2">
            {acadTab === 'DEPARTMENTS' && isTopAdmin && (
              <button
                type="button"
                onClick={() => setShowAddDept(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> Add Department
              </button>
            )}
            {acadTab === 'SUBJECTS' && (
              <button
                type="button"
                onClick={() => setShowAddSubject(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> Add Subject
              </button>
            )}
            {acadTab === 'SECTIONS' && (
              <button
                type="button"
                onClick={() => setShowAddSection(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> Add Section
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-200 bg-rose-50 text-sm text-rose-700">{error}</div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-sm text-emerald-800">{message}</div>
      )}

      {/* Sub-Tabs */}
      <AnimatedTabs
        layoutId="vvce-academics-tabs"
        variant="underline"
        active={acadTab}
        onChange={setAcadTab}
        tabs={[
          { id: 'DEPARTMENTS', label: `Departments (${reference.departments.length})` },
          { id: 'SUBJECTS', label: `Subjects (${reference.subjects.length})` },
          { id: 'SECTIONS', label: `Sections (${reference.sections.length})` },
          { id: 'MODULES', label: 'Module Plan', icon: BookOpen },
        ]}
      />

      {acadTab === 'DEPARTMENTS' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {reference.departments.map((d) => {
            const facCount = reference.faculty.filter((f) => f.departmentId === d.id).length;
            const subjCount = reference.subjects.filter((s) => s.departmentId === d.id).length;
            const secCount = reference.sections.filter((s) => s.departmentId === d.id).length;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setSelectedDeptId(d.id);
                  onDepartmentChange?.(d.id);
                }}
                className="group text-left bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 hover:border-[#0F294A] dark:hover:border-amber-500 p-5 flex flex-col justify-between gap-4 transition-colors cursor-pointer"
              >
                <div className="space-y-2.5 w-full">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#0F294A] dark:text-amber-400">
                      {d.code}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                      <MapPin className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      {d.building}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white group-hover:text-[#0F294A] dark:group-hover:text-amber-400 transition-colors">
                    {d.name}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">HOD: {d.hodName || 'Not Available'}</span>
                  </p>
                  {(d.intake || d.establishedYear) && (
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {d.intake ? `Intake: ${d.intake}` : ''}
                      {d.intake && d.establishedYear ? ' · ' : ''}
                      {d.establishedYear ? `Est. ${d.establishedYear}` : ''}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 w-full text-xs">
                  <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {facCount} Faculty · {subjCount} Subjects · {secCount} Sec
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#0F294A] dark:text-amber-400 whitespace-nowrap">
                    View Details
                    <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {acadTab === 'SUBJECTS' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Departments</option>
                {reference.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code} — {d.name}
                  </option>
                ))}
              </select>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={subjectSearch}
                  onChange={(e) => setSubjectSearch(e.target.value)}
                  placeholder="Search subject code or name..."
                  className="pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>
            {isAdmin && selectedSubjectIds.size > 0 && (
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">{selectedSubjectIds.size} selected</span>
                <button
                  type="button"
                  onClick={() =>
                    setBulkConfirm({ entity: 'subjects', action: 'DELETE', ids: Array.from(selectedSubjectIds) })
                  }
                  className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer"
                >
                  Delete Selected
                </button>
              </div>
            )}
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                  {isAdmin && (
                    <th className="py-3 px-4 w-8">
                      <input
                        type="checkbox"
                        checked={filteredSubjects.length > 0 && filteredSubjects.every((s) => selectedSubjectIds.has(s.id))}
                        onChange={(e) =>
                          setSelectedSubjectIds(
                            e.target.checked ? new Set(filteredSubjects.map((s) => s.id)) : new Set()
                          )
                        }
                      />
                    </th>
                  )}
                  <th className="py-3 px-4">Code & Name</th>
                  <th className="py-3 px-4">Dept · Sem</th>
                  <th className="py-3 px-4">L / T / P Hrs</th>
                  <th className="py-3 px-4">Room Type</th>
                  {isAdmin && <th className="py-3 px-4 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {filteredSubjects.map((s) => {
                  const dept = reference.departments.find((d) => d.id === s.departmentId);
                  return (
                    <tr key={s.id}>
                      {isAdmin && (
                        <td className="py-3 px-4">
                          <input
                            type="checkbox"
                            checked={selectedSubjectIds.has(s.id)}
                            onChange={() =>
                              setSelectedSubjectIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(s.id)) next.delete(s.id);
                                else next.add(s.id);
                                return next;
                              })
                            }
                          />
                        </td>
                      )}
                      <td className="py-3 px-4">
                        <div className="font-mono text-xs font-semibold text-[#0F294A] dark:text-amber-400">
                          {s.code}
                        </div>
                        <div className="font-medium text-slate-900 dark:text-white">{s.name}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                        {dept?.code} · Sem {s.semester} · {s.credits} cr
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                        {s.weeklyTheoryHours}L / {s.weeklyTutorialHours}T / {s.weeklyLabHours}P
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">
                        {s.requiredRoomType.replace(/_/g, ' ')}
                      </td>
                      {isAdmin && (
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteSubject(s.id)}
                            className="p-1.5 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                            aria-label="Delete subject"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {acadTab === 'MODULES' && (
        <div className="space-y-5">
          {isAdmin && (
            <form
              onSubmit={handleAddModule}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4"
            >
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Add Syllabus Module Manually</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Define module-wise lecture, lab, or tutorial hours for any subject. Changes sync immediately with Timetable Builder & Syllabus Completion.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
                <div className="lg:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Subject</label>
                  <select
                    value={moduleForm.subjectId}
                    onChange={(e) => setModuleForm({ ...moduleForm, subjectId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  >
                    {reference.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name} (Sem {s.semester})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Module No</label>
                  <input
                    type="number"
                    min={1}
                    value={moduleForm.moduleNo}
                    onChange={(e) => setModuleForm({ ...moduleForm, moduleNo: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Module Title *</label>
                  <input
                    required
                    type="text"
                    value={moduleForm.title}
                    onChange={(e) => setModuleForm({ ...moduleForm, title: e.target.value })}
                    placeholder="e.g., Unit 1: Neural Architectures"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Hours & Type</label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={moduleForm.hoursAllotted}
                      onChange={(e) => setModuleForm({ ...moduleForm, hoursAllotted: Number(e.target.value) })}
                      className="w-16 px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
                    />
                    <select
                      value={moduleForm.classType}
                      onChange={(e) => setModuleForm({ ...moduleForm, classType: e.target.value })}
                      className="flex-1 px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                    >
                      <option value="LECTURE">Lecture</option>
                      <option value="LAB">Lab</option>
                      <option value="TUTORIAL">Tutorial</option>
                    </select>
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingModule}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {savingModule ? 'Saving...' : 'Add Module'}
                </button>
              </div>
            </form>
          )}

          {loadingModules ? (
            <div className="p-8 text-center text-xs text-slate-500">Loading syllabus modules...</div>
          ) : allotments.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500">
              No module plans found yet. Add a module above or import a Syllabus Allotment spreadsheet.
            </div>
          ) : (
            <div className="space-y-4">
              {allotments.map((allot) => (
                <div
                  key={allot.id}
                  className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                >
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        {allot.subjectCode} — {allot.subjectName}
                      </div>
                      <div className="text-xs text-slate-500">
                        {allot.departmentCode} · Sem {allot.semester} · {allot.facultyName || 'Auto-Allocate'} ·{' '}
                        {allot.completedHours || 0}/{allot.plannedModuleHours || allot.totalHours} hrs completed ({allot.completionPct || 0}%)
                      </div>
                    </div>
                    <div className="w-36 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-[#0F294A] dark:bg-amber-500"
                        style={{ width: `${allot.completionPct || 0}%` }}
                      />
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(allot.modules || []).map((mod) => {
                      const done = mod.hoursCompleted >= mod.hoursAllotted;
                      return (
                        <div key={mod.id} className="px-5 py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <button
                              type="button"
                              onClick={() => handleToggleModuleDone(mod.id, done)}
                              className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
                                done ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {done && <CheckCircle2 className="w-3 h-3" />}
                            </button>
                            <div className="truncate">
                              <span className={`font-semibold ${done ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'}`}>
                                M{mod.moduleNo}: {mod.title}
                              </span>
                              <span className="text-slate-500 ml-2">
                                ({mod.classType} · {mod.hoursCompleted}/{mod.hoursAllotted}h)
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleModuleDone(mod.id, done)}
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              {done ? 'Reopen' : 'Mark Done'}
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => handleDeleteModule(mod.id)}
                                className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                aria-label="Delete module"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bulk Action Confirmation Modal */}
      <AnimatedModal
        open={Boolean(bulkConfirm)}
        onClose={() => setBulkConfirm(null)}
        title="Confirm Bulk Action"
        maxWidthClass="max-w-md"
      >
        {bulkConfirm && (
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300">
              Apply <strong>{bulkConfirm.action}</strong> to <strong>{bulkConfirm.ids.length}</strong> selected{' '}
              {bulkConfirm.entity}? This action will be recorded in the institutional audit log.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBulkConfirm(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeBulkAction}
                className={`px-4 py-2 rounded-lg text-white font-semibold cursor-pointer ${
                  bulkConfirm.action === 'DELETE' ? 'bg-rose-600' : 'bg-[#0F294A] dark:bg-amber-600'
                }`}
              >
                Confirm {bulkConfirm.action}
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {acadTab === 'SECTIONS' && (
        <div className="space-y-4">
          {isAdmin && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] px-4 py-3 text-xs">
              <span className="text-slate-600 dark:text-slate-300">
                Assign a <strong>Class Teacher</strong> and dedicated <strong>Home Classroom</strong> per section. Auto-scheduler prefers each section&apos;s home room for theory lectures.
              </span>
              <button
                type="button"
                disabled={autoAssigningHomeRooms}
                onClick={() => void handleAutoAssignHomeRooms()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {autoAssigningHomeRooms ? 'Assigning...' : 'Auto-Assign Home Classrooms'}
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {reference.sections.map((sec) => {
              const dept = reference.departments.find((d) => d.id === sec.departmentId);
              const deptFaculty = reference.faculty.filter((f) => f.departmentId === sec.departmentId && f.status === 'ACTIVE');
              const classrooms = reference.rooms.filter((r) => r.active && (r.roomType === 'CLASSROOM' || r.roomType === 'SEMINAR_HALL'));
              const canEditThisSection =
                isAdmin &&
                ((user.role !== 'HOD' && user.role !== 'DEPT_ADMIN') || !user.departmentId || user.departmentId === sec.departmentId);
              const ctObj = reference.faculty.find((f) => f.id === sec.classTeacherId);
              const hrObj = reference.rooms.find((r) => r.id === sec.homeRoomId);

              return (
                <div
                  key={sec.id}
                  className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-3"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                      Timing Group {sec.timingGroup}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500">{sec.academicYear}</span>
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {dept?.code} · Semester {sec.semester} — Section {sec.name}
                  </h3>
                  <p className="text-xs text-slate-500 flex items-center gap-2">
                    <Building2 className="w-3.5 h-3.5" />
                    {sec.studentCount} Students · Lab Batches: {(sec.labBatches || ['B1', 'B2']).join(', ')}
                  </p>

                  <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Class Teacher
                      </label>
                      {canEditThisSection ? (
                        <select
                          disabled={updatingSectionId === sec.id}
                          value={sec.classTeacherId ?? ''}
                          onChange={(e) => void handleUpdateSectionClassTeacher(sec.id, e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                        >
                          <option value="">Not assigned</option>
                          {deptFaculty.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.fullName} ({f.designation})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p className="font-medium text-slate-800 dark:text-slate-200">
                          {ctObj ? `${ctObj.fullName} (${ctObj.designation})` : 'Not assigned'}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Home Classroom
                      </label>
                      {canEditThisSection ? (
                        <select
                          disabled={updatingSectionId === sec.id}
                          value={sec.homeRoomId ?? ''}
                          onChange={(e) => void handleUpdateSectionHomeRoom(sec.id, e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                        >
                          <option value="">Not assigned</option>
                          {classrooms.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.roomNumber} · {r.building} (Cap {r.capacity}, Fl {r.floor})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p className="font-medium text-slate-800 dark:text-slate-200">
                          {hrObj ? `${hrObj.roomNumber} (${hrObj.building}, Floor ${hrObj.floor})` : 'Not assigned'}
                        </p>
                      )}
                    </div>

                    {(canEditThisSection || (ctObj && (ctObj.userId === user.id || ctObj.email === user.email))) && (
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => setLabBatchSectionId(sec.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/30 px-3 py-1.5 text-[11px] font-semibold text-teal-800 dark:text-teal-200 hover:bg-teal-100 dark:hover:bg-teal-900/40 cursor-pointer"
                        >
                          <FlaskConical className="w-3.5 h-3.5" />
                          Assign Lab Batches
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <LabBatchAssignmentModal
            open={labBatchSectionId !== null}
            sectionId={labBatchSectionId}
            onClose={() => setLabBatchSectionId(null)}
            onSaved={onRefresh}
          />
        </div>
      )}

      {/* Add Department Modal */}
      {showAddDept && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddDept}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-bold text-slate-900 dark:text-white">New Department</h3>
            <input
              required
              placeholder="Code (e.g., CSE-DS)"
              value={deptForm.code}
              onChange={(e) => setDeptForm({ ...deptForm, code: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <input
              required
              placeholder="Full Department Name"
              value={deptForm.name}
              onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <input
              placeholder="Head of Department"
              value={deptForm.hodName}
              onChange={(e) => setDeptForm({ ...deptForm, hodName: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <input
              placeholder="Academic Block / Building"
              value={deptForm.building}
              onChange={(e) => setDeptForm({ ...deptForm, building: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddDept(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] text-white">
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Subject Modal */}
      {showAddSubject && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddSubject}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Subject</h3>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                placeholder="Subject Code (e.g., 22AI34)"
                value={subjForm.code}
                onChange={(e) => setSubjForm({ ...subjForm, code: e.target.value })}
                className="px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <select
                value={subjForm.departmentId}
                onChange={(e) => setSubjForm({ ...subjForm, departmentId: e.target.value })}
                className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                {reference.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code}
                  </option>
                ))}
              </select>
            </div>
            <input
              required
              placeholder="Subject Name"
              value={subjForm.name}
              onChange={(e) => setSubjForm({ ...subjForm, name: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <div className="grid grid-cols-4 gap-2">
              <div>
                <label className="block text-[11px] text-slate-500">Sem</label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={subjForm.semester}
                  onChange={(e) => setSubjForm({ ...subjForm, semester: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500">Theory Hrs</label>
                <input
                  type="number"
                  min={0}
                  max={6}
                  value={subjForm.weeklyTheoryHours}
                  onChange={(e) => setSubjForm({ ...subjForm, weeklyTheoryHours: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500">Lab Hrs</label>
                <input
                  type="number"
                  min={0}
                  max={6}
                  value={subjForm.weeklyLabHours}
                  onChange={(e) => setSubjForm({ ...subjForm, weeklyLabHours: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500">Credits</label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={subjForm.credits}
                  onChange={(e) => setSubjForm({ ...subjForm, credits: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddSubject(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] text-white">
                Add Subject
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Section Modal */}
      {showAddSection && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddSection}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Create Academic Section</h3>
            <select
              value={secForm.departmentId}
              onChange={(e) => setSecForm({ ...secForm, departmentId: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              {reference.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.code} — {d.name}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-slate-500 mb-1">Semester</label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={secForm.semester}
                  onChange={(e) => setSecForm({ ...secForm, semester: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Section</label>
                <input
                  required
                  value={secForm.name}
                  onChange={(e) => setSecForm({ ...secForm, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm uppercase rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Students</label>
                <input
                  type="number"
                  value={secForm.studentCount}
                  onChange={(e) => setSecForm({ ...secForm, studentCount: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <p className="text-xs text-slate-500">
              Automatically assigns Timing Group {[1, 2, 7, 8].includes(secForm.semester) ? 'A (08:00–15:30)' : 'B (08:00–16:30)'}.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddSection(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] text-white">
                Create Section
              </button>
            </div>
          </form>
        </div>
      )}
      {bulkConfirmModal}
    </div>
  );
};
