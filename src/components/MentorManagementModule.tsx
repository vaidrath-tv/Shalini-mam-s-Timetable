import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  RefreshCw,
  Sliders,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import type { AuthUser, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';

interface MentorManagementModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  onRefresh?: () => void;
}

interface MentorSummaryRow {
  facultyId: number;
  facultyCode: string;
  fullName: string;
  designation: string;
  status: string;
  menteeCount: number;
  exceedsMax: boolean;
  belowMin: boolean;
  sectionsCovered: string[];
  mentees: Array<{
    assignmentId: number;
    studentUserId: number;
    fullName: string;
    prn: string;
    semester: number;
    sectionId: number | null;
    sectionName: string;
    mode: string;
    overrideReason?: string | null;
  }>;
}

interface UnassignedStudentRow {
  studentUserId: number;
  fullName: string;
  prn: string;
  semester: number;
  sectionId: number | null;
  sectionName: string;
}

interface MentorOverviewPayload {
  departmentId: number;
  academicYear: string;
  limits: { min: number; max: number };
  totalStudents: number;
  assignedCount: number;
  unassignedCount: number;
  mentors: MentorSummaryRow[];
  unassignedStudents: UnassignedStudentRow[];
}

interface AutoPreviewPayload {
  departmentId: number;
  mentorsUsed: number;
  minPerMentor: number;
  maxPerMentor: number;
  warnings: string[];
  unassignedStudentIds: number[];
  groups: Array<{
    mentorFacultyId: number;
    mentorName: string;
    count: number;
    sectionsCovered: string[];
    students: Array<{ userId: number; fullName: string; prn: string; sectionLabel: string }>;
  }>;
}

