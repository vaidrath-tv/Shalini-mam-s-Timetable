import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Building2,
  CheckCircle2,
  ClipboardList,
  Download,
  FileSpreadsheet,
  FileText,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import type { Department, ExamAutofillPreviewResponse, ExamRoomPlanItem, Room } from '../types';
import { apiFetch } from '../lib/api';
import {
  exportNoticeBoardChartPdf,
  exportRoomWiseSeatingListsPdf,
  exportSeatSlipsPdf,
  exportSeatingPlanAndSlipsExcel,
  exportSeatingPlanPdf,
} from '../lib/examExport';
import { PressableButton, useToast } from './MotionPrimitives';

interface ExamRoomAllocationPanelProps {
  rooms: Room[];
  departments?: Department[];
  departmentId?: number | null;
  canEditPolicy?: boolean;
  examType: string;
  testLabel: string;
  examDate: string;
  session: string;
  startTime: string;
  endTime: string;
  blockPriority: string[];
  onChangeBlockPriority: (next: string[]) => void;
  roomSeatOverrides: Record<string, number>;
  onChangeRoomSeatOverrides: (next: Record<string, number>) => void;
  avoidSameSubjectAdjacent: boolean;
  onChangeAvoidSameSubjectAdjacent: (next: boolean) => void;
  instructions: string;
  onChangeInstructions: (next: string) => void;
  autofillPreview: ExamAutofillPreviewResponse | null;
  autofillBusy: boolean;
  onRunAutofill: (extraOpts?: {
    minSeatsPerRoom?: number;
    maxSeatsPerRoom?: number;
    invigilatorsPerRoom?: number;
    includeLabs?: boolean;
  }) => void;
}

