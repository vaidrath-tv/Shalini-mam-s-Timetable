import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  GraduationCap,
  History,
  Play,
  RotateCcw,
  Save,
  Settings2,
  ShieldAlert,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  PromotionOutcome,
  PromotionRulesConfig,
  PromotionRunItem,
  PromotionStudentPreview,
  ReferenceData,
  StudentAcademicRecordItem,
  StudentBacklogSubject,
} from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedTabs } from './MotionPrimitives';

interface SemesterPromotionWizardProps {
  user: AuthUser;
  reference: ReferenceData;
  onRefreshWorkspace?: () => void;
}

interface PreviewResponse {
  dryRun: boolean;
  departmentId: number;
  departmentCode: string;
  departmentName: string;
  fromSemester: number;
  toSemester: number;
  academicYear: string;
  nextAcademicYear: string;
  rules: PromotionRulesConfig;
  summary: {
    total: number;
    promoted: number;
    promotedWithBacklogs: number;
    detained: number;
    withheld: number;
    graduated: number;
  };
  students: PromotionStudentPreview[];
}

interface StudentHistoryResponse {
  student: {
    id: number;
    fullName: string;
    prn: string | null;
    email: string;
    semester: number | null;
    academicYear: string | null;
    accountStatus: string;
    departmentCode: string | null;
  };
  activeSupplementaryBacklogs: StudentBacklogSubject[];
  records: StudentAcademicRecordItem[];
}

const OUTCOME_BADGE: Record<PromotionOutcome, string> = {
  PROMOTED: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  PROMOTED_WITH_BACKLOGS: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  DETAINED: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
  WITHHELD: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
  GRADUATED: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
};

function formatOutcome(o: string): string {
  return o.replace(/_/g, ' ');
}

