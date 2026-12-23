import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  RefreshCw,
  Search,
  ShieldAlert,
  Sliders,
  Users,
} from 'lucide-react';
import type { AuthUser, ConflictItem, NavSection, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';

interface ComplianceCheckViewProps {
  user: AuthUser;
  reference: ReferenceData;
  onNavigate?: (section: NavSection) => void;
}

interface SectionSubjectRow {
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  requiredTheory: number;
  scheduledTheory: number;
  requiredLab: number;
  scheduledLab: number;
  labBatchSplit: boolean;
  batchLabHours: Record<string, number>;
  requiredTutorial: number;
  scheduledTutorial: number;
  requiredTotal: number;
  scheduledTotal: number;
  delta: number;
  status: 'MET' | 'SHORTFALL' | 'EXCESS';
  facultyNames: string[];
  isUnassigned: boolean;
}

interface SectionComplianceItem {
  sectionId: number;
  sectionLabel: string;
  departmentId: number;
  departmentCode: string;
  semester: number;
  timingGroup: string;
  studentCount: number;
  labBatches: string[];
  totalRequiredHours: number;
  totalScheduledHours: number;
  metCount: number;
  shortfallCount: number;
  excessCount: number;
  unassignedCount: number;
  isCompliant: boolean;
  subjects: SectionSubjectRow[];
}

interface FacultyComplianceItem {
  facultyId: number;
  facultyCode: string;
  fullName: string;
  designation: string;
  departmentId: number;
  departmentCode: string;
  distinctSubjectCount: number;
  maxSubjects: number;
  distinctSubjects: Array<{ subjectId: number; code: string; name: string; sectionsCount: number }>;
  weeklyHours: number;
  maxWeeklyHours: number;
  peakDailyHours: number;
  peakDay: string | null;
  maxDailyHours: number;
  dailyBreakdown: Record<string, number>;
  exceedsMaxSubjects: boolean;
  exceedsWeeklyHours: boolean;
  exceedsDailyHours: boolean;
  hasLimitOverride: boolean;
  overrideReasons: string[];
  status: 'COMPLIANT' | 'OVERRIDDEN' | 'VIOLATION';
}

interface ComplianceReport {
  generatedAt: string;
  defaultMaxSubjects: number;
  summary: {
    totalSections: number;
    compliantSections: number;
    totalSubjectChecks: number;
    metSubjectChecks: number;
    shortfallSubjectChecks: number;
    excessSubjectChecks: number;
    unassignedSubjectChecks: number;
    subjectCompliancePct: number;
    totalFaculty: number;
    compliantFaculty: number;
    overriddenFaculty: number;
    violatingFaculty: number;
    hardConflictCount: number;
    workloadViolationCount: number;
  };
  sections: SectionComplianceItem[];
  faculty: FacultyComplianceItem[];
  hardConflicts: ConflictItem[];
  workloadViolations: ConflictItem[];
}

type ComplianceTab = 'SECTIONS' | 'FACULTY' | 'CONFLICTS';

export const ComplianceCheckView: React.FC<ComplianceCheckViewProps> = ({
  user,
  reference,
  onNavigate,
}) => {
  const isDeptScoped = user.role === 'DEPT_ADMIN' || user.role === 'HOD';

  const [tab, setTab] = useState<ComplianceTab>('SECTIONS');
  const [departmentId, setDepartmentId] = useState<string>(
    isDeptScoped && user.departmentId ? String(user.departmentId) : ''
  );
  const [semester, setSemester] = useState<string>('');
  const [sectionId, setSectionId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);

  const [report, setReport] = useState<ComplianceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCompliance = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (departmentId) qs.set('departmentId', departmentId);
      if (semester) qs.set('semester', semester);
      if (sectionId) qs.set('sectionId', sectionId);
      const data = await apiFetch<ComplianceReport>(
        `/api/admin/compliance-check${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load compliance report.');
    } finally {
      setLoading(false);
    }
  }, [departmentId, semester, sectionId]);

  useEffect(() => {
    void loadCompliance();
  }, [loadCompliance]);

  const availableSections = useMemo(() => {
    return reference.sections.filter((s) => {
      if (departmentId && s.departmentId !== Number(departmentId)) return false;
      if (semester && s.semester !== Number(semester)) return false;
      return true;
    });
  }, [reference.sections, departmentId, semester]);

  const filteredSections = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.sections
      .filter((sec) => (!onlyIssues ? true : !sec.isCompliant))
      .filter((sec) => {
        if (!q) return true;
        if (sec.sectionLabel.toLowerCase().includes(q)) return true;
        return sec.subjects.some(
          (s) =>
            s.subjectCode.toLowerCase().includes(q) ||
            s.subjectName.toLowerCase().includes(q) ||
            s.facultyNames.some((n) => n.toLowerCase().includes(q))
        );
      });
  }, [report, search, onlyIssues]);

  const filteredFaculty = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.faculty
      .filter((f) => (!onlyIssues ? true : f.status !== 'COMPLIANT'))
      .filter((f) => {
        if (!q) return true;
        return (
          f.fullName.toLowerCase().includes(q) ||
          f.facultyCode.toLowerCase().includes(q) ||
          f.departmentCode.toLowerCase().includes(q) ||
          f.distinctSubjects.some(
            (s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)
          )
        );
      });
  }, [report, search, onlyIssues]);

  const exportCsv = () => {
    if (!report) return;
    const rows: string[][] = [];
    if (tab === 'FACULTY') {
      rows.push([
        'Faculty Code',
        'Faculty Name',
        'Department',
        'Distinct Subjects',
        'Max Subjects',
        'Weekly Hours',
        'Max Weekly Hours',
        'Peak Daily Hours',
        'Max Daily Hours',
        'Status',
        'Override Reasons',
      ]);
      for (const f of filteredFaculty) {
        rows.push([
          f.facultyCode,
          f.fullName,
          f.departmentCode,
          String(f.distinctSubjectCount),
          String(f.maxSubjects),
          String(f.weeklyHours),
          String(f.maxWeeklyHours),
          String(f.peakDailyHours),
          String(f.maxDailyHours),
          f.status,
          f.overrideReasons.join(' | '),
        ]);
      }
    } else {
      rows.push([
        'Section',
        'Subject Code',
        'Subject Name',
        'Req Theory',
        'Sched Theory',
        'Req Lab',
        'Sched Lab',
        'Req Tutorial',
        'Sched Tutorial',
        'Req Total',
        'Sched Total',
        'Status',
        'Faculty',
      ]);
      for (const sec of filteredSections) {
        for (const s of sec.subjects) {
          rows.push([
            sec.sectionLabel,
            s.subjectCode,
            s.subjectName,
            String(s.requiredTheory),
            String(s.scheduledTheory),
            String(s.requiredLab),
            String(s.scheduledLab),
            String(s.requiredTutorial),
            String(s.scheduledTutorial),
            String(s.requiredTotal),
            String(s.scheduledTotal),
            s.isUnassigned ? 'UNASSIGNED' : s.status,
            s.facultyNames.join('; ') || 'Unassigned',
          ]);
        }
      }
    }
    const csv = rows
      .map((r) =>
        r
          .map((cell) => {
            let s = String(cell ?? '');
            if (/^[=+\-@\t\r]/.test(s)) {
              s = `'${s}`;
            }
            return `"${s.replace(/"/g, '""')}"`;
          })
          .join(',')
      )
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vvce-compliance-${tab.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Timetable Hard Rules · Subject Hours &amp; Faculty Limits
          </p>
          <h1 className="mt-0.5 text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Compliance Check
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Verify exact weekly subject hours per section (theory, lab, tutorial), global faculty subject/hour caps (default max{' '}
            <span className="font-mono font-semibold text-slate-900 dark:text-white">
              {report?.defaultMaxSubjects ?? 2}
            </span>{' '}
            subjects), and zero time or room clashes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            disabled={!report}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void loadCompliance()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Re-Run Check
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Summary KPIs */}
      {report && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Subject-Hour Compliance</p>
            <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#0F294A] dark:text-amber-400">
              {report.summary.subjectCompliancePct}%
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {report.summary.metSubjectChecks}/{report.summary.totalSubjectChecks} met ·{' '}
              {report.summary.shortfallSubjectChecks} shortfall · {report.summary.excessSubjectChecks} excess
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Sections Compliant</p>
            <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {report.summary.compliantSections}/{report.summary.totalSections}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {report.summary.unassignedSubjectChecks} unassigned subject slot(s)
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Faculty Within Limits</p>
            <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {report.summary.compliantFaculty}/{report.summary.totalFaculty}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {report.summary.overriddenFaculty} admin override(s) · {report.summary.violatingFaculty} violation(s)
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Hard Time &amp; Room Clashes</p>
            <p
              className={`mt-1.5 text-2xl font-bold font-mono tabular-nums ${
                report.summary.hardConflictCount > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {report.summary.hardConflictCount}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {report.summary.workloadViolationCount} workload limit warning(s)
            </p>
          </div>
        </div>
      )}

      {/* Filter & Tab Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 border-b sm:border-b-0 border-slate-200 dark:border-slate-800">
            {(
              [
                { id: 'SECTIONS', label: 'Section & Subject Hours', icon: ClipboardCheck },
                { id: 'FACULTY', label: 'Faculty Subject & Hour Limits', icon: Users },
                {
                  id: 'CONFLICTS',
                  label: `Hard Clashes (${(report?.hardConflicts.length || 0) + (report?.workloadViolations.length || 0)})`,
                  icon: ShieldAlert,
                },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  tab === id
                    ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyIssues}
              onChange={(e) => setOnlyIssues(e.target.checked)}
              className="rounded border-slate-300"
            />
            Show only shortfalls / overrides / violations
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <select
            aria-label="Filter by department"
            value={departmentId}
            disabled={isDeptScoped}
            onChange={(e) => {
              setDepartmentId(e.target.value);
              setSectionId('');
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-slate-900 dark:text-white disabled:opacity-60"
          >
            <option value="">All Departments</option>
            {reference.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} — {d.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by semester"
            value={semester}
            onChange={(e) => {
              setSemester(e.target.value);
              setSectionId('');
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-slate-900 dark:text-white"
          >
            <option value="">All Semesters</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
              <option key={sem} value={sem}>
                Semester {sem}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by section"
            value={sectionId}
            onChange={(e) => setSectionId(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-slate-900 dark:text-white"
          >
            <option value="">All Sections</option>
            {availableSections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.departmentCode || reference.departments.find((d) => d.id === s.departmentId)?.code} Sem {s.semester}-{s.name}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search section, subject, or faculty..."
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            />
          </div>
        </div>
      </div>

      {/* TAB 1: SECTION × SUBJECT HOURS */}
      {tab === 'SECTIONS' && (
        <div className="space-y-4">
          {loading ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-8 text-center text-xs text-slate-500">
              Checking required vs scheduled weekly subject hours across sections...
            </div>
          ) : filteredSections.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-10 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-600 dark:text-emerald-400" />
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {onlyIssues ? 'All matching sections meet required weekly subject hours!' : 'No sections match the selected filters.'}
              </p>
            </div>
          ) : (
            filteredSections.map((sec) => (
              <div
                key={sec.sectionId}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden"
              >
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/40">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-slate-900 dark:text-white">{sec.sectionLabel}</h2>
                      <span className="text-[11px] font-mono text-slate-500">
                        Group {sec.timingGroup} · {sec.studentCount} students · Batches {sec.labBatches.join('/')}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                    <span className="text-slate-700 dark:text-slate-200">
                      Scheduled: <strong>{sec.totalScheduledHours}</strong> / {sec.totalRequiredHours} hrs/wk
                    </span>
                    <span
                      className={`font-sans font-semibold ${
                        sec.isCompliant
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {sec.isCompliant
                        ? 'Compliant'
                        : `${sec.shortfallCount} shortfall · ${sec.excessCount} excess · ${sec.unassignedCount} unassigned`}
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 px-4">Subject</th>
                        <th className="py-2.5 px-3">Theory (Sch/Req)</th>
                        <th className="py-2.5 px-3">Lab (Sch/Req)</th>
                        <th className="py-2.5 px-3">Tutorial (Sch/Req)</th>
                        <th className="py-2.5 px-3">Total</th>
                        <th className="py-2.5 px-3">Assigned Faculty</th>
                        <th className="py-2.5 px-4">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {sec.subjects.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-4 px-4 text-slate-500 text-center">
                            No curriculum subjects defined for {sec.departmentCode} Semester {sec.semester}.
                          </td>
                        </tr>
                      ) : (
                        sec.subjects.map((sub) => (
                          <tr key={sub.subjectId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                            <td className="py-2.5 px-4">
                              <span className="font-mono font-semibold text-[#0F294A] dark:text-amber-400 mr-2">
                                {sub.subjectCode}
                              </span>
                              <span className="text-slate-900 dark:text-white font-medium">{sub.subjectName}</span>
                            </td>
                            <td
                              className={`py-2.5 px-3 font-mono tabular-nums ${
                                sub.scheduledTheory < sub.requiredTheory
                                  ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                  : sub.scheduledTheory > sub.requiredTheory
                                  ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                  : 'text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {sub.scheduledTheory} / {sub.requiredTheory}h
                            </td>
                            <td
                              className={`py-2.5 px-3 font-mono tabular-nums ${
                                sub.scheduledLab < sub.requiredLab
                                  ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                  : sub.scheduledLab > sub.requiredLab
                                  ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                  : 'text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <div>
                                {sub.scheduledLab} / {sub.requiredLab}h
                              </div>
                              {sub.requiredLab > 0 && sub.labBatchSplit && (
                                <div className="text-[10px] text-slate-500">
                                  {Object.entries(sub.batchLabHours)
                                    .map(([b, h]) => `${b}:${h}h`)
                                    .join(' · ')}
                                </div>
                              )}
                            </td>
                            <td
                              className={`py-2.5 px-3 font-mono tabular-nums ${
                                sub.scheduledTutorial < sub.requiredTutorial
                                  ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                  : sub.scheduledTutorial > sub.requiredTutorial
                                  ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                  : 'text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {sub.scheduledTutorial} / {sub.requiredTutorial}h
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                              {sub.scheduledTotal} / {sub.requiredTotal}h
                            </td>
                            <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                              {sub.isUnassigned ? (
                                <span className="font-semibold text-rose-600 dark:text-rose-400">Unassigned</span>
                              ) : (
                                sub.facultyNames.join(', ') || '—'
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-semibold whitespace-nowrap">
                              {sub.status === 'MET' && !sub.isUnassigned ? (
                                <span className="text-emerald-700 dark:text-emerald-400">Met</span>
                              ) : sub.status === 'SHORTFALL' ? (
                                <span className="text-rose-700 dark:text-rose-400">
                                  Shortfall ({sub.delta < 0 ? `${sub.delta}h` : 'batch gap'})
                                </span>
                              ) : sub.status === 'EXCESS' ? (
                                <span className="text-amber-700 dark:text-amber-400">Excess (+{sub.delta}h)</span>
                              ) : (
                                <span className="text-rose-700 dark:text-rose-400">Unassigned</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 2: FACULTY LIMITS & OVERRIDES */}
      {tab === 'FACULTY' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-xs text-slate-500">Evaluating faculty subject and hour caps...</div>
          ) : filteredFaculty.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-600 dark:text-emerald-400" />
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {onlyIssues ? 'All faculty members are strictly within subject, weekly, and daily limits.' : 'No faculty records found.'}
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                  <th className="py-3 px-4">Faculty</th>
                  <th className="py-3 px-3">Distinct Subjects (Global)</th>
                  <th className="py-3 px-3">Weekly Hours</th>
                  <th className="py-3 px-3">Peak Daily Hours</th>
                  <th className="py-3 px-3">Daily Load (M–S)</th>
                  <th className="py-3 px-4">Compliance Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredFaculty.map((f) => (
                  <tr key={f.facultyId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-white">{f.fullName}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {f.facultyCode} · {f.departmentCode} · {f.designation}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div
                        className={`font-mono tabular-nums font-semibold ${
                          f.exceedsMaxSubjects
                            ? 'text-rose-700 dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {f.distinctSubjectCount} / {f.maxSubjects} subjects
                      </div>
                      {f.distinctSubjects.length > 0 && (
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {f.distinctSubjects.map((s) => `${s.code} (${s.sectionsCount} sec)`).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td
                      className={`py-3 px-3 font-mono tabular-nums font-semibold ${
                        f.exceedsWeeklyHours
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {f.weeklyHours} / {f.maxWeeklyHours} hrs
                    </td>
                    <td
                      className={`py-3 px-3 font-mono tabular-nums font-semibold ${
                        f.exceedsDailyHours
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {f.peakDailyHours} / {f.maxDailyHours} hrs{f.peakDay ? ` (${f.peakDay})` : ''}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((d) => f.dailyBreakdown[d] ?? 0).join(' · ')}
                    </td>
                    <td className="py-3 px-4">
                      {f.status === 'COMPLIANT' ? (
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">Within Limits</span>
                      ) : f.status === 'OVERRIDDEN' ? (
                        <div>
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Admin Override Active
                          </span>
                          {f.overrideReasons.length > 0 && (
                            <p className="text-[11px] text-slate-500 mt-0.5 max-w-xs">
                              Reason: {f.overrideReasons[0]}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-400">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Limit Exceeded
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* TAB 3: HARD CONFLICTS & RULE VIOLATIONS */}
      {tab === 'CONFLICTS' && report && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Time clashes (faculty, room, section/batch), room type mismatches, and room capacity violations are hard rules and cannot be saved or overridden.
            </p>
            <div className="flex items-center gap-2">
              {onNavigate && (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate('conflicts')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Open Conflict Center
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('scheduler')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
                  >
                    <Sliders className="w-3.5 h-3.5" />
                    Open Auto Scheduler
                  </button>
                </>
              )}
            </div>
          </div>

          {report.hardConflicts.length === 0 && report.workloadViolations.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 p-10 text-center space-y-2">
              <CheckCircle2 className="w-9 h-9 mx-auto text-emerald-600 dark:text-emerald-400" />
              <div className="text-base font-bold text-emerald-900 dark:text-emerald-200">
                Zero Hard Clashes or Limit Violations
              </div>
              <p className="text-xs text-emerald-700 dark:text-emerald-300">
                All active timetable entries pass time-clash, room-type, room-capacity, and faculty workload checks.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {report.hardConflicts.map((c, idx) => (
                <div
                  key={`hard-${idx}`}
                  className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/30 p-4 flex items-start gap-3"
                >
                  <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <div className="font-mono font-bold text-rose-700 dark:text-rose-300 uppercase">
                      HARD RULE · {c.code.replace(/_/g, ' ')}
                    </div>
                    <p className="mt-1 text-slate-900 dark:text-white font-medium">{c.message}</p>
                  </div>
                </div>
              ))}
              {report.workloadViolations.map((c, idx) => (
                <div
                  key={`work-${idx}`}
                  className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/30 p-4 flex items-start gap-3"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <div className="font-mono font-bold text-amber-800 dark:text-amber-300 uppercase">
                      FACULTY LIMIT · {c.code.replace(/_/g, ' ')}
                    </div>
                    <p className="mt-1 text-slate-900 dark:text-white font-medium">{c.message}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
