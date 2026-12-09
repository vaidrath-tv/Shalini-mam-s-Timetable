import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Lock,
  MessageSquare,
  Plus,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type {
  AuthUser,
  MentorMeetingItem,
  StudentIssueItem,
  StudentIssueUpdateItem,
} from '../types';
import { apiFetch } from '../lib/api';

interface StudentIssuesAndMeetingsViewProps {
  user: AuthUser;
}

const CATEGORIES = [
  { value: 'ACADEMIC', label: 'Academic Support' },
  { value: 'FINANCIAL', label: 'Financial / Scholarship' },
  { value: 'PERSONAL', label: 'General Guidance' },
  { value: 'TRANSPORT_HOSTEL', label: 'Transport / Hostel' },
  { value: 'OTHER', label: 'Other' },
];

export const StudentIssuesAndMeetingsView: React.FC<StudentIssuesAndMeetingsViewProps> = ({ user }) => {
  const isStudent = user.role === 'STUDENT' || user.role === 'CR';
  const [activeTab, setActiveTab] = useState<'ISSUES' | 'MEETINGS'>('ISSUES');
  const [issues, setIssues] = useState<StudentIssueItem[]>([]);
  const [meetings, setMeetings] = useState<MentorMeetingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Selected issue timeline
  const [selectedIssue, setSelectedIssue] = useState<StudentIssueItem | null>(null);
  const [updates, setUpdates] = useState<StudentIssueUpdateItem[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // New issue form (Student)
  const [showNewForm, setShowNewForm] = useState(false);
  const [category, setCategory] = useState('ACADEMIC');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [submittingIssue, setSubmittingIssue] = useState(false);

  // Update / Escalate form
  const [replyNote, setReplyNote] = useState('');
  const [savingReply, setSavingReply] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [issRes, meetRes] = await Promise.all([
        apiFetch<{ issues: StudentIssueItem[] }>(`/api/issues?status=${statusFilter}`),
        apiFetch<{ meetings: MentorMeetingItem[] }>('/api/mentor-meetings'),
      ]);
      setIssues(issRes.issues || []);
      setMeetings(meetRes.meetings || []);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load private issues and meetings.',
      });
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openIssue = async (iss: StudentIssueItem) => {
    setLoadingDetail(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ issue: StudentIssueItem; updates: StudentIssueUpdateItem[] }>(
        `/api/issues/${iss.id}`
      );
      setSelectedIssue(res.issue);
      setUpdates(res.updates || []);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to open issue.',
      });
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleCreateIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingIssue(true);
    setBanner(null);
    try {
      await apiFetch('/api/issues', {
        method: 'POST',
        body: JSON.stringify({ category, title: title.trim(), details: details.trim() }),
      });
      setTitle('');
      setDetails('');
      setShowNewForm(false);
      setBanner({
        type: 'success',
        text: 'Your private issue has been submitted to your Mentor and Class Teacher.',
      });
      await loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit issue.',
      });
    } finally {
      setSubmittingIssue(false);
    }
  };

  const handleUpdateIssue = async (opts: { status?: string; escalate?: boolean }) => {
    if (!selectedIssue) return;
    setSavingReply(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ issue: StudentIssueItem; update: StudentIssueUpdateItem }>(
        `/api/issues/${selectedIssue.id}/updates`,
        {
          method: 'POST',
          body: JSON.stringify({
            note: replyNote.trim(),
            status: opts.status,
            escalate: opts.escalate,
          }),
        }
      );
      setReplyNote('');
      setSelectedIssue(res.issue);
      setUpdates((prev) => [...prev, res.update]);
      setBanner({
        type: 'success',
        text: opts.escalate
          ? `Issue escalated to ${res.issue.escalatedToRole} (audit-logged).`
          : 'Issue update saved and audit-logged.',
      });
      await loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update issue.',
      });
    } finally {
      setSavingReply(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Confidential Support Chain
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5 flex items-center gap-2">
            <Lock className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
            Student Issues &amp; Mentor Meetings
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Strictly private to the student, their Mentor, Class Teacher, own-department HOD, and College Administration. Every view and update is audit-logged.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-1">
            <button
              type="button"
              onClick={() => setActiveTab('ISSUES')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                activeTab === 'ISSUES'
                  ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Private Issues ({issues.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('MEETINGS')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                activeTab === 'MEETINGS'
                  ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Mentor Meetings ({meetings.length})
            </button>
          </div>
          {isStudent && activeTab === 'ISSUES' && (
            <button
              type="button"
              onClick={() => setShowNewForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Raise Private Issue
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs flex items-center justify-between ${
            banner.type === 'success'
              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
              : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="font-bold cursor-pointer">
            ×
          </button>
        </div>
      )}

      {/* Raise Private Issue Form (Student) */}
      {isStudent && showNewForm && activeTab === 'ISSUES' && (
        <form
          onSubmit={handleCreateIssue}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4"
        >
          <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            Do not enter medical or sensitive personal details here.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Subject / Title
              </label>
              <input
                type="text"
                required
                minLength={3}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Brief summary of the issue"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Details
            </label>
            <textarea
              rows={3}
              required
              minLength={5}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Explain what support or guidance you need from your Mentor or Class Teacher..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewForm(false)}
              className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submittingIssue}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5" />
              {submittingIssue ? 'Submitting...' : 'Submit Privately'}
            </button>
          </div>
        </form>
      )}

      {activeTab === 'ISSUES' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Issues List */}
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                {isStudent ? 'My Raised Issues' : 'Authorized Private Issues'}
              </span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-slate-900 dark:text-white"
              >
                <option value="ALL">All Status</option>
                <option value="OPEN">Open</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="ESCALATED">Escalated</option>
                <option value="RESOLVED">Resolved</option>
              </select>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px] overflow-y-auto">
              {loading ? (
                <div className="p-8 text-center text-xs text-slate-400">Loading issues...</div>
              ) : issues.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  {isStudent
                    ? 'You have not raised any private issues.'
                    : 'No private student issues in your Mentor / Class Teacher / Department scope.'}
                </div>
              ) : (
                issues.map((iss) => (
                  <button
                    key={iss.id}
                    type="button"
                    onClick={() => openIssue(iss)}
                    className={`w-full text-left p-4 transition-colors cursor-pointer ${
                      selectedIssue?.id === iss.id
                        ? 'bg-[#0F294A]/5 dark:bg-amber-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">
                        #{iss.id} · {iss.title}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase shrink-0 ${
                          iss.status === 'RESOLVED'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : iss.status === 'ESCALATED'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {iss.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap items-center gap-x-2">
                      {!isStudent && (
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          {iss.studentName} ({iss.studentPrn || iss.sectionLabel})
                        </span>
                      )}
                      <span>{iss.category}</span>
                      <span>· Chain: {iss.escalatedToRole || 'MENTOR'}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Issue Detail & Timeline */}
          <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
            {loadingDetail ? (
              <div className="py-16 text-center text-xs text-slate-400">Loading private timeline...</div>
            ) : !selectedIssue ? (
              <div className="py-16 text-center text-xs text-slate-500">
                Select an issue on the left to inspect its private timeline. Every view is audit-logged.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="pb-3 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Issue #{selectedIssue.id} · {selectedIssue.category} · Chain: {selectedIssue.escalatedToRole || 'MENTOR'}
                    </div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                      {selectedIssue.title}
                    </h2>
                    {!isStudent && (
                      <p className="text-xs text-slate-500 mt-0.5">
                        Student: <strong>{selectedIssue.studentName}</strong> ({selectedIssue.studentPrn || '—'}) · {selectedIssue.sectionLabel}
                      </p>
                    )}
                  </div>
                  <span className="text-xs font-bold uppercase text-[#0F294A] dark:text-amber-400 shrink-0">
                    {selectedIssue.status.replace(/_/g, ' ')}
                  </span>
                </div>

                <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3.5 text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                  {selectedIssue.details}
                </div>

                {/* Escalation Chain Progress */}
                <div className="flex items-center gap-2 text-[11px] text-slate-500 flex-wrap">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                  <span>Escalation chain:</span>
                  {(['MENTOR', 'CLASS_TEACHER', 'HOD', 'DEAN'] as const).map((lvl, idx) => (
                    <React.Fragment key={lvl}>
                      <span
                        className={
                          (selectedIssue.escalatedToRole || 'MENTOR') === lvl
                            ? 'font-bold text-[#0F294A] dark:text-amber-400 underline'
                            : ''
                        }
                      >
                        {lvl.replace(/_/g, ' ')}
                      </span>
                      {idx < 3 && <span>→</span>}
                    </React.Fragment>
                  ))}
                </div>

                {/* Timeline */}
                <div className="space-y-2.5 max-h-60 overflow-y-auto pt-2 border-t border-slate-100 dark:border-slate-800">
                  {updates.map((u) => (
                    <div key={u.id} className="rounded-lg border border-slate-100 dark:border-slate-800 p-3 text-xs">
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {u.actorName} ({u.actorRole}) · {u.action}
                        </span>
                        <span>{new Date(u.createdAt).toLocaleString('en-IN')}</span>
                      </div>
                      <p className="mt-1 text-slate-700 dark:text-slate-300">{u.note}</p>
                    </div>
                  ))}
                </div>

                {/* Reply / Status / Escalate Controls */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <textarea
                    rows={2}
                    value={replyNote}
                    onChange={(e) => setReplyNote(e.target.value)}
                    placeholder={
                      isStudent
                        ? 'Add a follow-up note (do not enter medical or sensitive personal details)...'
                        : 'Add confidential follow-up note or resolution remarks...'
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={savingReply || replyNote.trim().length < 2}
                      onClick={() => handleUpdateIssue({})}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Add Note
                    </button>

                    {!isStudent && selectedIssue.status !== 'RESOLVED' && (
                      <div className="flex flex-wrap items-center gap-2">
                        {selectedIssue.status === 'OPEN' && (
                          <button
                            type="button"
                            disabled={savingReply}
                            onClick={() => handleUpdateIssue({ status: 'IN_PROGRESS' })}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            Mark In Progress
                          </button>
                        )}
                        {selectedIssue.nextEscalationRole && (
                          <button
                            type="button"
                            disabled={savingReply}
                            onClick={() => handleUpdateIssue({ escalate: true })}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer"
                          >
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            Escalate to {selectedIssue.nextEscalationRole.replace(/_/g, ' ')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={savingReply}
                          onClick={() => handleUpdateIssue({ status: 'RESOLVED' })}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Resolve
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* MENTOR MEETINGS TAB */
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] divide-y divide-slate-100 dark:divide-slate-800">
          {meetings.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No mentor meetings logged yet. Mentors can log sessions from the My Students drawer.
            </div>
          ) : (
            meetings.map((m) => (
              <div key={m.id} className="p-4 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                    {m.topics}
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">
                    {m.meetingDate} · {m.mode.replace(/_/g, ' ')} · Mentor: {m.mentorName}
                  </span>
                </div>
                {m.notes && <p className="text-slate-600 dark:text-slate-300">{m.notes}</p>}
                {m.actionItems && (
                  <p className="text-amber-800 dark:text-amber-300">Action items: {m.actionItems}</p>
                )}
                {m.mentees && m.mentees.length > 0 && (
                  <div className="text-[11px] text-slate-500">
                    Attendees: {m.mentees.map((x) => `${x.fullName}${x.prn ? ` (${x.prn})` : ''}`).join(', ')}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
