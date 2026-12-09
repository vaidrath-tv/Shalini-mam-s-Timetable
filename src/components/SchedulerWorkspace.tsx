import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  GripVertical,
  History,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Trash2,
  Unlock,
} from 'lucide-react';
import type { AuthUser, ReferenceData, TimetableEntry, TimingConfig, TimingSlot } from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedTabs } from './MotionPrimitives';
import { TimetableDownloadModal } from './TimetableDownloadModal';

interface SchedulerWorkspaceProps {
  user: AuthUser;
  reference: ReferenceData;
  entries: TimetableEntry[];
  onRefresh: () => void;
}

type SchedulerTab = 'GENERATE' | 'EDITOR' | 'TIMINGS' | 'VERSIONS';
const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const PREVIEW_TYPE_STYLES: Record<string, string> = {
  LECTURE: 'bg-slate-50/90 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 border-l-[3px] border-l-[#0F294A] dark:border-l-amber-500',
  LAB: 'bg-sky-50/80 dark:bg-sky-950/35 border-sky-200 dark:border-sky-800/70 border-l-[3px] border-l-sky-600 dark:border-l-sky-400',
  TUTORIAL: 'bg-indigo-50/70 dark:bg-indigo-950/35 border-indigo-200 dark:border-indigo-800/70 border-l-[3px] border-l-indigo-600 dark:border-l-indigo-400',
  WORKSHOP: 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70 border-l-[3px] border-l-amber-600',
  HACKATHON: 'bg-amber-100/70 dark:bg-amber-950/45 border-amber-300 dark:border-amber-700 border-l-[3px] border-l-amber-600',
  SEMINAR: 'bg-teal-50/80 dark:bg-teal-950/35 border-teal-200 dark:border-teal-800/70 border-l-[3px] border-l-teal-600',
  EXAM: 'bg-rose-50/80 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70 border-l-[3px] border-l-rose-600',
  SUBSTITUTION: 'bg-orange-50/80 dark:bg-orange-950/35 border-orange-200 dark:border-orange-800/70 border-l-[3px] border-l-orange-500',
  SPECIAL_CLASS: 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 border-l-[3px] border-l-emerald-600',
};

function computeSafeRowSpan(
  startSlotIndex: number,
  requestedDuration: number,
  allSlots: TimingSlot[]
): number {
  let span = 1;
  for (let offset = 1; offset < requestedDuration; offset++) {
    const nextSlot = allSlots.find((s) => s.index === startSlotIndex + offset);
    if (!nextSlot || nextSlot.isBreak) break;
    span++;
  }
  return span;
}

