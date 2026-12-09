import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  HelpCircle,
  MessageSquare,
  Plus,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import type { AuthUser, ReferenceData, StudentDoubtRequest } from '../types';
import { apiFetch } from '../lib/api';
import { useToast } from './MotionPrimitives';

interface AcademicDoubtsViewProps {
  user: AuthUser;
  reference: ReferenceData;
  onRefreshWorkspace?: () => void;
}

const STATUS_STYLE: Record<string, string> = {
  SUBMITTED: 'text-sky-700 dark:text-sky-400',
  PENDING: 'text-amber-700 dark:text-amber-400',
  ACCEPTED: 'text-emerald-700 dark:text-emerald-400',
  TIME_SUGGESTED: 'text-indigo-700 dark:text-indigo-400',
  ANSWERED: 'text-teal-700 dark:text-teal-400',
  RESOLVED: 'text-emerald-700 dark:text-emerald-400',
  REJECTED: 'text-rose-700 dark:text-rose-400',
};

export const AcademicDoubtsView: React.FC<AcademicDoubtsViewProps> = ({
  user,
  reference,
  onRefreshWorkspace,
}) => {
  const toast = useToast();
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const isStaff = !isStudentOrCr && user.role !== 'NON_FACULTY';

  const [doubts, setDoubts] = useState<StudentDoubtRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Ask a Doubt modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    facultyId: String(reference.faculty[0]?.id || ''),
    subjectId: '',
    title: '',
    description: '',
    consultationMethod: 'FACE_TO_FACE',
    preferredDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    preferredTime: '14:00',
  });

  // Response / action state
  const [replyText, setReplyText] = useState('');
  const [suggestDate, setSuggestDate] = useState(new Date(Date.now() + 86400_000).toISOString().slice(0, 10));
  const [suggestTime, setSuggestTime] = useState('15:00');
  const [showSuggestBox, setShowSuggestBox] = useState(false);
  const [acting, setActing] = useState(false);

  const loadDoubts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<StudentDoubtRequest[]>('/api/doubts');
      setDoubts(res || []);
      if (res && res.length > 0 && !selectedId) {
        setSelectedId(res[0].id);
      }
    } catch {
      setDoubts([]);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadDoubts();
  }, [loadDoubts]);

  const filtered = useMemo(() => {
    if (statusFilter === 'ALL') return doubts;
    return doubts.filter((d) => d.status === statusFilter);
  }, [doubts, statusFilter]);

  const selected = useMemo(
    () => filtered.find((d) => d.id === selectedId) || filtered[0] || null,
    [filtered, selectedId]
  );

  const handleCreateDoubt = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await apiFetch<{ id: number }>('/api/doubts', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: Number(form.facultyId),
          departmentId: user.departmentId,
          semester: user.semester,
          sectionId: user.sectionId,
          subjectId: form.subjectId ? Number(form.subjectId) : null,
          title: form.title,
          description: form.description,
          consultationMethod: form.consultationMethod,
          preferredDate: form.preferredDate,
          preferredTime: form.preferredTime,
        }),
      });
      toast.success('Academic doubt submitted and faculty notified.');
      setShowNewModal(false);
      setForm((f) => ({ ...f, title: '', description: '' }));
      setSelectedId(created.id);
      await loadDoubts();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit doubt.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (
    action:
      | 'ACCEPT'
      | 'REJECT'
      | 'SUGGEST_TIME'
      | 'ANSWER'
      | 'REQUEST_INFO'
      | 'RESOLVE'
      | 'STUDENT_REPLY'
      | 'ACCEPT_SUGGESTED_TIME'
  ) => {
    if (!selected) return;
    setActing(true);
    try {
      await apiFetch(`/api/doubts/${selected.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          message: replyText.trim(),
          suggestedDate: action === 'SUGGEST_TIME' ? suggestDate : undefined,
          suggestedTime: action === 'SUGGEST_TIME' ? suggestTime : undefined,
        }),
      });
      toast.success(`Doubt updated (${action.replace(/_/g, ' ').toLowerCase()}).`);
      setReplyText('');
      setShowSuggestBox(false);
      await loadDoubts();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Student–Faculty Academic Mentoring
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            {isStudentOrCr ? 'My Academic Doubts' : 'Academic Doubts Inbox'}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {isStudentOrCr
              ? 'Submit subject doubts to your faculty, schedule consultation times, and track responses privately.'
              : 'Review student doubt requests, provide written answers, schedule consultation slots, and mark resolved.'}
          </p>
        </div>

        {isStudentOrCr && (
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Ask a Doubt
          </button>
        )}
      </div>

      {/* Status Filter Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {['ALL', 'PENDING', 'ACCEPTED', 'TIME_SUGGESTED', 'ANSWERED', 'RESOLVED', 'REJECTED'].map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
              statusFilter === st
                ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {st === 'ALL' ? `All (${doubts.length})` : st.replace(/_/g, ' ')}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          Loading academic doubts...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
          <HelpCircle className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600" />
          <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            No academic doubt threads found
          </div>
          <p className="text-xs text-slate-500">
            {isStudentOrCr
              ? 'Click "Ask a Doubt" or open any faculty profile to request academic assistance.'
              : 'Student doubt submissions addressed to you will appear here.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* List Column */}
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 max-h-[620px] overflow-y-auto">
            {filtered.map((d) => {
              const active = selected?.id === d.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSelectedId(d.id)}
                  className={`w-full text-left p-4 space-y-1 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F294A]/5 dark:bg-amber-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className={`font-bold ${STATUS_STYLE[d.status] || 'text-slate-500'}`}>
                      {d.status.replace(/_/g, ' ')}
                    </span>
                    <span className="font-mono text-slate-400">{d.createdAt.slice(0, 10)}</span>
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">{d.title}</div>
                  <div className="text-xs text-slate-500 truncate">
                    {isStudentOrCr
                      ? `To: ${d.facultyName}`
                      : `From: ${d.studentName}${d.studentPrn ? ` (${d.studentPrn})` : ''}`}
                    {d.subjectCode ? ` · ${d.subjectCode}` : ''}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Detail Thread Column */}
          {selected && (
            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div className="border-b border-slate-100 dark:border-slate-800 pb-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`font-bold ${STATUS_STYLE[selected.status] || 'text-slate-500'}`}>
                      {selected.status.replace(/_/g, ' ')}
                    </span>
                    <span className="font-mono text-slate-500">
                      {selected.consultationMethod.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">{selected.title}</h2>
                  <div className="text-xs text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
                    <span>
                      Student: <strong>{selected.studentName}</strong>
                      {selected.studentPrn ? ` (${selected.studentPrn})` : ''}
                    </span>
                    <span>
                      Faculty: <strong>{selected.facultyName}</strong>
                    </span>
                    {selected.subjectCode && (
                      <span>
                        Subject: {selected.subjectCode} — {selected.subjectName}
                      </span>
                    )}
                    {selected.preferredDate && (
                      <span className="font-mono">
                        Preferred: {selected.preferredDate} {selected.preferredTime || ''}
                      </span>
                    )}
                  </div>
                  {selected.suggestedDate && (
                    <div className="mt-2 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 px-3 py-2 text-xs text-indigo-900 dark:text-indigo-200 flex items-center justify-between gap-2">
                      <span>
                        <Clock className="w-3.5 h-3.5 inline mr-1" />
                        Suggested Consultation Time: <strong className="font-mono">{selected.suggestedDate} at {selected.suggestedTime}</strong>
                      </span>
                      {isStudentOrCr && selected.status === 'TIME_SUGGESTED' && (
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('ACCEPT_SUGGESTED_TIME')}
                          className="px-2.5 py-1 rounded bg-indigo-600 text-white font-semibold cursor-pointer"
                        >
                          Confirm Time
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Original Question */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3.5 text-sm text-slate-800 dark:text-slate-200">
                  {selected.description}
                </div>

                {/* Conversation History */}
                <div className="space-y-2.5 max-h-64 overflow-y-auto">
                  {selected.responses.map((r) => (
                    <div
                      key={r.id}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {r.senderName} · {r.responseType.replace(/_/g, ' ')}
                        </span>
                        <span className="font-mono">{r.createdAt.slice(0, 16).replace('T', ' ')}</span>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300">{r.message}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Action Controls */}
              {selected.status !== 'RESOLVED' && selected.status !== 'REJECTED' && (
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-3">
                  <textarea
                    rows={2}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={
                      isStaff
                        ? 'Write an answer, request additional details, or provide a rejection/reschedule note...'
                        : 'Add a follow-up reply for your faculty...'
                    }
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />

                  {showSuggestBox && isStaff && (
                    <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs">
                      <input
                        type="date"
                        value={suggestDate}
                        onChange={(e) => setSuggestDate(e.target.value)}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                      />
                      <input
                        type="time"
                        value={suggestTime}
                        onChange={(e) => setSuggestTime(e.target.value)}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                      />
                      <button
                        type="button"
                        disabled={acting}
                        onClick={() => void handleAction('SUGGEST_TIME')}
                        className="px-3 py-1 rounded bg-indigo-600 text-white font-semibold cursor-pointer"
                      >
                        Send Time Suggestion
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {isStaff ? (
                      <>
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('ANSWER')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Send Answer
                        </button>
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('ACCEPT')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Accept
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSuggestBox((v) => !v)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          Suggest Time
                        </button>
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('REQUEST_INFO')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Request Info
                        </button>
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('RESOLVE')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer"
                        >
                          Mark Resolved
                        </button>
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('REJECT')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={acting || !replyText.trim()}
                          onClick={() => void handleAction('STUDENT_REPLY')}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Send Reply
                        </button>
                        <button
                          type="button"
                          disabled={acting}
                          onClick={() => void handleAction('RESOLVE')}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Mark Resolved
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ASK A DOUBT MODAL */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateDoubt}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Submit an Academic Doubt</h3>
              <button type="button" onClick={() => setShowNewModal(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Faculty Member *</label>
                  <select
                    required
                    value={form.facultyId}
                    onChange={(e) => setForm({ ...form, facultyId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {reference.faculty.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.fullName} ({f.designation})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Subject</label>
                  <select
                    value={form.subjectId}
                    onChange={(e) => setForm({ ...form, subjectId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">General Academic Query</option>
                    {reference.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Doubt Title *</label>
                <input
                  required
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="Short summary of your academic question"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Detailed Description *
                </label>
                <textarea
                  required
                  rows={4}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Method</label>
                  <select
                    value={form.consultationMethod}
                    onChange={(e) => setForm({ ...form, consultationMethod: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="FACE_TO_FACE">Face-to-Face</option>
                    <option value="ONLINE">Online</option>
                    <option value="EMAIL">Email</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Preferred Date</label>
                  <input
                    type="date"
                    value={form.preferredDate}
                    onChange={(e) => setForm({ ...form, preferredDate: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Preferred Time</label>
                  <input
                    type="time"
                    value={form.preferredTime}
                    onChange={(e) => setForm({ ...form, preferredTime: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer"
              >
                {submitting ? 'Submitting...' : 'Submit Doubt'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
