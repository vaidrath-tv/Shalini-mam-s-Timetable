import React, { useCallback, useEffect, useState } from 'react';
import writeXlsxFile, { type SheetData } from 'write-excel-file/browser';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Building2,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  Lock,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Users,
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
import type { AuthUser, NavSection, ReferenceData, UserRole } from '../types';
import { apiFetch } from '../lib/api';
import { SkeletonCards } from './SplashLoader';
import {
  AnimatedNumber,
  AnimatedTabs,
  FadeSlideIn,
  MotionCard,
  PressableButton,
  StaggerGrid,
  useToast,
} from './MotionPrimitives';

interface AdminGovernanceToolsProps {
  user: AuthUser;
  reference: ReferenceData;
  view: 'reports' | 'permissions' | 'backup';
  onNavigate: (sec: NavSection) => void;
}

interface ReportPayload {
  generatedAt: string;
  summary: {
    totalFaculty: number;
    overloadedFaculty: number;
    avgRoomUtilizationPct: number;
    totalEvents: number;
    totalRegistrations: number;
    totalClaims: number;
  };
  facultyWorkload: Array<{
    facultyId: number;
    facultyCode: string;
    fullName: string;
    departmentCode: string;
    designation: string;
    theoryHours: number;
    labHours: number;
    allocatedHours: number;
    maxWeeklyHours: number;
    utilizationPct: number;
    status: string;
  }>;
  roomUtilization: Array<{
    roomId: number;
    roomNumber: string;
    building: string;
    roomType: string;
    capacity: number;
    usedHours: number;
    freeHours: number;
    utilizationPct: number;
  }>;
  departmentFreePeriods: Array<{
    departmentId: number;
    departmentCode: string;
    departmentName: string;
    sections: number;
    scheduledPeriods: number;
    freePeriods: number;
    avgFreePerSection: number;
  }>;
  eventParticipation: Array<{
    eventId: number;
    title: string;
    category: string;
    eventDate: string;
    venue: string;
    status: string;
    registrations: number;
    bookmarks: number;
    claimsCount: number;
  }>;
}

interface PermissionEntry {
  label: string;
  view: boolean;
  edit: boolean;
  approve: boolean;
  export: boolean;
  modules: string[];
}

interface DataHealthPayload {
  healthScore: number;
  totalIssues: number;
  counts: { subjects: number; sections: number; rooms: number; timetableEntries: number };
  subjectsWithoutFaculty: Array<{ id: number; code: string; name: string; semester: number; departmentCode: string; hasEligibleFaculty: boolean }>;
  sectionsMissingHours: Array<{ sectionId: number; sectionLabel: string; requiredHours: number; scheduledHours: number; missingHours: number }>;
  unusedRooms: Array<{ id: number; roomNumber: string; building: string; roomType: string; capacity: number }>;
  lastBackup: { backedUpAt?: string; backedUpBy?: string; format?: string; totalEntries?: number } | null;
}