export const MentorManagementModule: React.FC<MentorManagementModuleProps> = ({
  user,
  reference,
  onRefresh,
}) => {
  const isDeptScoped = user.role === 'HOD' || user.role === 'DEPT_ADMIN';
  const defaultDeptId = user.departmentId || reference.departments[0]?.id || 1;
  const currentYear = reference.academicYears.find((y) => y.isCurrent)?.label || '2026-27';

  const [departmentId, setDepartmentId] = useState<number>(defaultDeptId);
  const [academicYear, setAcademicYear] = useState<string>(currentYear);
  const [data, setData] = useState<MentorOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // Min/Max settings form
  const [minInput, setMinInput] = useState('10');
  const [maxInput, setMaxInput] = useState('15');
  const [savingLimits, setSavingLimits] = useState(false);

  // Auto-assign / Rebalance preview
  const [preview, setPreview] = useState<AutoPreviewPayload | null>(null);
  const [previewMode, setPreviewMode] = useState<'AUTO' | 'REBALANCE'>('AUTO');
  const [runningAuto, setRunningAuto] = useState(false);

  // Manual move modal state
  const [selectedStudentIds, setSelectedStudentIds] = useState<number[]>([]);
  const [targetMentorId, setTargetMentorId] = useState<string>('');
  const [overrideReason, setOverrideReason] = useState('');
  const [savingManual, setSavingManual] = useState(false);

  // Suggest mentor for new student
  const [suggestion, setSuggestion] = useState<{
    studentUserId: number;
    studentName: string;
    recommendedFacultyId: number | null;
    recommendedName: string | null;
    currentCount: number;
    exceedsMax: boolean;
    reason: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<MentorOverviewPayload>(
        `/api/mentors/assignments?departmentId=${departmentId}&academicYear=${encodeURIComponent(academicYear)}`
      );
      setData(res);
      setMinInput(String(res.limits.min));
      setMaxInput(String(res.limits.max));
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load mentor-mentee workspace.',
      });
    } finally {
      setLoading(false);
    }
  }, [departmentId, academicYear]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeMentors = useMemo(
    () => (data?.mentors || []).filter((m) => m.status === 'ACTIVE'),
    [data]
  );

  const selectedTargetMentor = useMemo(
    () => activeMentors.find((m) => String(m.facultyId) === targetMentorId) || null,
    [activeMentors, targetMentorId]
  );

  const projectedTargetCount = useMemo(() => {
    if (!selectedTargetMentor) return 0;
    const existingIds = new Set(selectedTargetMentor.mentees.map((m) => m.studentUserId));
    const newlyAdding = selectedStudentIds.filter((id) => !existingIds.has(id)).length;
    return selectedTargetMentor.menteeCount + newlyAdding;
  }, [selectedTargetMentor, selectedStudentIds]);

  const requiresOverride = Boolean(
    selectedTargetMentor && data && projectedTargetCount > data.limits.max
  );

  const handleSaveLimits = async () => {
    setSavingLimits(true);
    setStatusMsg(null);
    try {
      await apiFetch('/api/mentors/config', {
        method: 'PUT',
        body: JSON.stringify({
          departmentId,
          min: Number(minInput),
          max: Number(maxInput),
        }),
      });
      setStatusMsg({
        type: 'success',
        text: `Saved mentor group size limits (${minInput}–${maxInput} mentees/mentor) for this department.`,
      });
      await loadData();
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save limits.',
      });
    } finally {
      setSavingLimits(false);
    }
  };

  const handleRunAutoPreview = async (mode: 'AUTO' | 'REBALANCE') => {
    setRunningAuto(true);
    setStatusMsg(null);
    setPreviewMode(mode);
    try {
      const endpoint = mode === 'AUTO' ? '/api/mentors/auto-preview' : '/api/mentors/rebalance';
      const res = await apiFetch<AutoPreviewPayload>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          departmentId,
          academicYear,
          mentorMin: Number(minInput),
          mentorMax: Number(maxInput),
          commit: false,
        }),
      });
      setPreview(res);
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to generate allocation preview.',
      });
    } finally {
      setRunningAuto(false);
    }
  };

  const handleCommitPreview = async () => {
    setRunningAuto(true);
    setStatusMsg(null);
    try {
      const endpoint = previewMode === 'AUTO' ? '/api/mentors/auto-commit' : '/api/mentors/rebalance';
      const res = await apiFetch<{ totalAssigned: number; mentorsUsed: number }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          departmentId,
          academicYear,
          mentorMin: Number(minInput),
          mentorMax: Number(maxInput),
          commit: true,
        }),
      });
      setPreview(null);
      setStatusMsg({
        type: 'success',
        text: `Committed mentor assignments: ${res.totalAssigned} students assigned across ${res.mentorsUsed} mentors.`,
      });
      await loadData();
      onRefresh?.();
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save mentor assignments.',
      });
    } finally {
      setRunningAuto(false);
    }
  };

  const handleManualAssign = async () => {
    if (!targetMentorId || selectedStudentIds.length === 0) return;
    if (requiresOverride && overrideReason.trim().length < 5) {
      setStatusMsg({
        type: 'warning',
        text: 'Please provide an audit-logged override reason (min 5 characters) because this exceeds the max mentees limit.',
      });
      return;
    }
    setSavingManual(true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ mentorName: string; projectedCount: number; maxLimit: number; overrideLogged: boolean }>(
        '/api/mentors/manual-assign',
        {
          method: 'POST',
          body: JSON.stringify({
            mentorFacultyId: Number(targetMentorId),
            studentUserIds: selectedStudentIds,
            academicYear,
            overrideReason: overrideReason.trim() || undefined,
          }),
        }
      );
      setSelectedStudentIds([]);
      setOverrideReason('');
      setSuggestion(null);
      setStatusMsg({
        type: 'success',
        text: `Assigned selected student(s) to ${res.mentorName} (new count: ${res.projectedCount}/${res.maxLimit})${
          res.overrideLogged ? ' — override reason recorded in Audit Log.' : '.'
        }`,
      });
      await loadData();
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to move students.',
      });
    } finally {
      setSavingManual(false);
    }
  };

  const handleSuggestForStudent = async (st: UnassignedStudentRow) => {
    try {
      const res = await apiFetch<{
        recommendedFacultyId: number | null;
        recommendedName: string | null;
        currentCount: number;
        exceedsMax: boolean;
        reason: string;
      }>(`/api/mentors/suggest-for-student?studentUserId=${st.studentUserId}&academicYear=${encodeURIComponent(academicYear)}`);
      setSuggestion({
        studentUserId: st.studentUserId,
        studentName: st.fullName,
        ...res,
      });
      if (res.recommendedFacultyId) {
        setSelectedStudentIds([st.studentUserId]);
        setTargetMentorId(String(res.recommendedFacultyId));
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to suggest mentor.',
      });
    }
  };

  const toggleStudentSelection = (id: number) => {
    setSelectedStudentIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Student Mentoring &amp; Guidance
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Mentor-Mentee Allocation
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Assign 10–15 students per faculty mentor within each department with same-section grouping, manual transfers, and rebalancing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={departmentId}
            disabled={isDeptScoped}
            onChange={(e) => {
              setDepartmentId(Number(e.target.value));
              setPreview(null);
              setSelectedStudentIds([]);
            }}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-900 dark:text-white disabled:opacity-60"
          >
            {reference.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} — {d.name}
              </option>
            ))}
          </select>

          <select
            value={academicYear}
            onChange={(e) => setAcademicYear(e.target.value)}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-900 dark:text-white"
          >
            {reference.academicYears.length > 0 ? (
              reference.academicYears.map((y) => (
                <option key={y.id} value={y.label}>
                  AY {y.label}
                </option>
              ))
            ) : (
              <option value="2026-27">AY 2026-27</option>
            )}
          </select>

          <button
            type="button"
            disabled={runningAuto}
            onClick={() => handleRunAutoPreview('AUTO')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Auto-Assign Preview
          </button>

          <button
            type="button"
            disabled={runningAuto}
            onClick={() => handleRunAutoPreview('REBALANCE')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningAuto ? 'animate-spin' : ''}`} />
            Rebalance Active Mentors
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs flex items-center justify-between gap-2 ${
            statusMsg.type === 'success'
              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
              : statusMsg.type === 'warning'
              ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
              : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
          }`}
        >
          <span>{statusMsg.text}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="font-bold cursor-pointer">
            ×
          </button>
        </div>
      )}

      {/* KPI & Limit Settings Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Department Students</div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1 font-mono">
            {data?.totalStudents ?? '—'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {data?.assignedCount ?? 0} assigned · {data?.unassignedCount ?? 0} unassigned
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Active Mentors</div>
          <div className="text-2xl font-bold text-[#0F294A] dark:text-amber-400 mt-1 font-mono">
            {activeMentors.length}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {activeMentors.filter((m) => m.menteeCount > 0).length} currently mentoring
          </div>
        </div>

        <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
              Mentees Per Mentor Range (Department Policy)
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Default is 10–15 students per mentor. Exceeding max manually requires an audit reason.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label className="text-xs text-slate-600 dark:text-slate-300">
              Min
              <input
                type="number"
                min={1}
                max={40}
                value={minInput}
                onChange={(e) => setMinInput(e.target.value)}
                className="ml-1.5 w-16 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono"
              />
            </label>
            <label className="text-xs text-slate-600 dark:text-slate-300">
              Max
              <input
                type="number"
                min={1}
                max={60}
                value={maxInput}
                onChange={(e) => setMaxInput(e.target.value)}
                className="ml-1.5 w-16 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono"
              />
            </label>
            <button
              type="button"
              disabled={savingLimits}
              onClick={handleSaveLimits}
              className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              {savingLimits ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </div>

      {/* Auto-Allocation / Rebalance Preview Panel */}
      {preview && (
        <div className="rounded-xl border-2 border-[#0F294A]/30 dark:border-amber-500/40 bg-white dark:bg-[#111C2E] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {previewMode === 'AUTO' ? 'Auto-Allocation Preview' : 'Mentor Rebalance Preview'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {preview.groups.reduce((a, g) => a + g.count, 0)} students distributed across {preview.mentorsUsed} mentor(s) (target {preview.minPerMentor}–{preview.maxPerMentor}).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={runningAuto}
                onClick={handleCommitPreview}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Save Mentor Assignments
              </button>
            </div>
          </div>

          {preview.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
              {preview.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {preview.groups.map((g) => (
              <div
                key={g.mentorFacultyId}
                className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/70 dark:bg-slate-900/50 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{g.mentorName}</span>
                  <span className="font-mono text-xs font-bold text-[#0F294A] dark:text-amber-400">
                    {g.count} mentees
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  Sections: {g.sectionsCovered.join(', ') || '—'}
                </div>
                <div className="max-h-32 overflow-y-auto text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                  {g.students.map((st) => (
                    <div key={st.userId} className="flex justify-between gap-2">
                      <span className="truncate">{st.fullName}</span>
                      <span className="font-mono text-slate-500 shrink-0">{st.prn || st.sectionLabel}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manual Move Sticky Bar */}
      {selectedStudentIds.length > 0 && (
        <div className="rounded-xl border border-[#0F294A]/30 dark:border-amber-500/40 bg-[#0F294A]/5 dark:bg-amber-950/20 p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
              {selectedStudentIds.length} student(s) selected for manual mentor assignment
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={targetMentorId}
                onChange={(e) => setTargetMentorId(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
              >
                <option value="">Select destination mentor...</option>
                {activeMentors.map((m) => (
                  <option key={m.facultyId} value={String(m.facultyId)}>
                    {m.fullName} ({m.menteeCount}/{data?.limits.max ?? 15})
                  </option>
                ))}
              </select>
              {selectedTargetMentor && data && (
                <span
                  className={`text-xs font-mono font-bold ${
                    requiresOverride ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  Live count: {selectedTargetMentor.menteeCount} → {projectedTargetCount}/{data.limits.max}
                </span>
              )}
              <button
                type="button"
                disabled={!targetMentorId || savingManual}
                onClick={handleManualAssign}
                className="px-4 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {savingManual ? 'Moving...' : 'Assign to Mentor'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedStudentIds([]);
                  setOverrideReason('');
                }}
                className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>
          {requiresOverride && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <span className="text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5 shrink-0">
                <AlertTriangle className="w-4 h-4" />
                Exceeds max ({data?.limits.max}):
              </span>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Enter mandatory override reason (logged in Audit Log)..."
                className="flex-1 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
              />
            </div>
          )}
        </div>
      )}

      {/* Unassigned Students (New-student auto-suggest) */}
      {data && data.unassignedStudents.length > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-[#111C2E] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-amber-600" />
              Unassigned Students ({data.unassignedStudents.length})
            </h2>
            <span className="text-xs text-slate-500">Select to assign manually or use Auto-Suggest</span>
          </div>
          {suggestion && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-xs text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-2">
              <span>
                <strong>Suggested for {suggestion.studentName}:</strong> {suggestion.reason}
              </span>
              <button type="button" onClick={() => setSuggestion(null)} className="font-bold cursor-pointer">
                ×
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {data.unassignedStudents.map((st) => {
              const checked = selectedStudentIds.includes(st.studentUserId);
              return (
                <div
                  key={st.studentUserId}
                  className={`rounded-lg border p-3 flex items-center justify-between gap-2 text-xs ${
                    checked
                      ? 'border-[#0F294A] bg-[#0F294A]/5 dark:border-amber-500 dark:bg-amber-500/10'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <label className="flex items-center gap-2 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleStudentSelection(st.studentUserId)}
                    />
                    <div className="truncate">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">{st.fullName}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {st.prn || 'No PRN'} · Sem {st.semester}-{st.sectionName || 'A'}
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    onClick={() => handleSuggestForStudent(st)}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                  >
                    Suggest
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Mentors Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {loading ? (
          <div className="col-span-full py-12 text-center text-xs text-slate-400">
            Loading department mentors...
          </div>
        ) : (data?.mentors || []).length === 0 ? (
          <div className="col-span-full py-12 text-center text-xs text-slate-500">
            No faculty members found in this department.
          </div>
        ) : (
          (data?.mentors || []).map((m) => (
            <div
              key={m.facultyId}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <div className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    {m.fullName}
                  </div>
                  <div className="text-xs text-slate-500">
                    {m.facultyCode} · {m.designation} {m.status !== 'ACTIVE' ? `(${m.status})` : ''}
                  </div>
                </div>
                <div className="text-right">
                  <span
                    className={`font-mono text-sm font-bold ${
                      m.exceedsMax
                        ? 'text-rose-600 dark:text-rose-400'
                        : m.belowMin
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {m.menteeCount} / {data?.limits.max ?? 15}
                  </span>
                  <div className="text-[10px] text-slate-400">
                    {m.sectionsCovered.length > 0 ? m.sectionsCovered.join(', ') : 'No mentees'}
                  </div>
                </div>
              </div>

              {m.mentees.length === 0 ? (
                <p className="text-xs text-slate-400 py-2">No students currently assigned to this mentor.</p>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {m.mentees.map((st) => {
                    const checked = selectedStudentIds.includes(st.studentUserId);
                    return (
                      <label
                        key={st.assignmentId}
                        className="py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 px-1 rounded"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStudentSelection(st.studentUserId)}
                          />
                          <div className="truncate">
                            <span className="font-medium text-slate-900 dark:text-white">{st.fullName}</span>
                            {st.overrideReason && (
                              <span className="block text-[10px] text-amber-700 dark:text-amber-400 truncate">
                                Override: {st.overrideReason}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0">
                          {st.prn || '—'} · S{st.semester}-{st.sectionName || 'A'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