function computeNextAcademicYear(cur: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(cur.trim());
  if (!m) return '2027-28';
  const y = Number(m[1]) + 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

export const SemesterPromotionWizard: React.FC<SemesterPromotionWizardProps> = ({
  user,
  reference,
  onRefreshWorkspace,
}) => {
  const isDeptScoped = user.role === 'HOD' || user.role === 'DEPT_ADMIN';
  const defaultDeptId = useMemo(() => {
    if (isDeptScoped && user.departmentId) return String(user.departmentId);
    const aiml = reference.departments.find((d) => d.code === 'CSE-AIML');
    return String(aiml?.id || reference.departments[0]?.id || '');
  }, [isDeptScoped, user.departmentId, reference.departments]);

  const currentYearLabel = useMemo(
    () => reference.academicYears.find((y) => y.isCurrent)?.label || '2026-27',
    [reference.academicYears]
  );

  const [activeTab, setActiveTab] = useState<'WIZARD' | 'HISTORY'>('WIZARD');
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1 config
  const [departmentId, setDepartmentId] = useState<string>(defaultDeptId);
  const [semester, setSemester] = useState<number>(3);
  const [academicYear, setAcademicYear] = useState<string>(currentYearLabel);
  const [nextAcademicYear, setNextAcademicYear] = useState<string>(() => computeNextAcademicYear(currentYearLabel));
  const [rules, setRules] = useState<PromotionRulesConfig>({
    minInternalMarks: 40,
    maxAllowedBacklogs: 4,
  });
  const [savingRules, setSavingRules] = useState(false);

  // Step 2 preview & overrides
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [overrides, setOverrides] = useState<Record<number, { outcome: PromotionOutcome; reason: string }>>({});
  const [dryRunVerified, setDryRunVerified] = useState<PreviewResponse | null>(null);
  const [runningDryRun, setRunningDryRun] = useState(false);

  // Step 3 apply
  const [showConfirmApply, setShowConfirmApply] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applySummary, setApplySummary] = useState<{
    runId: number;
    summary: PreviewResponse['summary'];
    notifiedCount: number;
  } | null>(null);

  // History & Undo
  const [runs, setRuns] = useState<PromotionRunItem[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [undoTarget, setUndoTarget] = useState<PromotionRunItem | null>(null);
  const [undoing, setUndoing] = useState(false);

  // Student edit record modal & history drawer
  const [editingStudent, setEditingStudent] = useState<PromotionStudentPreview | null>(null);
  const [editMarks, setEditMarks] = useState<number>(70);
  const [editBacklogsText, setEditBacklogsText] = useState<string>('');
  const [savingRecord, setSavingRecord] = useState(false);

  const [historyData, setHistoryData] = useState<StudentHistoryResponse | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!departmentId && defaultDeptId) setDepartmentId(defaultDeptId);
  }, [defaultDeptId, departmentId]);

  // Load saved promotion rules
  useEffect(() => {
    apiFetch<PromotionRulesConfig>('/api/admin/promotion/rules')
      .then((r) => {
        if (r) setRules(r);
      })
      .catch(() => {});
  }, []);

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const data = await apiFetch<PromotionRunItem[]>('/api/admin/promotion/runs');
      setRuns(data || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load promotion run history.');
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'HISTORY') {
      void loadRuns();
    }
  }, [activeTab, loadRuns]);

  const handleSaveRules = async () => {
    setSavingRules(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await apiFetch<PromotionRulesConfig>('/api/admin/promotion/rules', {
        method: 'PUT',
        body: JSON.stringify(rules),
      });
      setRules(saved);
      setNotice('Promotion eligibility rules updated and logged in audit trail.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save promotion rules.');
    } finally {
      setSavingRules(false);
    }
  };

  const buildOverridesPayload = () =>
    Object.entries(overrides).map(([uid, ov]) => ({
      userId: Number(uid),
      outcome: ov.outcome,
      reason: ov.reason,
    }));

  const fetchPreview = async (dryRun = false) => {
    if (!departmentId) {
      setError('Please select a department.');
      return;
    }
    if (dryRun) setRunningDryRun(true);
    else setLoadingPreview(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<PreviewResponse>('/api/admin/promotion/preview', {
        method: 'POST',
        body: JSON.stringify({
          departmentId: Number(departmentId),
          semester,
          academicYear,
          nextAcademicYear,
          rules,
          overrides: buildOverridesPayload(),
          dryRun,
        }),
      });
      setPreview(res);
      if (dryRun) {
        setDryRunVerified(res);
        setNotice(
          `Dry-run check passed for ${res.summary.total} student(s). Review the impact summary below before confirming.`
        );
      } else {
        setDryRunVerified(null);
        setStep(2);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate promotion preview.');
    } finally {
      setLoadingPreview(false);
      setRunningDryRun(false);
    }
  };

  const handleSetOverride = (studentId: number, autoOutcome: PromotionOutcome, nextOutcome: PromotionOutcome) => {
    setDryRunVerified(null);
    if (nextOutcome === autoOutcome) {
      setOverrides((prev) => {
        const copy = { ...prev };
        delete copy[studentId];
        return copy;
      });
      return;
    }
    setOverrides((prev) => ({
      ...prev,
      [studentId]: {
        outcome: nextOutcome,
        reason: prev[studentId]?.reason || '',
      },
    }));
  };

  const handleSetOverrideReason = (studentId: number, reason: string) => {
    setDryRunVerified(null);
    setOverrides((prev) => {
      if (!prev[studentId]) return prev;
      return {
        ...prev,
        [studentId]: { ...prev[studentId], reason },
      };
    });
  };

  const missingOverrideReasonCount = useMemo(() => {
    return Object.values(overrides).filter((o) => o.reason.trim().length < 3).length;
  }, [overrides]);

  const handleApplyPromotion = async () => {
    if (!preview) return;
    if (missingOverrideReasonCount > 0) {
      setError('Every manual override requires a brief reason (at least 3 characters) before applying.');
      setShowConfirmApply(false);
      return;
    }
    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        run: PromotionRunItem;
        notifiedCount: number;
      }>('/api/admin/promotion/apply', {
        method: 'POST',
        body: JSON.stringify({
          departmentId: Number(departmentId),
          semester,
          academicYear,
          nextAcademicYear,
          rules,
          overrides: buildOverridesPayload(),
        }),
      });
      setApplySummary({
        runId: res.run.id,
        summary: res.run.summary || preview.summary,
        notifiedCount: res.notifiedCount,
      });
      setShowConfirmApply(false);
      setStep(3);
      setOverrides({});
      setDryRunVerified(null);
      setNotice(`Semester Promotion Run #${res.run.id} completed and ${res.notifiedCount} student(s) notified.`);
      await loadRuns();
      onRefreshWorkspace?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply semester promotion.');
      setShowConfirmApply(false);
    } finally {
      setApplying(false);
    }
  };

  const handleUndoRun = async () => {
    if (!undoTarget) return;
    setUndoing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ undone: boolean; restoredCount: number }>(
        `/api/admin/promotion/runs/${undoTarget.id}/undo`,
        { method: 'POST' }
      );
      setNotice(
        `Promotion Run #${undoTarget.id} undone. Restored ${res.restoredCount} student(s) to their previous semester and section.`
      );
      setUndoTarget(null);
      await loadRuns();
      onRefreshWorkspace?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to undo promotion run.');
      setUndoTarget(null);
    } finally {
      setUndoing(false);
    }
  };

  const openEditRecordModal = (stu: PromotionStudentPreview) => {
    setEditingStudent(stu);
    setEditMarks(stu.internalMarksAvg);
    setEditBacklogsText(
      (stu.backlogSubjects || []).map((b) => `${b.subjectCode} | ${b.subjectName}`).join('\n')
    );
  };

  const handleSaveStudentRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;
    setSavingRecord(true);
    setError(null);
    try {
      const backlogSubjects: StudentBacklogSubject[] = editBacklogsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [code, ...rest] = line.split('|').map((s) => s.trim());
          return {
            subjectCode: code.toUpperCase(),
            subjectName: rest.join(' | ') || code.toUpperCase(),
            semester,
            cleared: false,
          };
        });

      await apiFetch(`/api/admin/students/${editingStudent.userId}/academic-record`, {
        method: 'PUT',
        body: JSON.stringify({
          semester,
          academicYear,
          internalMarksAvg: Number(editMarks),
          backlogSubjects,
        }),
      });
      setEditingStudent(null);
      await fetchPreview(false);
      setNotice(`Updated Semester ${semester} metrics for ${editingStudent.fullName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update student academic record.');
    } finally {
      setSavingRecord(false);
    }
  };

  const openStudentHistory = async (studentId: number) => {
    setLoadingHistory(true);
    setError(null);
    try {
      const res = await apiFetch<StudentHistoryResponse>(`/api/students/${studentId}/academic-history`);
      setHistoryData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load student academic history.');
    } finally {
      setLoadingHistory(false);
    }
  };

  const latestAppliedRunId = useMemo(() => {
    const applied = runs.find((r) => r.status === 'APPLIED');
    return applied?.id ?? null;
  }, [runs]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Administration · Academic Progression &amp; Detention Governance
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Semester Promotion &amp; Detention
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Evaluate internal marks and backlogs, apply audited overrides, run dry-run checks, and undo the last run if needed.
          </p>
        </div>

        <AnimatedTabs
          layoutId="vvce-promotion-tabs"
          active={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: 'WIZARD', label: 'Promotion Wizard', icon: GraduationCap },
            { id: 'HISTORY', label: 'Run History & Undo', icon: History, badge: runs.length || undefined },
          ]}
        />
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {activeTab === 'WIZARD' ? (
        <div className="space-y-6">
          {/* Stepper Indicator */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { num: 1 as const, title: '1. Scope & Rules', desc: 'Department, semester, academic year & thresholds' },
              { num: 2 as const, title: '2. Preview & Dry-Run', desc: 'Review eligibility, manual overrides & dry-run' },
              { num: 3 as const, title: '3. Applied & Logged', desc: 'Students moved, notified & recorded in history' },
            ].map((s) => {
              const active = step === s.num;
              const completed = step > s.num;
              return (
                <button
                  key={s.num}
                  type="button"
                  disabled={s.num === 2 && !preview}
                  onClick={() => {
                    if (s.num === 1) setStep(1);
                    if (s.num === 2 && preview) setStep(2);
                  }}
                  className={`text-left rounded-xl border p-4 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    active
                      ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                      : completed
                      ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E]'
                  }`}
                >
                  <div className="text-xs font-bold text-[#0F294A] dark:text-amber-400">{s.title}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{s.desc}</div>
                </button>
              );
            })}
          </div>

          {/* STEP 1: Scope + Rules */}
          {step === 1 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">Select Batch for Promotion</h2>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Department *
                    </label>
                    <select
                      value={departmentId}
                      disabled={isDeptScoped}
                      onChange={(e) => setDepartmentId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white disabled:opacity-60"
                    >
                      {reference.departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.code} — {d.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Current Semester *
                    </label>
                    <select
                      value={semester}
                      onChange={(e) => setSemester(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                        <option key={s} value={s}>
                          Semester {s} {s < 8 ? `→ Semester ${s + 1}` : '→ Graduation'}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Current Academic Year *
                    </label>
                    <input
                      type="text"
                      value={academicYear}
                      onChange={(e) => {
                        setAcademicYear(e.target.value);
                        setNextAcademicYear(computeNextAcademicYear(e.target.value));
                      }}
                      placeholder="2026-27"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Next Academic Year (for next-year transition)
                    </label>
                    <input
                      type="text"
                      value={nextAcademicYear}
                      onChange={(e) => setNextAcademicYear(e.target.value)}
                      placeholder="2027-28"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-xs text-slate-500">
                    Detained students remain in Semester {semester} and are moved into the next batch&apos;s section automatically.
                  </p>
                  <button
                    type="button"
                    disabled={loadingPreview}
                    onClick={() => void fetchPreview(false)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {loadingPreview ? 'Evaluating Students...' : 'Load Promotion Preview'}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Configurable Rules Card */}
              <div className="lg:col-span-5 bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Settings2 className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">Promotion Eligibility Rules</h2>
                  </div>
                  <button
                    type="button"
                    disabled={savingRules}
                    onClick={() => void handleSaveRules()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-60"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingRules ? 'Saving...' : 'Save Rules'}
                  </button>
                </div>

                <div className="space-y-3 text-xs">

                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Minimum Internal Marks % (Below this → Withheld)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={rules.minInternalMarks}
                      onChange={(e) => setRules({ ...rules, minInternalMarks: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Max Allowed Backlogs (Exceeding → Detained; 1..max → Promoted with Backlogs)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      value={rules.maxAllowedBacklogs}
                      onChange={(e) => setRules({ ...rules, maxAllowedBacklogs: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Preview, Inline Edit, Manual Overrides & Dry-Run */}
          {step === 2 && preview && (
            <div className="space-y-4">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                  { label: 'Total Students', val: preview.summary.total, cls: 'text-slate-900 dark:text-white' },
                  { label: 'Promoted', val: preview.summary.promoted + preview.summary.graduated, cls: 'text-emerald-700 dark:text-emerald-400' },
                  { label: 'With Backlogs', val: preview.summary.promotedWithBacklogs, cls: 'text-amber-700 dark:text-amber-400' },
                  { label: 'Detained', val: preview.summary.detained, cls: 'text-rose-600 dark:text-rose-400' },
                  { label: 'Withheld', val: preview.summary.withheld, cls: 'text-slate-600 dark:text-slate-300' },
                  { label: 'Manual Overrides', val: Object.keys(overrides).length, cls: 'text-indigo-700 dark:text-indigo-400' },
                ].map((c) => (
                  <div
                    key={c.label}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-3.5"
                  >
                    <div className="text-[11px] text-slate-500">{c.label}</div>
                    <div className={`text-xl font-bold font-mono tabular-nums mt-0.5 ${c.cls}`}>{c.val}</div>
                  </div>
                ))}
              </div>

              {/* Dry-Run Verification Banner */}
              {dryRunVerified && (
                <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-1.5 text-xs">
                  <div className="font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-2">
                    <ClipboardCheck className="w-4 h-4" />
                    Dry-Run Verification Passed — Ready to Apply
                  </div>
                  <p className="text-emerald-800 dark:text-emerald-200">
                    <strong>{dryRunVerified.departmentCode} Sem {dryRunVerified.fromSemester} ({dryRunVerified.academicYear}):</strong>{' '}
                    {dryRunVerified.summary.promoted + dryRunVerified.summary.promotedWithBacklogs + dryRunVerified.summary.graduated} student(s) will advance to{' '}
                    {dryRunVerified.fromSemester >= 8 ? 'Graduated status' : `Semester ${dryRunVerified.toSemester}`},{' '}
                    {dryRunVerified.summary.detained} detained student(s) will move to the next batch&apos;s Semester {dryRunVerified.fromSemester} section,{' '}
                    {dryRunVerified.summary.withheld} withheld student(s) remain held for review, and all {dryRunVerified.summary.total} student(s) will receive a notification.
                  </p>
                </div>
              )}

              {/* Action Toolbar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  <strong>{preview.departmentCode}</strong> · Semester {preview.fromSemester} ({preview.academicYear}) ·
                  Rules: Marks ≥ {rules.minInternalMarks}%, Backlogs ≤ {rules.maxAllowedBacklogs}
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    Back to Scope
                  </button>
                  <button
                    type="button"
                    disabled={runningDryRun || preview.students.length === 0 || missingOverrideReasonCount > 0}
                    onClick={() => void fetchPreview(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400 hover:bg-[#0F294A]/5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {runningDryRun ? 'Running Dry-Run...' : 'Run Dry-Run Check'}
                  </button>
                  <button
                    type="button"
                    disabled={preview.students.length === 0 || missingOverrideReasonCount > 0}
                    onClick={() => setShowConfirmApply(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Confirm &amp; Apply Promotion
                  </button>
                </div>
              </div>

              {missingOverrideReasonCount > 0 && (
                <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {missingOverrideReasonCount} manual override(s) require a reason (min 3 characters) before dry-run or apply.
                </div>
              )}

              {/* Student Preview Table */}
              <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                {preview.students.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No active students found in {preview.departmentCode} Semester {preview.fromSemester}.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse min-w-[920px]">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Student &amp; PRN</th>
                        <th className="py-3 px-3">Internal Marks</th>
                        <th className="py-3 px-3">Backlogs (Supp.)</th>
                        <th className="py-3 px-3">Auto Outcome</th>
                        <th className="py-3 px-3">Final Outcome / Manual Override</th>
                        <th className="py-3 px-3">Target Placement</th>
                        <th className="py-3 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {preview.students.map((stu) => {
                        const ov = overrides[stu.userId];
                        const effectiveOutcome = ov ? ov.outcome : stu.autoOutcome;
                        const isOverridden = Boolean(ov);
                        return (
                          <tr key={stu.userId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900 dark:text-white">{stu.fullName}</div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {stu.prn || stu.email} · {stu.currentSectionName}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono tabular-nums">
                              <span
                                className={
                                  stu.internalMarksAvg < rules.minInternalMarks
                                    ? 'font-bold text-rose-600 dark:text-rose-400'
                                    : 'font-semibold text-slate-800 dark:text-slate-200'
                                }
                              >
                                {stu.internalMarksAvg}%
                              </span>
                            </td>
                            <td className="py-3 px-3">
                              {stu.backlogCount === 0 ? (
                                <span className="text-slate-400">None (0)</span>
                              ) : (
                                <div className="space-y-1">
                                  <span className="font-mono font-bold text-amber-700 dark:text-amber-400">
                                    {stu.backlogCount} subject(s)
                                  </span>
                                  <div className="flex flex-wrap gap-1">
                                    {stu.backlogSubjects.slice(0, 3).map((b, idx) => (
                                      <span
                                        key={idx}
                                        className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[10px] font-mono text-amber-800 dark:text-amber-300"
                                        title={b.subjectName}
                                      >
                                        {b.subjectCode}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3">
                              <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${OUTCOME_BADGE[stu.autoOutcome]}`}>
                                {formatOutcome(stu.autoOutcome)}
                              </span>
                              <p className="text-[10px] text-slate-500 mt-1 max-w-[180px] leading-snug">
                                {stu.reasons.join(' · ')}
                              </p>
                            </td>
                            <td className="py-3 px-3 space-y-1.5">
                              <select
                                value={effectiveOutcome}
                                onChange={(e) =>
                                  handleSetOverride(
                                    stu.userId,
                                    stu.autoOutcome,
                                    e.target.value as PromotionOutcome
                                  )
                                }
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px] font-semibold text-slate-900 dark:text-white"
                              >
                                {semester < 8 ? (
                                  <option value="PROMOTED">PROMOTED</option>
                                ) : (
                                  <option value="GRADUATED">GRADUATED</option>
                                )}
                                <option value="PROMOTED_WITH_BACKLOGS">PROMOTED WITH BACKLOGS</option>
                                <option value="DETAINED">DETAINED</option>
                                <option value="WITHHELD">WITHHELD</option>
                              </select>
                              {isOverridden && (
                                <input
                                  type="text"
                                  required
                                  value={ov.reason}
                                  onChange={(e) => handleSetOverrideReason(stu.userId, e.target.value)}
                                  placeholder="Mandatory override reason *"
                                  className={`w-full rounded border px-2 py-1 text-[11px] bg-white dark:bg-slate-950 ${
                                    ov.reason.trim().length < 3
                                      ? 'border-rose-400 dark:border-rose-600'
                                      : 'border-indigo-300 dark:border-indigo-700'
                                  }`}
                                />
                              )}
                            </td>
                            <td className="py-3 px-3 text-[11px]">
                              {effectiveOutcome === 'PROMOTED' || effectiveOutcome === 'PROMOTED_WITH_BACKLOGS' ? (
                                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                  Sem {Math.min(8, semester + 1)} · {stu.targetSectionName}
                                </span>
                              ) : effectiveOutcome === 'GRADUATED' ? (
                                <span className="font-semibold text-indigo-700 dark:text-indigo-400">Graduated</span>
                              ) : effectiveOutcome === 'DETAINED' ? (
                                <span className="font-semibold text-rose-600 dark:text-rose-400">
                                  Sem {semester} · Next Batch ({nextAcademicYear})
                                </span>
                              ) : (
                                <span className="text-slate-500">Held in Sem {semester}</span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditRecordModal(stu)}
                                  title="Edit marks & backlogs"
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium cursor-pointer inline-flex items-center gap-1"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  Metrics
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void openStudentHistory(stu.userId)}
                                  title="View multi-semester academic history"
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium cursor-pointer inline-flex items-center gap-1"
                                >
                                  <BookOpen className="w-3 h-3" />
                                  History
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: Completion Summary */}
          {step === 3 && applySummary && (
            <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-emerald-200 dark:border-emerald-800 p-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    Promotion Run #{applySummary.runId} Applied Successfully
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    Student sections, semesters, multi-semester academic records, supplementary backlog lists, notifications ({applySummary.notifiedCount}), and audit logs have all been updated.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/70">
                  <div className="text-slate-500">Total Processed</div>
                  <div className="text-lg font-bold font-mono">{applySummary.summary.total}</div>
                </div>
                <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30">
                  <div className="text-emerald-700 dark:text-emerald-400">Promoted</div>
                  <div className="text-lg font-bold font-mono text-emerald-800 dark:text-emerald-300">
                    {applySummary.summary.promoted + applySummary.summary.graduated}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30">
                  <div className="text-amber-700 dark:text-amber-400">With Backlogs</div>
                  <div className="text-lg font-bold font-mono text-amber-800 dark:text-amber-300">
                    {applySummary.summary.promotedWithBacklogs}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30">
                  <div className="text-rose-700 dark:text-rose-400">Detained</div>
                  <div className="text-lg font-bold font-mono text-rose-800 dark:text-rose-300">
                    {applySummary.summary.detained}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800">
                  <div className="text-slate-600 dark:text-slate-300">Withheld</div>
                  <div className="text-lg font-bold font-mono">{applySummary.summary.withheld}</div>
                </div>
              </div>

              <div className="flex items-center gap-3 flex-wrap pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setStep(1);
                    setPreview(null);
                    setApplySummary(null);
                  }}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950 text-xs font-semibold cursor-pointer"
                >
                  Start Another Batch
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('HISTORY')}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  View Run History / Undo Last Run
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* RUN HISTORY & UNDO TAB */
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {loadingRuns ? (
            <div className="p-10 text-center text-xs text-slate-500">Loading promotion run history...</div>
          ) : runs.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No semester promotion runs have been executed yet. Use the Promotion Wizard to preview and apply a batch.
            </div>
          ) : (
            runs.map((run) => {
              const isLatestApplied = run.canUndo ?? (run.status === 'APPLIED' && run.id === latestAppliedRunId);
              return (
                <div key={run.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#0F294A] dark:text-amber-400">Run #{run.id}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          run.status === 'APPLIED'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {run.status}
                      </span>
                      <span className="text-slate-500">
                        {run.departmentCode} · Sem {run.fromSemester} → {run.fromSemester >= 8 ? 'Graduated' : `Sem ${run.toSemester}`} · {run.academicYear}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-3">
                      <span>Total: <strong>{run.summary?.total ?? 0}</strong></span>
                      <span className="text-emerald-700 dark:text-emerald-400">Promoted: <strong>{(run.summary?.promoted ?? 0) + (run.summary?.graduated ?? 0)}</strong></span>
                      <span className="text-amber-700 dark:text-amber-400">With Backlogs: <strong>{run.summary?.promotedWithBacklogs ?? 0}</strong></span>
                      <span className="text-rose-600 dark:text-rose-400">Detained: <strong>{run.summary?.detained ?? 0}</strong></span>
                      <span>Withheld: <strong>{run.summary?.withheld ?? 0}</strong></span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      Executed by {run.executedByName || 'Admin'} on {new Date(run.executedAt).toLocaleString('en-IN')}
                      {run.undoneAt ? ` · Undone on ${new Date(run.undoneAt).toLocaleString('en-IN')}` : ''}
                    </div>
                  </div>

                  {isLatestApplied && (
                    <button
                      type="button"
                      onClick={() => setUndoTarget(run)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Undo Last Promotion Run
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Confirm Apply Modal */}
      {showConfirmApply && preview && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Confirm Semester Promotion Run
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  This will update semester and section placements for <strong>{preview.summary.total}</strong> student(s) in{' '}
                  <strong>{preview.departmentCode} Sem {preview.fromSemester}</strong>, record multi-semester academic history, preserve supplementary backlog subjects, send notifications to every student, and log an audit entry. You can undo this run from the Run History tab.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowConfirmApply(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applying}
                onClick={() => void handleApplyPromotion()}
                className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {applying ? 'Applying Promotion...' : 'Confirm & Apply'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Undo Modal */}
      {undoTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <RotateCcw className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Undo Promotion Run #{undoTarget.id}?
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  All <strong>{undoTarget.summary?.total ?? 0}</strong> student(s) in {undoTarget.departmentCode} Sem {undoTarget.fromSemester} will be reverted to their exact previous semester, section, and academic year. Every affected student will be notified and an audit entry will be recorded.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setUndoTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                Keep Run
              </button>
              <button
                type="button"
                disabled={undoing}
                onClick={() => void handleUndoRun()}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {undoing ? 'Reverting...' : 'Undo Promotion Run'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Student Metrics Modal */}
      {editingStudent && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveStudentRecord}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Edit Semester {semester} Record
                </h3>
                <p className="text-xs text-slate-500">
                  {editingStudent.fullName} ({editingStudent.prn || editingStudent.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Internal Marks Avg %</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  required
                  value={editMarks}
                  onChange={(e) => setEditMarks(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Backlog Subjects (one per line: CODE | Subject Name)
                </label>
                <textarea
                  rows={4}
                  value={editBacklogsText}
                  onChange={(e) => setEditBacklogsText(e.target.value)}
                  placeholder={'24AIML31 | Mathematics for AI\n24AIML35 | Digital Logic'}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingStudent(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingRecord}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {savingRecord ? 'Saving...' : 'Save & Recalculate'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Student Multi-Semester Academic History Modal */}
      {(loadingHistory || historyData) && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Multi-Semester Academic History
                </h3>
                {historyData && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {historyData.student.fullName} · {historyData.student.prn || historyData.student.email} ·{' '}
                    {historyData.student.departmentCode} (Current: Sem {historyData.student.semester})
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setHistoryData(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              {loadingHistory || !historyData ? (
                <div className="py-10 text-center text-slate-500">Loading academic records...</div>
              ) : (
                <>
                  {historyData.activeSupplementaryBacklogs.length > 0 && (
                    <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 space-y-1.5">
                      <div className="font-bold text-amber-900 dark:text-amber-300">
                        Pending Supplementary Exam Backlogs ({historyData.activeSupplementaryBacklogs.length})
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {historyData.activeSupplementaryBacklogs.map((b, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 font-mono text-[11px]"
                          >
                            {b.subjectCode} — {b.subjectName} (Sem {b.semester})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {historyData.records.length === 0 ? (
                    <div className="py-6 text-center text-slate-500">No semester records archived yet.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {historyData.records.map((rec) => {
                        const pendingCnt = (rec.backlogSubjects || []).filter((b) => !b.cleared).length;
                        return (
                          <div key={rec.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-slate-900 dark:text-white">
                                  Semester {rec.semester} ({rec.academicYear})
                                </span>
                                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold text-[10px]">
                                  {formatOutcome(rec.outcome)}
                                </span>
                                {rec.overrideOutcome && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                                    Override
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-500 mt-0.5 font-mono">
                                {rec.sectionName || '—'} · Internal Marks {rec.internalMarksAvg}% · Backlogs {pendingCnt}
                              </div>
                              {rec.overrideReason && (
                                <div className="text-indigo-700 dark:text-indigo-300 mt-0.5">
                                  Override Reason: {rec.overrideReason}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
