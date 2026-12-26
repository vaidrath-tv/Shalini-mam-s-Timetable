import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  RotateCcw,
  Upload,
} from 'lucide-react';
import type { ManagedUser, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';
import { formatAcademicReviewStatusLabel, formatYearOfStudyLabel } from '../lib/studentYear';
import { AnimatedModal, useToast } from './MotionPrimitives';

interface RecalcPreviewItem {
  userId: number;
  fullName: string;
  prn: string | null;
  email: string;
  joiningYear: number | null;
  currentYearOfStudy: number | null;
  currentSemester: number | null;
  currentDepartmentCode: string | null;
  currentSectionLabel: string | null;
  nextYearOfStudy: number | null;
  nextSemester: number | null;
  nextDepartmentCode: string | null;
  status: string;
  action: string;
  needsSection: boolean;
  reason: string | null;
  changedFields: string[];
}

interface RecalcPreviewPayload {
  academicYear: { id: number | null; label: string; startYear: number | null; term: 'ODD' | 'EVEN' };
  summary: {
    totalStudents: number;
    toUpdate: number;
    noChange: number;
    overridden: number;
    alreadyPromoted: number;
    completionReview: number;
    adminReview: number;
    unparsed: number;
    needsSection: number;
  };
  items: RecalcPreviewItem[];
}

const ACTION_STYLE: Record<string, string> = {
  UPDATE: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
  NO_CHANGE: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  OVERRIDDEN: 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300',
  ALREADY_PROMOTED: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  COMPLETION_REVIEW: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  ADMIN_REVIEW: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
  UNPARSED: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

export const RecalculateYearsModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onApplied: () => void;
}> = ({ open, onClose, onApplied }) => {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<RecalcPreviewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filterAction, setFilterAction] = useState<string>('ALL');

  const loadPreview = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<RecalcPreviewPayload>('/api/admin/students/academic-recalculate/preview');
      setPreview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load preview.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setFilterAction('ALL');
      loadPreview();
    }
  }, [open]);

  const handleApply = async () => {
    setApplying(true);
    setError(null);
    try {
      const res = await apiFetch<{
        updatedCount: number;
        flaggedCount: number;
        skippedOverridden: number;
        skippedAlreadyPromoted: number;
      }>('/api/admin/students/academic-recalculate/apply', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success(
        'Year of study recalculated',
        `${res.updatedCount} updated, ${res.flaggedCount} flagged for review, ${res.skippedOverridden} override(s) preserved.`
      );
      onApplied();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply recalculation.');
    } finally {
      setApplying(false);
    }
  };

  const visibleItems = (preview?.items || []).filter(
    (item) => filterAction === 'ALL' || item.action === filterAction
  );

  return (
    <AnimatedModal
      open={open}
      onClose={onClose}
      title="Recalculate Students' Year of Study"
      subtitle="Uses the app's configured current academic year and term — never the calendar year. Manual overrides and already-promoted students are never overwritten."
      maxWidthClass="max-w-5xl"
    >
      <div className="space-y-4 text-xs">
        {loading ? (
          <div className="py-10 text-center text-slate-500">Calculating preview for all students...</div>
        ) : error ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 p-3 text-rose-700 dark:text-rose-300">
            {error}
          </div>
        ) : preview ? (
          <>
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-slate-700 dark:text-slate-200">
                <CalendarClock className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                <span>
                  Current Academic Year: <strong>{preview.academicYear.label || 'Not configured'}</strong> · Term:{' '}
                  <strong>{preview.academicYear.term}</strong>
                </span>
              </div>
              <select
                value={filterAction}
                onChange={(e) => setFilterAction(e.target.value)}
                className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
              >
                <option value="ALL">All Students ({preview.summary.totalStudents})</option>
                <option value="UPDATE">Will Update ({preview.summary.toUpdate})</option>
                <option value="OVERRIDDEN">Overrides Preserved ({preview.summary.overridden})</option>
                <option value="ALREADY_PROMOTED">Already Promoted ({preview.summary.alreadyPromoted})</option>
                <option value="COMPLETION_REVIEW">Completion Review ({preview.summary.completionReview})</option>
                <option value="ADMIN_REVIEW">Admin Review ({preview.summary.adminReview})</option>
                <option value="UNPARSED">Needs Joining Year ({preview.summary.unparsed})</option>
              </select>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
              {[
                ['Will Update', preview.summary.toUpdate, 'text-sky-700 dark:text-sky-300'],
                ['Overrides Kept', preview.summary.overridden, 'text-purple-700 dark:text-purple-300'],
                ['Already Promoted', preview.summary.alreadyPromoted, 'text-emerald-700 dark:text-emerald-300'],
                ['Completion Review', preview.summary.completionReview, 'text-amber-700 dark:text-amber-300'],
                ['Admin Review', preview.summary.adminReview, 'text-rose-700 dark:text-rose-300'],
                ['Needs Section', preview.summary.needsSection, 'text-slate-700 dark:text-slate-200'],
              ].map(([label, val, cls]) => (
                <div key={String(label)} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-[10px] text-slate-500">{label}</div>
                  <div className={`text-lg font-bold font-mono tabular-nums ${cls}`}>{val}</div>
                </div>
              ))}
            </div>

            <div className="max-h-80 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-slate-500 uppercase">
                  <tr>
                    <th className="py-2 px-3">Student</th>
                    <th className="py-2 px-3">Join</th>
                    <th className="py-2 px-3">Current</th>
                    <th className="py-2 px-3">Proposed</th>
                    <th className="py-2 px-3">Action</th>
                    <th className="py-2 px-3">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleItems.map((item) => (
                    <tr key={item.userId}>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">{item.fullName}</div>
                        <div className="font-mono text-[10px] text-slate-500">{item.prn || item.email}</div>
                      </td>
                      <td className="py-2 px-3 font-mono">{item.joiningYear ?? '—'}</td>
                      <td className="py-2 px-3">
                        {item.currentDepartmentCode || '—'} · Yr {item.currentYearOfStudy ?? '—'} · Sem {item.currentSemester ?? '—'}
                        {item.currentSectionLabel ? ` (${item.currentSectionLabel})` : ''}
                      </td>
                      <td className="py-2 px-3 font-medium text-slate-900 dark:text-white">
                        {item.nextDepartmentCode || '—'} · Yr {item.nextYearOfStudy ?? '—'} · Sem {item.nextSemester ?? '—'}
                      </td>
                      <td className="py-2 px-3">
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${ACTION_STYLE[item.action] || ACTION_STYLE.NO_CHANGE}`}>
                          {item.action.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-slate-500 max-w-xs">{item.reason || '—'}</td>
                    </tr>
                  ))}
                  {visibleItems.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No students in this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApply}
                disabled={applying || (preview.summary.toUpdate === 0 && preview.summary.completionReview === 0 && preview.summary.adminReview === 0 && preview.summary.unparsed === 0)}
                className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {applying ? 'Applying...' : `Apply (${preview.summary.toUpdate} Update${preview.summary.toUpdate === 1 ? '' : 's'})`}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </AnimatedModal>
  );
};

export const StudentAcademicOverrideModal: React.FC<{
  student: ManagedUser | null;
  reference: ReferenceData;
  onClose: () => void;
  onSaved: () => void;
}> = ({ student, reference, onClose, onSaved }) => {
  const toast = useToast();
  const [yearOfStudy, setYearOfStudy] = useState('');
  const [semester, setSemester] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (student) {
      setYearOfStudy(student.yearOfStudy ? String(student.yearOfStudy) : student.semester ? String(Math.ceil(student.semester / 2)) : '');
      setSemester(student.semester ? String(student.semester) : '');
      setDepartmentId(student.departmentId ? String(student.departmentId) : '');
      setSectionId(student.sectionId ? String(student.sectionId) : '');
      setReason(student.academicAssignment?.overrideReason || '');
      setError(null);
    }
  }, [student]);

  if (!student) return null;

  const isOverridden = student.academicReviewStatus === 'OVERRIDDEN' || Boolean(student.academicAssignment?.manualOverride);
  const availableSections = reference.sections.filter(
    (s) => !departmentId || String(s.departmentId) === departmentId
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Enter a reason (e.g. Lateral entry, Transfer, Year-back, Branch change).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/admin/students/${student.id}/academic-override`, {
        method: 'PATCH',
        body: JSON.stringify({
          yearOfStudy: yearOfStudy ? Number(yearOfStudy) : undefined,
          semester: semester ? Number(semester) : undefined,
          departmentId: departmentId ? Number(departmentId) : null,
          sectionId: sectionId ? Number(sectionId) : null,
          reason: reason.trim(),
        }),
      });
      toast.success('Override saved', `${student.fullName} is locked against automatic recalculation.`);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save override.');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setError(null);
    try {
      await apiFetch(`/api/admin/students/${student.id}/academic-reset`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success('Reset to automatic', `${student.fullName} will follow the app's current academic year and term.`);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset to automatic.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <AnimatedModal
      open={Boolean(student)}
      onClose={onClose}
      title="Override Academic Assignment"
      subtitle={`${student.fullName} · ${student.prn || student.email} · Status: ${formatAcademicReviewStatusLabel(student.academicReviewStatus)}`}
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSave} className="space-y-3.5 text-xs">
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 p-3 text-slate-600 dark:text-slate-300">
          Joining Year: <strong>{student.joiningYear ?? '—'}</strong> · Current:{' '}
          <strong>{formatYearOfStudyLabel(student.yearOfStudy)}</strong> · Sem <strong>{student.semester ?? '—'}</strong>
          {isOverridden && (
            <span className="ml-2 font-bold text-purple-700 dark:text-purple-300">(Manual override active)</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block font-semibold mb-1">Year of Study</label>
            <select
              value={yearOfStudy}
              onChange={(e) => setYearOfStudy(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="">Keep unchanged</option>
              {[1, 2, 3, 4].map((y) => (
                <option key={y} value={y}>{formatYearOfStudyLabel(y)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Semester</label>
            <select
              value={semester}
              onChange={(e) => setSemester(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="">Keep unchanged</option>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                <option key={s} value={s}>Semester {s}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block font-semibold mb-1">Branch / Department</label>
            <select
              value={departmentId}
              onChange={(e) => {
                setDepartmentId(e.target.value);
                setSectionId('');
              }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="">Unassigned</option>
              {reference.departments.map((d) => (
                <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Section</label>
            <select
              value={sectionId}
              onChange={(e) => setSectionId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="">Unassigned</option>
              {availableSections.map((s) => {
                const d = reference.departments.find((x) => x.id === s.departmentId);
                return (
                  <option key={s.id} value={s.id}>
                    {d?.code || ''} Sem {s.semester} - Sec {s.name}
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        <div>
          <label className="block font-semibold mb-1">Reason for Override</label>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {['Lateral entry (2nd year)', 'Transfer student', 'Year-back', 'Branch change'].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setReason(preset)}
                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                {preset}
              </button>
            ))}
          </div>
          <input
            type="text"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Lateral entry joining directly in 2nd year"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
          />
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 p-2.5 text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <button
            type="button"
            onClick={handleReset}
            disabled={resetting}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-semibold hover:bg-amber-50 dark:hover:bg-amber-950/30 cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {resetting ? 'Resetting...' : 'Reset to automatic'}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Override'}
            </button>
          </div>
        </div>
      </form>
    </AnimatedModal>
  );
};

export const BulkAssignSectionModal: React.FC<{
  open: boolean;
  studentIds: number[];
  reference: ReferenceData;
  onClose: () => void;
  onApplied: () => void;
}> = ({ open, studentIds, reference, onClose, onApplied }) => {
  const toast = useToast();
  const [sectionId, setSectionId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSectionId('');
      setError(null);
    }
  }, [open]);

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sectionId) {
      setError('Choose a target section.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ assignedCount: number; skippedCount: number }>(
        '/api/admin/students/bulk-assign-section',
        {
          method: 'POST',
          body: JSON.stringify({
            studentIds,
            sectionId: Number(sectionId),
            confirmOverwrite: true,
          }),
        }
      );
      toast.success('Section assigned', `${res.assignedCount} student(s) updated (${res.skippedCount} skipped).`);
      onApplied();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign section.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatedModal
      open={open}
      onClose={onClose}
      title="Bulk Assign Section"
      subtitle={`Assign ${studentIds.length} selected account(s) to an exact section. Non-student accounts are skipped automatically.`}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleAssign} className="space-y-4 text-xs">
        <div>
          <label className="block font-semibold mb-1">Target Section</label>
          <select
            required
            value={sectionId}
            onChange={(e) => setSectionId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
          >
            <option value="">Select section...</option>
            {reference.sections.map((s) => {
              const d = reference.departments.find((x) => x.id === s.departmentId);
              return (
                <option key={s.id} value={s.id}>
                  {d?.code || ''} · Sem {s.semester} - Sec {s.name}
                </option>
              );
            })}
          </select>
        </div>
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 p-2.5 text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-50"
          >
            {saving ? 'Assigning...' : 'Assign Section'}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
};

function parseSimpleSectionCsv(text: string): Array<Record<string, string>> {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
  return lines.slice(1).map((line) => {
    const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = cols[i] ?? '';
    });
    return row;
  });
}

export const BulkAssignSectionCsvModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onApplied: () => void;
}> = ({ open, onClose, onApplied }) => {
  const toast = useToast();
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState<{
    validRows: Array<{
      row: number;
      identifier: string;
      fullName: string;
      prn?: string | null;
      email?: string | null;
      currentSectionLabel: string | null;
      targetSectionLabel: string;
      isOverwrite: boolean;
    }>;
    rowErrors: Array<{ row: number; identifier: string; reason: string }>;
    overwriteCount: number;
    totalRows: number;
  } | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCsvText('');
      setPreview(null);
      setConfirmOverwrite(false);
      setError(null);
    }
  }, [open]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setPreview(null);
    setError(null);
  };

  const handlePreview = async () => {
    const rows = parseSimpleSectionCsv(csvText);
    if (rows.length === 0) {
      setError('Include a header row (e.g. prn,email,branch,semester,section) and at least one student row.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<typeof preview>('/api/admin/students/bulk-assign-section-csv/preview', {
        method: 'POST',
        body: JSON.stringify({ rows }),
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to validate CSV.');
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    const rows = parseSimpleSectionCsv(csvText);
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ assignedCount: number; skippedOverwriteCount: number; errorCount: number }>(
        '/api/admin/students/bulk-assign-section-csv/apply',
        {
          method: 'POST',
          body: JSON.stringify({ rows, confirmOverwrite }),
        }
      );
      toast.success(
        'CSV section assignment complete',
        `${res.assignedCount} assigned, ${res.skippedOverwriteCount} overwrite(s) skipped, ${res.errorCount} error(s).`
      );
      onApplied();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply CSV.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatedModal
      open={open}
      onClose={onClose}
      title="Bulk Assign Sections by CSV"
      subtitle="Upload or paste CSV with columns: prn,email,branch,semester,section. Preview validates every row before applying; sections are never guessed."
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold cursor-pointer">
            <Upload className="w-3.5 h-3.5" /> Upload CSV File
            <input type="file" accept=".csv,text/csv" onChange={handleFileChange} className="hidden" />
          </label>
          <span className="text-[11px] text-slate-500 font-mono">prn,email,branch,semester,section</span>
        </div>

        <textarea
          rows={5}
          value={csvText}
          onChange={(e) => {
            setCsvText(e.target.value);
            setPreview(null);
          }}
          placeholder={'prn,email,branch,semester,section\n26vvcecseaiml0198,26vvcecseaiml0198@vvce.ac.in,CSE-AIML,1,A'}
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 font-mono text-[11px]"
        />

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 p-2.5 text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {preview && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5" /> {preview.validRows.length} Valid
              </span>
              {preview.overwriteCount > 0 && (
                <span className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="w-3.5 h-3.5" /> {preview.overwriteCount} Overwrite(s)
                </span>
              )}
              {preview.rowErrors.length > 0 && (
                <span className="font-semibold text-rose-600 dark:text-rose-400">
                  {preview.rowErrors.length} Error(s)
                </span>
              )}
            </div>

            {preview.overwriteCount > 0 && (
              <label className="flex items-center gap-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-2.5 text-amber-900 dark:text-amber-200">
                <input
                  type="checkbox"
                  checked={confirmOverwrite}
                  onChange={(e) => setConfirmOverwrite(e.target.checked)}
                />
                Confirm overwriting existing section assignments ({preview.overwriteCount} student(s)).
              </label>
            )}

            <div className="max-h-56 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-1.5 px-3">Row</th>
                    <th className="py-1.5 px-3">Student</th>
                    <th className="py-1.5 px-3">Current Section</th>
                    <th className="py-1.5 px-3">Target Section</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {preview.validRows.map((r) => (
                    <tr key={r.row} className={r.isOverwrite ? 'bg-amber-50/50 dark:bg-amber-950/20' : ''}>
                      <td className="py-1.5 px-3 font-mono">{r.row}</td>
                      <td className="py-1.5 px-3">
                        <strong>{r.fullName}</strong> ({r.prn || r.email})
                      </td>
                      <td className="py-1.5 px-3 text-slate-500">{r.currentSectionLabel || 'Unassigned'}</td>
                      <td className="py-1.5 px-3 font-semibold">{r.targetSectionLabel}</td>
                    </tr>
                  ))}
                  {preview.rowErrors.map((e) => (
                    <tr key={`err-${e.row}`} className="bg-rose-50/60 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300">
                      <td className="py-1.5 px-3 font-mono">{e.row}</td>
                      <td className="py-1.5 px-3 font-mono">{e.identifier}</td>
                      <td colSpan={2} className="py-1.5 px-3">{e.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
          >
            Cancel
          </button>
          {!preview ? (
            <button
              type="button"
              onClick={handlePreview}
              disabled={busy || !csvText.trim()}
              className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {busy ? 'Validating...' : 'Preview & Validate'}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleApply}
              disabled={busy || preview.validRows.length === 0}
              className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {busy ? 'Applying...' : `Apply (${preview.validRows.length} Valid)`}
            </button>
          )}
        </div>
      </div>
    </AnimatedModal>
  );
};