export const ExamRoomAllocationPanel: React.FC<ExamRoomAllocationPanelProps> = ({
  rooms,
  departments = [],
  departmentId = null,
  canEditPolicy = true,
  examType,
  testLabel,
  examDate,
  session,
  startTime,
  endTime,
  blockPriority,
  onChangeBlockPriority,
  roomSeatOverrides,
  onChangeRoomSeatOverrides,
  avoidSameSubjectAdjacent,
  onChangeAvoidSameSubjectAdjacent,
  instructions,
  onChangeInstructions,
  autofillPreview,
  autofillBusy,
  onRunAutofill,
}) => {
  const toast = useToast();

  // Policy settings (default 25–30 seats per room)
  const [minSeatsPerRoom, setMinSeatsPerRoom] = useState(25);
  const [maxSeatsPerRoom, setMaxSeatsPerRoom] = useState(30);
  const [invigilatorsPerRoom, setInvigilatorsPerRoom] = useState(1);
  const [includeLabs, setIncludeLabs] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Exam Room Plans (numeric range like 505-515 or explicit room checklist)
  const [showPlansPanel, setShowPlansPanel] = useState(false);
  const [plans, setPlans] = useState<ExamRoomPlanItem[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [planForm, setPlanForm] = useState({
    buildingName: '',
    floor: '',
    yearOrSemester: 'ALL',
    examType: 'ALL',
    roomFrom: '',
    roomTo: '',
    priority: 1,
    explicitRoomIds: [] as number[],
  });

  const loadSettingsAndPlans = useCallback(async () => {
    try {
      const sRes = await apiFetch<{
        settings: {
          examSeatsPerRoomMin: number;
          examSeatsPerRoomMax: number;
          invigilatorsPerRoom: number;
          includeLabsByDefault: boolean;
        };
      }>('/api/exams/settings');
      if (sRes?.settings) {
        setMinSeatsPerRoom(sRes.settings.examSeatsPerRoomMin);
        setMaxSeatsPerRoom(sRes.settings.examSeatsPerRoomMax);
        setInvigilatorsPerRoom(sRes.settings.invigilatorsPerRoom);
        setIncludeLabs(Boolean(sRes.settings.includeLabsByDefault));
      }
    } catch {
      // keep defaults
    }

    setLoadingPlans(true);
    try {
      const qs = departmentId ? `?departmentId=${departmentId}` : '';
      const pRes = await apiFetch<{ plans: ExamRoomPlanItem[] }>(`/api/exams/room-plans${qs}`);
      setPlans(pRes?.plans || []);
    } catch {
      setPlans([]);
    } finally {
      setLoadingPlans(false);
    }
  }, [departmentId]);

  useEffect(() => {
    loadSettingsAndPlans();
  }, [loadSettingsAndPlans]);

  const allBlocks = useMemo(() => {
    const set = new Set<string>();
    rooms
      .filter((r) => r.active && ['CLASSROOM', 'SEMINAR_HALL', 'AUDITORIUM', 'LAB', 'COMPUTER_LAB'].includes(r.roomType))
      .forEach((r) => {
        if (r.building?.trim()) set.add(r.building.trim());
      });
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rooms]);

  const savePolicy = async () => {
    setSavingPolicy(true);
    try {
      await apiFetch('/api/exams/settings', {
        method: 'PUT',
        body: JSON.stringify({
          examSeatsPerRoomMin: minSeatsPerRoom,
          examSeatsPerRoomMax: maxSeatsPerRoom,
          invigilatorsPerRoom,
          includeLabsByDefault: includeLabs,
        }),
      });
      toast.success('Saved default exam seating policy (25–30 balanced rule).');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save exam policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!departmentId) {
      toast.error('Select a department first.');
      return;
    }
    setCreatingPlan(true);
    try {
      await apiFetch('/api/exams/room-plans', {
        method: 'POST',
        body: JSON.stringify({
          departmentId,
          yearOrSemester: planForm.yearOrSemester,
          examType: planForm.examType,
          buildingName: planForm.buildingName || allBlocks[0] || '',
          floor: planForm.floor,
          roomFrom: planForm.roomFrom ? Number(planForm.roomFrom) : null,
          roomTo: planForm.roomTo ? Number(planForm.roomTo) : null,
          explicitRoomIds: planForm.explicitRoomIds,
          priority: Number(planForm.priority) || 1,
        }),
      });
      toast.success('Exam room plan saved.');
      setPlanForm({
        buildingName: '',
        floor: '',
        yearOrSemester: 'ALL',
        examType: 'ALL',
        roomFrom: '',
        roomTo: '',
        priority: 1,
        explicitRoomIds: [],
      });
      loadSettingsAndPlans();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create exam room plan.');
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleDeletePlan = async (id: number) => {
    try {
      await apiFetch(`/api/exams/room-plans/${id}`, { method: 'DELETE' });
      toast.success('Exam room plan removed.');
      setPlans((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete exam room plan.');
    }
  };

  const toggleBlock = (bld: string) => {
    if (blockPriority.includes(bld)) {
      onChangeBlockPriority(blockPriority.filter((b) => b !== bld));
    } else {
      onChangeBlockPriority([...blockPriority, bld]);
    }
  };

  const moveBlock = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= blockPriority.length) return;
    const copy = [...blockPriority];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    onChangeBlockPriority(copy);
  };

  const roomsInChosenBlocks = useMemo(() => {
    const activeRooms = rooms.filter((r) => {
      if (!r.active) return false;
      const isBase = ['CLASSROOM', 'SEMINAR_HALL', 'AUDITORIUM'].includes(r.roomType);
      const isLab = r.roomType.includes('LAB') || r.roomType === 'WORKSHOP';
      return isBase || (includeLabs && isLab);
    });
    const selectedSet = new Set(blockPriority);
    const list =
      blockPriority.length > 0
        ? activeRooms.filter((r) => selectedSet.has((r.building || '').trim()))
        : activeRooms;

    const orderMap = new Map(blockPriority.map((b, i) => [b, i]));
    return [...list].sort((a, b) => {
      const ai = orderMap.has(a.building) ? orderMap.get(a.building)! : 999;
      const bi = orderMap.has(b.building) ? orderMap.get(b.building)! : 999;
      if (ai !== bi) return ai - bi;
      return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
    });
  }, [rooms, blockPriority, includeLabs]);

  const handleSeatOverrideChange = (roomId: number, raw: string) => {
    const next = { ...roomSeatOverrides };
    const trimmed = raw.trim();
    if (!trimmed) {
      delete next[String(roomId)];
    } else {
      const parsed = Math.max(1, Math.floor(Number(trimmed) || 0));
      if (parsed > 0) next[String(roomId)] = parsed;
      else delete next[String(roomId)];
    }
    onChangeRoomSeatOverrides(next);
  };

  const deptCode = departments.find((d) => d.id === departmentId)?.code || null;

  const previewExamMeta = {
    title: `${testLabel} (${examType})`,
    testLabel,
    examType,
    examDate,
    session,
    startTime,
    endTime,
    departmentCode: deptCode,
    semester: null,
    subjectCode: null,
    subjectName: null,
    instructions,
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#0F294A] dark:text-amber-400 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5" />
            Exam Room Plans, 25–30 Balanced Seating &amp; Auto-Fill
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Auto-fetches free classrooms/seminar halls (skipping rooms busy with other years&apos; classes, overlapping exams, or events) and balances 25–30 students per room following department Exam Room Plans first.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => setShowPlansPanel((s) => !s)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <ClipboardList className="w-3.5 h-3.5" />
            Room Plans ({plans.length})
          </button>
          <PressableButton
            type="button"
            disabled={autofillBusy}
            onClick={() =>
              onRunAutofill({
                minSeatsPerRoom,
                maxSeatsPerRoom,
                invigilatorsPerRoom,
                includeLabs,
              })
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {autofillBusy ? 'Auto-Filling...' : 'Auto-Fill Free Rooms'}
          </PressableButton>
        </div>
      </div>

      {/* Exam Seating Policy Bar (25–30 Balanced Seating + Labs Toggle + Invigilators/Room) */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-wrap items-end gap-3 text-xs">
        <div className="flex items-center gap-1.5 text-[#0F294A] dark:text-amber-400 font-semibold self-center mr-1">
          <Settings2 className="w-3.5 h-3.5" />
          Seating Policy:
        </div>
        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Min / Room</label>
          <input
            type="number"
            min={5}
            max={maxSeatsPerRoom}
            value={minSeatsPerRoom}
            onChange={(e) => setMinSeatsPerRoom(Math.max(5, Number(e.target.value) || 25))}
            className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          />
        </div>
        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Max / Room</label>
          <input
            type="number"
            min={minSeatsPerRoom}
            max={80}
            value={maxSeatsPerRoom}
            onChange={(e) => setMaxSeatsPerRoom(Math.max(10, Number(e.target.value) || 30))}
            className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          />
        </div>
        <div>
          <label className="block text-[10px] font-semibold text-slate-500 uppercase">Invigilators / Room</label>
          <input
            type="number"
            min={1}
            max={4}
            value={invigilatorsPerRoom}
            onChange={(e) => setInvigilatorsPerRoom(Math.max(1, Math.min(4, Number(e.target.value) || 1)))}
            className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
          />
        </div>
        <label className="inline-flex items-center gap-1.5 self-center text-xs text-slate-700 dark:text-slate-300 cursor-pointer px-2 py-1">
          <input
            type="checkbox"
            checked={includeLabs}
            onChange={(e) => setIncludeLabs(e.target.checked)}
            className="rounded border-slate-300"
          />
          Include Labs
        </label>
        {canEditPolicy && (
          <button
            type="button"
            disabled={savingPolicy}
            onClick={savePolicy}
            className="ml-auto px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            {savingPolicy ? 'Saving...' : 'Save as Campus Default'}
          </button>
        )}
      </div>

      {/* Collapsible Exam Room Plans Manager */}
      {showPlansPanel && (
        <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                Department Exam Room Plans {deptCode ? `(${deptCode})` : ''}
              </div>
              <p className="text-[11px] text-slate-500">
                Define preferred room ranges (e.g., M-Block Rooms 505–515) or select specific rooms. Auto-allocation fills these rooms first before overflowing to other blocks.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreatePlan} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs items-end">
            <div className="lg:col-span-2">
              <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5">Block / Building</label>
              <select
                value={planForm.buildingName}
                onChange={(e) => setPlanForm({ ...planForm, buildingName: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                <option value="">Select Block...</option>
                {allBlocks.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5">Room From #</label>
              <input
                type="number"
                placeholder="e.g. 505"
                value={planForm.roomFrom}
                onChange={(e) => setPlanForm({ ...planForm, roomFrom: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5">Room To #</label>
              <input
                type="number"
                placeholder="e.g. 515"
                value={planForm.roomTo}
                onChange={(e) => setPlanForm({ ...planForm, roomTo: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5">Exam Type / Sem</label>
              <div className="flex gap-1">
                <select
                  value={planForm.examType}
                  onChange={(e) => setPlanForm({ ...planForm, examType: e.target.value })}
                  className="w-1/2 px-1.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="ALL">ALL</option>
                  <option value="CCE">CCE/CIE</option>
                  <option value="SEE">SEE</option>
                </select>
                <select
                  value={planForm.yearOrSemester}
                  onChange={(e) => setPlanForm({ ...planForm, yearOrSemester: e.target.value })}
                  className="w-1/2 px-1.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="ALL">All Sem</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                    <option key={s} value={`SEM_${s}`}>
                      Sem {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <button
                type="submit"
                disabled={creatingPlan}
                className="w-full inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {creatingPlan ? 'Adding...' : 'Add Plan'}
              </button>
            </div>
          </form>

          {/* Optional manual checklist of rooms */}
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-500">
              Or pick specific rooms manually (optional):
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2 rounded border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
              {rooms
                .filter((r) => r.active && (!planForm.buildingName || r.building === planForm.buildingName))
                .slice(0, 60)
                .map((rm) => {
                  const checked = planForm.explicitRoomIds.includes(rm.id);
                  return (
                    <label
                      key={rm.id}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                        checked
                          ? 'bg-[#0F294A] text-white border-[#0F294A]'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="hidden"
                        checked={checked}
                        onChange={() =>
                          setPlanForm((prev) => ({
                            ...prev,
                            explicitRoomIds: checked
                              ? prev.explicitRoomIds.filter((id) => id !== rm.id)
                              : [...prev.explicitRoomIds, rm.id],
                          }))
                        }
                      />
                      <span className="font-mono">{rm.roomNumber}</span>
                    </label>
                  );
                })}
            </div>
          </div>

          {loadingPlans ? (
            <div className="text-xs text-slate-500">Loading plans...</div>
          ) : plans.length === 0 ? (
            <div className="text-xs text-slate-500">No custom exam room plans yet — auto-allocation will use the department&apos;s home block first.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {plans.map((p) => (
                <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-white">{p.buildingName}</span>
                    {p.roomFrom !== null && p.roomTo !== null && (
                      <span className="ml-2 font-mono text-[#0F294A] dark:text-amber-400">
                        Rooms {p.roomFrom}–{p.roomTo}
                      </span>
                    )}
                    {p.explicitRoomIds?.length > 0 && (
                      <span className="ml-2 text-slate-500">
                        ({p.explicitRoomIds.length} explicit room{p.explicitRoomIds.length === 1 ? '' : 's'})
                      </span>
                    )}
                    <span className="ml-2 text-[11px] text-slate-500">
                      · {p.examType} · {p.yearOrSemester} · Priority #{p.priority}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeletePlan(p.id)}
                    className="p-1 rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                    title="Delete plan"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Block Selection */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          1. Choose Blocks / Buildings (leave unselected to auto-prioritize Exam Room Plans → Home Block → Shared Blocks):
        </div>
        <div className="flex flex-wrap gap-2">
          {allBlocks.map((bld) => {
            const active = blockPriority.includes(bld);
            return (
              <button
                key={bld}
                type="button"
                onClick={() => toggleBlock(bld)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-600 dark:border-amber-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {active ? `#${blockPriority.indexOf(bld) + 1} ` : '+ '}
                {bld}
              </button>
            );
          })}
        </div>

        {/* Priority Order Controls */}
        {blockPriority.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-[11px] font-semibold text-slate-500">Priority Order:</span>
            {blockPriority.map((bld, idx) => (
              <div
                key={bld}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#0F294A]/20 dark:border-amber-500/30 text-xs font-semibold text-slate-800 dark:text-slate-200"
              >
                <span className="font-mono text-[#0F294A] dark:text-amber-400">{idx + 1}.</span>
                <span>{bld}</span>
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveBlock(idx, -1)}
                  className="p-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                  title="Move up in priority"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={idx === blockPriority.length - 1}
                  onClick={() => moveBlock(idx, 1)}
                  className="p-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                  title="Move down in priority"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Rooms in Chosen Blocks with Manual Seats Input */}
      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          2. Rooms in {blockPriority.length > 0 ? 'Chosen Blocks' : 'Campus'} ({roomsInChosenBlocks.length} rooms) — Manual Seats Override:
        </div>
        <div className="overflow-x-auto max-h-56 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 sticky top-0">
              <tr>
                <th className="p-2 font-semibold">Block / Building</th>
                <th className="p-2 font-semibold">Floor</th>
                <th className="p-2 font-semibold">Room</th>
                <th className="p-2 font-semibold">Type</th>
                <th className="p-2 font-semibold">Room Capacity</th>
                <th className="p-2 font-semibold">Seats for This Exam (optional)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {roomsInChosenBlocks.map((r) => (
                <tr key={r.id}>
                  <td className="p-2 text-slate-600 dark:text-slate-300">{r.building}</td>
                  <td className="p-2 text-[11px] text-slate-500">{r.floor || '—'}</td>
                  <td className="p-2 font-mono font-semibold text-slate-900 dark:text-white">{r.roomNumber}</td>
                  <td className="p-2 text-[11px] text-slate-500">{r.roomType}</td>
                  <td className="p-2 font-mono text-slate-700 dark:text-slate-300">{r.capacity}</td>
                  <td className="p-2">
                    <input
                      type="number"
                      min={1}
                      max={r.capacity}
                      placeholder={`Balanced (${minSeatsPerRoom}–${maxSeatsPerRoom})`}
                      value={roomSeatOverrides[String(r.id)] ?? ''}
                      onChange={(e) => handleSeatOverrideChange(r.id, e.target.value)}
                      className="w-40 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Adjacency Rule + Instructions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <label className="flex items-start gap-2.5 p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={avoidSameSubjectAdjacent}
            onChange={(e) => onChangeAvoidSameSubjectAdjacent(e.target.checked)}
            className="mt-0.5 rounded border-slate-300"
          />
          <span>
            <strong className="text-slate-900 dark:text-white block">
              Do not seat two students writing the same subject next to each other
            </strong>
            <span className="text-[11px] text-slate-500">
              Assigns alternating bench seats (e.g., B01-A, B02-A) and respects alternating bench capacity within the 25–30 balanced rule.
            </span>
          </span>
        </label>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Exam Instructions (shown to students &amp; printed on seat slips)
          </label>
          <textarea
            rows={2}
            value={instructions}
            onChange={(e) => onChangeInstructions(e.target.value)}
            placeholder="e.g., Report 15 minutes early with VVCE ID card. Scientific non-programmable calculators permitted."
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          />
        </div>
      </div>

      {/* Auto-Fill Seating Preview Results */}
      {autofillPreview && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          {autofillPreview.shortfall > 0 && (
            <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <div>
                <div className="font-bold">
                  Seat Shortage: Missing {autofillPreview.shortfall} seat(s) ({autofillPreview.totalAllocated} of {autofillPreview.totalStudents} seated)
                </div>
                <div>{autofillPreview.warning}</div>
              </div>
            </div>
          )}

          {autofillPreview.shortfall === 0 && autofillPreview.warning && (
            <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <div>{autofillPreview.warning}</div>
            </div>
          )}

          <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              Seated {autofillPreview.totalAllocated} of {autofillPreview.totalStudents} students across{' '}
              {autofillPreview.seatAllocations.length} clash-free room(s)
              {autofillPreview.avoidSameSubjectAdjacent ? ' · Same-subject adjacency protection ON' : ''}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() =>
                  exportNoticeBoardChartPdf(
                    previewExamMeta,
                    autofillPreview.seatAllocations,
                    autofillPreview.blockSummary
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                <FileText className="w-3 h-3" />
                Notice-Board PDF
              </button>
              <button
                type="button"
                onClick={() =>
                  exportRoomWiseSeatingListsPdf(
                    previewExamMeta,
                    autofillPreview.seatAllocations,
                    autofillPreview.seatSlips
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                <Users className="w-3 h-3" />
                Room Lists PDF
              </button>
              <button
                type="button"
                onClick={() =>
                  exportSeatingPlanPdf(
                    previewExamMeta,
                    autofillPreview.seatAllocations,
                    autofillPreview.blockSummary
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                <FileText className="w-3 h-3" />
                Plan PDF
              </button>
              <button
                type="button"
                disabled={autofillPreview.seatSlips.length === 0}
                onClick={() => exportSeatSlipsPdf(previewExamMeta, autofillPreview.seatSlips)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3 h-3" />
                Seat Slips PDF
              </button>
              <button
                type="button"
                onClick={() =>
                  exportSeatingPlanAndSlipsExcel(
                    previewExamMeta,
                    autofillPreview.seatAllocations,
                    autofillPreview.blockSummary,
                    autofillPreview.seatSlips
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#0F294A] dark:bg-amber-600 text-[11px] font-semibold text-white cursor-pointer"
              >
                <FileSpreadsheet className="w-3 h-3" />
                Excel
              </button>
            </div>
          </div>

          {/* Block Overall Summary */}
          {autofillPreview.blockSummary.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {autofillPreview.blockSummary.map((b, idx) => (
                <div
                  key={idx}
                  className="px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-900 dark:text-amber-300"
                >
                  {b.building}: {b.roomRange} ({b.totalSeats} seats)
                </div>
              ))}
            </div>
          )}

          {/* Room-wise PRN range table */}
          {autofillPreview.seatAllocations.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="p-2.5 font-semibold">Block</th>
                    <th className="p-2.5 font-semibold">Floor</th>
                    <th className="p-2.5 font-semibold">Room</th>
                    <th className="p-2.5 font-semibold">Seats Used</th>
                    <th className="p-2.5 font-semibold">PRN Range (From – To)</th>
                    <th className="p-2.5 font-semibold">Invigilator(s)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {autofillPreview.seatAllocations.map((sa, idx) => (
                    <tr key={idx}>
                      <td className="p-2.5 text-slate-600 dark:text-slate-300">
                        {sa.building}
                        {sa.outsidePreferredBlock && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                            Outside Preferred Block
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 text-slate-500">{sa.floor || '—'}</td>
                      <td className="p-2.5 font-mono font-bold text-slate-900 dark:text-white">{sa.roomNumber}</td>
                      <td className="p-2.5 font-mono">
                        {sa.allocatedSeats}/{sa.capacity}
                        {sa.manualSeats ? (
                          <span className="ml-1 text-[10px] text-amber-700 dark:text-amber-400">(Manual)</span>
                        ) : null}
                      </td>
                      <td className="p-2.5 font-mono text-slate-700 dark:text-slate-300">
                        {sa.prnFrom && sa.prnTo ? `${sa.prnFrom} – ${sa.prnTo}` : '—'}
                      </td>
                      <td className="p-2.5 font-medium text-[#0F294A] dark:text-amber-400">{sa.invigilatorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {autofillPreview.skippedBusyRooms.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2.5 text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                Blocked / Unavailable Rooms ({autofillPreview.skippedBusyRooms.length}):
              </div>
              <div className="flex flex-wrap gap-1.5">
                {autofillPreview.skippedBusyRooms.slice(0, 10).map((r, i) => (
                  <span
                    key={i}
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                  >
                    <strong>{r.roomNumber}</strong> ({r.building}): {r.reason}
                  </span>
                ))}
                {autofillPreview.skippedBusyRooms.length > 10 && (
                  <span className="text-slate-500 self-center">
                    +{autofillPreview.skippedBusyRooms.length - 10} more
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
