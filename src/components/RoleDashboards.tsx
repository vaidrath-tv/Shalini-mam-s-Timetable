import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Bell,
  Bot,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Compass,
  DoorOpen,
  Download,
  FileSpreadsheet,
  GitPullRequest,
  History,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  UserCircle,
  UserPlus,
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
import type {
  AcademicCalendarBlock,
  AuthUser,
  CalendarDayOverride,
  CampusEvent,
  ChangeRequestItem,
  EventParticipationClaim,
  NavSection,
  NotificationItem,
  ReferenceData,
  TimetableEntry,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  resolveEffectiveDay,
  toIsoDateLocal,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules';
import { SkeletonCards } from './SplashLoader';
import { AnimatedNumber, MotionCard, StaggerGrid } from './MotionPrimitives';

interface RoleDashboardsProps {
  user: AuthUser;
  reference: ReferenceData;
  entries: TimetableEntry[];
  events: CampusEvent[];
  notifications: NotificationItem[];
  calendarBlocks?: AcademicCalendarBlock[];
  calendarDayOverrides?: CalendarDayOverride[];
  onNavigate: (section: NavSection) => void;
  onOpenCreateAccount?: () => void;
  onRefresh: () => void;
}

interface AdminAnalytics {
  kpis: {
    totalStudents: number;
    registeredAccounts: number;
    totalFaculty: number;
    departments: number;
    activeSemesters: number;
    sections: number;
    scheduledClasses: number;
    upcomingEvents: number;
    unassignedSubjects: number;
    workloadWarnings: number;
    timetableConflicts: number;
    roomsInUse: number;
    pendingChangeRequests: number;
  };
  facultyWorkloadChart: Array<{ name: string; allocated: number; max: number }>;
  departmentChart: Array<{ dept: string; sections: number; subjects: number; classes: number }>;
  roomUtilizationChart: Array<{ room: string; utilization: number; hours: number }>;
  conflicts: Array<{ severity: string; code: string; message: string }>;
}

const DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getGreeting(): string {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

export const RoleDashboards: React.FC<RoleDashboardsProps> = ({
  user,
  reference,
  entries,
  events,
  notifications,
  calendarBlocks = [],
  calendarDayOverrides = [],
  onNavigate,
  onOpenCreateAccount,
  onRefresh,
}) => {
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isFaculty = user.role === 'FACULTY';
  const isCR = user.role === 'CR';

  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const [analytics, setAnalytics] = useState<AdminAnalytics | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(isAdmin);
  const [recentAudit, setRecentAudit] = useState<
    Array<{ id: number; actorEmail: string; action: string; summary: string; createdAt: string }>
  >([]);
  const [changeRequests, setChangeRequests] = useState<ChangeRequestItem[]>([]);
  const [eventClaims, setEventClaims] = useState<EventParticipationClaim[]>([]);
  const [facultyRoomAnalytics, setFacultyRoomAnalytics] = useState<{
    totalRooms: number;
    occupiedRooms: number;
    vacantRooms: number;
    unavailableRooms: number;
    unassignedFacultyCount: number;
    totalFacultyCount: number;
  } | null>(null);
  const [nowMin, setNowMin] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  // Quick CR / Faculty request modal
  const [showQuickReq, setShowQuickReq] = useState(false);
  const [reqType, setReqType] = useState(isCR ? 'ERROR_REPORT' : 'SUBSTITUTION');
  const [reqTitle, setReqTitle] = useState('');
  const [reqDesc, setReqDesc] = useState('');
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [reqFeedback, setReqFeedback] = useState<string | null>(null);

  const isPendingStatus = (status: string) =>
    status === 'PENDING' || status === 'PENDING_REVIEW' || status === 'SUBMITTED';

  useEffect(() => {
    const timer = setInterval(() => {
      const d = new Date();
      setNowMin(d.getHours() * 60 + d.getMinutes());
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (isAdmin) {
      setLoadingAnalytics(true);
      apiFetch<AdminAnalytics>('/api/analytics/overview')
        .then(setAnalytics)
        .catch(() => {})
        .finally(() => setLoadingAnalytics(false));
      apiFetch<Array<{ id: number; actorEmail: string; action: string; summary: string; createdAt: string }>>(
        '/api/audit-logs'
      )
        .then((rows) => setRecentAudit((rows || []).slice(0, 7)))
        .catch(() => {});
      apiFetch<{
        analytics: {
          totalRooms: number;
          occupiedRooms: number;
          vacantRooms: number;
          unavailableRooms: number;
          unassignedFacultyCount: number;
          totalFacultyCount: number;
        };
      }>('/api/faculty-rooms/overview')
        .then((res) => setFacultyRoomAnalytics(res.analytics || null))
        .catch(() => {});
    }
    apiFetch<ChangeRequestItem[]>('/api/change-requests')
      .then(setChangeRequests)
      .catch(() => {});
    apiFetch<EventParticipationClaim[]>('/api/event-claims')
      .then(setEventClaims)
      .catch(() => {});
  }, [isAdmin]);

  const userDept = reference.departments.find((d) => d.id === user.departmentId);
  const userSection = reference.sections.find((s) => s.id === user.sectionId) || (isStudentOrCr ? reference.sections[0] : undefined);
  const userFaculty = reference.faculty.find((f) => f.userId === user.id || f.email === user.email);

  const todayIso = useMemo(() => toIsoDateLocal(new Date()), []);
  const todayResolution = useMemo(() => {
    return resolveEffectiveDay(
      todayIso,
      {
        departmentId: userSection?.departmentId ?? user.departmentId ?? null,
        semester: userSection?.semester ?? user.semester ?? null,
      },
      calendarDayOverrides as unknown as CalendarDayOverrideRecord[],
      calendarBlocks
    );
  }, [todayIso, userSection, user.departmentId, user.semester, calendarDayOverrides, calendarBlocks]);

  const todayCode = todayResolution.effectiveDay || DAY_CODES[new Date().getDay()];
  const todayDisplayLabel = todayResolution.badge
    ? `${todayResolution.calendarDay} (${todayResolution.badge})`
    : todayResolution.calendarDay;

  // Personalized today's classes respecting Saturday rules, overrides, and holidays
  const myTodayClasses = useMemo(() => {
    if (!todayResolution.isWorking || !todayResolution.effectiveDay) return [];
    let scoped = entries.filter((e) => e.dayOfWeek === todayResolution.effectiveDay);
    if (isFaculty && userFaculty) {
      scoped = scoped.filter((e) => e.facultyId === userFaculty.id);
    } else if (!isAdmin) {
      const targetSecId = user.sectionId || reference.sections[0]?.id;
      scoped = scoped.filter(
        (e) => e.sectionId === targetSecId && (!e.labBatch || !user.labBatch || e.labBatch === user.labBatch)
      );
    }
    return [...scoped].sort((a, b) => a.slotIndex - b.slotIndex);
  }, [entries, todayResolution, isFaculty, userFaculty, isAdmin, user.sectionId, user.labBatch, reference.sections]);

  const currentClass = myTodayClasses.find(
    (c) => !c.isCancelled && nowMin >= parseMinutes(c.startTime) && nowMin < parseMinutes(c.endTime)
  );
  const nextClass = myTodayClasses.find((c) => !c.isCancelled && parseMinutes(c.startTime) > nowMin) || null;
  const minsUntilNext = nextClass ? parseMinutes(nextClass.startTime) - nowMin : null;

  const submitQuickRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqTitle.trim() || !reqDesc.trim()) return;
    setReqSubmitting(true);
    setReqFeedback(null);
    try {
      await apiFetch('/api/change-requests', {
        method: 'POST',
        body: JSON.stringify({ requestType: reqType, title: reqTitle.trim(), description: reqDesc.trim() }),
      });
      setReqFeedback('Request submitted and logged for departmental review.');
      setReqTitle('');
      setReqDesc('');
      const updated = await apiFetch<ChangeRequestItem[]>('/api/change-requests');
      setChangeRequests(updated);
      setTimeout(() => {
        setShowQuickReq(false);
        setReqFeedback(null);
      }, 1000);
    } catch (err) {
      setReqFeedback(err instanceof Error ? err.message : 'Unable to submit request.');
    } finally {
      setReqSubmitting(false);
    }
  };

  // =========================================================================
  // ADMIN CONTROL CENTER DASHBOARD (SUPER_ADMIN / COLLEGE_ADMIN / DEPT_ADMIN)
  // =========================================================================
  if (isAdmin) {
    return (
      <div className="space-y-6">
        {/* Welcome & Quick Actions Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {user.role.replace('_', ' ')} · Academic Year {user.academicYear || '2026-27'} · {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              VVCE Scheduling Control Center
            </h1>
          </div>
          {/* Quick Actions Row */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('scheduler')}
              className="vvce-primary-btn inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Generate Timetable
            </button>
            <button
              type="button"
              onClick={() => (onOpenCreateAccount ? onOpenCreateAccount() : onNavigate('users'))}
              className="vvce-pressable inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Add User
            </button>
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="vvce-pressable inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              Publish Notice
            </button>
            <button
              type="button"
              onClick={() => onNavigate('requests')}
              className="vvce-pressable inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <GitPullRequest className="w-3.5 h-3.5" />
              Approve Requests
            </button>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="vvce-pressable inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export
            </button>
          </div>
        </div>

        {/* KPI Grid */}
        {loadingAnalytics || !analytics ? (
          <SkeletonCards count={4} />
        ) : (
          <>
            <StaggerGrid className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Total Students (Sections)', value: analytics.kpis.totalStudents, meta: `${analytics.kpis.sections} active sections · ${analytics.kpis.departments} depts` },
                { label: 'Faculty & Workload', value: analytics.kpis.totalFaculty, meta: analytics.kpis.workloadWarnings > 0 ? `${analytics.kpis.workloadWarnings} overload warning(s)` : 'All within max limits', alert: analytics.kpis.workloadWarnings > 0 },
                { label: 'Scheduled Weekly Slots', value: analytics.kpis.scheduledClasses, meta: `${analytics.kpis.roomsInUse} rooms utilized · ${analytics.kpis.unassignedSubjects} unassigned` },
                { label: 'Conflicts & Approvals', value: analytics.kpis.timetableConflicts, meta: `${analytics.kpis.pendingChangeRequests} pending change requests`, alert: analytics.kpis.timetableConflicts > 0 },
              ].map((kpi) => (
                <MotionCard
                  key={kpi.label}
                  interactive
                  className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5"
                >
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{kpi.label}</p>
                  <p className={`mt-2 text-2xl font-bold font-mono tabular-nums ${kpi.alert ? 'text-amber-700 dark:text-amber-400' : 'text-slate-900 dark:text-white'}`}>
                    <AnimatedNumber value={kpi.value} />
                  </p>
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{kpi.meta}</p>
                </MotionCard>
              ))}
            </StaggerGrid>

            {/* Faculty Room Allocation Analytics Strip */}
            {facultyRoomAnalytics && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <div className="flex items-center gap-2.5">
                    <DoorOpen className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Faculty Room Allocation Overview
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Live faculty room inventory, occupancy, and unassigned faculty count
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('faculty_rooms')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer self-start sm:self-auto"
                  >
                    Open Faculty Room Allocation
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3">
                    <div className="text-slate-500">Total Rooms</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {facultyRoomAnalytics.totalRooms}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3">
                    <div className="text-slate-500">Occupied</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[#0F294A] dark:text-amber-400">
                      {facultyRoomAnalytics.occupiedRooms}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3">
                    <div className="text-slate-500">Vacant</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                      {facultyRoomAnalytics.vacantRooms}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3">
                    <div className="text-slate-500">Unavailable</div>
                    <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {facultyRoomAnalytics.unavailableRooms}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 col-span-2 sm:col-span-1">
                    <div className="text-slate-500">Unassigned Faculty</div>
                    <div
                      className={`mt-1 text-lg font-bold font-mono tabular-nums ${
                        facultyRoomAnalytics.unassignedFacultyCount > 0
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {facultyRoomAnalytics.unassignedFacultyCount}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Charts Row */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Faculty Workload Distribution</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Allocated weekly hours vs configured maximum capacity</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('faculty')}
                    className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Workload Intelligence
                  </button>
                </div>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.facultyWorkloadChart} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} angle={-12} textAnchor="end" height={46} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="allocated" name="Scheduled Hrs" fill="#0F294A" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="max" name="Max Hrs" fill="#C88A1E" radius={[4, 4, 0, 0]} opacity={0.45} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Classroom &amp; Lab Utilization (%)</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Weekly occupancy across VVCE classrooms and computer labs</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('rooms')}
                    className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Room Finder
                  </button>
                </div>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.roomUtilizationChart} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                      <XAxis dataKey="room" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} unit="%" />
                      <Tooltip />
                      <Bar dataKey="utilization" name="Utilization %" fill="#1A3F6E" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Alerts Needing Attention & Recent Audit Activity */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-600" />
                    Alerts Needing Attention
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('conflicts')}
                    className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Conflict Center
                  </button>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('conflicts')}
                    className="w-full text-left rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Timetable Clashes
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {analytics.kpis.timetableConflicts > 0
                          ? `${analytics.kpis.timetableConflicts} active clash(es) ready for one-click fix`
                          : 'Zero active clashes across published timetables'}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-mono font-bold px-2 py-0.5 rounded ${
                        analytics.kpis.timetableConflicts > 0
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                      }`}
                    >
                      {analytics.kpis.timetableConflicts}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('requests')}
                    className="w-full text-left rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Pending Approval Requests
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {changeRequests.filter((r) => isPendingStatus(r.status)).length} change request(s) awaiting review
                      </div>
                    </div>
                    <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      {changeRequests.filter((r) => isPendingStatus(r.status)).length}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('faculty')}
                    className="w-full text-left rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Overloaded Faculty &amp; Unassigned Subjects
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {analytics.kpis.workloadWarnings} overloaded faculty · {analytics.kpis.unassignedSubjects} unassigned subject(s)
                      </div>
                    </div>
                    <span
                      className={`text-xs font-mono font-bold px-2 py-0.5 rounded ${
                        analytics.kpis.workloadWarnings > 0
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {analytics.kpis.workloadWarnings}
                    </span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <History className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    Recent Activity (Audit Log)
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('audit')}
                    className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Full Audit Log
                  </button>
                </div>
                {recentAudit.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No recent audit entries yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                    {recentAudit.map((item) => (
                      <div key={item.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {item.summary}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {item.action.replace(/_/g, ' ')} · {item.actorEmail}
                          </div>
                        </div>
                        <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap shrink-0">
                          {new Date(item.createdAt).toLocaleTimeString('en-IN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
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
  }

  // =========================================================================
  // FACULTY DASHBOARD
  // =========================================================================
  if (isFaculty) {
    const myWeeklyEntries = userFaculty
      ? entries.filter((e) => e.facultyId === userFaculty.id && !e.isCancelled)
      : [];
    const totalWeeklyHours = myWeeklyEntries.reduce((s, e) => s + e.durationSlots, 0);
    const maxHours = userFaculty?.maxWeeklyHours || 16;
    const mySections = Array.from(new Set(myWeeklyEntries.map((e) => `${e.departmentCode} Sem ${e.semester}-${e.sectionName}`)));

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {userFaculty?.designation || 'Faculty'} · {userDept?.name || 'VVCE Mysuru'} · {todayCode}
              {userFaculty?.assignedRoom
                ? ` · Room ${userFaculty.assignedRoom.roomNumber} (${userFaculty.assignedRoom.building}, ${userFaculty.assignedRoom.floor})`
                : ''}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              {getGreeting()}, {user.fullName}
            </h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigate('events')}
              className="vvce-pressable inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-4 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Create / Manage Event
            </button>
            <button
              type="button"
              onClick={() => onNavigate('requests')}
              className="vvce-pressable inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <GitPullRequest className="w-3.5 h-3.5" />
              Request Inbox
            </button>
            <button
              type="button"
              onClick={() => onNavigate('claims')}
              className="vvce-pressable inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Award className="w-3.5 h-3.5" />
              Event Claims ({eventClaims.length})
            </button>
            <button
              type="button"
              onClick={() => setShowQuickReq(true)}
              className="vvce-pressable inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              Substitution / Leave
            </button>
          </div>
        </div>

        <StaggerGrid className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <MotionCard interactive className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <p className="text-xs text-slate-500 dark:text-slate-400">Weekly Teaching Load</p>
            <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              <AnimatedNumber value={totalWeeklyHours} /> / {maxHours} hrs
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {Math.max(0, maxHours - totalWeeklyHours)} hrs remaining capacity
            </p>
          </MotionCard>
          <MotionCard interactive className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <p className="text-xs text-slate-500 dark:text-slate-400">Classes Today ({todayCode})</p>
            <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              <AnimatedNumber value={myTodayClasses.length} />
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {nextClass ? `Next: ${nextClass.startTime} (${nextClass.roomNumber})` : 'No remaining sessions'}
            </p>
          </MotionCard>
          <MotionCard interactive className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <p className="text-xs text-slate-500 dark:text-slate-400">Assigned Sections</p>
            <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              <AnimatedNumber value={mySections.length} />
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">
              {mySections.join(', ') || 'None assigned'}
            </p>
          </MotionCard>
          <MotionCard interactive>
            <button
              type="button"
              onClick={() => onNavigate('requests')}
              className="w-full h-full vvce-card-interactive text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 cursor-pointer"
            >
              <p className="text-xs text-slate-500 dark:text-slate-400">Pending Requests</p>
              <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                <AnimatedNumber value={changeRequests.filter((r) => isPendingStatus(r.status)).length} />
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Open in Request Inbox</p>
            </button>
          </MotionCard>
        </StaggerGrid>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Today&apos;s Teaching Schedule ({todayDisplayLabel})
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('timetable')}
                className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
              >
                Full Weekly Timetable
              </button>
            </div>
            {myTodayClasses.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">
                {!todayResolution.isWorking
                  ? todayResolution.note || todayResolution.badge || 'Non-working day.'
                  : 'No lectures or labs scheduled for you today.'}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {myTodayClasses.map((cls) => (
                  <div key={cls.id} className="py-3.5 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">{cls.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {cls.departmentCode} Sem {cls.semester}-{cls.sectionName} · {cls.entryType} · Room {cls.roomNumber}
                      </p>
                    </div>
                    <span className="font-mono tabular-nums text-xs font-medium text-slate-700 dark:text-slate-300 shrink-0">
                      {cls.startTime} – {cls.endTime}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">Official Updates &amp; Notices</h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {notifications.slice(0, 4).map((n) => (
                <div key={n.id} className="py-3 first:pt-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-white">{n.title}</p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">{n.message}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {showQuickReq && (
          <QuickRequestModal
            isCR={false}
            reqType={reqType}
            setReqType={setReqType}
            reqTitle={reqTitle}
            setReqTitle={setReqTitle}
            reqDesc={reqDesc}
            setReqDesc={setReqDesc}
            submitting={reqSubmitting}
            feedback={reqFeedback}
            onClose={() => setShowQuickReq(false)}
            onSubmit={submitQuickRequest}
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // STUDENT & CLASS REPRESENTATIVE (CR) PERSONALIZED DASHBOARD
  // =========================================================================
  const upcomingFeatured = events.slice(0, 4);

  return (
    <div className="space-y-6">
      {/* Personalized Welcome Header */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              {user.prn && <span className="font-mono font-medium text-[#0F294A] dark:text-amber-400">{user.prn}</span>}
              {user.prn && <span aria-hidden="true">·</span>}
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {[
                  userDept?.code || userSection?.departmentCode || 'VVCE',
                  userSection?.semester || user.semester ? `Sem ${userSection?.semester ?? user.semester}` : null,
                  userSection?.name ? `Sec ${userSection.name}` : null,
                  user.labBatch ? `Batch ${user.labBatch}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {userSection && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Timing Group {userSection.timingGroup}</span>
                </>
              )}
            </div>
            <h1 className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              {getGreeting()}, {user.fullName}
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · Academic Year {user.academicYear || '2026-27'}
              {todayResolution.badge ? ` · ${todayResolution.badge}` : ''}
            </p>
            {!user.labBatch && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1 text-[11px] font-medium text-amber-900 dark:text-amber-200">
                Your lab batch is not assigned. Contact your class teacher.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isCR ? (
              <button
                type="button"
                onClick={() => setShowQuickReq(true)}
                className="vvce-pressable inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-4 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Report Timetable Issue
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('requests')}
                className="vvce-pressable inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-4 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <GitPullRequest className="w-3.5 h-3.5" />
                Submit Request
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('assistant')}
              className="vvce-pressable inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 px-3.5 py-2 text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <Bot className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
              Ask Campus AI
            </button>
          </div>
        </div>

        {/* Simplified Student Quick Actions Strip */}
        <StaggerGrid
          staggerDelay={0.035}
          className="mt-5 pt-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5"
        >
          {[
            { label: 'My Timetable', icon: CalendarClock, target: 'timetable' as NavSection },
            { label: 'Faculty & Rooms', icon: Clock, target: 'freetime' as NavSection },
            { label: 'Event Claims', icon: Award, target: 'claims' as NavSection },
            { label: 'Personal Calendar', icon: Calendar, target: 'calendar' as NavSection },
            { label: 'Change Requests', icon: GitPullRequest, target: 'requests' as NavSection },
            { label: 'Ask Campus AI', icon: Bot, target: 'assistant' as NavSection },
          ].map((qa) => (
            <MotionCard key={qa.label} interactive>
              <button
                type="button"
                onClick={() => onNavigate(qa.target)}
                className="w-full vvce-card-interactive flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-[#0F294A] dark:hover:border-amber-400 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
              >
                <qa.icon className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0" />
                <span className="truncate">{qa.label}</span>
              </button>
            </MotionCard>
          ))}
        </StaggerGrid>
      </div>

      {/* Main Focal Area: Today's Live Schedule + Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-6">
          {/* Current / Next Class Spotlight */}
          <StaggerGrid className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <MotionCard interactive className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Current Session ({todayDisplayLabel})</p>
              {currentClass ? (
                <>
                  <h2 className="mt-2 text-base font-bold text-slate-900 dark:text-white">{currentClass.title}</h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {currentClass.facultyName} · Room {currentClass.roomNumber}
                  </p>
                  <p className="mt-2 font-mono tabular-nums text-xs font-medium text-[#0F294A] dark:text-amber-400">
                    {currentClass.startTime} – {currentClass.endTime} · {currentClass.entryType}
                  </p>
                </>
              ) : (
                <>
                  <h2 className="mt-2 text-base font-semibold text-slate-800 dark:text-slate-200">
                    {!todayResolution.isWorking
                      ? todayResolution.badge || 'Non-working day'
                      : 'No active class right now'}
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {!todayResolution.isWorking
                      ? todayResolution.note || 'No regular classes scheduled today.'
                      : 'Between periods, break window, or outside college hours.'}
                  </p>
                </>
              )}
            </MotionCard>

            <MotionCard interactive className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Up Next</p>
                {minsUntilNext !== null && minsUntilNext > 0 && (
                  <span className="font-mono tabular-nums text-xs font-semibold text-amber-700 dark:text-amber-400">
                    In {minsUntilNext >= 60 ? `${Math.floor(minsUntilNext / 60)}h ${minsUntilNext % 60}m` : `${minsUntilNext} min`}
                  </span>
                )}
              </div>
              {nextClass ? (
                <>
                  <h2 className="mt-2 text-base font-bold text-slate-900 dark:text-white">{nextClass.title}</h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {nextClass.facultyName} · Room {nextClass.roomNumber}
                  </p>
                  <p className="mt-2 font-mono tabular-nums text-xs font-medium text-slate-600 dark:text-slate-400">
                    {nextClass.startTime} – {nextClass.endTime} · {nextClass.entryType}
                  </p>
                </>
              ) : (
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                  {!todayResolution.isWorking
                    ? todayResolution.note || 'Enjoy your holiday — no classes today.'
                    : `All classes for ${todayCode} are complete.`}
                </p>
              )}
            </MotionCard>
          </StaggerGrid>

          {/* Today's Full Period List */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Today&apos;s Schedule — {todayDisplayLabel}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Personalized for {userSection ? `Sem ${userSection.semester} Section ${userSection.name}` : 'your batch'}
                  {user.labBatch ? ` · Lab Batch ${user.labBatch}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('timetable')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
              >
                Full Timetable <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {myTodayClasses.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                {!todayResolution.isWorking
                  ? todayResolution.note || todayResolution.badge || 'No regular classes today.'
                  : `No classes scheduled for ${todayCode}.`}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {myTodayClasses.map((cls) => (
                  <div key={cls.id} className="py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className={`text-sm font-semibold truncate ${cls.isCancelled ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'}`}>
                        {cls.title}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                        {cls.entryType.replace('_', ' ')} · {cls.facultyName} · Room {cls.roomNumber}
                        {cls.labBatch ? ` · Batch ${cls.labBatch}` : ''}
                      </p>
                      {cls.substitutionReason && (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{cls.substitutionReason}</p>
                      )}
                    </div>
                    <span className="font-mono tabular-nums text-xs font-medium text-slate-700 dark:text-slate-300 shrink-0">
                      {cls.startTime}–{cls.endTime}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* CR Auditable Requests Section */}
          {isCR && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Class Representative Submissions</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    All CR error reports and schedule change requests are auditable and require department admin approval.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('requests')}
                  className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                >
                  View all
                </button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {changeRequests.slice(0, 3).map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{r.title}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">{r.requestType.replace('_', ' ')}</p>
                    </div>
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300 shrink-0">{r.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Quiet Study Tip + Event Claims + Upcoming Campus Events + Notifications */}
        <div className="lg:col-span-4 space-y-6">
          {/* Library-Full Tip Card pointing to Free Study Rooms */}
          <div className="vvce-card rounded-xl border border-amber-200 dark:border-amber-900/60 bg-gradient-to-br from-amber-50/90 to-white dark:from-amber-950/30 dark:to-[#111C2E] p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-400">
                Library Full? Quiet Study Tip
              </span>
              <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                Live Availability
              </span>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              Need a quiet desk for self-study or exam prep? Check open VVCE study rooms and empty classrooms with live &quot;free until&quot; times — exam halls are excluded automatically on exam days.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('study_rooms')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
            >
              Find Free Study Rooms <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Event Participation Claims Summary */}
          <div className="vvce-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Event Participation Claims</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('claims')}
                className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
              >
                Dashboard
              </button>
            </div>
            {eventClaims.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No event participation claims submitted yet. Submit proof of workshops, hackathons, or competitions for faculty verification.
              </p>
            ) : (
              <div className="space-y-1.5 text-xs">
                <p className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-white">
                  {eventClaims.length} claim(s)
                </p>
                <p className="text-slate-500 dark:text-slate-400">
                  Latest: <strong className="text-slate-800 dark:text-slate-200">{eventClaims[0].eventName}</strong> ({eventClaims[0].status.replace(/_/g, ' ').toLowerCase()})
                </p>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Upcoming Campus Life</h2>
              <button
                type="button"
                onClick={() => onNavigate('events')}
                className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
              >
                Explore all
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {upcomingFeatured.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onNavigate('events')}
                  className="w-full py-3 first:pt-0 last:pb-0 text-left hover:opacity-80 transition-opacity cursor-pointer"
                >
                  <p className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                    {ev.category.replace('_', ' ')} · {ev.eventDate}
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white line-clamp-1">
                    {ev.title}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                    {ev.startTime} · {ev.venue}
                  </p>
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent Alerts &amp; Notices</h2>
              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                className="text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
              >
                Notification Center
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {notifications.slice(0, 4).map((n) => (
                <div key={n.id} className="py-3 first:pt-0 last:pb-0">
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {n.category.replace('_', ' ')} · {n.priority}
                  </p>
                  <p className="mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">{n.title}</p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">{n.message}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {showQuickReq && (
        <QuickRequestModal
          isCR={isCR}
          reqType={reqType}
          setReqType={setReqType}
          reqTitle={reqTitle}
          setReqTitle={setReqTitle}
          reqDesc={reqDesc}
          setReqDesc={setReqDesc}
          submitting={reqSubmitting}
          feedback={reqFeedback}
          onClose={() => setShowQuickReq(false)}
          onSubmit={submitQuickRequest}
        />
      )}
    </div>
  );
};

const QuickRequestModal: React.FC<{
  isCR: boolean;
  reqType: string;
  setReqType: (v: string) => void;
  reqTitle: string;
  setReqTitle: (v: string) => void;
  reqDesc: string;
  setReqDesc: (v: string) => void;
  submitting: boolean;
  feedback: string | null;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}> = ({ isCR, reqType, setReqType, reqTitle, setReqTitle, reqDesc, setReqDesc, submitting, feedback, onClose, onSubmit }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
    <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl">
      <h3 className="text-base font-bold text-slate-900 dark:text-white">
        {isCR ? 'Submit Auditable CR Request' : 'Submit Faculty Schedule / Leave Request'}
      </h3>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        {isCR
          ? 'CR submissions do not directly modify published timetables; they are routed to your Department Admin.'
          : 'Submit substitution, availability, or leave requests for departmental scheduling approval.'}
      </p>
      <form onSubmit={onSubmit} className="mt-4 space-y-3.5">
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Request Type</label>
          <select
            value={reqType}
            onChange={(e) => setReqType(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white"
          >
            {isCR ? (
              <>
                <option value="ERROR_REPORT">Timetable Error Report</option>
                <option value="ROOM_MISMATCH">Incorrect Faculty / Room Assignment</option>
                <option value="TIMETABLE_CHANGE">Class Reschedule Request</option>
                <option value="EVENT_INFO">Class Event Information Request</option>
              </>
            ) : (
              <>
                <option value="SUBSTITUTION">Faculty Substitution Request</option>
                <option value="LEAVE_REQUEST">Leave / Unavailability Notice</option>
                <option value="TIMETABLE_CHANGE">Slot Swap / Change Request</option>
              </>
            )}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Summary Title</label>
          <input
            type="text"
            required
            value={reqTitle}
            onChange={(e) => setReqTitle(e.target.value)}
            placeholder="e.g., Thursday 11:30 AM Room Projector Issue"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Details &amp; Proposed Change</label>
          <textarea
            rows={3}
            required
            value={reqDesc}
            onChange={(e) => setReqDesc(e.target.value)}
            placeholder="Describe day, period, room, or preferred substitute..."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white"
          />
        </div>
        {feedback && <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">{feedback}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#1A3F6E] rounded-lg cursor-pointer disabled:opacity-60"
          >
            {submitting ? 'Submitting...' : 'Submit Request'}
          </button>
        </div>
      </form>
    </div>
  </div>
);
