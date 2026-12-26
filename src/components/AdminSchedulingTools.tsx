import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Calendar,
  CalendarOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  GitCompare,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
  Wrench,
} from 'lucide-react';
import type {
  AcademicCalendarBlock,
  AuthUser,
  FacultyLeaveRequestItem,
  ReferenceData,
  TimingConfig,
} from '../types';
import { apiFetch } from '../lib/api';
import { SkeletonCards } from './SplashLoader';
import {
  AnimatedModal,
  AnimatedNumber,
  AnimatedTabs,
  Collapse,
  EASE_OUT_EXPO,
  FadeSlideIn,
  MotionCard,
  PressableButton,
  StaggerGrid,
  useToast,
} from './MotionPrimitives';

interface AdminSchedulingToolsProps {
  user: AuthUser;
  reference: ReferenceData;
  view: 'versions' | 'conflicts' | 'leaves' | 'academic_setup';
  onRefresh: () => void;
}

interface VersionRow {
  id: number;
  versionNumber: number;
  label: string;
  departmentCode: string;
  sectionLabel: string;
  status: string;
  qualityScore: number | null;
  summary: string;
  entryCount: number;
  hasSnapshot: boolean;
  authorName: string;
  authorEmail: string;
  publishedAt: string;
}

interface CompareResult {
  v1: { id: number; versionNumber: number; label: string; count: number };
  v2: { id: number; versionNumber: number; label: string; count: number };
  summary: { added: number; removed: number; modified: number; unchanged: number };
  added: Array<{ sectionLabel: string; dayOfWeek: string; timeRange: string; title: string; facultyName: string; roomNumber: string }>;
  removed: Array<{ sectionLabel: string; dayOfWeek: string; timeRange: string; title: string; facultyName: string; roomNumber: string }>;
  modified: Array<{
    before: { sectionLabel: string; dayOfWeek: string; timeRange: string; title: string; facultyName: string; roomNumber: string };
    after: { sectionLabel: string; dayOfWeek: string; timeRange: string; title: string; facultyName: string; roomNumber: string };
  }>;
}

interface EnrichedConflict {
  id: string;
  severity: 'HARD' | 'SOFT';
  code: string;
  category: 'FACULTY' | 'ROOM' | 'SECTION_LAB' | 'WORKLOAD';
  message: string;
  affectedEntries: Array<{
    id: number;
    title: string;
    dayOfWeek: string;
    timeRange: string;
    sectionLabel: string;
    facultyName: string;
    roomNumber: string;
    labBatch: string | null;
    isLocked: boolean;
  }>;
  suggestedFixes: Array<{
    fixId: string;
    fixType: string;
    label: string;
    targetEntryId: number;
    patch: Record<string, unknown>;
    impact: {
      affectedSection: string;
      newHardConflicts: number;
      summary: string;
    };
  }>;
}

interface LeaveSuggestionPeriod {
  entryId: number;
  dayOfWeek: string;
  slotIndex: number;
  startTime: string;
  endTime: string;
  sectionId: number;
  sectionLabel: string;
  subjectTitle: string;
  roomNumber: string;
  candidates: Array<{
    facultyId: number;
    fullName: string;
    designation: string;
    departmentCode: string;
    teachesSubject: boolean;
    sameDept: boolean;
    currentWeeklyHours: number;
    maxWeeklyHours: number;
  }>;
}

