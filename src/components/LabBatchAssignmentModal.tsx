import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  Loader2,
  Save,
  Search,
  Shuffle,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface LabBatchStudentRow {
  id: number;
  fullName: string;
  prn: string | null;
  email: string;
  role: string;
  labBatch: string | null;
}

interface LabBatchResponse {
  section: {
    id: number;
    name: string;
    semester: number;
    departmentId: number;
    departmentCode: string;
    departmentName: string;
    labBatches: string[];
  };
  students: LabBatchStudentRow[];
  counts: Record<string, number>;
}

interface Props {
  open: boolean;
  sectionId: number | null;
  onClose: () => void;
  onSaved?: () => void;
}

export const LabBatchAssignmentModal: React.FC<Props> = ({
  open,
  sectionId,
  onClose,
  onSaved,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [data, setData] = useState<LabBatchResponse | null>(null);
  const [assignments, setAssignments] = useState<Record<number, string>>({});
  const [search, setSearch] = useState('');
  const [dirty, setDirty] = useState(false);

  const loadSection = async () => {
    if (!sectionId) return;
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<LabBatchResponse>(`/api/sections/${sectionId}/lab-batches`);
      setData(res);
      const map: Record<number, string> = {};
      for (const s of res.students) {
        map[s.id] = s.labBatch || '';
      }
      setAssignments(map);
      setDirty(false);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Unable to load section lab batches.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && sectionId) {
      loadSection();
    }
  }, [open, sectionId]);

  const batchLabels = useMemo(
    () => (data?.section.labBatches && data.section.labBatches.length > 0 ? data.section.labBatches : ['B1', 'B2']),
    [data]
  );

  const filteredStudents = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    if (!q) return data.students;
    return data.students.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        (s.prn || '').toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        (assignments[s.id] || '').toLowerCase().includes(q)
    );
  }, [data, search, assignments]);

  const batchCounts = useMemo(() => {
    const counts: Record<string, number> = { UNASSIGNED: 0 };
    for (const label of batchLabels) counts[label] = 0;
    for (const s of data?.students || []) {
      const val = assignments[s.id] || '';
      if (!val) counts.UNASSIGNED += 1;
      else counts[val] = (counts[val] || 0) + 1;
    }
    return counts;
  }, [data, batchLabels, assignments]);

  const handleAutoSplit = async () => {
    if (!sectionId) return;
    setSplitting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{
        sectionId: number;
        labBatches: string[];
        committed: boolean;
        assignments: Array<{ userId: number; labBatch: string }>;
      }>(`/api/sections/${sectionId}/lab-batches/auto-split`, {
        method: 'POST',
        body: JSON.stringify({ commit: false }),
      });
      const next: Record<number, string> = { ...assignments };
      for (const a of res.assignments) {
        next[a.userId] = a.labBatch;
      }
      setAssignments(next);
      setDirty(true);
      setMessage(
        `Auto-split ${res.assignments.length} student(s) in USN order across ${res.labBatches.join(', ')}. Review and click Save Lab Batches.`
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Auto-split failed.');
    } finally {
      setSplitting(false);
    }
  };

  const handleSave = async () => {
    if (!sectionId || !data) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const payload = data.students.map((s) => ({
        userId: s.id,
        labBatch: assignments[s.id] ? assignments[s.id] : null,
      }));
      const res = await apiFetch<{ updated: boolean; updatedCount: number; labBatches: string[] }>(
        `/api/sections/${sectionId}/lab-batches`,
        {
          method: 'PUT',
          body: JSON.stringify({ assignments: payload }),
        }
      );
      setDirty(false);
      setMessage(`Saved lab batch assignments for ${res.updatedCount} student(s).`);
      onSaved?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to save lab batches.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300">
              <FlaskConical className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Lab Batch Assignment
              </h2>
              {data ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {data.section.departmentCode} · Sem {data.section.semester} · Section{' '}
                  {data.section.name} · {batchLabels.length} Lab Batches ({batchLabels.join(', ')})
                </p>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Assign students into lab batches by USN order or manually.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200">
              {error}
            </div>
          )}
          {message && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{message}</span>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin" />
              Loading section roster…
            </div>
          ) : data ? (
            <>
              {/* Summary + Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                    <Users className="h-3.5 w-3.5" />
                    {data.students.length} Students
                  </span>
                  <span className="text-slate-300 dark:text-slate-600">|</span>
                  {batchLabels.map((label) => (
                    <span
                      key={label}
                      className="rounded-md bg-white px-2 py-1 font-medium text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
                    >
                      {label}: <strong>{batchCounts[label] || 0}</strong>
                    </span>
                  ))}
                  {batchCounts.UNASSIGNED > 0 && (
                    <span className="rounded-md bg-amber-50 px-2 py-1 font-medium text-amber-800 ring-1 ring-amber-200 dark:bg-amber-900/30 dark:text-amber-200 dark:ring-amber-700/60">
                      Unassigned: <strong>{batchCounts.UNASSIGNED}</strong>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoSplit}
                    disabled={splitting || data.students.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50 dark:border-teal-700 dark:bg-teal-900/30 dark:text-teal-200"
                  >
                    {splitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Shuffle className="h-3.5 w-3.5" />
                    )}
                    Auto-Split by USN
                  </button>
                </div>
              </div>

              {/* Search */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by USN, student name, email, or batch…"
                  className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 focus:border-[#0F294A] focus:outline-hidden dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              {/* Roster table */}
              {data.students.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500 dark:border-slate-700">
                  No students are enrolled in this section yet.
                </div>
              ) : (
                <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5">#</th>
                        <th className="px-4 py-2.5">USN / PRN</th>
                        <th className="px-4 py-2.5">Student</th>
                        <th className="px-4 py-2.5">Role</th>
                        <th className="px-4 py-2.5 text-right">Lab Batch</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredStudents.map((s, idx) => (
                        <tr
                          key={s.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                        >
                          <td className="px-4 py-2.5 text-xs text-slate-400">{idx + 1}</td>
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200">
                            {s.prn || '—'}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-900 dark:text-white">
                              {s.fullName}
                            </div>
                            <div className="text-xs text-slate-500">{s.email}</div>
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <span
                              className={`rounded-md px-2 py-0.5 font-semibold ${
                                s.role === 'CR'
                                  ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300'
                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                              }`}
                            >
                              {s.role}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <select
                              value={assignments[s.id] || ''}
                              onChange={(e) => {
                                setAssignments((prev) => ({ ...prev, [s.id]: e.target.value }));
                                setDirty(true);
                              }}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#0F294A] focus:outline-hidden dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            >
                              <option value="">Unassigned</option>
                              {batchLabels.map((label) => (
                                <option key={label} value={label}>
                                  Batch {label}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900/80">
          <p className="text-xs text-slate-500">
            {dirty
              ? 'Unsaved changes — click Save Lab Batches to apply to student timetables.'
              : 'Students see only their assigned lab batch automatically.'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loading || !data || data.students.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173a67] disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save Lab Batches
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
