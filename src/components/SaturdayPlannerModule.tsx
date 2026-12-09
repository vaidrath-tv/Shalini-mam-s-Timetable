import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { can } from '../lib/permissions';
import type { AuthUser, CalendarDayOverride, ReferenceData } from '../types';
import type {
  EffectiveDayResolution,
  SaturdayClashCheckResult,
  SaturdayClashItem,
  WeekdayCode,
  WeekdayLossSuggestion,
} from '../lib/calendarRules';

interface SaturdayPlannerItem {
  date: string;
  ordinal: number;
  isFirstSaturday: boolean;
  overrides: CalendarDayOverride[];
  collegeResolution: EffectiveDayResolution;
  suggestionsBySemester: Record<string, WeekdayLossSuggestion>;
}

interface PlannerMonthBucket {
  monthKey: string;
  monthLabel: string;
  saturdays: SaturdayPlannerItem[];
}

interface LegacySatEntry {
  id: number;
  departmentId: number;
  departmentCode: string;
  semester: number;
  sectionId: number;
  sectionName: string;
  startTime: string;
  endTime: string;
  title: string;
  entryType: string;
  facultyName: string;
  roomNumber: string;
}

interface PlannerResponse {
  academicYear: string;
  startDate: string;
  endDate: string;
  canEdit: boolean;
  activeSemesters: number[];
  departments: Array<{ id: number; code: string; name: string }>;
  months: PlannerMonthBucket[];
  legacySatEntries: LegacySatEntry[];
}

interface Props {
  user: AuthUser;
  reference: ReferenceData;
  onRefresh?: () => void;
}

const WEEKDAYS: WeekdayCode[] = ['MON', 'TUE', 'WED', 'THU', 'FRI'];

const ORDINAL_LABELS = ['', '1st Sat', '2nd Sat', '3rd Sat', '4th Sat', '5th Sat'];

function formatHumanDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const SaturdayPlannerModule: React.FC<Props> = ({ user, reference, onRefresh }) => {
  const canEdit = can(user, 'manageSaturdayPlanner');
  const [academicYear, setAcademicYear] = useState('2025-26');
  const [loading, setLoading] = useState(true);
  const [planner, setPlanner] = useState<PlannerResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Expanded editor state for one Saturday at a time
  const [editingDate, setEditingDate] = useState<string | null>(null);
  const [mode, setMode] = useState<'COLLEGE_UNIFORM' | 'PER_SEMESTER'>('COLLEGE_UNIFORM');
  const [uniformDay, setUniformDay] = useState<WeekdayCode>('WED');
  const [semesterMap, setSemesterMap] = useState<Record<number, WeekdayCode | ''>>({});
  const [deptOverrideEnabled, setDeptOverrideEnabled] = useState(false);
  const [deptOverrideId, setDeptOverrideId] = useState<number>(reference.departments[0]?.id || 0);
  const [deptOverrideDay, setDeptOverrideDay] = useState<WeekdayCode>('MON');
  const [reason, setReason] = useState('');

  // Clash check state
  const [clashes, setClashes] = useState<SaturdayClashItem[]>([]);
  const [safestUniformDay, setSafestUniformDay] = useState<WeekdayCode | null>(null);
  const [safestMappingNote, setSafestMappingNote] = useState<string | null>(null);
  const [clashChecked, setClashChecked] = useState(false);

  const loadPlanner = async (ay = academicYear) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<PlannerResponse>(
        `/api/calendar/saturday-planner?academicYear=${encodeURIComponent(ay)}`
      );
      setPlanner(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Unable to load Saturday Planner.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPlanner(academicYear);
  }, [academicYear]);

  // Summarize upcoming / latest Saturday suggestions for the top strip
  const topSuggestions = useMemo(() => {
    if (!planner) return null;
    const todayIso = new Date().toISOString().slice(0, 10);
    const allSats = planner.months.flatMap((m) => m.saturdays);
    const nextSat = allSats.find((s) => s.date >= todayIso) || allSats[allSats.length - 1] || null;
    return nextSat?.suggestionsBySemester || null;
  }, [planner]);

  const deptCodeById = useMemo(() => {
    const map = new Map<number, string>();
    for (const d of planner?.departments || reference.departments) {
      map.set(d.id, d.code);
    }
    return map;
  }, [planner, reference.departments]);

  const openEditorForDate = (sat: SaturdayPlannerItem) => {
    if (editingDate === sat.date) {
      setEditingDate(null);
      return;
    }
    setEditingDate(sat.date);
    setClashes([]);
    setSafestUniformDay(null);
    setSafestMappingNote(null);
    setClashChecked(false);

    const collegeOv = sat.overrides.find((o) => o.scope === 'COLLEGE');
    const semOvs = sat.overrides.filter((o) => o.scope === 'SEMESTER' && o.kind === 'WORKING_AS');
    const deptOv = sat.overrides.find((o) => o.scope === 'DEPARTMENT' && o.kind === 'WORKING_AS');
    const sems = planner?.activeSemesters?.length ? planner.activeSemesters : [1, 3, 5, 7];

    if (semOvs.length > 0) {
      setMode('PER_SEMESTER');
      const map: Record<number, WeekdayCode | ''> = {};
      for (const sem of sems) {
        const found = semOvs.find((o) => o.semester === sem);
        const suggested = sat.suggestionsBySemester[String(sem)]?.suggestedDay || 'MON';
        map[sem] = (found?.followsDay as WeekdayCode) || suggested;
      }
      setSemesterMap(map);
      setReason(semOvs[0]?.reason || 'Compensatory working Saturday');
    } else {
      setMode('COLLEGE_UNIFORM');
      const defaultSuggested =
        sat.suggestionsBySemester[String(sems[0] || 1)]?.suggestedDay || 'WED';
      setUniformDay(
        (collegeOv?.kind === 'WORKING_AS' && (collegeOv.followsDay as WeekdayCode)) ||
          defaultSuggested
      );
      const map: Record<number, WeekdayCode | ''> = {};
      for (const sem of sems) {
        map[sem] = sat.suggestionsBySemester[String(sem)]?.suggestedDay || 'MON';
      }
      setSemesterMap(map);
      setReason(collegeOv?.reason || 'Compensatory working Saturday');
    }

    if (deptOv && deptOv.departmentId) {
      setDeptOverrideEnabled(true);
      setDeptOverrideId(deptOv.departmentId);
      setDeptOverrideDay((deptOv.followsDay as WeekdayCode) || 'MON');
    } else {
      setDeptOverrideEnabled(false);
    }
  };

  const handleAutoFillFirstSaturdays = async () => {
    setBusyAction('autofill');
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        academicYear: string;
        totalFirstSaturdays: number;
        createdCount: number;
        updatedCount: number;
        skippedCount: number;
      }>('/api/calendar/day-overrides/auto-fill', {
        method: 'POST',
        body: JSON.stringify({ academicYear }),
      });
      setNotice(
        `1st Saturday fixed holidays synced for ${res.academicYear}: ${res.createdCount} added, ${res.updatedCount} updated, ${res.skippedCount} preserved.`
      );
      await loadPlanner(academicYear);
      onRefresh?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Auto-fill failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetHoliday = async (date: string, label: string) => {
    setBusyAction(`holiday-${date}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ date: string; notificationsSent: number }>(
        '/api/calendar/day-overrides',
        {
          method: 'PUT',
          body: JSON.stringify({
            academicYear,
            date,
            replaceDate: true,
            entries: [
              {
                kind: 'HOLIDAY',
                scope: 'COLLEGE',
                reason: label,
              },
            ],
          }),
        }
      );
      setNotice(
        `Marked ${res.date} as Holiday (${label}) and notified campus (${res.notificationsSent} alert(s)).`
      );
      if (editingDate === date) setEditingDate(null);
      await loadPlanner(academicYear);
      onRefresh?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to mark Saturday as holiday.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearDateOverrides = async (sat: SaturdayPlannerItem) => {
    setBusyAction(`clear-${sat.date}`);
    setError(null);
    setNotice(null);
    try {
      for (const ov of sat.overrides) {
        await apiFetch(`/api/calendar/day-overrides/${ov.id}`, { method: 'DELETE' });
      }
      setNotice(`Cleared overrides for ${sat.date}.`);
      await loadPlanner(academicYear);
      onRefresh?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to clear override.');
    } finally {
      setBusyAction(null);
    }
  };

  const buildDraftEntries = () => {
    const list: Array<{
      kind: 'WORKING_AS';
      followsDay: WeekdayCode;
      scope: 'COLLEGE' | 'SEMESTER' | 'DEPARTMENT';
      semester?: number | null;
      departmentId?: number | null;
      reason: string;
    }> = [];

    const trimmedReason = reason.trim() || 'Compensatory working Saturday';

    if (mode === 'COLLEGE_UNIFORM') {
      list.push({
        kind: 'WORKING_AS',
        followsDay: uniformDay,
        scope: 'COLLEGE',
        reason: trimmedReason,
      });
    } else {
      for (const sem of planner?.activeSemesters || []) {
        const chosen = semesterMap[sem];
        if (chosen) {
          list.push({
            kind: 'WORKING_AS',
            followsDay: chosen,
            scope: 'SEMESTER',
            semester: sem,
            reason: trimmedReason,
          });
        }
      }
    }

    if (deptOverrideEnabled && deptOverrideId) {
      list.push({
        kind: 'WORKING_AS',
        followsDay: deptOverrideDay,
        scope: 'DEPARTMENT',
        departmentId: deptOverrideId,
        reason: trimmedReason,
      });
    }

    return list;
  };

  const handleCheckClashes = async (date: string) => {
    setBusyAction(`check-${date}`);
    setError(null);
    try {
      const entries = buildDraftEntries();
      const res = await apiFetch<SaturdayClashCheckResult>(
        '/api/calendar/day-overrides/check-clashes',
        {
          method: 'POST',
          body: JSON.stringify({ date, entries }),
        }
      );
      setClashes(res.clashes || []);
      setSafestUniformDay(res.safestUniformDay || 'MON');
      setSafestMappingNote(res.safestMappingNote || null);
      setClashChecked(true);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Clash check failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveWorkingSaturday = async (date: string, allowClashes = false) => {
    setBusyAction(`save-${date}`);
    setError(null);
    setNotice(null);
    try {
      const entries = buildDraftEntries();
      if (entries.length === 0) {
        setError('Choose at least one weekday mapping before saving.');
        setBusyAction(null);
        return;
      }
      const res = await apiFetch<{
        date: string;
        saved: CalendarDayOverride[];
        notificationsSent: number;
      }>('/api/calendar/day-overrides', {
        method: 'PUT',
        body: JSON.stringify({
          academicYear,
          date,
          replaceDate: true,
          allowClashes,
          entries,
        }),
      });
      setNotice(
        `Saved ${res.saved.length} working Saturday rule(s) for ${res.date} and sent ${res.notificationsSent} notification(s).`
      );
      setEditingDate(null);
      setClashes([]);
      setSafestMappingNote(null);
      setClashChecked(false);
      await loadPlanner(academicYear);
      onRefresh?.();
    } catch (e: unknown) {
      const errObj = e as Error & { payload?: { clashResult?: SaturdayClashCheckResult } };
      setError(errObj instanceof Error ? errObj.message : 'Failed to save Saturday schedule.');
      if (errObj?.payload?.clashResult) {
        setClashes(errObj.payload.clashResult.clashes || []);
        setSafestUniformDay(errObj.payload.clashResult.safestUniformDay || 'MON');
        setSafestMappingNote(errObj.payload.clashResult.safestMappingNote || null);
        setClashChecked(true);
      } else {
        await handleCheckClashes(date);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteLegacySatEntry = async (entryId: number) => {
    setBusyAction(`legacy-${entryId}`);
    setError(null);
    try {
      await apiFetch(`/api/timetable/entries/${entryId}`, { method: 'DELETE' });
      setNotice(`Removed legacy Saturday entry #${entryId}.`);
      await loadPlanner(academicYear);
      onRefresh?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to remove legacy Saturday entry.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header banner */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F294A] text-white">
                <Calendar className="h-4 w-4" />
              </span>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                VVCE Saturday Planner
              </h2>
              {!canEdit && (
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  View Only
                </span>
              )}
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Regular classes run Monday–Friday. 1st Saturday of every month is a fixed holiday; plan
              an optional 2nd monthly holiday and map working Saturdays to a Mon–Fri timetable with
              automatic cross-semester faculty &amp; room clash detection.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="2024-25">AY 2024-25</option>
              <option value="2025-26">AY 2025-26</option>
              <option value="2026-27">AY 2026-27</option>
            </select>

            {canEdit && (
              <button
                type="button"
                onClick={handleAutoFillFirstSaturdays}
                disabled={busyAction === 'autofill'}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F294A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#173a67] disabled:opacity-50"
              >
                {busyAction === 'autofill' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                Auto-Fill 1st Saturdays as Holiday
              </button>
            )}
          </div>
        </div>

        {/* Weekday-loss suggestions strip */}
        {planner && topSuggestions && planner.activeSemesters.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {planner.activeSemesters.map((sem) => {
              const s = topSuggestions[String(sem)];
              if (!s) return null;
              return (
                <div
                  key={sem}
                  className="rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs dark:border-indigo-900/50 dark:bg-indigo-950/30"
                >
                  <div className="flex items-center justify-between font-semibold text-indigo-900 dark:text-indigo-200">
                    <span>Semester {sem} Suggestion</span>
                    <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {s.suggestedDay}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-indigo-700 dark:text-indigo-300">
                    {s.explanation}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          <Loader2 className="h-5 w-5 animate-spin" />
          Loading Saturday calendar…
        </div>
      ) : (
        <>
          {/* Month-wise Saturday schedule */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(planner?.months || []).map((m) => {
              const holidayCount = m.saturdays.filter(
                (it) =>
                  it.isFirstSaturday ||
                  it.overrides.some((o) => o.kind === 'HOLIDAY')
              ).length;

              return (
                <div
                  key={m.monthKey}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5 dark:border-slate-800">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">{m.monthLabel}</h3>
                    <span className="text-[11px] font-medium text-slate-500">
                      {holidayCount} holiday{holidayCount === 1 ? '' : 's'} / {m.saturdays.length} Sat
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {m.saturdays.map((sat) => {
                      const isExpanded = editingDate === sat.date;
                      const workingOvs = sat.overrides.filter((o) => o.kind === 'WORKING_AS');
                      const holidayOv = sat.overrides.find((o) => o.kind === 'HOLIDAY');
                      const statusType =
                        workingOvs.length > 0
                          ? 'WORKING'
                          : holidayOv || sat.isFirstSaturday
                            ? 'HOLIDAY'
                            : 'OFF';

                      return (
                        <div
                          key={sat.date}
                          className={`rounded-xl border p-3 transition ${
                            statusType === 'WORKING'
                              ? 'border-teal-200 bg-teal-50/40 dark:border-teal-800/60 dark:bg-teal-950/20'
                              : statusType === 'HOLIDAY'
                                ? 'border-amber-200 bg-amber-50/40 dark:border-amber-800/50 dark:bg-amber-950/20'
                                : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-800/30'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-bold text-slate-900 dark:text-white">
                                  {formatHumanDate(sat.date)}
                                </span>
                                <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                  {ORDINAL_LABELS[sat.ordinal] || `${sat.ordinal}th Sat`}
                                </span>
                                {statusType === 'HOLIDAY' && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                                    {holidayOv?.reason || 'Holiday: 1st Saturday'}
                                  </span>
                                )}
                                {statusType === 'OFF' && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                    Non-Working (Default)
                                  </span>
                                )}
                              </div>

                              {workingOvs.length > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                  {workingOvs.map((ov) => (
                                    <span
                                      key={ov.id}
                                      className="rounded-md bg-teal-600 px-2 py-0.5 text-[10px] font-bold text-white"
                                    >
                                      {ov.scope === 'COLLEGE'
                                        ? `All College: SAT follows ${ov.followsDay}`
                                        : ov.scope === 'SEMESTER'
                                          ? `Sem ${ov.semester}: SAT follows ${ov.followsDay}`
                                          : `${deptCodeById.get(ov.departmentId || 0) || `Dept #${ov.departmentId}`}: SAT follows ${ov.followsDay}`}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            {canEdit && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {!sat.isFirstSaturday && statusType !== 'HOLIDAY' && (
                                  <button
                                    type="button"
                                    disabled={busyAction === `holiday-${sat.date}`}
                                    onClick={() =>
                                      handleSetHoliday(
                                        sat.date,
                                        holidayCount >= 1
                                          ? '2nd Monthly Saturday Holiday'
                                          : 'Saturday Holiday'
                                      )
                                    }
                                    className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200"
                                  >
                                    Set Holiday
                                  </button>
                                )}

                                {sat.overrides.length > 0 && (
                                  <button
                                    type="button"
                                    disabled={busyAction === `clear-${sat.date}`}
                                    onClick={() => handleClearDateOverrides(sat)}
                                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                  >
                                    Reset
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => openEditorForDate(sat)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#0F294A] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#173a67]"
                                >
                                  Plan Working
                                  {isExpanded ? (
                                    <ChevronUp className="h-3 w-3" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" />
                                  )}
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Expanded Working Saturday editor */}
                          {isExpanded && canEdit && (
                            <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMode('COLLEGE_UNIFORM');
                                    setClashes([]);
                                    setSafestMappingNote(null);
                                    setClashChecked(false);
                                  }}
                                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                                    mode === 'COLLEGE_UNIFORM'
                                      ? 'bg-[#0F294A] text-white'
                                      : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                  }`}
                                >
                                  Uniform College-Wide (Zero Clash)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMode('PER_SEMESTER');
                                    setClashes([]);
                                    setSafestMappingNote(null);
                                    setClashChecked(false);
                                  }}
                                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                                    mode === 'PER_SEMESTER'
                                      ? 'bg-[#0F294A] text-white'
                                      : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                  }`}
                                >
                                  Per-Semester Mapping
                                </button>
                              </div>

                              {mode === 'COLLEGE_UNIFORM' ? (
                                <div className="flex flex-wrap items-center gap-3">
                                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                                    All semesters follow:
                                  </label>
                                  <select
                                    value={uniformDay}
                                    onChange={(e) => setUniformDay(e.target.value as WeekdayCode)}
                                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
                                  >
                                    {WEEKDAYS.map((d) => (
                                      <option key={d} value={d}>
                                        {d} timetable
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    {(planner?.activeSemesters || [1, 3, 5, 7]).map((sem) => {
                                      const sug = sat.suggestionsBySemester[String(sem)];
                                      return (
                                        <div
                                          key={sem}
                                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2 dark:border-slate-700"
                                        >
                                          <div>
                                            <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                                              Semester {sem}
                                            </div>
                                            {sug && (
                                              <div className="text-[10px] text-indigo-600 dark:text-indigo-300">
                                                {sug.explanation}
                                              </div>
                                            )}
                                          </div>
                                          <select
                                            value={semesterMap[sem] || ''}
                                            onChange={(e) =>
                                              setSemesterMap((prev) => ({
                                                ...prev,
                                                [sem]: e.target.value as WeekdayCode | '',
                                              }))
                                            }
                                            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
                                          >
                                            <option value="">Holiday / Off</option>
                                            {WEEKDAYS.map((d) => (
                                              <option key={d} value={d}>
                                                Follow {d}
                                              </option>
                                            ))}
                                          </select>
                                        </div>
                                      );
                                    })}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next: Record<number, WeekdayCode | ''> = {};
                                      for (const sem of planner?.activeSemesters || []) {
                                        next[sem] =
                                          sat.suggestionsBySemester[String(sem)]?.suggestedDay || 'MON';
                                      }
                                      setSemesterMap(next);
                                    }}
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline dark:text-indigo-300"
                                  >
                                    <Sparkles className="h-3 w-3" />
                                    Apply weekday-loss suggestions for all semesters
                                  </button>
                                </div>
                              )}

                              {/* Optional department override */}
                              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-700 dark:bg-slate-800/40">
                                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                                  <input
                                    type="checkbox"
                                    checked={deptOverrideEnabled}
                                    onChange={(e) => setDeptOverrideEnabled(e.target.checked)}
                                    className="rounded"
                                  />
                                  Add optional Department-level override
                                </label>
                                {deptOverrideEnabled && (
                                  <div className="mt-2 flex flex-wrap items-center gap-2">
                                    <select
                                      value={deptOverrideId}
                                      onChange={(e) => setDeptOverrideId(Number(e.target.value))}
                                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                                    >
                                      {(planner?.departments || reference.departments).map((d) => (
                                        <option key={d.id} value={d.id}>
                                          {d.code} — {d.name}
                                        </option>
                                      ))}
                                    </select>
                                    <select
                                      value={deptOverrideDay}
                                      onChange={(e) =>
                                        setDeptOverrideDay(e.target.value as WeekdayCode)
                                      }
                                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                                    >
                                      {WEEKDAYS.map((d) => (
                                        <option key={d} value={d}>
                                          Follow {d}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                )}
                              </div>

                              <div>
                                <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                                  Reason / Circular Note
                                </label>
                                <input
                                  type="text"
                                  value={reason}
                                  onChange={(e) => setReason(e.target.value)}
                                  placeholder="e.g., Compensatory working day for mid-week holiday"
                                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                                />
                              </div>

                              {/* Clash check results */}
                              {clashChecked && clashes.length === 0 && (
                                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-800/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                                  No faculty or room double-bookings across Timing Groups A &amp; B!
                                </div>
                              )}

                              {clashes.length > 0 && (
                                <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/80 p-3 text-xs dark:border-rose-800/60 dark:bg-rose-950/40">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 font-bold text-rose-800 dark:text-rose-200">
                                      <ShieldAlert className="h-4 w-4" />
                                      {clashes.length} Cross-Semester Clash
                                      {clashes.length === 1 ? '' : 'es'} Detected (Real Clock Minutes)
                                    </div>
                                    {safestUniformDay && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMode('COLLEGE_UNIFORM');
                                          setUniformDay(safestUniformDay);
                                          setDeptOverrideEnabled(false);
                                          setClashes([]);
                                          setSafestMappingNote(null);
                                          setClashChecked(false);
                                        }}
                                        className="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800"
                                      >
                                        Switch to Safest Uniform ({safestUniformDay})
                                      </button>
                                    )}
                                  </div>
                                  {safestMappingNote && (
                                    <p className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                                      {safestMappingNote}
                                    </p>
                                  )}
                                  <ul className="max-h-40 space-y-1 overflow-y-auto text-[11px] text-rose-900 dark:text-rose-200">
                                    {clashes.map((c, idx) => (
                                      <li
                                        key={`${c.type}-${c.resourceId}-${idx}`}
                                        className="rounded bg-white/80 px-2 py-1 dark:bg-slate-900/70"
                                      >
                                        <strong>
                                          [{c.type === 'FACULTY_CLASH' ? 'FACULTY' : 'ROOM'}]{' '}
                                          {c.resourceLabel}:
                                        </strong>{' '}
                                        {c.message}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={busyAction === `check-${sat.date}`}
                                  onClick={() => handleCheckClashes(sat.date)}
                                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                >
                                  Check Clashes
                                </button>
                                {clashes.length > 0 && (
                                  <button
                                    type="button"
                                    disabled={busyAction === `save-${sat.date}`}
                                    onClick={() => handleSaveWorkingSaturday(sat.date, true)}
                                    className="rounded-lg border border-rose-300 bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                                  >
                                    Save Anyway
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busyAction === `save-${sat.date}`}
                                  onClick={() => handleSaveWorkingSaturday(sat.date, false)}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#173a67] disabled:opacity-50"
                                >
                                  {busyAction === `save-${sat.date}` && (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  )}
                                  Save &amp; Notify Campus
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Legacy regular SAT timetable entries cleanup list */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start gap-3">
              <Info className="mt-0.5 h-5 w-5 text-slate-500 shrink-0" />
              <div className="flex-1">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Existing Regular Saturday Timetable Entries (Manual Cleanup List)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  VVCE SmartCampus never auto-deletes existing Saturday timetable rows. Any legacy
                  regular <code className="font-mono">SAT</code> entries appear below for manual
                  review and optional removal.
                </p>

                {!planner || planner.legacySatEntries.length === 0 ? (
                  <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-800/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                    Clean — no regular Saturday (SAT) timetable entries exist.
                  </div>
                ) : (
                  <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-800/70">
                        <tr>
                          <th className="px-3 py-2">Class</th>
                          <th className="px-3 py-2">Time</th>
                          <th className="px-3 py-2">Class / Subject</th>
                          <th className="px-3 py-2">Faculty</th>
                          <th className="px-3 py-2">Room</th>
                          {canEdit && <th className="px-3 py-2 text-right">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {planner.legacySatEntries.map((row) => (
                          <tr key={row.id}>
                            <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">
                              {row.departmentCode} Sem {row.semester} Sec {row.sectionName}
                            </td>
                            <td className="px-3 py-2 font-mono">
                              {row.startTime}–{row.endTime}
                            </td>
                            <td className="px-3 py-2">{row.title}</td>
                            <td className="px-3 py-2">{row.facultyName}</td>
                            <td className="px-3 py-2">{row.roomNumber}</td>
                            {canEdit && (
                              <td className="px-3 py-2 text-right">
                                <button
                                  type="button"
                                  disabled={busyAction === `legacy-${row.id}`}
                                  onClick={() => handleDeleteLegacySatEntry(row.id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  Delete
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