const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export const AdminSchedulingTools: React.FC<AdminSchedulingToolsProps> = ({
  user,
  reference,
  view,
  onRefresh,
}) => {
  const toast = useToast();
  const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN'].includes(user.role);

  // =========================================================================
  // 1. TIMETABLE VERSIONS & ROLLBACK STATE
  // =========================================================================
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [compareV1, setCompareV1] = useState<string>('');
  const [compareV2, setCompareV2] = useState<string>('');
  const [compareResult, setCompareResult] = useState<CompareResult | null>(null);
  const [comparing, setComparing] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<VersionRow | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [publishForm, setPublishForm] = useState({ label: '', summary: '', sectionId: '' });
  const [publishingSnap, setPublishingSnap] = useState(false);

  const loadVersions = useCallback(async () => {
    setLoadingVersions(true);
    try {
      const data = await apiFetch<VersionRow[]>('/api/admin/timetable-versions');
      setVersions(data || []);
      if (data && data.length >= 2) {
        setCompareV1((prev) => prev || String(data[1].id));
        setCompareV2((prev) => prev || String(data[0].id));
      }
    } catch (e) {
      toast.error('Failed to load versions', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingVersions(false);
    }
  }, [toast]);

  // =========================================================================
  // 2. CONFLICT RESOLUTION CENTER STATE
  // =========================================================================
  const [conflictData, setConflictData] = useState<{
    total: number;
    hardCount: number;
    softCount: number;
    conflicts: EnrichedConflict[];
  } | null>(null);
  const [loadingConflicts, setLoadingConflicts] = useState(false);
  const [conflictCat, setConflictCat] = useState<'ALL' | 'FACULTY' | 'ROOM' | 'SECTION_LAB' | 'WORKLOAD'>('ALL');
  const [expandedConflictId, setExpandedConflictId] = useState<string | null>(null);
  const [selectedFixByConflict, setSelectedFixByConflict] = useState<Record<string, string>>({});
  const [applyingFixId, setApplyingFixId] = useState<string | null>(null);

  const loadConflicts = useCallback(async () => {
    setLoadingConflicts(true);
    try {
      const data = await apiFetch<{
        total: number;
        hardCount: number;
        softCount: number;
        conflicts: EnrichedConflict[];
      }>('/api/admin/conflicts');
      setConflictData(data);
    } catch (e) {
      toast.error('Failed to scan conflicts', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingConflicts(false);
    }
  }, [toast]);

  // =========================================================================
  // 3. LEAVE & SUBSTITUTE MANAGER STATE
  // =========================================================================
  const [leaves, setLeaves] = useState<FacultyLeaveRequestItem[]>([]);
  const [loadingLeaves, setLoadingLeaves] = useState(false);
  const [leaveFilter, setLeaveFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('ALL');
  const [showNewLeave, setShowNewLeave] = useState(false);
  const [leaveForm, setLeaveForm] = useState({
    facultyId: String(reference.faculty[0]?.id || ''),
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date().toISOString().slice(0, 10),
    leaveType: 'CASUAL',
    reason: '',
  });
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [reviewLeave, setReviewLeave] = useState<FacultyLeaveRequestItem | null>(null);
  const [leaveSuggestions, setLeaveSuggestions] = useState<LeaveSuggestionPeriod[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [chosenSubs, setChosenSubs] = useState<Record<number, number>>({});
  const [leaveReviewNotes, setLeaveReviewNotes] = useState('');
  const [savingLeaveDecision, setSavingLeaveDecision] = useState(false);

  const loadLeaves = useCallback(async () => {
    setLoadingLeaves(true);
    try {
      const data = await apiFetch<FacultyLeaveRequestItem[]>('/api/leaves');
      setLeaves(data || []);
    } catch (e) {
      toast.error('Unable to load leave requests', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingLeaves(false);
    }
  }, [toast]);

  // =========================================================================
  // 4. ACADEMIC SETUP STATE
  // =========================================================================
  const [setupTab, setSetupTab] = useState<'YEARS' | 'TIMINGS' | 'BLOCKS'>('YEARS');
  const [setupData, setSetupData] = useState<{
    academicYears: Array<{
      id: number;
      label: string;
      startDate: string;
      endDate: string;
      currentTerm?: 'ODD' | 'EVEN';
      isCurrent: boolean;
    }>;
    semestersSummary: Array<{ semester: number; timingGroup: string; sectionCount: number; totalStudents: number }>;
    timings: TimingConfig[];
    schedulingSettings?: { buildingTravelTimeMinutes: number; preferHomeBuilding: boolean; defaultMaxSubjects?: number };
    calendarBlocks: AcademicCalendarBlock[];
  } | null>(null);
  const [loadingSetup, setLoadingSetup] = useState(false);
  const [timingsDraft, setTimingsDraft] = useState<TimingConfig[]>([]);
  const [savingTimingGroup, setSavingTimingGroup] = useState<string | null>(null);
  const [buildingTravelMins, setBuildingTravelMins] = useState<number>(10);
  const [preferHomeBuilding, setPreferHomeBuilding] = useState<boolean>(true);
  const [defaultMaxSubjects, setDefaultMaxSubjects] = useState<number>(2);
  const [savingBuildingSettings, setSavingBuildingSettings] = useState(false);
  const [showYearModal, setShowYearModal] = useState(false);
  const [yearForm, setYearForm] = useState({
    label: '2027-28',
    startDate: '2027-08-01',
    endDate: '2028-05-31',
    currentTerm: 'ODD' as 'ODD' | 'EVEN',
    isCurrent: false,
  });
  const [savingYear, setSavingYear] = useState(false);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [blockForm, setBlockForm] = useState({
    title: '',
    blockType: 'HOLIDAY' as 'HOLIDAY' | 'EXAM_WEEK' | 'EVENT_BLOCK',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date().toISOString().slice(0, 10),
    departmentId: '',
    description: '',
  });
  const [savingBlock, setSavingBlock] = useState(false);

  const loadAcademicSetup = useCallback(async () => {
    setLoadingSetup(true);
    try {
      const data = await apiFetch<{
        academicYears: Array<{
          id: number;
          label: string;
          startDate: string;
          endDate: string;
          currentTerm?: 'ODD' | 'EVEN';
          isCurrent: boolean;
        }>;
        semestersSummary: Array<{ semester: number; timingGroup: string; sectionCount: number; totalStudents: number }>;
        timings: TimingConfig[];
        schedulingSettings?: { buildingTravelTimeMinutes: number; preferHomeBuilding: boolean; defaultMaxSubjects?: number };
        calendarBlocks: AcademicCalendarBlock[];
      }>('/api/admin/academic-setup');
      setSetupData(data);
      setTimingsDraft(data.timings || []);
      if (data.schedulingSettings) {
        setBuildingTravelMins(data.schedulingSettings.buildingTravelTimeMinutes ?? 10);
        setPreferHomeBuilding(data.schedulingSettings.preferHomeBuilding ?? true);
        setDefaultMaxSubjects(data.schedulingSettings.defaultMaxSubjects ?? 2);
      }
    } catch (e) {
      toast.error('Unable to load academic setup', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingSetup(false);
    }
  }, [toast]);

  const handleSaveBuildingSettings = async () => {
    setSavingBuildingSettings(true);
    try {
      const saved = await apiFetch<{ buildingTravelTimeMinutes: number; preferHomeBuilding: boolean; defaultMaxSubjects: number }>(
        '/api/admin/scheduling-settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            buildingTravelTimeMinutes: Number(buildingTravelMins),
            preferHomeBuilding,
            defaultMaxSubjects: Number(defaultMaxSubjects),
          }),
        }
      );
      setBuildingTravelMins(saved.buildingTravelTimeMinutes);
      setPreferHomeBuilding(saved.preferHomeBuilding);
      setDefaultMaxSubjects(saved.defaultMaxSubjects ?? 2);
      toast.success(
        'Scheduling rules saved',
        `Travel gap ${saved.buildingTravelTimeMinutes} min · Default max subjects/faculty: ${saved.defaultMaxSubjects ?? 2}.`
      );
      onRefresh();
    } catch (e) {
      toast.error('Save failed', e instanceof Error ? e.message : undefined);
    } finally {
      setSavingBuildingSettings(false);
    }
  };

  useEffect(() => {
    if (view === 'versions') loadVersions();
    if (view === 'conflicts') loadConflicts();
    if (view === 'leaves') loadLeaves();
    if (view === 'academic_setup') loadAcademicSetup();
  }, [view, loadVersions, loadConflicts, loadLeaves, loadAcademicSetup]);

  // =========================================================================
  // HANDLERS
  // =========================================================================

  const handlePublishSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    setPublishingSnap(true);
    try {
      await apiFetch('/api/admin/timetable-versions', {
        method: 'POST',
        body: JSON.stringify({
          label: publishForm.label.trim() || undefined,
          summary: publishForm.summary.trim() || undefined,
          sectionId: publishForm.sectionId ? Number(publishForm.sectionId) : null,
        }),
      });
      toast.success('Timetable snapshot published', 'Saved version with audit log entry.');
      setShowPublishModal(false);
      setPublishForm({ label: '', summary: '', sectionId: '' });
      await loadVersions();
    } catch (err) {
      toast.error('Snapshot failed', err instanceof Error ? err.message : undefined);
    } finally {
      setPublishingSnap(false);
    }
  };

  const handleCompareVersions = async () => {
    if (!compareV1 || !compareV2 || compareV1 === compareV2) {
      toast.error('Select two distinct versions to compare.');
      return;
    }
    setComparing(true);
    try {
      const res = await apiFetch<CompareResult>(
        `/api/admin/timetable-versions/compare?v1=${compareV1}&v2=${compareV2}`
      );
      setCompareResult(res);
    } catch (err) {
      toast.error('Compare failed', err instanceof Error ? err.message : undefined);
    } finally {
      setComparing(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      const res = await apiFetch<{ restoredCount: number; safetyVersionNumber: number }>(
        `/api/admin/timetable-versions/${restoreTarget.id}/restore`,
        { method: 'POST' }
      );
      toast.success(
        `Restored v${restoreTarget.versionNumber}`,
        `${res.restoredCount} slots restored. Safety backup v${res.safetyVersionNumber} recorded in audit log.`
      );
      setRestoreTarget(null);
      await loadVersions();
      onRefresh();
    } catch (err) {
      toast.error('Restore failed', err instanceof Error ? err.message : undefined);
    } finally {
      setRestoring(false);
    }
  };

  const handleApplyFix = async (fix: EnrichedConflict['suggestedFixes'][number]) => {
    setApplyingFixId(fix.fixId);
    try {
      await apiFetch('/api/admin/conflicts/apply-fix', {
        method: 'POST',
        body: JSON.stringify({
          entryId: fix.targetEntryId,
          patch: fix.patch,
          summary: fix.impact.summary,
        }),
      });
      toast.success('Conflict fix applied', fix.impact.summary);
      await loadConflicts();
      onRefresh();
    } catch (err) {
      toast.error('Failed to apply fix', err instanceof Error ? err.message : undefined);
    } finally {
      setApplyingFixId(null);
    }
  };

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leaveForm.reason.trim()) return;
    setSubmittingLeave(true);
    try {
      await apiFetch('/api/leaves', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: Number(leaveForm.facultyId),
          startDate: leaveForm.startDate,
          endDate: leaveForm.endDate,
          leaveType: leaveForm.leaveType,
          reason: leaveForm.reason.trim(),
        }),
      });
      toast.success('Leave request logged', 'Now available in the approval queue.');
      setShowNewLeave(false);
      setLeaveForm((f) => ({ ...f, reason: '' }));
      await loadLeaves();
    } catch (err) {
      toast.error('Failed to submit leave', err instanceof Error ? err.message : undefined);
    } finally {
      setSubmittingLeave(false);
    }
  };

  const openLeaveReview = async (leave: FacultyLeaveRequestItem) => {
    setReviewLeave(leave);
    setLeaveReviewNotes(leave.reviewNotes || '');
    setLoadingSuggestions(true);
    setChosenSubs({});
    try {
      const res = await apiFetch<{ affectedPeriods: LeaveSuggestionPeriod[] }>(
        `/api/admin/leaves/${leave.id}/suggestions`
      );
      const periods = res.affectedPeriods || [];
      setLeaveSuggestions(periods);
      // Pre-select best auto-suggested free substitute for each affected period
      const defaults: Record<number, number> = {};
      for (const p of periods) {
        if (p.candidates[0]) defaults[p.entryId] = p.candidates[0].facultyId;
      }
      setChosenSubs(defaults);
    } catch (err) {
      toast.error('Could not load substitute suggestions', err instanceof Error ? err.message : undefined);
      setLeaveSuggestions([]);
    } finally {
      setLoadingSuggestions(false);
    }
  };

  const handleLeaveDecision = async (decision: 'APPROVED' | 'REJECTED') => {
    if (!reviewLeave) return;
    setSavingLeaveDecision(true);
    try {
      const substituteAssignments =
        decision === 'APPROVED'
          ? leaveSuggestions
              .filter((p) => chosenSubs[p.entryId])
              .map((p) => {
                const subId = chosenSubs[p.entryId];
                const cand = p.candidates.find((c) => c.facultyId === subId);
                return {
                  entryId: p.entryId,
                  dayOfWeek: p.dayOfWeek,
                  slotIndex: p.slotIndex,
                  sectionId: p.sectionId,
                  sectionLabel: p.sectionLabel,
                  subjectTitle: p.subjectTitle,
                  substituteFacultyId: subId,
                  substituteFacultyName: cand?.fullName || 'Substitute Faculty',
                };
              })
          : [];

      await apiFetch(`/api/admin/leaves/${reviewLeave.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: decision,
          reviewNotes: leaveReviewNotes.trim() || undefined,
          substituteAssignments,
        }),
      });
      toast.success(
        decision === 'APPROVED' ? 'Leave approved & substitutes assigned' : 'Leave request rejected',
        decision === 'APPROVED'
          ? `${substituteAssignments.length} period(s) updated and affected sections notified.`
          : 'Faculty member has been notified.'
      );
      setReviewLeave(null);
      await loadLeaves();
      onRefresh();
    } catch (err) {
      toast.error('Decision failed', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingLeaveDecision(false);
    }
  };

  const handleSaveTiming = async (cfg: TimingConfig) => {
    setSavingTimingGroup(cfg.groupName);
    try {
      await apiFetch(`/api/timings/${cfg.groupName}`, {
        method: 'PUT',
        body: JSON.stringify(cfg),
      });
      toast.success(`Group ${cfg.groupName} timings updated`, 'All linked timetables and schedules refreshed.');
      await loadAcademicSetup();
      onRefresh();
    } catch (err) {
      toast.error('Unable to save timings', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingTimingGroup(null);
    }
  };

  const handleCreateYear = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingYear(true);
    try {
      await apiFetch('/api/admin/academic-years', {
        method: 'POST',
        body: JSON.stringify(yearForm),
      });
      toast.success('Academic year added', `${yearForm.label} saved to institutional setup.`);
      setShowYearModal(false);
      await loadAcademicSetup();
      onRefresh();
    } catch (err) {
      toast.error('Failed to add academic year', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingYear(false);
    }
  };

  const handleSetCurrentYear = async (id: number, label: string) => {
    try {
      await apiFetch(`/api/admin/academic-years/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isCurrent: true }),
      });
      toast.success(`Active academic year set to ${label}`);
      await loadAcademicSetup();
      onRefresh();
    } catch (err) {
      toast.error('Failed to activate academic year', err instanceof Error ? err.message : undefined);
    }
  };

  const handleSetYearTerm = async (id: number, label: string, currentTerm: 'ODD' | 'EVEN') => {
    try {
      await apiFetch(`/api/admin/academic-years/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currentTerm }),
      });
      toast.success(`${label} set to ${currentTerm} term`);
      await loadAcademicSetup();
      onRefresh();
    } catch (err) {
      toast.error('Failed to update term', err instanceof Error ? err.message : undefined);
    }
  };

  const handleCreateBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockForm.title.trim()) return;
    setSavingBlock(true);
    try {
      await apiFetch('/api/admin/calendar-blocks', {
        method: 'POST',
        body: JSON.stringify({
          ...blockForm,
          departmentId: blockForm.departmentId ? Number(blockForm.departmentId) : null,
        }),
      });
      toast.success(
        `${blockForm.blockType === 'HOLIDAY' ? 'Holiday' : 'Exam Week'} scheduled`,
        'Dates automatically blocked on Timetables and the Academic Calendar.'
      );
      setShowBlockModal(false);
      setBlockForm({
        title: '',
        blockType: 'HOLIDAY',
        startDate: new Date().toISOString().slice(0, 10),
        endDate: new Date().toISOString().slice(0, 10),
        departmentId: '',
        description: '',
      });
      await loadAcademicSetup();
      onRefresh();
    } catch (err) {
      toast.error('Failed to add calendar block', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingBlock(false);
    }
  };

  const handleDeleteBlock = async (id: number) => {
    try {
      await apiFetch(`/api/admin/calendar-blocks/${id}`, { method: 'DELETE' });
      toast.success('Calendar block removed');
      await loadAcademicSetup();
      onRefresh();
    } catch (err) {
      toast.error('Delete failed', err instanceof Error ? err.message : undefined);
    }
  };

  const filteredConflicts = useMemo(() => {
    if (!conflictData) return [];
    if (conflictCat === 'ALL') return conflictData.conflicts;
    return conflictData.conflicts.filter((c) => c.category === conflictCat);
  }, [conflictData, conflictCat]);

  const filteredLeaves = useMemo(() => {
    if (leaveFilter === 'ALL') return leaves;
    return leaves.filter((l) => l.status === leaveFilter);
  }, [leaves, leaveFilter]);

  // =========================================================================
  // RENDER 1: TIMETABLE VERSIONS & ROLLBACK
  // =========================================================================
  if (view === 'versions') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Scheduling &amp; Campus · Version Control &amp; Safe Rollback
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Timetable Versions &amp; Rollback
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <PressableButton variant="secondary" onClick={loadVersions}>
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </PressableButton>
            <PressableButton variant="primary" onClick={() => setShowPublishModal(true)}>
              <Plus className="w-3.5 h-3.5" /> Capture Snapshot
            </PressableButton>
          </div>
        </div>

        {/* Side-by-Side Version Compare Bar */}
        <FadeSlideIn className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-4">
          <div className="flex flex-col md:flex-row md:items-end gap-3">
            <div className="flex-1">
              <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                Base Version (Before)
              </label>
              <select
                value={compareV1}
                onChange={(e) => setCompareV1(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="">Select version...</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} — {v.label} ({v.entryCount} slots)
                  </option>
                ))}
              </select>
            </div>
            <div className="hidden md:flex items-center justify-center pb-2 text-slate-400">
              <ArrowLeftRight className="w-4 h-4" />
            </div>
            <div className="flex-1">
              <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                Target Version (After)
              </label>
              <select
                value={compareV2}
                onChange={(e) => setCompareV2(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="">Select version...</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} — {v.label} ({v.entryCount} slots)
                  </option>
                ))}
              </select>
            </div>
            <PressableButton variant="gold" loading={comparing} onClick={handleCompareVersions}>
              <GitCompare className="w-3.5 h-3.5" /> Compare Side-by-Side
            </PressableButton>
          </div>

          <Collapse open={Boolean(compareResult)}>
            {compareResult && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 p-3">
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold">Added Slots</div>
                    <div className="text-xl font-bold tabular-nums text-emerald-900 dark:text-emerald-200">
                      +{compareResult.summary.added}
                    </div>
                  </div>
                  <div className="rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 p-3">
                    <div className="text-[11px] text-rose-700 dark:text-rose-400 font-semibold">Removed Slots</div>
                    <div className="text-xl font-bold tabular-nums text-rose-900 dark:text-rose-200">
                      -{compareResult.summary.removed}
                    </div>
                  </div>
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-3">
                    <div className="text-[11px] text-amber-700 dark:text-amber-400 font-semibold">Modified Slots</div>
                    <div className="text-xl font-bold tabular-nums text-amber-900 dark:text-amber-200">
                      {compareResult.summary.modified}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3">
                    <div className="text-[11px] text-slate-500 font-semibold">Unchanged</div>
                    <div className="text-xl font-bold tabular-nums text-slate-900 dark:text-white">
                      {compareResult.summary.unchanged}
                    </div>
                  </div>
                </div>

                {compareResult.modified.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-bold text-slate-700 dark:text-slate-200">Modified Schedule Slots</h4>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                      {compareResult.modified.slice(0, 12).map((m, i) => (
                        <div
                          key={i}
                          className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20 p-3 text-xs grid grid-cols-2 gap-3"
                        >
                          <div>
                            <div className="text-[10px] font-bold uppercase text-rose-600 dark:text-rose-400 mb-0.5">
                              v{compareResult.v1.versionNumber} (Before)
                            </div>
                            <div className="font-semibold text-slate-900 dark:text-white">{m.before.title}</div>
                            <div className="text-[11px] text-slate-500">
                              {m.before.sectionLabel} · {m.before.dayOfWeek} {m.before.timeRange}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {m.before.facultyName} · {m.before.roomNumber}
                            </div>
                          </div>
                          <div className="border-l border-amber-200 dark:border-amber-800 pl-3">
                            <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 mb-0.5">
                              v{compareResult.v2.versionNumber} (After)
                            </div>
                            <div className="font-semibold text-slate-900 dark:text-white">{m.after.title}</div>
                            <div className="text-[11px] text-slate-500">
                              {m.after.sectionLabel} · {m.after.dayOfWeek} {m.after.timeRange}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {m.after.facultyName} · {m.after.roomNumber}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(compareResult.added.length > 0 || compareResult.removed.length > 0) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <h4 className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                        Added in v{compareResult.v2.versionNumber} ({compareResult.added.length})
                      </h4>
                      <div className="max-h-56 overflow-y-auto space-y-1.5">
                        {compareResult.added.slice(0, 20).map((item, idx) => (
                          <div
                            key={idx}
                            className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 px-3 py-2 text-xs"
                          >
                            <div className="font-semibold text-slate-900 dark:text-white">{item.title}</div>
                            <div className="text-[11px] text-slate-500">
                              {item.sectionLabel} · {item.dayOfWeek} {item.timeRange} · {item.facultyName} · {item.roomNumber}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <h4 className="text-xs font-bold text-rose-700 dark:text-rose-400">
                        Removed from v{compareResult.v1.versionNumber} ({compareResult.removed.length})
                      </h4>
                      <div className="max-h-56 overflow-y-auto space-y-1.5">
                        {compareResult.removed.slice(0, 20).map((item, idx) => (
                          <div
                            key={idx}
                            className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20 px-3 py-2 text-xs"
                          >
                            <div className="font-semibold text-slate-900 dark:text-white">{item.title}</div>
                            <div className="text-[11px] text-slate-500">
                              {item.sectionLabel} · {item.dayOfWeek} {item.timeRange} · {item.facultyName} · {item.roomNumber}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Collapse>
        </FadeSlideIn>

        {/* Version History List */}
        {loadingVersions ? (
          <SkeletonCards count={3} />
        ) : versions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-3">
            <History className="w-8 h-8 mx-auto text-slate-400" />
            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              No Published Timetable Versions Yet
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Capture a snapshot of the current live timetable to enable side-by-side comparison and one-click rollback.
            </p>
            <PressableButton variant="primary" onClick={() => setShowPublishModal(true)}>
              <Plus className="w-3.5 h-3.5" /> Capture First Snapshot
            </PressableButton>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Version</th>
                    <th className="px-4 py-3">Scope &amp; Summary</th>
                    <th className="px-4 py-3">Author</th>
                    <th className="px-4 py-3">Published</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {versions.map((v, idx) => (
                    <motion.tr
                      key={v.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.16, delay: Math.min(idx * 0.025, 0.2), ease: EASE_OUT_EXPO }}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                    >
                      <td className="px-4 py-3">
                        <div className="font-mono font-bold text-[#0F294A] dark:text-amber-400">
                          v{v.versionNumber}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">{v.entryCount} slots</div>
                      </td>
                      <td className="px-4 py-3 max-w-md">
                        <div className="font-semibold text-slate-900 dark:text-white">{v.label}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{v.summary}</div>
                        <div className="text-[10px] font-semibold text-[#0F294A] dark:text-amber-400 mt-1">
                          {v.sectionLabel}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{v.authorName}</div>
                        <div className="text-[11px] text-slate-500">{v.authorEmail}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600 dark:text-slate-300 tabular-nums">
                        {new Date(v.publishedAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <PressableButton
                          variant="secondary"
                          disabled={!v.hasSnapshot}
                          onClick={() => setRestoreTarget(v)}
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Restore
                        </PressableButton>
                      </td>
                    </motion.tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Capture Snapshot Modal */}
        <AnimatedModal
          open={showPublishModal}
          onClose={() => setShowPublishModal(false)}
          title="Capture Timetable Snapshot"
          subtitle="Save the current schedule as a versioned restore point."
        >
          <form onSubmit={handlePublishSnapshot} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Version Label
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Odd Sem 2026-27 — Mid-Term Verified"
                value={publishForm.label}
                onChange={(e) => setPublishForm((f) => ({ ...f, label: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Scope (Optional Section)
              </label>
              <select
                value={publishForm.sectionId}
                onChange={(e) => setPublishForm((f) => ({ ...f, sectionId: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="">All Campus Sections (Full Snapshot)</option>
                {reference.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.departmentCode} Sem {s.semester} — Section {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Change Summary
              </label>
              <textarea
                rows={3}
                placeholder="Describe key changes in this published version..."
                value={publishForm.summary}
                onChange={(e) => setPublishForm((f) => ({ ...f, summary: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <PressableButton variant="secondary" onClick={() => setShowPublishModal(false)}>
                Cancel
              </PressableButton>
              <PressableButton type="submit" variant="primary" loading={publishingSnap} loadingLabel="Saving...">
                <Save className="w-3.5 h-3.5" /> Publish Snapshot
              </PressableButton>
            </div>
          </form>
        </AnimatedModal>

        {/* Restore Confirmation Modal */}
        <AnimatedModal
          open={Boolean(restoreTarget)}
          onClose={() => setRestoreTarget(null)}
          title="Confirm Timetable Rollback"
          subtitle="A pre-restore safety backup will be saved automatically."
        >
          {restoreTarget && (
            <div className="space-y-4">
              <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <div>
                  Restoring <strong>v{restoreTarget.versionNumber} ({restoreTarget.label})</strong> will replace the
                  live timetable for <strong>{restoreTarget.sectionLabel}</strong> with{' '}
                  <strong>{restoreTarget.entryCount} saved slots</strong>. This action is recorded in the Audit Log.
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <PressableButton variant="secondary" onClick={() => setRestoreTarget(null)}>
                  Cancel
                </PressableButton>
                <PressableButton
                  variant="danger"
                  loading={restoring}
                  loadingLabel="Restoring..."
                  onClick={handleConfirmRestore}
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Confirm Restore
                </PressableButton>
              </div>
            </div>
          )}
        </AnimatedModal>
      </div>
    );
  }

  // =========================================================================
  // RENDER 2: CONFLICT RESOLUTION CENTER
  // =========================================================================
  if (view === 'conflicts') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Scheduling &amp; Campus · Clash Diagnostics &amp; One-Click Resolution
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Conflict Resolution Center
            </h1>
          </div>
          <PressableButton variant="primary" loading={loadingConflicts} onClick={loadConflicts}>
            <RefreshCw className="w-3.5 h-3.5" /> Re-Scan Timetable
          </PressableButton>
        </div>

        <StaggerGrid className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <div className="text-xs text-slate-500 font-medium">Total Active Issues</div>
            <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
              <AnimatedNumber value={conflictData?.total ?? 0} />
            </div>
          </MotionCard>
          <MotionCard className="vvce-card rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-[#111C2E] p-4">
            <div className="text-xs text-rose-600 dark:text-rose-400 font-medium">Hard Clashes (Must Resolve)</div>
            <div className="mt-1 text-2xl font-bold text-rose-700 dark:text-rose-400">
              <AnimatedNumber value={conflictData?.hardCount ?? 0} />
            </div>
          </MotionCard>
          <MotionCard className="vvce-card rounded-xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-[#111C2E] p-4">
            <div className="text-xs text-amber-700 dark:text-amber-400 font-medium">Workload / Soft Warnings</div>
            <div className="mt-1 text-2xl font-bold text-amber-700 dark:text-amber-400">
              <AnimatedNumber value={conflictData?.softCount ?? 0} />
            </div>
          </MotionCard>
        </StaggerGrid>

        <AnimatedTabs
          layoutId="conflict-cat-tabs"
          active={conflictCat}
          onChange={setConflictCat}
          tabs={[
            { id: 'ALL', label: 'All Issues', badge: conflictData?.total || 0 },
            {
              id: 'FACULTY',
              label: 'Faculty Clashes',
              badge: conflictData?.conflicts.filter((c) => c.category === 'FACULTY').length || 0,
            },
            {
              id: 'ROOM',
              label: 'Room Clashes',
              badge: conflictData?.conflicts.filter((c) => c.category === 'ROOM').length || 0,
            },
            {
              id: 'SECTION_LAB',
              label: 'Section / Lab Batch',
              badge: conflictData?.conflicts.filter((c) => c.category === 'SECTION_LAB').length || 0,
            },
            {
              id: 'WORKLOAD',
              label: 'Workload Overflow',
              badge: conflictData?.conflicts.filter((c) => c.category === 'WORKLOAD').length || 0,
            },
          ]}
        />

        {loadingConflicts ? (
          <SkeletonCards count={3} />
        ) : filteredConflicts.length === 0 ? (
          <FadeSlideIn className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 p-10 text-center space-y-2">
            <CheckCircle2 className="w-9 h-9 mx-auto text-emerald-600 dark:text-emerald-400" />
            <div className="text-base font-bold text-emerald-900 dark:text-emerald-200">
              Zero Conflicts in This Category
            </div>
            <p className="text-xs text-emerald-700 dark:text-emerald-300 max-w-md mx-auto">
              All VVCE faculty assignments, classrooms, lab batches, and weekly workloads are currently clash-free.
            </p>
          </FadeSlideIn>
        ) : (
          <div className="space-y-3">
            {filteredConflicts.map((c) => {
              const isOpen = expandedConflictId === c.id || filteredConflicts.length <= 3;
              const chosenFixId = selectedFixByConflict[c.id] || c.suggestedFixes[0]?.fixId || '';
              const chosenFix = c.suggestedFixes.find((f) => f.fixId === chosenFixId) || c.suggestedFixes[0];
              return (
                <div
                  key={c.id}
                  className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedConflictId((prev) => (prev === c.id ? null : c.id))}
                    className="no-lift w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <ShieldAlert
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          c.severity === 'HARD' ? 'text-rose-600' : 'text-amber-600'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                              c.severity === 'HARD'
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                            }`}
                          >
                            {c.severity} · {c.code.replace(/_/g, ' ')}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {c.suggestedFixes.length} suggested fix{c.suggestedFixes.length === 1 ? '' : 'es'}
                          </span>
                        </div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-white mt-1">{c.message}</div>
                      </div>
                    </div>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                  </button>

                  <Collapse open={isOpen}>
                    <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-4">
                      {/* Affected Entries */}
                      {c.affectedEntries.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {c.affectedEntries.map((ae) => (
                            <div
                              key={ae.id}
                              className="rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-2.5 text-xs"
                            >
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {ae.title} {ae.labBatch ? `(${ae.labBatch})` : ''}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {ae.sectionLabel} · {ae.dayOfWeek} {ae.timeRange} · {ae.facultyName} · Room {ae.roomNumber}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Suggested Fixes + Impact Analysis */}
                      {c.suggestedFixes.length > 0 ? (
                        <div className="space-y-3">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                            Suggested Conflict-Free Fixes
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {c.suggestedFixes.map((fix) => {
                              const selected = chosenFix?.fixId === fix.fixId;
                              return (
                                <button
                                  key={fix.fixId}
                                  type="button"
                                  onClick={() =>
                                    setSelectedFixByConflict((prev) => ({ ...prev, [c.id]: fix.fixId }))
                                  }
                                  className={`text-left rounded-lg border p-3 text-xs cursor-pointer transition-all ${
                                    selected
                                      ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                                  }`}
                                >
                                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                                    <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                    {fix.label}
                                  </div>
                                  <div className="text-[11px] text-slate-500 mt-1">{fix.impact.summary}</div>
                                </button>
                              );
                            })}
                          </div>

                          {chosenFix && (
                            <div className="rounded-lg bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                              <div className="text-xs">
                                <div className="font-semibold text-slate-900 dark:text-white">
                                  Impact Analysis · {chosenFix.impact.affectedSection}
                                </div>
                                <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                                  {chosenFix.impact.summary} · New hard conflicts:{' '}
                                  <strong className="text-emerald-700 dark:text-emerald-400">
                                    {chosenFix.impact.newHardConflicts}
                                  </strong>
                                </div>
                              </div>
                              <PressableButton
                                variant="primary"
                                loading={applyingFixId === chosenFix.fixId}
                                loadingLabel="Applying..."
                                onClick={() => handleApplyFix(chosenFix)}
                              >
                                <Wrench className="w-3.5 h-3.5" /> Apply Fix
                              </PressableButton>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-xs text-slate-500">
                          No automatic slot swap available — adjust manually in Auto Scheduler &gt; Manual Editor.
                        </div>
                      )}
                    </div>
                  </Collapse>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // RENDER 3: LEAVE & SUBSTITUTE MANAGER
  // =========================================================================
  if (view === 'leaves') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Scheduling &amp; Campus · Faculty Leave Approval &amp; Auto-Substitutions
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Leave &amp; Substitute Manager
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <PressableButton variant="secondary" onClick={loadLeaves}>
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </PressableButton>
            <PressableButton variant="primary" onClick={() => setShowNewLeave(true)}>
              <Plus className="w-3.5 h-3.5" /> Log Faculty Leave
            </PressableButton>
          </div>
        </div>

        <AnimatedTabs
          layoutId="leave-status-tabs"
          active={leaveFilter}
          onChange={setLeaveFilter}
          tabs={[
            { id: 'ALL', label: 'All Leaves', badge: leaves.length },
            { id: 'PENDING', label: 'Pending Review', badge: leaves.filter((l) => l.status === 'PENDING').length },
            { id: 'APPROVED', label: 'Approved', badge: leaves.filter((l) => l.status === 'APPROVED').length },
            { id: 'REJECTED', label: 'Rejected', badge: leaves.filter((l) => l.status === 'REJECTED').length },
          ]}
        />

        {loadingLeaves ? (
          <SkeletonCards count={3} />
        ) : filteredLeaves.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-2">
            <UserCheck className="w-8 h-8 mx-auto text-slate-400" />
            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              No Faculty Leave Requests in This Filter
            </div>
            <p className="text-xs text-slate-500">
              Record a faculty leave request to auto-suggest eligible free substitute faculty and notify sections.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredLeaves.map((leave, idx) => (
              <motion.div
                key={leave.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, delay: Math.min(idx * 0.03, 0.2), ease: EASE_OUT_EXPO }}
                className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-white">{leave.facultyName}</span>
                    <span className="text-[11px] font-mono text-slate-500">{leave.facultyCode}</span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {leave.departmentCode} · {leave.leaveType}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                        leave.status === 'APPROVED'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : leave.status === 'REJECTED'
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      }`}
                    >
                      {leave.status}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    <strong>Dates:</strong> {leave.startDate} to {leave.endDate} · <strong>Reason:</strong>{' '}
                    {leave.reason}
                  </div>
                  {leave.substituteAssignments && leave.substituteAssignments.length > 0 && (
                    <div className="pt-1 flex flex-wrap gap-1.5">
                      {leave.substituteAssignments.map((sa, i) => (
                        <span
                          key={i}
                          className="text-[11px] px-2 py-0.5 rounded bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-sky-800 dark:text-sky-300"
                        >
                          {sa.dayOfWeek} · {sa.subjectTitle} ({sa.sectionLabel}) → {sa.substituteFacultyName}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {leave.status === 'PENDING' && (
                    <PressableButton variant="primary" onClick={() => openLeaveReview(leave)}>
                      <UserCheck className="w-3.5 h-3.5" /> Review &amp; Assign Substitutes
                    </PressableButton>
                  )}
                </div>
              </motion.div>
            ))}
          </div>
        )}

        {/* Log New Leave Modal */}
        <AnimatedModal
          open={showNewLeave}
          onClose={() => setShowNewLeave(false)}
          title="Log Faculty Leave Request"
          subtitle="Creates a pending leave entry ready for substitute faculty assignment."
        >
          <form onSubmit={handleSubmitLeave} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Faculty Member
              </label>
              <select
                value={leaveForm.facultyId}
                onChange={(e) => setLeaveForm((f) => ({ ...f, facultyId: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                {reference.faculty.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fullName} ({f.facultyCode})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Start Date
                </label>
                <input
                  type="date"
                  required
                  value={leaveForm.startDate}
                  onChange={(e) => setLeaveForm((f) => ({ ...f, startDate: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  End Date
                </label>
                <input
                  type="date"
                  required
                  value={leaveForm.endDate}
                  onChange={(e) => setLeaveForm((f) => ({ ...f, endDate: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                Leave Type
              </label>
              <select
                value={leaveForm.leaveType}
                onChange={(e) => setLeaveForm((f) => ({ ...f, leaveType: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="CASUAL">Casual Leave</option>
                <option value="MEDICAL">Medical Leave</option>
                <option value="ACADEMIC_DUTY">Official Academic / VTU Duty</option>
                <option value="CONFERENCE">Conference / FDP</option>
                <option value="EMERGENCY">Emergency Leave</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Reason</label>
              <textarea
                rows={3}
                required
                placeholder="Reason for leave..."
                value={leaveForm.reason}
                onChange={(e) => setLeaveForm((f) => ({ ...f, reason: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <PressableButton variant="secondary" onClick={() => setShowNewLeave(false)}>
                Cancel
              </PressableButton>
              <PressableButton type="submit" variant="primary" loading={submittingLeave} loadingLabel="Submitting...">
                Submit Leave Request
              </PressableButton>
            </div>
          </form>
        </AnimatedModal>

        {/* Review Leave & Auto-Suggest Substitutes Modal */}
        <AnimatedModal
          open={Boolean(reviewLeave)}
          onClose={() => setReviewLeave(null)}
          maxWidthClass="max-w-2xl"
          title={reviewLeave ? `Review Leave · ${reviewLeave.facultyName}` : 'Review Leave'}
          subtitle={
            reviewLeave
              ? `${reviewLeave.startDate} to ${reviewLeave.endDate} · Auto-suggested free substitute faculty`
              : undefined
          }
        >
          {reviewLeave && (
            <div className="space-y-4">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3 text-xs">
                <strong>Leave Type:</strong> {reviewLeave.leaveType} · <strong>Reason:</strong> {reviewLeave.reason}
              </div>

              {loadingSuggestions ? (
                <SkeletonCards count={2} />
              ) : leaveSuggestions.length === 0 ? (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 text-xs text-emerald-800 dark:text-emerald-300">
                  No active teaching periods are impacted during these dates.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Affected Classes ({leaveSuggestions.length}) — Select Free Substitute Faculty
                  </div>
                  {leaveSuggestions.map((p) => (
                    <div
                      key={p.entryId}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-slate-900 dark:text-white">{p.subjectTitle}</span>
                          <span className="text-slate-500 ml-2">
                            {p.sectionLabel} · {p.dayOfWeek} {p.startTime}–{p.endTime} · Room {p.roomNumber}
                          </span>
                        </div>
                      </div>
                      <select
                        value={chosenSubs[p.entryId] || ''}
                        onChange={(e) =>
                          setChosenSubs((prev) => ({
                            ...prev,
                            [p.entryId]: Number(e.target.value),
                          }))
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                      >
                        <option value="">-- Leave Unassigned --</option>
                        {p.candidates.map((c) => (
                          <option key={c.facultyId} value={c.facultyId}>
                            {c.fullName} ({c.departmentCode} · {c.currentWeeklyHours}/{c.maxWeeklyHours}h)
                            {c.teachesSubject ? ' ★ Subject Match' : c.sameDept ? ' · Same Dept' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Admin Review Notes
                </label>
                <input
                  type="text"
                  placeholder="Optional remarks for faculty and audit log..."
                  value={leaveReviewNotes}
                  onChange={(e) => setLeaveReviewNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <PressableButton variant="secondary" onClick={() => setReviewLeave(null)}>
                  Cancel
                </PressableButton>
                <PressableButton
                  variant="danger"
                  loading={savingLeaveDecision}
                  onClick={() => handleLeaveDecision('REJECTED')}
                >
                  Reject Leave
                </PressableButton>
                <PressableButton
                  variant="primary"
                  loading={savingLeaveDecision}
                  loadingLabel="Assigning..."
                  onClick={() => handleLeaveDecision('APPROVED')}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Approve &amp; Notify Sections
                </PressableButton>
              </div>
            </div>
          )}
        </AnimatedModal>
      </div>
    );
  }

  // =========================================================================
  // RENDER 4: ACADEMIC SETUP (YEARS, SEMESTERS, TIMINGS, HOLIDAYS & EXAM WEEKS)
  // =========================================================================
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Scheduling &amp; Campus · Institutional Calendar, Group A/B Slots &amp; Blocked Dates
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Academic Setup
          </h1>
        </div>
        <AnimatedTabs
          layoutId="academic-setup-tabs"
          active={setupTab}
          onChange={setSetupTab}
          tabs={[
            { id: 'YEARS', label: 'Years & Semesters', icon: Calendar },
            { id: 'TIMINGS', label: 'Group A/B Timings', icon: Clock },
            {
              id: 'BLOCKS',
              label: 'Holidays & Exam Weeks',
              icon: CalendarOff,
              badge: setupData?.calendarBlocks.length || 0,
            },
          ]}
        />
      </div>

      {loadingSetup || !setupData ? (
        <SkeletonCards count={3} />
      ) : setupTab === 'YEARS' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Academic Years */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Academic Years</h2>
              {isTopAdmin && (
                <PressableButton variant="primary" onClick={() => setShowYearModal(true)}>
                  <Plus className="w-3.5 h-3.5" /> Add Academic Year
                </PressableButton>
              )}
            </div>
            <div className="space-y-2.5">
              {setupData.academicYears.map((yr) => (
                <div
                  key={yr.id}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
                      {yr.label}
                      {yr.isCurrent && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          Current
                        </span>
                      )}
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {yr.currentTerm === 'EVEN' ? 'Even Term' : 'Odd Term'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {yr.startDate} → {yr.endDate}
                    </div>
                  </div>
                  {isTopAdmin && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <select
                        aria-label={`Term for ${yr.label}`}
                        value={yr.currentTerm === 'EVEN' ? 'EVEN' : 'ODD'}
                        onChange={(e) => handleSetYearTerm(yr.id, yr.label, e.target.value === 'EVEN' ? 'EVEN' : 'ODD')}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium"
                      >
                        <option value="ODD">Odd Term (Sem 1/3/5/7)</option>
                        <option value="EVEN">Even Term (Sem 2/4/6/8)</option>
                      </select>
                      {!yr.isCurrent && (
                        <PressableButton variant="secondary" onClick={() => handleSetCurrentYear(yr.id, yr.label)}>
                          Set Active
                        </PressableButton>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Semesters Overview */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Semester Timing Groups (Group A: Sem 1–2 · Group B: Sem 3–8)
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {setupData.semestersSummary.map((s) => (
                <div
                  key={s.semester}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-white">Sem {s.semester}</span>
                    <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950">
                      Grp {s.timingGroup}
                    </span>
                  </div>
                  <div className="mt-2 text-[11px] text-slate-500 tabular-nums">
                    {s.sectionCount} section{s.sectionCount === 1 ? '' : 's'}
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums">{s.totalStudents} students</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : setupTab === 'TIMINGS' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {timingsDraft.map((cfg) => (
            <div
              key={cfg.groupName}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Group {cfg.groupName} — {cfg.label}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Semesters: {cfg.applicableSemesters.join(', ')}
                  </p>
                </div>
                {isTopAdmin && (
                  <PressableButton
                    variant="primary"
                    loading={savingTimingGroup === cfg.groupName}
                    loadingLabel="Saving..."
                    onClick={() => handleSaveTiming(cfg)}
                  >
                    <Save className="w-3.5 h-3.5" /> Save Group {cfg.groupName}
                  </PressableButton>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">College Start</label>
                  <input
                    type="time"
                    value={cfg.startTime}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) => (t.groupName === cfg.groupName ? { ...t, startTime: e.target.value } : t))
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">College End</label>
                  <input
                    type="time"
                    value={cfg.endTime}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) => (t.groupName === cfg.groupName ? { ...t, endTime: e.target.value } : t))
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Morning Break Start</label>
                  <input
                    type="time"
                    value={cfg.morningBreakStart}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) =>
                          t.groupName === cfg.groupName ? { ...t, morningBreakStart: e.target.value } : t
                        )
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Morning Break End</label>
                  <input
                    type="time"
                    value={cfg.morningBreakEnd}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) =>
                          t.groupName === cfg.groupName ? { ...t, morningBreakEnd: e.target.value } : t
                        )
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Lunch Break Start</label>
                  <input
                    type="time"
                    value={cfg.lunchStart}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) => (t.groupName === cfg.groupName ? { ...t, lunchStart: e.target.value } : t))
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Lunch Break End</label>
                  <input
                    type="time"
                    value={cfg.lunchEnd}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) => (t.groupName === cfg.groupName ? { ...t, lunchEnd: e.target.value } : t))
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-slate-500">Working Days (Mon–Fri Standard)</div>
                <div className="flex flex-wrap gap-1.5">
                  {(['MON', 'TUE', 'WED', 'THU', 'FRI'] as const).map((day) => {
                    const active = cfg.workingDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() =>
                          setTimingsDraft((prev) =>
                            prev.map((t) => {
                              if (t.groupName !== cfg.groupName) return t;
                              const nextDays = active
                                ? t.workingDays.filter((d) => d !== day)
                                : [...t.workingDays, day];
                              return { ...t, workingDays: nextDays, saturdayEnabled: nextDays.includes('SAT') };
                            })
                          )
                        }
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer border ${
                          active
                            ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-500 dark:text-slate-950 dark:border-amber-500'
                            : 'bg-slate-50 dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
                <label className="inline-flex items-center gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cfg.saturdayEnabled && cfg.workingDays.includes('SAT')}
                    onChange={(e) =>
                      setTimingsDraft((prev) =>
                        prev.map((t) => {
                          if (t.groupName !== cfg.groupName) return t;
                          const withoutSat = t.workingDays.filter((d) => d !== 'SAT');
                          return {
                            ...t,
                            workingDays: e.target.checked ? [...withoutSat, 'SAT'] : withoutSat,
                            saturdayEnabled: e.target.checked,
                          };
                        })
                      )
                    }
                  />
                  <span>
                    <strong>Advanced (Off by default):</strong> Enable regular Saturday classes (recommended: keep off and use Academic Calendar → Saturday Planner)
                  </span>
                </label>
              </div>
            </div>
          ))}

          {/* Block-Aware Scheduling & Inter-Building Travel Time Card */}
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Block-Aware Scheduling &amp; Inter-Building Travel Time
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Prefer rooms in each section&apos;s home department block and flag back-to-back classes across different buildings in the Conflict Center when gap is below travel time.
                </p>
              </div>
              {isTopAdmin && (
                <PressableButton
                  variant="primary"
                  loading={savingBuildingSettings}
                  loadingLabel="Saving..."
                  onClick={() => void handleSaveBuildingSettings()}
                >
                  <Save className="w-3.5 h-3.5" /> Save Block Rules
                </PressableButton>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Default Max Subjects per Faculty (Hard Rule)
                </label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={defaultMaxSubjects}
                  onChange={(e) => setDefaultMaxSubjects(Math.max(1, Math.min(6, Number(e.target.value) || 2)))}
                  className="w-full max-w-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 2 distinct subjects across all sections, semesters &amp; departments (can be customized per faculty).
                </p>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Minimum Travel Time Between Buildings (minutes)
                </label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={buildingTravelMins}
                  onChange={(e) => setBuildingTravelMins(Math.max(0, Math.min(60, Number(e.target.value) || 0)))}
                  className="w-full max-w-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 10 minutes. Prevents back-to-back periods in different blocks without a break or travel buffer.
                </p>
              </div>
              <div className="flex items-center">
                <label className="inline-flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preferHomeBuilding}
                    onChange={(e) => setPreferHomeBuilding(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <strong className="block text-slate-800 dark:text-slate-200">
                      Prefer Section&apos;s Home Building
                    </strong>
                    <span className="text-[11px] text-slate-500">
                      Auto-scheduler prioritizes classrooms and labs inside the department&apos;s designated campus block before spilling over to other blocks.
                    </span>
                  </span>
                </label>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              <strong>Automatic Schedule Blocking:</strong> Every Holiday or Exam Week added here automatically blocks
              those dates on the Timetable and appears on the Official VVCE Academic Calendar.
            </div>
            {isTopAdmin && (
              <PressableButton variant="primary" onClick={() => setShowBlockModal(true)}>
                <Plus className="w-3.5 h-3.5" /> Add Holiday / Exam Week
              </PressableButton>
            )}
          </div>

          {setupData.calendarBlocks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-2">
              <CalendarOff className="w-8 h-8 mx-auto text-slate-400" />
              <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No Holidays or Exam Weeks Scheduled
              </div>
              <p className="text-xs text-slate-500">
                Add gazetted holidays, CIE / SEE exam weeks, or institutional breaks to block teaching slots.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {setupData.calendarBlocks.map((b) => (
                <div
                  key={b.id}
                  className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex items-start justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                          b.blockType === 'EXAM_WEEK'
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                        }`}
                      >
                        {b.blockType.replace('_', ' ')}
                      </span>
                      <span className="text-xs font-mono text-slate-500 tabular-nums">
                        {b.startDate}
                        {b.endDate !== b.startDate ? ` → ${b.endDate}` : ''}
                      </span>
                    </div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white">{b.title}</div>
                    {b.description && <p className="text-xs text-slate-500">{b.description}</p>}
                    <div className="text-[11px] text-slate-400">
                      Applies to: {b.affectsAll ? 'All VVCE Departments' : b.departmentCode || 'Selected Dept'}
                    </div>
                  </div>
                  {isTopAdmin && (
                    <button
                      type="button"
                      onClick={() => handleDeleteBlock(b.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      aria-label="Remove block"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Add Academic Year Modal */}
      <AnimatedModal
        open={showYearModal}
        onClose={() => setShowYearModal(false)}
        title="Add Academic Year"
        subtitle="Define start and end dates for a new VVCE academic session."
      >
        <form onSubmit={handleCreateYear} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Label</label>
            <input
              type="text"
              required
              value={yearForm.label}
              onChange={(e) => setYearForm((f) => ({ ...f, label: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Start Date</label>
              <input
                type="date"
                required
                value={yearForm.startDate}
                onChange={(e) => setYearForm((f) => ({ ...f, startDate: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">End Date</label>
              <input
                type="date"
                required
                value={yearForm.endDate}
                onChange={(e) => setYearForm((f) => ({ ...f, endDate: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Current Term</label>
            <select
              value={yearForm.currentTerm}
              onChange={(e) => setYearForm((f) => ({ ...f, currentTerm: e.target.value === 'EVEN' ? 'EVEN' : 'ODD' }))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="ODD">Odd Term (Sem 1, 3, 5, 7)</option>
              <option value="EVEN">Even Term (Sem 2, 4, 6, 8)</option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={yearForm.isCurrent}
              onChange={(e) => setYearForm((f) => ({ ...f, isCurrent: e.target.checked }))}
            />
            Set as current active academic year
          </label>
          <div className="flex justify-end gap-2">
            <PressableButton variant="secondary" onClick={() => setShowYearModal(false)}>
              Cancel
            </PressableButton>
            <PressableButton type="submit" variant="primary" loading={savingYear}>
              Save Academic Year
            </PressableButton>
          </div>
        </form>
      </AnimatedModal>

      {/* Add Holiday / Exam Week Modal */}
      <AnimatedModal
        open={showBlockModal}
        onClose={() => setShowBlockModal(false)}
        title="Schedule Holiday or Exam Week"
        subtitle="Automatically blocks timetables and updates the Academic Calendar."
      >
        <form onSubmit={handleCreateBlock} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Title</label>
            <input
              type="text"
              required
              placeholder="e.g. CIE-2 Examination Week or Kannada Rajyotsava Holiday"
              value={blockForm.title}
              onChange={(e) => setBlockForm((f) => ({ ...f, title: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Block Type</label>
              <select
                value={blockForm.blockType}
                onChange={(e) =>
                  setBlockForm((f) => ({
                    ...f,
                    blockType: e.target.value as 'HOLIDAY' | 'EXAM_WEEK' | 'EVENT_BLOCK',
                  }))
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="HOLIDAY">Official Holiday</option>
                <option value="EXAM_WEEK">Examination Week (CIE / SEE)</option>
                <option value="EVENT_BLOCK">College-Wide Event Block</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Department</label>
              <select
                value={blockForm.departmentId}
                onChange={(e) => setBlockForm((f) => ({ ...f, departmentId: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="">All VVCE Departments</option>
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
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Start Date</label>
              <input
                type="date"
                required
                value={blockForm.startDate}
                onChange={(e) => setBlockForm((f) => ({ ...f, startDate: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">End Date</label>
              <input
                type="date"
                required
                value={blockForm.endDate}
                onChange={(e) => setBlockForm((f) => ({ ...f, endDate: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Notes</label>
            <textarea
              rows={2}
              value={blockForm.description}
              onChange={(e) => setBlockForm((f) => ({ ...f, description: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <PressableButton variant="secondary" onClick={() => setShowBlockModal(false)}>
              Cancel
            </PressableButton>
            <PressableButton type="submit" variant="primary" loading={savingBlock}>
              Block Dates
            </PressableButton>
          </div>
        </form>
      </AnimatedModal>
    </div>
  );
};