export const SchedulerWorkspace: React.FC<SchedulerWorkspaceProps> = ({
  user,
  reference,
  entries,
  onRefresh,
}) => {
  const [tab, setTab] = useState<SchedulerTab>('GENERATE');
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [sectionId, setSectionId] = useState<number>(reference.sections[0]?.id || 0);
  const [preserveLocked, setPreserveLocked] = useState(true);

  // Generator state
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [genMessage, setGenMessage] = useState<string | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [overrideModal, setOverrideModal] = useState<{
    subjectId: number;
    subjectCode: string;
    subjectName: string;
    requiredHours: number;
    reason: string;
    facultyId: string;
    overrideReason: string;
    saving: boolean;
  } | null>(null);

  // Manual Drag & Drop + Impact Analyzer state
  const [dragEntryId, setDragEntryId] = useState<number | null>(null);
  const [pendingImpact, setPendingImpact] = useState<{
    entry: TimetableEntry;
    proposed: Record<string, unknown>;
    impact: any;
  } | null>(null);
  const [changeReason, setChangeReason] = useState('');
  const [editingEntry, setEditingEntry] = useState<TimetableEntry | null>(null);
  const [showAddSlot, setShowAddSlot] = useState(false);
  const [newSlot, setNewSlot] = useState({
    dayOfWeek: 'MON',
    slotIndex: 0,
    durationSlots: 1,
    entryType: 'LECTURE',
    subjectId: reference.subjects[0]?.id || 0,
    facultyId: reference.faculty[0]?.id || 0,
    roomId: reference.rooms[0]?.id || 0,
    title: '',
  });

  // Timings editor state
  const [timingsDraft, setTimingsDraft] = useState<TimingConfig[]>(reference.timings);
  const [timingMsg, setTimingMsg] = useState<string | null>(null);

  // Versions state
  const [versions, setVersions] = useState<any[]>([]);

  useEffect(() => {
    setTimingsDraft(reference.timings);
  }, [reference.timings]);

  useEffect(() => {
    if (tab === 'VERSIONS') {
      apiFetch<any[]>('/api/timetable/versions').then(setVersions).catch(() => {});
    }
  }, [tab]);

  const currentSection = reference.sections.find((s) => s.id === sectionId) || reference.sections[0];
  const activeTiming =
    reference.timings.find((t) => t.groupName === (currentSection?.timingGroup || 'B')) || reference.timings[0];
  const sectionEntries = entries.filter((e) => e.sectionId === sectionId);

  const runGenerate = async (commit: boolean) => {
    setGenError(null);
    setGenMessage(null);
    if (commit) setPublishing(true);
    else setGenerating(true);

    try {
      const res = await apiFetch<any>('/api/timetable/generate', {
        method: 'POST',
        body: JSON.stringify({ sectionId, preserveLocked, commit }),
      });
      setPreview(res);
      if (commit) {
        setGenMessage(`Published new timetable version (Quality Score: ${res.qualityScore}/100) and notified affected students and faculty.`);
        onRefresh();
      } else {
        setGenMessage(`Generated constrained proposal (${res.metrics.scheduledHours}/${res.metrics.totalRequiredHours} hrs scheduled, Quality Score ${res.qualityScore}/100). Review below before publishing.`);
      }
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setGenerating(false);
      setPublishing(false);
    }
  };

  const inspectDropImpact = async (entry: TimetableEntry, targetDay: string, targetSlotIndex: number) => {
    setGenError(null);
    try {
      const res = await apiFetch<{ impact: any }>('/api/timetable/impact', {
        method: 'POST',
        body: JSON.stringify({
          entryId: entry.id,
          proposed: { dayOfWeek: targetDay, slotIndex: targetSlotIndex },
        }),
      });
      setPendingImpact({
        entry,
        proposed: { dayOfWeek: targetDay, slotIndex: targetSlotIndex },
        impact: res.impact,
      });
      setChangeReason('');
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Unable to analyze impact.');
    }
  };

  const confirmImpactApply = async (needsWorkloadOverride = false) => {
    if (!pendingImpact) return;
    setGenError(null);
    if (needsWorkloadOverride && changeReason.trim().length < 5) {
      setGenError('Please provide an admin override reason (at least 5 characters) before saving.');
      return;
    }
    try {
      await apiFetch(`/api/timetable/entries/${pendingImpact.entry.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...pendingImpact.proposed,
          changeReason: changeReason.trim() || 'Authorized manual timetable adjustment',
          overrideReason: needsWorkloadOverride ? changeReason.trim() : undefined,
        }),
      });
      setPendingImpact(null);
      setEditingEntry(null);
      setGenMessage('Timetable change published and affected users notified.');
      onRefresh();
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Unable to publish change.');
    }
  };

  const handleSchedulerOverrideAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideModal || !overrideModal.facultyId) return;
    setOverrideModal((p) => (p ? { ...p, saving: true } : null));
    setGenError(null);
    try {
      await apiFetch('/api/faculty/assignments', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: Number(overrideModal.facultyId),
          subjectId: overrideModal.subjectId,
          sectionId,
          assignedHours: overrideModal.requiredHours,
          isLocked: true,
          overrideReason: overrideModal.overrideReason.trim() || undefined,
        }),
      });
      setOverrideModal(null);
      setGenMessage(`Assigned ${overrideModal.subjectCode} and re-running schedule preview...`);
      await runGenerate(false);
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Unable to assign faculty override.');
      setOverrideModal((p) => (p ? { ...p, saving: false } : null));
    }
  };

  const toggleLock = async (entry: TimetableEntry) => {
    try {
      await apiFetch(`/api/timetable/entries/${entry.id}`, {
        method: 'PUT',
        body: JSON.stringify({ isLocked: !entry.isLocked }),
      });
      onRefresh();
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Unable to toggle lock.');
    }
  };

  const deleteSlot = async (entry: TimetableEntry) => {
    try {
      await apiFetch(`/api/timetable/entries/${entry.id}`, { method: 'DELETE' });
      setEditingEntry(null);
      onRefresh();
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Unlock slot before deleting.');
    }
  };

  const handleAddSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenError(null);
    try {
      const subj = reference.subjects.find((s) => s.id === newSlot.subjectId);
      await apiFetch('/api/timetable/entries', {
        method: 'POST',
        body: JSON.stringify({
          ...newSlot,
          sectionId,
          title: newSlot.title.trim() || subj?.name || 'Scheduled Class',
        }),
      });
      setShowAddSlot(false);
      onRefresh();
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Unable to add slot.');
    }
  };

  const saveTimingGroup = async (cfg: TimingConfig) => {
    setTimingMsg(null);
    try {
      await apiFetch(`/api/timings/${cfg.groupName}`, {
        method: 'PUT',
        body: JSON.stringify(cfg),
      });
      setTimingMsg(`Saved Timing Group ${cfg.groupName} configuration.`);
      onRefresh();
    } catch (err) {
      setTimingMsg(err instanceof Error ? err.message : 'Failed to save timing configuration.');
    }
  };

  const handleRollback = async (versionId: number) => {
    try {
      await apiFetch(`/api/timetable/versions/${versionId}/rollback`, { method: 'POST' });
      setGenMessage('Successfully rolled back timetable to previous version snapshot.');
      onRefresh();
      const updated = await apiFetch<any[]>('/api/timetable/versions');
      setVersions(updated);
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Rollback failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Constraint-Satisfaction Engine · Manual Drag &amp; Drop · Impact Analysis
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Intelligent Timetable Scheduler &amp; Editor
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDownloadModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Download Timetable
          </button>
          <select
            aria-label="Target section"
            value={sectionId}
            onChange={(e) => {
              setSectionId(Number(e.target.value));
              setPreview(null);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100"
          >
            {reference.sections.map((s) => {
              const d = reference.departments.find((x) => x.id === s.departmentId);
              return (
                <option key={s.id} value={s.id}>
                  {d?.code} · Semester {s.semester} Sec {s.name} (Timing Group {s.timingGroup})
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <AnimatedTabs
        layoutId="vvce-scheduler-tabs"
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'GENERATE', label: 'Auto Generator & Allocator', icon: Sparkles },
          { id: 'EDITOR', label: 'Manual Drag & Drop Editor', icon: GripVertical },
          { id: 'TIMINGS', label: 'VVCE Timing Groups A & B', icon: Sliders },
          { id: 'VERSIONS', label: 'Versions & Rollback', icon: History },
        ]}
      />

      {genMessage && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{genMessage}</span>
        </div>
      )}
      {genError && (
        <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{genError}</span>
        </div>
      )}

      {/* TAB 1: AUTOMATIC GENERATOR */}
      {tab === 'GENERATE' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Constraint-Solving Timetable Generation
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
                  Evaluates subject weekly hours, eligible faculty workload limits, cross-department clashes, consecutive 2-hour lab blocks, room capacities, and VVCE Group {currentSection?.timingGroup} break/lunch protections.
                </p>
                <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preserveLocked}
                    onChange={(e) => setPreserveLocked(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Preserve existing locked timetable slots &amp; locked faculty assignments
                </label>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  disabled={generating}
                  onClick={() => runGenerate(false)}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-4 py-2.5 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {generating ? 'Solving constraints...' : 'Generate Proposed Schedule'}
                </button>
                {preview && (
                  <button
                    type="button"
                    disabled={publishing}
                    onClick={() => runGenerate(true)}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2.5 text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {publishing ? 'Publishing...' : 'Approve & Publish Version'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {preview && (
            <div className="space-y-5">
              {/* Quality & Metrics Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Schedule Quality</p>
                  <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#0F294A] dark:text-amber-400">
                    {preview.qualityScore}/100
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Hours Fulfilled</p>
                  <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {preview.metrics.scheduledHours}/{preview.metrics.totalRequiredHours} hrs
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Student Idle Gaps</p>
                  <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {preview.metrics.studentGapCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Hard Conflicts</p>
                  <p className={`mt-1.5 text-2xl font-bold font-mono tabular-nums ${preview.conflicts.length > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                    {preview.conflicts.length}
                  </p>
                </div>
              </div>

              {/* Automatic Faculty Allocation Table */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Automatic Faculty Allocation Report</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2.5 px-4">Subject</th>
                        <th className="py-2.5 px-4">Required Hrs</th>
                        <th className="py-2.5 px-4">Allocated Faculty</th>
                        <th className="py-2.5 px-4">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(preview.allocations || []).map((a: any, i: number) => (
                        <tr key={i}>
                          <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white">
                            <span className="font-mono text-slate-500 mr-2">{a.subjectCode}</span>
                            {a.subjectName}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums">{a.requiredHours} hrs/wk</td>
                          <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">
                            {a.assignedFacultyName || 'Unassigned'}
                            {a.secondaryFacultyName && (
                              <span className="block text-[11px] text-sky-700 dark:text-sky-400">
                                Parallel Batch B2: {a.secondaryFacultyName}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4">
                            <span className={a.status === 'UNASSIGNED' ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-emerald-700 dark:text-emerald-400 font-medium'}>
                              {a.status}{a.reason ? ` — ${a.reason}` : ''}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Unassigned Subjects (Hard Limit) */}
              {preview.unassignedSubjects?.length > 0 && (
                <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 p-4 space-y-2.5">
                  <h3 className="text-xs font-bold text-rose-900 dark:text-rose-300 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Unassigned Subjects ({preview.unassignedSubjects.length}) — Hard Subject / Hour Limit Enforced
                  </h3>
                  <div className="space-y-2">
                    {preview.unassignedSubjects.map((u: any) => (
                      <div
                        key={u.subjectId}
                        className="rounded-lg border border-rose-200/80 dark:border-rose-800/60 bg-white dark:bg-[#111C2E] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            <span className="font-mono text-rose-700 dark:text-rose-400 mr-1.5">{u.subjectCode}</span>
                            {u.subjectName} ({u.requiredHours} hrs/wk)
                          </div>
                          <p className="text-rose-700 dark:text-rose-300 font-medium">{u.reason}</p>
                          {u.suggestions?.length > 0 && (
                            <p className="text-[11px] text-slate-500">Suggestions: {u.suggestions.join(' · ')}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setOverrideModal({
                              subjectId: u.subjectId,
                              subjectCode: u.subjectCode,
                              subjectName: u.subjectName,
                              requiredHours: u.requiredHours,
                              reason: u.reason,
                              facultyId: String(u.candidateOverrides?.[0]?.facultyId || reference.faculty[0]?.id || ''),
                              overrideReason: '',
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

              {/* Unscheduled Diagnostics if any */}
              {preview.unscheduled?.length > 0 && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-2">
                  <h3 className="text-xs font-bold text-amber-900 dark:text-amber-300">
                    Unsatisfied Constraints ({preview.unscheduled.length} item(s))
                  </h3>
                  {preview.unscheduled.map((u: any, idx: number) => (
                    <p key={idx} className="text-xs text-amber-800 dark:text-amber-200">
                      <strong>{u.subjectCode} {u.subjectName}</strong> ({u.kind}, {u.remainingHours}h): {u.reason}
                    </p>
                  ))}
                </div>
              )}

              {/* Proposed Weekly Timetable Matrix Grid */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Proposed Weekly Timetable Matrix — {reference.departments.find((d) => d.id === currentSection?.departmentId)?.code} Sem {currentSection?.semester}-{currentSection?.name}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {preview.entries?.length || 0} scheduled sessions · Protected Group {currentSection?.timingGroup} breaks · Parallel B1/B2 2-hour labs
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-[#0F294A] dark:bg-amber-500" />Lecture</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-sky-600" />2-hr Lab</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-indigo-600" />Tutorial</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-amber-600" />Locked / Event</span>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[940px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
                        <th className="py-3 px-4 text-xs font-semibold text-slate-600 dark:text-slate-300 w-36">
                          Time Slot
                        </th>
                        {DAYS.map((day) => (
                          <th key={day} className="py-3 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 border-l border-slate-200/70 dark:border-slate-800">
                            <div className="flex items-center justify-between gap-2">
                              <span>{day}</span>
                              <span className="font-mono text-[10px] font-medium text-slate-400">
                                {preview.metrics?.dailyDistribution?.[day] ?? 0}h
                              </span>
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                      {(activeTiming?.slots || []).map((slot) => {
                        if (slot.isBreak) {
                          return (
                            <tr key={slot.index} className="bg-slate-50/90 dark:bg-slate-900/50">
                              <td className="py-2 px-4 font-mono tabular-nums text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                {slot.startTime}–{slot.endTime}
                              </td>
                              <td colSpan={6} className="py-2 px-4 text-center text-xs font-medium text-slate-500 dark:text-slate-400 border-l border-slate-200/70 dark:border-slate-800">
                                {slot.label} (Protected VVCE Group {activeTiming?.groupName} Break)
                              </td>
                            </tr>
                          );
                        }
                        const previewSlots = activeTiming?.slots || [];
                        const previewEntries: any[] = preview.entries || [];
                        return (
                          <tr key={slot.index} className="align-top">
                            <td className="py-3 px-4 bg-slate-50/40 dark:bg-slate-900/20">
                              <p className="font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
                                {slot.startTime}–{slot.endTime}
                              </p>
                              <p className="text-[11px] text-slate-400 mt-0.5">{slot.label}</p>
                            </td>
                            {DAYS.map((day) => {
                              const covered = previewEntries.some(
                                (e) =>
                                  e.dayOfWeek === day &&
                                  e.slotIndex < slot.index &&
                                  e.slotIndex + computeSafeRowSpan(e.slotIndex, e.durationSlots || 1, previewSlots) > slot.index
                              );
                              if (covered) return null;

                              const cellEntries = previewEntries
                                .filter((e) => e.dayOfWeek === day && e.slotIndex === slot.index)
                                .sort((a, b) => (a.labBatch || '').localeCompare(b.labBatch || ''));

                              const span =
                                cellEntries.length > 0
                                  ? Math.max(
                                      1,
                                      ...cellEntries.map((e) =>
                                        computeSafeRowSpan(slot.index, e.durationSlots || 1, previewSlots)
                                      )
                                    )
                                  : 1;

                              return (
                                <td
                                  key={day}
                                  rowSpan={span}
                                  className={`p-2 border-l border-slate-200/70 dark:border-slate-800 min-w-[146px] ${
                                    span > 1 ? 'align-middle' : 'align-top'
                                  }`}
                                >
                                  {cellEntries.length === 0 ? (
                                    <span className="block py-3 text-center text-[11px] text-slate-300 dark:text-slate-700">—</span>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {cellEntries.map((e, idx) => (
                                        <div
                                          key={`${day}-${slot.index}-${idx}`}
                                          className={`rounded-lg border p-2.5 text-xs ${
                                            PREVIEW_TYPE_STYLES[e.entryType] || PREVIEW_TYPE_STYLES.LECTURE
                                          }`}
                                        >
                                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400 mb-0.5">
                                            <span className="font-semibold text-[#0F294A] dark:text-amber-400 truncate">
                                              {e.subjectCode || e.entryType}
                                            </span>
                                            <span className="inline-flex items-center gap-1 shrink-0">
                                              {e.labBatch && (
                                                <span className="px-1 rounded bg-sky-100 dark:bg-sky-900/70 text-sky-800 dark:text-sky-200 font-semibold">
                                                  {e.labBatch}
                                                </span>
                                              )}
                                              {e.isLocked && <Lock className="w-3 h-3 text-amber-600" />}
                                            </span>
                                          </div>
                                          <p className="font-semibold leading-snug text-slate-900 dark:text-white">
                                            {e.title}
                                          </p>
                                          <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 truncate">
                                            {e.facultyName}
                                          </p>
                                          <div className="mt-1 flex items-center justify-between gap-1 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                            <span>Room {e.roomNumber}</span>
                                            <span>
                                              {e.durationSlots > 1
                                                ? `${e.startTime}–${e.endTime} (${e.durationSlots}h)`
                                                : e.entryType}
                                            </span>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MANUAL DRAG & DROP EDITOR + IMPACT ANALYZER */}
      {tab === 'EDITOR' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Drag any unlocked class card into another day/period slot to run instant Change Impact Analysis, or click a slot to edit faculty, room, lock status, or cancellation.
            </p>
            <button
              type="button"
              onClick={() => setShowAddSlot(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Class / Lab / Event
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-x-auto">
            <table className="w-full min-w-[920px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
                  <th className="py-3 px-4 text-xs font-semibold text-slate-600 dark:text-slate-300 w-32">Slot</th>
                  {DAYS.map((day) => (
                    <th key={day} className="py-3 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 border-l border-slate-200/70 dark:border-slate-800">
                      {day}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                {(activeTiming?.slots || []).map((slot) => {
                  if (slot.isBreak) {
                    return (
                      <tr key={slot.index} className="bg-slate-50/80 dark:bg-slate-900/40">
                        <td className="py-2 px-4 font-mono text-[11px] text-slate-400">{slot.startTime}–{slot.endTime}</td>
                        <td colSpan={6} className="py-2 px-4 text-center text-xs text-slate-500 border-l border-slate-200/70 dark:border-slate-800">
                          {slot.label} (Protected Break)
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={slot.index} className="align-top">
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                        {slot.startTime}–{slot.endTime}
                      </td>
                      {DAYS.map((day) => {
                        const editorSlots = activeTiming?.slots || [];
                        const covered = sectionEntries.some(
                          (e) =>
                            e.dayOfWeek === day &&
                            e.slotIndex < slot.index &&
                            e.slotIndex + computeSafeRowSpan(e.slotIndex, e.durationSlots, editorSlots) > slot.index
                        );
                        if (covered) return null;

                        const cellEntries = sectionEntries
                          .filter((e) => e.dayOfWeek === day && e.slotIndex === slot.index)
                          .sort((a, b) => (a.labBatch || '').localeCompare(b.labBatch || ''));

                        const span =
                          cellEntries.length > 0
                            ? Math.max(
                                1,
                                ...cellEntries.map((e) => computeSafeRowSpan(slot.index, e.durationSlots, editorSlots))
                              )
                            : 1;

                        return (
                          <td
                            key={day}
                            rowSpan={span}
                            onDragOver={(ev) => ev.preventDefault()}
                            onDrop={(ev) => {
                              ev.preventDefault();
                              if (!dragEntryId) return;
                              const dragged = sectionEntries.find((x) => x.id === dragEntryId);
                              setDragEntryId(null);
                              if (!dragged || dragged.isLocked) return;
                              if (dragged.dayOfWeek === day && dragged.slotIndex === slot.index) return;
                              void inspectDropImpact(dragged, day, slot.index);
                            }}
                            className={`p-2 border-l border-slate-200/70 dark:border-slate-800 min-w-[146px] hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors ${
                              span > 1 ? 'align-middle' : 'align-top'
                            }`}
                          >
                            {cellEntries.map((entry) => (
                              <div
                                key={entry.id}
                                draggable={!entry.isLocked}
                                onDragStart={() => setDragEntryId(entry.id)}
                                onClick={() => setEditingEntry(entry)}
                                className={`mb-1.5 last:mb-0 rounded-lg border p-2.5 text-xs transition-colors cursor-pointer ${
                                  entry.isLocked
                                    ? 'border-slate-300 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 border-l-[3px] border-l-amber-600'
                                    : `${PREVIEW_TYPE_STYLES[entry.entryType] || PREVIEW_TYPE_STYLES.LECTURE} hover:border-[#0F294A] dark:hover:border-amber-400`
                                }`}
                              >
                                <div className="flex items-start justify-between gap-1">
                                  <span className={`font-semibold leading-snug ${entry.isCancelled ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'}`}>
                                    {entry.title}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      void toggleLock(entry);
                                    }}
                                    title={entry.isLocked ? 'Unlock slot' : 'Lock slot'}
                                    className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
                                  >
                                    {entry.isLocked ? <Lock className="w-3.5 h-3.5 text-amber-600" /> : <Unlock className="w-3.5 h-3.5" />}
                                  </button>
                                </div>
                                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 truncate">
                                  {entry.facultyName}
                                </p>
                                <p className="mt-0.5 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                  Room {entry.roomNumber}
                                  {entry.labBatch ? ` · ${entry.labBatch}` : ''}
                                  {entry.durationSlots > 1 ? ` · ${entry.startTime}–${entry.endTime}` : ''}
                                </p>
                              </div>
                            ))}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: VVCE TIMING GROUPS A & B CONFIGURATION */}
      {tab === 'TIMINGS' && (
        <div className="space-y-4">
          {timingMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
              {timingMsg}
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {timingsDraft.map((cfg, idx) => (
              <div key={cfg.groupName} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">{cfg.label}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Semesters: {cfg.applicableSemesters.join(', ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => saveTimingGroup(cfg)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save Group {cfg.groupName}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-500 mb-1">College Start Time</label>
                    <input
                      type="time"
                      value={cfg.startTime}
                      onChange={(e) => {
                        const copy = [...timingsDraft];
                        copy[idx] = { ...cfg, startTime: e.target.value };
                        setTimingsDraft(copy);
                      }}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-1.5 font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">College End Time</label>
                    <input
                      type="time"
                      value={cfg.endTime}
                      onChange={(e) => {
                        const copy = [...timingsDraft];
                        copy[idx] = { ...cfg, endTime: e.target.value };
                        setTimingsDraft(copy);
                      }}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-1.5 font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Morning Break</label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="time"
                        value={cfg.morningBreakStart}
                        onChange={(e) => {
                          const copy = [...timingsDraft];
                          copy[idx] = { ...cfg, morningBreakStart: e.target.value };
                          setTimingsDraft(copy);
                        }}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-1.5 font-mono text-slate-900 dark:text-white"
                      />
                      <span>–</span>
                      <input
                        type="time"
                        value={cfg.morningBreakEnd}
                        onChange={(e) => {
                          const copy = [...timingsDraft];
                          copy[idx] = { ...cfg, morningBreakEnd: e.target.value };
                          setTimingsDraft(copy);
                        }}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-1.5 font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Lunch Break</label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="time"
                        value={cfg.lunchStart}
                        onChange={(e) => {
                          const copy = [...timingsDraft];
                          copy[idx] = { ...cfg, lunchStart: e.target.value };
                          setTimingsDraft(copy);
                        }}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-1.5 font-mono text-slate-900 dark:text-white"
                      />
                      <span>–</span>
                      <input
                        type="time"
                        value={cfg.lunchEnd}
                        onChange={(e) => {
                          const copy = [...timingsDraft];
                          copy[idx] = { ...cfg, lunchEnd: e.target.value };
                          setTimingsDraft(copy);
                        }}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-1.5 font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cfg.saturdayEnabled}
                      onChange={(e) => {
                        const copy = [...timingsDraft];
                        const enabled = e.target.checked;
                        const baseDays = (cfg.workingDays || ['MON', 'TUE', 'WED', 'THU', 'FRI']).filter(
                          (d) => d !== 'SAT'
                        );
                        copy[idx] = {
                          ...cfg,
                          saturdayEnabled: enabled,
                          workingDays: enabled ? [...baseDays, 'SAT'] : baseDays,
                        };
                        setTimingsDraft(copy);
                      }}
                    />
                    <span>
                      <strong>Advanced (Off by default):</strong> Schedule regular Saturday classes (use Saturday Planner for compensatory working Saturdays)
                    </span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cfg.allowBreakOverride}
                      onChange={(e) => {
                        const copy = [...timingsDraft];
                        copy[idx] = { ...cfg, allowBreakOverride: e.target.checked };
                        setTimingsDraft(copy);
                      }}
                    />
                    Permit special break overrides
                  </label>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: VERSION HISTORY & ROLLBACK */}
      {tab === 'VERSIONS' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Published Timetable Versions</h3>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {versions.length === 0 ? (
              <p className="p-6 text-xs text-slate-500 text-center">No version snapshots recorded yet.</p>
            ) : (
              versions.map((v) => (
                <div key={v.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      v{v.versionNumber} · {v.label}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Status: {v.status} · Quality {v.qualityScore ?? '—'}/100 · {v.summary}
                    </p>
                  </div>
                  {v.snapshot && v.status === 'PUBLISHED' && (
                    <button
                      type="button"
                      onClick={() => handleRollback(v.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Rollback Snapshot
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* CHANGE IMPACT ANALYZER MODAL */}
      {pendingImpact && (() => {
        const hardConflicts: any[] =
          pendingImpact.impact.hardConflicts ??
          (pendingImpact.impact.conflictsCreated || []).filter(
            (c: any) =>
              c.severity === 'ERROR' &&
              !['FACULTY_MAX_SUBJECTS', 'FACULTY_OVERLOAD', 'FACULTY_DAILY_LIMIT'].includes(c.code)
          );
        const workloadViolations: any[] =
          pendingImpact.impact.workloadViolations ??
          (pendingImpact.impact.conflictsCreated || []).filter((c: any) =>
            ['FACULTY_MAX_SUBJECTS', 'FACULTY_OVERLOAD', 'FACULTY_DAILY_LIMIT'].includes(c.code)
          );
        const isHardBlocked = hardConflicts.length > 0;
        const needsOverride = !isHardBlocked && workloadViolations.length > 0;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
            <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl space-y-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Change Impact Analysis</h3>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                {pendingImpact.impact.summary}
              </p>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-3">
                  <p className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-white">
                    {pendingImpact.impact.studentsAffected}
                  </p>
                  <p className="text-[11px] text-slate-500">Students Affected</p>
                </div>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-3">
                  <p className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-white">
                    {pendingImpact.impact.facultyAffected}
                  </p>
                  <p className="text-[11px] text-slate-500">Faculty Affected</p>
                </div>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-3">
                  <p className={`font-mono tabular-nums text-lg font-bold ${isHardBlocked ? 'text-red-600' : needsOverride ? 'text-amber-600' : 'text-emerald-600'}`}>
                    {hardConflicts.length + workloadViolations.length}
                  </p>
                  <p className="text-[11px] text-slate-500">{isHardBlocked ? 'Hard Clashes' : needsOverride ? 'Limit Alerts' : 'Conflicts'}</p>
                </div>
              </div>

              {isHardBlocked && (
                <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-3 space-y-1">
                  <p className="text-xs font-bold text-red-800 dark:text-red-300">
                    Blocked — Hard Rule Conflict (Cannot Override)
                  </p>
                  {hardConflicts.map((c: any, idx: number) => (
                    <p key={idx} className="text-xs text-red-700 dark:text-red-300">
                      • {c.message}
                    </p>
                  ))}
                </div>
              )}

              {workloadViolations.length > 0 && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-1">
                  <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                    Faculty Workload / Subject Limit Exceeded (Admin Override Reason Required)
                  </p>
                  {workloadViolations.map((c: any, idx: number) => (
                    <p key={idx} className="text-xs text-amber-800 dark:text-amber-200">
                      • {c.message}
                    </p>
                  ))}
                </div>
              )}

              {!isHardBlocked && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {needsOverride
                      ? 'Admin Override Reason * (min 5 chars — logged in Audit Log)'
                      : 'Change Reason (Recorded in Audit Log & Sent to Affected Users)'}
                  </label>
                  <input
                    type="text"
                    required={needsOverride}
                    value={changeReason}
                    onChange={(e) => setChangeReason(e.target.value)}
                    placeholder={
                      needsOverride
                        ? 'Explain why this faculty limit override is authorized...'
                        : 'e.g., Faculty availability adjustment for workshop'
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPendingImpact(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {isHardBlocked ? 'Close (Choose Another Slot)' : 'Undo / Cancel'}
                </button>
                <button
                  type="button"
                  disabled={isHardBlocked || (needsOverride && changeReason.trim().length < 5)}
                  onClick={() => confirmImpactApply(needsOverride)}
                  className={`px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    needsOverride ? 'bg-amber-600 hover:bg-amber-700' : 'bg-[#0F294A] hover:bg-[#1A3F6E]'
                  }`}
                >
                  {isHardBlocked
                    ? 'Save Blocked by Hard Clash'
                    : needsOverride
                    ? 'Confirm Admin Override & Publish'
                    : 'Publish & Notify Users'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* UNASSIGNED SUBJECT ADMIN OVERRIDE MODAL */}
      {overrideModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleSchedulerOverrideAssign}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Assign Faculty / Admin Override — {overrideModal.subjectCode}
            </h3>
            <p className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-lg p-3">
              {overrideModal.reason}
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Select Faculty Member
              </label>
              <select
                required
                value={overrideModal.facultyId}
                onChange={(e) => setOverrideModal((p) => (p ? { ...p, facultyId: e.target.value } : null))}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="">Select faculty...</option>
                {reference.faculty.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fullName} ({f.facultyCode}) — max {f.maxSubjects} subj / {f.maxWeeklyHours}h wk
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Admin Override Reason (required if exceeding limits — logged in Audit Log)
              </label>
              <input
                type="text"
                value={overrideModal.overrideReason}
                onChange={(e) => setOverrideModal((p) => (p ? { ...p, overrideReason: e.target.value } : null))}
                placeholder="e.g., Temporary coverage approved by HOD for this semester"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOverrideModal(null)}
                className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={overrideModal.saving}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg cursor-pointer disabled:opacity-60"
              >
                {overrideModal.saving ? 'Assigning...' : 'Assign & Re-Generate Preview'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EDIT EXISTING SLOT MODAL */}
      {editingEntry && !pendingImpact && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Timetable Slot</h3>
              {!editingEntry.isLocked && (
                <button
                  type="button"
                  onClick={() => deleteSlot(editingEntry)}
                  className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Remove
                </button>
              )}
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-500 mb-1">Session Title</label>
                <input
                  type="text"
                  value={editingEntry.title}
                  onChange={(e) => setEditingEntry({ ...editingEntry, title: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">Faculty</label>
                  <select
                    value={editingEntry.facultyId || ''}
                    onChange={(e) => setEditingEntry({ ...editingEntry, facultyId: Number(e.target.value) || null })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">Unassigned</option>
                    {reference.faculty.map((f) => (
                      <option key={f.id} value={f.id}>{f.fullName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Room / Lab</label>
                  <select
                    value={editingEntry.roomId || ''}
                    onChange={(e) => setEditingEntry({ ...editingEntry, roomId: Number(e.target.value) || null })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">TBA</option>
                    {reference.rooms.map((r) => (
                      <option key={r.id} value={r.id}>{r.roomNumber} ({r.roomType.replace('_', ' ')})</option>
                    ))}
                  </select>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingEntry.isCancelled}
                  onChange={(e) => setEditingEntry({ ...editingEntry, isCancelled: e.target.checked })}
                />
                Mark this session as cancelled (notifies section)
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingEntry(null)} className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await apiFetch<{ impact: any }>('/api/timetable/impact', {
                    method: 'POST',
                    body: JSON.stringify({
                      entryId: editingEntry.id,
                      proposed: {
                        title: editingEntry.title,
                        facultyId: editingEntry.facultyId,
                        roomId: editingEntry.roomId,
                        isCancelled: editingEntry.isCancelled,
                      },
                    }),
                  });
                  setPendingImpact({
                    entry: editingEntry,
                    proposed: {
                      title: editingEntry.title,
                      facultyId: editingEntry.facultyId,
                      roomId: editingEntry.roomId,
                      isCancelled: editingEntry.isCancelled,
                    },
                    impact: res.impact,
                  });
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#1A3F6E] rounded-lg cursor-pointer"
              >
                Analyze Impact &amp; Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD NEW SLOT MODAL */}
      {showAddSlot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Timetable Session</h3>
            <form onSubmit={handleAddSlot} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">Day</label>
                  <select
                    value={newSlot.dayOfWeek}
                    onChange={(e) => setNewSlot({ ...newSlot, dayOfWeek: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                  >
                    {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Starting Slot</label>
                  <select
                    value={newSlot.slotIndex}
                    onChange={(e) => setNewSlot({ ...newSlot, slotIndex: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                  >
                    {(activeTiming?.slots || []).filter((s) => !s.isBreak).map((s) => (
                      <option key={s.index} value={s.index}>{s.startTime}–{s.endTime} ({s.label})</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">Type</label>
                  <select
                    value={newSlot.entryType}
                    onChange={(e) => setNewSlot({ ...newSlot, entryType: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                  >
                    <option value="LECTURE">Regular Lecture</option>
                    <option value="LAB">Laboratory</option>
                    <option value="TUTORIAL">Tutorial</option>
                    <option value="WORKSHOP">Workshop</option>
                    <option value="SEMINAR">Seminar</option>
                    <option value="EXAM">Internal Exam</option>
                    <option value="SPECIAL_CLASS">Special Class</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Consecutive Periods</label>
                  <select
                    value={newSlot.durationSlots}
                    onChange={(e) => setNewSlot({ ...newSlot, durationSlots: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                  >
                    <option value={1}>1 Period</option>
                    <option value={2}>2 Consecutive Periods</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Subject</label>
                <select
                  value={newSlot.subjectId}
                  onChange={(e) => setNewSlot({ ...newSlot, subjectId: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                >
                  {reference.subjects.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">Faculty</label>
                  <select
                    value={newSlot.facultyId}
                    onChange={(e) => setNewSlot({ ...newSlot, facultyId: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                  >
                    {reference.faculty.map((f) => <option key={f.id} value={f.id}>{f.fullName}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Room</label>
                  <select
                    value={newSlot.roomId}
                    onChange={(e) => setNewSlot({ ...newSlot, roomId: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                  >
                    {reference.rooms.map((r) => <option key={r.id} value={r.id}>{r.roomNumber}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Custom Title (Optional)</label>
                <input
                  type="text"
                  value={newSlot.title}
                  onChange={(e) => setNewSlot({ ...newSlot, title: e.target.value })}
                  placeholder="Defaults to selected subject name"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAddSlot(false)} className="px-4 py-2 text-slate-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 font-semibold text-white bg-[#0F294A] rounded-lg cursor-pointer">
                  Add to Timetable
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <TimetableDownloadModal
        open={showDownloadModal}
        onClose={() => setShowDownloadModal(false)}
        user={user}
        reference={reference}
        defaultScope="SECTION"
        defaultDepartmentId={currentSection?.departmentId ?? user.departmentId ?? null}
        defaultSectionId={sectionId || null}
      />
    </div>
  );
};