export const AdminGovernanceTools: React.FC<AdminGovernanceToolsProps> = ({
  user,
  reference,
  view,
  onNavigate,
}) => {
  const toast = useToast();
  const isSuperAdmin = user.role === 'SUPER_ADMIN';

  // Reports state
  const [reportTab, setReportTab] = useState<'WORKLOAD' | 'ROOMS' | 'FREE_PERIODS' | 'EVENTS'>('WORKLOAD');
  const [deptFilter, setDeptFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);

  // Permissions state
  const [matrix, setMatrix] = useState<Record<UserRole, PermissionEntry> | null>(null);
  const [matrixUpdatedAt, setMatrixUpdatedAt] = useState<string | null>(null);
  const [loadingMatrix, setLoadingMatrix] = useState(false);
  const [savingMatrix, setSavingMatrix] = useState(false);
  const [matrixSavedOk, setMatrixSavedOk] = useState(false);

  // Backup & Health state
  const [health, setHealth] = useState<DataHealthPayload | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [backingUp, setBackingUp] = useState<'JSON' | 'EXCEL' | null>(null);

  const loadReports = useCallback(async () => {
    setLoadingReport(true);
    try {
      const qs = new URLSearchParams();
      if (deptFilter) qs.set('departmentId', deptFilter);
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      const data = await apiFetch<ReportPayload>(`/api/admin/reports?${qs.toString()}`);
      setReport(data);
    } catch (e) {
      toast.error('Failed to load reports', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingReport(false);
    }
  }, [deptFilter, startDate, endDate, toast]);

  const loadMatrix = useCallback(async () => {
    setLoadingMatrix(true);
    try {
      const res = await apiFetch<{ matrix: Record<UserRole, PermissionEntry>; updatedAt: string | null }>(
        '/api/admin/permissions-matrix'
      );
      setMatrix(res.matrix);
      setMatrixUpdatedAt(res.updatedAt);
    } catch (e) {
      toast.error('Unable to load permissions matrix', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingMatrix(false);
    }
  }, [toast]);

  const loadHealth = useCallback(async () => {
    setLoadingHealth(true);
    try {
      const data = await apiFetch<DataHealthPayload>('/api/admin/data-health');
      setHealth(data);
    } catch (e) {
      toast.error('Unable to run data health check', e instanceof Error ? e.message : undefined);
    } finally {
      setLoadingHealth(false);
    }
  }, [toast]);

  useEffect(() => {
    if (view === 'reports') loadReports();
    if (view === 'permissions') loadMatrix();
    if (view === 'backup') loadHealth();
  }, [view, loadReports, loadMatrix, loadHealth]);

  const handleExportReportExcel = async () => {
    if (!report) return;
    setExportingXlsx(true);
    try {
      const makeSheet = (headers: string[], rows: Array<Array<string | number>>): SheetData => [
        headers.map((h) => ({ value: h, fontWeight: 'bold' as const })),
        ...rows.map((r) => r.map((cell) => ({ value: cell }))),
      ];

      let data: SheetData;
      let fileName = `VVCE_Report_${reportTab.toLowerCase()}_${new Date().toISOString().slice(0, 10)}.xlsx`;

      if (reportTab === 'WORKLOAD') {
        data = makeSheet(
          ['Faculty Code', 'Faculty Name', 'Department', 'Designation', 'Theory Hrs', 'Lab Hrs', 'Allocated Hrs', 'Max Hrs', 'Utilization %', 'Status'],
          report.facultyWorkload.map((f) => [
            f.facultyCode,
            f.fullName,
            f.departmentCode,
            f.designation,
            f.theoryHours,
            f.labHours,
            f.allocatedHours,
            f.maxWeeklyHours,
            f.utilizationPct,
            f.status,
          ])
        );
      } else if (reportTab === 'ROOMS') {
        data = makeSheet(
          ['Room Number', 'Building', 'Type', 'Capacity', 'Used Hours/Wk', 'Free Hours/Wk', 'Utilization %'],
          report.roomUtilization.map((r) => [
            r.roomNumber,
            r.building,
            r.roomType,
            r.capacity,
            r.usedHours,
            r.freeHours,
            r.utilizationPct,
          ])
        );
      } else if (reportTab === 'FREE_PERIODS') {
        data = makeSheet(
          ['Dept Code', 'Department', 'Sections', 'Scheduled Periods', 'Free Periods/Wk', 'Avg Free/Section'],
          report.departmentFreePeriods.map((d) => [
            d.departmentCode,
            d.departmentName,
            d.sections,
            d.scheduledPeriods,
            d.freePeriods,
            d.avgFreePerSection,
          ])
        );
      } else {
        data = makeSheet(
          ['Event Title', 'Category', 'Date', 'Venue', 'Status', 'Registrations', 'Bookmarks', 'Participation Claims'],
          report.eventParticipation.map((e) => [
            e.title,
            e.category,
            e.eventDate,
            e.venue,
            e.status,
            e.registrations,
            e.bookmarks,
            e.claimsCount,
          ])
        );
      }

      await writeXlsxFile([{ data, sheet: 'Report' }]).toFile(fileName);
      toast.success('Excel report exported', fileName);
    } catch (err) {
      toast.error('Excel export failed', err instanceof Error ? err.message : undefined);
    } finally {
      setExportingXlsx(false);
    }
  };

  const handleSaveMatrix = async () => {
    if (!matrix || !isSuperAdmin) return;
    setSavingMatrix(true);
    try {
      const res = await apiFetch<{ matrix: Record<UserRole, PermissionEntry>; updatedAt: string }>(
        '/api/admin/permissions-matrix',
        { method: 'PUT', body: JSON.stringify({ matrix }) }
      );
      setMatrix(res.matrix);
      setMatrixUpdatedAt(res.updatedAt);
      setMatrixSavedOk(true);
      setTimeout(() => setMatrixSavedOk(false), 1800);
      toast.success('Permissions matrix saved', 'Audit log updated.');
    } catch (err) {
      toast.error('Failed to save permissions', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingMatrix(false);
    }
  };

  const handleDownloadBackup = async (format: 'JSON' | 'EXCEL') => {
    if (!isSuperAdmin) return;
    setBackingUp(format);
    try {
      const res = await apiFetch<{
        meta: { backedUpAt: string; backedUpBy: string; format: string; totalEntries: number };
        institution: string;
        data: {
          timetableEntries: Array<Record<string, unknown>>;
          subjects: Array<Record<string, unknown>>;
          rooms: Array<Record<string, unknown>>;
          faculty: Array<Record<string, unknown>>;
        };
      }>('/api/admin/backup', {
        method: 'POST',
        body: JSON.stringify({ format }),
      });

      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'JSON') {
        const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `VVCE_SmartCampus_Backup_${stamp}.json`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const rows = (res.data.timetableEntries || []).map((e) => [
          { value: Number(e.id || 0) },
          { value: String(e.dayOfWeek || '') },
          { value: String(e.startTime || '') },
          { value: String(e.endTime || '') },
          { value: String(e.title || '') },
          { value: String(e.entryType || '') },
          { value: Number(e.sectionId || 0) },
          { value: Number(e.facultyId || 0) },
          { value: Number(e.roomId || 0) },
        ]);
        const sheet: SheetData = [
          [
            { value: 'Entry ID', fontWeight: 'bold' },
            { value: 'Day', fontWeight: 'bold' },
            { value: 'Start', fontWeight: 'bold' },
            { value: 'End', fontWeight: 'bold' },
            { value: 'Title', fontWeight: 'bold' },
            { value: 'Type', fontWeight: 'bold' },
            { value: 'Section ID', fontWeight: 'bold' },
            { value: 'Faculty ID', fontWeight: 'bold' },
            { value: 'Room ID', fontWeight: 'bold' },
          ],
          ...rows,
        ];
        await writeXlsxFile([{ data: sheet, sheet: 'TimetableBackup' }]).toFile(
          `VVCE_Timetable_Backup_${stamp}.xlsx`
        );
      }

      toast.success(`${format} backup downloaded`, `${res.meta.totalEntries} timetable slots archived & audit logged.`);
      await loadHealth();
    } catch (err) {
      toast.error('Backup failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBackingUp(null);
    }
  };

  // =========================================================================
  // RENDER 1: REPORTS & ANALYTICS
  // =========================================================================
  if (view === 'reports') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 no-print">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Operations &amp; Governance · Institutional Analytics &amp; Exports
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Reports &amp; Analytics
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PressableButton variant="secondary" loading={exportingXlsx} onClick={handleExportReportExcel}>
              <FileSpreadsheet className="w-3.5 h-3.5" /> Export Excel
            </PressableButton>
            <PressableButton variant="primary" onClick={() => window.print()}>
              <Printer className="w-3.5 h-3.5" /> Export PDF / Print
            </PressableButton>
          </div>
        </div>

        {/* Filters */}
        <div className="no-print rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Department</label>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            >
              <option value="">All VVCE Departments</option>
              {reference.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.code} — {d.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">From Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">To Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>
          <PressableButton variant="gold" loading={loadingReport} onClick={loadReports}>
            <RefreshCw className="w-3.5 h-3.5" /> Apply Filters
          </PressableButton>
        </div>

        {/* Summary KPI Strip */}
        {report && (
          <StaggerGrid className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="text-xs text-slate-500">Faculty Tracked</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
                <AnimatedNumber value={report.summary.totalFaculty} />
              </div>
              <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                {report.summary.overloadedFaculty} overloaded
              </div>
            </MotionCard>
            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="text-xs text-slate-500">Avg Room Utilization</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
                <AnimatedNumber value={report.summary.avgRoomUtilizationPct} suffix="%" />
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Across active classrooms &amp; labs</div>
            </MotionCard>
            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="text-xs text-slate-500">Event Participation</div>
              <div className="text-2xl font-bold text-[#0F294A] dark:text-amber-400 mt-1">
                <AnimatedNumber value={report.summary.totalRegistrations} />
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {report.summary.totalEvents} events · {report.summary.totalClaims} claims
              </div>
            </MotionCard>
          </StaggerGrid>
        )}

        <div className="no-print">
          <AnimatedTabs
            layoutId="reports-subtabs"
            active={reportTab}
            onChange={setReportTab}
            tabs={[
              { id: 'WORKLOAD', label: 'Faculty Workload', icon: Users },
              { id: 'ROOMS', label: 'Room & Lab Utilization', icon: Building2 },
              { id: 'FREE_PERIODS', label: 'Dept Free Periods', icon: BarChart3 },
              { id: 'EVENTS', label: 'Event Participation', icon: Sparkles },
            ]}
          />
        </div>

        {loadingReport || !report ? (
          <SkeletonCards count={3} />
        ) : (
          <FadeSlideIn className="space-y-4">
            {/* Visual Chart */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-4">
                {reportTab === 'WORKLOAD' && 'Faculty Weekly Allocated vs Max Hours'}
                {reportTab === 'ROOMS' && 'Room & Lab Utilization (%)'}
                {reportTab === 'FREE_PERIODS' && 'Department-Wise Scheduled vs Free Periods'}
                {reportTab === 'EVENTS' && 'Registrations & Claims by Campus Event'}
              </h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  {reportTab === 'WORKLOAD' ? (
                    <BarChart data={report.facultyWorkload.slice(0, 12)}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                      <XAxis dataKey="facultyCode" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="allocatedHours" name="Allocated Hrs" fill="#0F294A" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="maxWeeklyHours" name="Max Hrs" fill="#C88A1E" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  ) : reportTab === 'ROOMS' ? (
                    <BarChart data={report.roomUtilization.slice(0, 12)}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                      <XAxis dataKey="roomNumber" tick={{ fontSize: 11 }} />
                      <YAxis unit="%" tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="utilizationPct" name="Utilization %" fill="#0F294A" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  ) : reportTab === 'FREE_PERIODS' ? (
                    <BarChart data={report.departmentFreePeriods}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                      <XAxis dataKey="departmentCode" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="scheduledPeriods" name="Scheduled" fill="#0F294A" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="freePeriods" name="Free Periods" fill="#C88A1E" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  ) : (
                    <BarChart data={report.eventParticipation.slice(0, 10)}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                      <XAxis dataKey="eventDate" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="registrations" name="Registrations" fill="#0F294A" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="claimsCount" name="Claims" fill="#C88A1E" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  )}
                </ResponsiveContainer>
              </div>
            </div>

            {/* Detailed Table */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
              <div className="overflow-x-auto">
                {reportTab === 'WORKLOAD' && (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Faculty</th>
                        <th className="px-4 py-3">Dept</th>
                        <th className="px-4 py-3 text-right">Theory</th>
                        <th className="px-4 py-3 text-right">Lab</th>
                        <th className="px-4 py-3 text-right">Total / Max</th>
                        <th className="px-4 py-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {report.facultyWorkload.map((f) => (
                        <tr key={f.facultyId}>
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-slate-900 dark:text-white">{f.fullName}</div>
                            <div className="text-[11px] text-slate-500">{f.facultyCode} · {f.designation}</div>
                          </td>
                          <td className="px-4 py-2.5">{f.departmentCode}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{f.theoryHours}h</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{f.labHours}h</td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-semibold">
                            {f.allocatedHours} / {f.maxWeeklyHours}h ({f.utilizationPct}%)
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                                f.status === 'OVERLOADED'
                                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                  : f.status === 'UNDERUTILIZED'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                              }`}
                            >
                              {f.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportTab === 'ROOMS' && (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Room / Lab</th>
                        <th className="px-4 py-3">Building &amp; Type</th>
                        <th className="px-4 py-3 text-right">Capacity</th>
                        <th className="px-4 py-3 text-right">Used Hrs</th>
                        <th className="px-4 py-3 text-right">Free Hrs</th>
                        <th className="px-4 py-3 text-right">Utilization</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {report.roomUtilization.map((r) => (
                        <tr key={r.roomId}>
                          <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{r.roomNumber}</td>
                          <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                            {r.building} · {r.roomType.replace(/_/g, ' ')}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{r.capacity}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{r.usedHours}h</td>
                          <td className="px-4 py-2.5 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                            {r.freeHours}h
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-bold">{r.utilizationPct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportTab === 'FREE_PERIODS' && (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Department</th>
                        <th className="px-4 py-3 text-right">Sections</th>
                        <th className="px-4 py-3 text-right">Scheduled Periods</th>
                        <th className="px-4 py-3 text-right">Free Periods / Wk</th>
                        <th className="px-4 py-3 text-right">Avg Free / Section</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {report.departmentFreePeriods.map((d) => (
                        <tr key={d.departmentId}>
                          <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">
                            {d.departmentCode} — {d.departmentName}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{d.sections}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{d.scheduledPeriods}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-amber-700 dark:text-amber-400">
                            {d.freePeriods}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{d.avgFreePerSection}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportTab === 'EVENTS' && (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Event</th>
                        <th className="px-4 py-3">Date &amp; Venue</th>
                        <th className="px-4 py-3 text-right">Registrations</th>
                        <th className="px-4 py-3 text-right">Bookmarks</th>
                        <th className="px-4 py-3 text-right">Claims</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {report.eventParticipation.map((ev) => (
                        <tr key={ev.eventId}>
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-slate-900 dark:text-white">{ev.title}</div>
                            <div className="text-[11px] text-slate-500">{ev.category}</div>
                          </td>
                          <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                            {ev.eventDate} · {ev.venue}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{ev.registrations}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{ev.bookmarks}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{ev.claimsCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </FadeSlideIn>
        )}
      </div>
    );
  }

  // =========================================================================
  // RENDER 2: ROLES & PERMISSIONS MATRIX
  // =========================================================================
  if (view === 'permissions') {
    const rolesOrder: UserRole[] = [
      'SUPER_ADMIN',
      'COLLEGE_ADMIN',
      'DEAN',
      'DEPT_ADMIN',
      'HOD',
      'FACULTY',
      'CR',
      'STUDENT',
    ];
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Operations &amp; Governance · Role-Based Access Control Matrix
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Roles &amp; Permissions Matrix
            </h1>
          </div>
          {isSuperAdmin ? (
            <PressableButton
              variant="primary"
              loading={savingMatrix}
              success={matrixSavedOk}
              loadingLabel="Saving..."
              successLabel="Saved"
              onClick={handleSaveMatrix}
            >
              <Save className="w-3.5 h-3.5" /> Save Permission Matrix
            </PressableButton>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
              <Lock className="w-3.5 h-3.5" /> Read-Only (Super Admin Editable)
            </span>
          )}
        </div>

        {loadingMatrix || !matrix ? (
          <SkeletonCards count={3} />
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Institutional Role</th>
                    <th className="px-4 py-3 text-center">View</th>
                    <th className="px-4 py-3 text-center">Edit</th>
                    <th className="px-4 py-3 text-center">Approve</th>
                    <th className="px-4 py-3 text-center">Export</th>
                    <th className="px-4 py-3">Primary Modules</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {rolesOrder.map((roleKey) => {
                    const row = matrix[roleKey];
                    if (!row) return null;
                    const locked = !isSuperAdmin || roleKey === 'SUPER_ADMIN';
                    return (
                      <tr key={roleKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                            <ShieldCheck className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                            {row.label}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400">{roleKey}</div>
                        </td>
                        {(['view', 'edit', 'approve', 'export'] as const).map((cap) => (
                          <td key={cap} className="px-4 py-3 text-center">
                            <button
                              type="button"
                              disabled={locked}
                              onClick={() =>
                                setMatrix((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        [roleKey]: { ...prev[roleKey], [cap]: !prev[roleKey][cap] },
                                      }
                                    : prev
                                )
                              }
                              aria-label={`${row.label} ${cap}`}
                              className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors ${
                                row[cap]
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-emerald-950/50 dark:border-emerald-800 dark:text-emerald-400'
                                  : 'bg-slate-50 border-slate-200 text-slate-400 dark:bg-slate-900 dark:border-slate-700'
                              } ${locked ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                            >
                              {row[cap] ? <CheckCircle2 className="w-4 h-4" /> : <span>—</span>}
                            </button>
                          </td>
                        ))}
                        <td className="px-4 py-3 text-[11px] text-slate-600 dark:text-slate-300">
                          {row.modules.join(' · ')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {matrixUpdatedAt && (
              <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                Last updated: {new Date(matrixUpdatedAt).toLocaleString('en-IN')}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // RENDER 3: BACKUP & DATA HEALTH (SUPER ADMIN)
  // =========================================================================
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Operations &amp; Governance · Super Admin Data Continuity &amp; Integrity Audit
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Backup &amp; Data Health
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PressableButton variant="secondary" onClick={loadHealth}>
            <RefreshCw className="w-3.5 h-3.5" /> Re-Run Health Check
          </PressableButton>
          {isSuperAdmin && (
            <>
              <PressableButton
                variant="secondary"
                loading={backingUp === 'EXCEL'}
                loadingLabel="Exporting..."
                onClick={() => handleDownloadBackup('EXCEL')}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" /> Excel Backup
              </PressableButton>
              <PressableButton
                variant="primary"
                loading={backingUp === 'JSON'}
                loadingLabel="Archiving..."
                onClick={() => handleDownloadBackup('JSON')}
              >
                <Download className="w-3.5 h-3.5" /> One-Click JSON Backup
              </PressableButton>
            </>
          )}
        </div>
      </div>

      {loadingHealth || !health ? (
        <SkeletonCards count={4} />
      ) : (
        <>
          <StaggerGrid className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500">Data Health Score</span>
                <Activity className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                <AnimatedNumber value={health.healthScore} suffix="/100" />
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">{health.totalIssues} item(s) flagged</div>
            </MotionCard>

            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="text-xs text-slate-500">Subjects Without Faculty</div>
              <div className="mt-1 text-2xl font-bold text-amber-700 dark:text-amber-400">
                <AnimatedNumber value={health.subjectsWithoutFaculty.length} />
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Out of {health.counts.subjects} subjects</div>
            </MotionCard>

            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="text-xs text-slate-500">Sections Missing Hours</div>
              <div className="mt-1 text-2xl font-bold text-rose-600 dark:text-rose-400">
                <AnimatedNumber value={health.sectionsMissingHours.length} />
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Out of {health.counts.sections} sections</div>
            </MotionCard>

            <MotionCard className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500">Last Backup</span>
                <Database className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
              </div>
              <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                {health.lastBackup?.backedUpAt
                  ? new Date(health.lastBackup.backedUpAt).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'Never backed up'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                {health.lastBackup?.backedUpBy
                  ? `${health.lastBackup.format || 'JSON'} · ${health.lastBackup.backedUpBy}`
                  : 'Run a one-click backup above'}
              </div>
            </MotionCard>
          </StaggerGrid>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* 1. Unassigned Subjects */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Subjects With No Faculty ({health.subjectsWithoutFaculty.length})
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('faculty')}
                  className="text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 inline-flex items-center gap-1 cursor-pointer"
                >
                  Allocate <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              {health.subjectsWithoutFaculty.length === 0 ? (
                <div className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 py-4">
                  <CheckCircle2 className="w-4 h-4" /> Every curriculum subject has assigned faculty.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {health.subjectsWithoutFaculty.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-lg bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 p-2.5 text-xs"
                    >
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {s.code} — {s.name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.departmentCode} · Sem {s.semester}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Sections Missing Weekly Hours */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Sections Missing Hours ({health.sectionsMissingHours.length})
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('scheduler')}
                  className="text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 inline-flex items-center gap-1 cursor-pointer"
                >
                  Schedule <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              {health.sectionsMissingHours.length === 0 ? (
                <div className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 py-4">
                  <CheckCircle2 className="w-4 h-4" /> All sections satisfy required weekly hours.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {health.sectionsMissingHours.map((s) => (
                    <div
                      key={s.sectionId}
                      className="rounded-lg bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/60 p-2.5 text-xs"
                    >
                      <div className="font-semibold text-slate-900 dark:text-white flex items-center justify-between">
                        <span>{s.sectionLabel}</span>
                        <span className="text-rose-600 dark:text-rose-400 font-mono">-{s.missingHours}h</span>
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        Scheduled {s.scheduledHours}h / Required {s.requiredHours}h
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 3. Rooms Never Used */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Unused Rooms / Labs ({health.unusedRooms.length})
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('rooms')}
                  className="text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 inline-flex items-center gap-1 cursor-pointer"
                >
                  Rooms <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              {health.unusedRooms.length === 0 ? (
                <div className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 py-4">
                  <CheckCircle2 className="w-4 h-4" /> All active rooms are utilized on the timetable.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {health.unusedRooms.map((r) => (
                    <div
                      key={r.id}
                      className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-2.5 text-xs flex items-center justify-between"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{r.roomNumber}</div>
                        <div className="text-[11px] text-slate-500">
                          {r.building} · {r.roomType.replace(/_/g, ' ')}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500">Cap {r.capacity}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
