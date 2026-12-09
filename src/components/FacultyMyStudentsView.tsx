import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Download,
  FileText,
  FlaskConical,
  Mail,
  MessageSquarePlus,
  Phone,
  Search,
  Shield,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, MyStudentRow, StudentIssueItem, StudentIssueUpdateItem } from '../types';
import { apiFetch, getSessionToken } from '../lib/api';
import { LabBatchAssignmentModal } from './LabBatchAssignmentModal';

interface FacultyMyStudentsViewProps {
  user: AuthUser;
}

interface MyStudentsResponse {
  facultyId: number;
  facultyName: string;
  isClassTeacher: boolean;
  classSections: Array<{ id: number; name: string; semester: number }>;
  myClass: MyStudentRow[];
  myMentees: MyStudentRow[];
}

export const FacultyMyStudentsView: React.FC<FacultyMyStudentsViewProps> = ({ user }) => {
  const [data, setData] = useState<MyStudentsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'class' | 'mentees'>('mentees');
  const [search, setSearch] = useState('');
  const [labBatchSectionId, setLabBatchSectionId] = useState<number | null>(null);

  // Slide-over drawer for selected student
  const [selectedStudent, setSelectedStudent] = useState<MyStudentRow | null>(null);
  const [studentIssues, setStudentIssues] = useState<StudentIssueItem[]>([]);
  const [activeIssueId, setActiveIssueId] = useState<number | null>(null);
  const [issueUpdates, setIssueUpdates] = useState<StudentIssueUpdateItem[]>([]);
  const [drawerLoading, setDrawerLoading] = useState(false);

  // Add note to issue / log meeting inside drawer
  const [noteText, setNoteText] = useState('');
  const [noteStatus, setNoteStatus] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [meetingTopics, setMeetingTopics] = useState('');
  const [meetingMode, setMeetingMode] = useState<'IN_PERSON' | 'ONLINE' | 'PHONE'>('IN_PERSON');
  const [meetingNotes, setMeetingNotes] = useState('');
  const [savingMeeting, setSavingMeeting] = useState(false);
  const [drawerMsg, setDrawerMsg] = useState<string | null>(null);

  const loadRoster = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<MyStudentsResponse>('/api/faculty/my-students');
      setData(res);
      if (res.myMentees.length === 0 && res.myClass.length > 0) {
        setTab('class');
      } else if (res.myClass.length === 0 && res.myMentees.length > 0) {
        setTab('mentees');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load My Students.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRoster();
  }, [loadRoster]);

  const rows = useMemo(() => {
    const list = tab === 'class' ? data?.myClass || [] : data?.myMentees || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        (r.fullName || '').toLowerCase().includes(q) ||
        (r.prn || '').toLowerCase().includes(q) ||
        (r.sectionName || '').toLowerCase().includes(q) ||
        (r.email || '').toLowerCase().includes(q) ||
        (r.phone || '').toLowerCase().includes(q)
    );
  }, [data, tab, search]);

  const openStudentDrawer = async (st: MyStudentRow) => {
    setSelectedStudent(st);
    setDrawerLoading(true);
    setDrawerMsg(null);
    setActiveIssueId(null);
    setIssueUpdates([]);
    try {
      const res = await apiFetch<{ issues: StudentIssueItem[] }>(`/api/issues?studentUserId=${st.userId}`);
      setStudentIssues(res.issues || []);
      if (res.issues && res.issues.length > 0) {
        const firstId = res.issues[0].id;
        setActiveIssueId(firstId);
        const detail = await apiFetch<{ updates: StudentIssueUpdateItem[] }>(`/api/issues/${firstId}`);
        setIssueUpdates(detail.updates || []);
      }
    } catch {
      setStudentIssues([]);
    } finally {
      setDrawerLoading(false);
    }
  };

  const selectIssueInDrawer = async (issueId: number) => {
    setActiveIssueId(issueId);
    try {
      const detail = await apiFetch<{ updates: StudentIssueUpdateItem[] }>(`/api/issues/${issueId}`);
      setIssueUpdates(detail.updates || []);
    } catch {
      setIssueUpdates([]);
    }
  };

  const handleAddIssueNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeIssueId || (!noteText.trim() && !noteStatus)) return;
    setSavingNote(true);
    setDrawerMsg(null);
    try {
      await apiFetch(`/api/issues/${activeIssueId}/updates`, {
        method: 'POST',
        body: JSON.stringify({
          note: noteText.trim(),
          status: noteStatus || undefined,
        }),
      });
      setNoteText('');
      setNoteStatus('');
      setDrawerMsg('Note saved and recorded in the private audit log.');
      await selectIssueInDrawer(activeIssueId);
      if (selectedStudent) {
        const res = await apiFetch<{ issues: StudentIssueItem[] }>(`/api/issues?studentUserId=${selectedStudent.userId}`);
        setStudentIssues(res.issues || []);
      }
      await loadRoster();
    } catch (err) {
      setDrawerMsg(err instanceof Error ? err.message : 'Unable to save note.');
    } finally {
      setSavingNote(false);
    }
  };

  const handleQuickLogMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent || meetingTopics.trim().length < 3) return;
    setSavingMeeting(true);
    setDrawerMsg(null);
    try {
      await apiFetch('/api/mentor-meetings', {
        method: 'POST',
        body: JSON.stringify({
          meetingDate: new Date().toISOString().slice(0, 10),
          mode: meetingMode,
          topics: meetingTopics.trim(),
          notes: meetingNotes.trim(),
          menteeUserIds: [selectedStudent.userId],
        }),
      });
      setMeetingTopics('');
      setMeetingNotes('');
      setDrawerMsg('Mentor meeting logged successfully.');
      await loadRoster();
    } catch (err) {
      setDrawerMsg(err instanceof Error ? err.message : 'Unable to log meeting.');
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleExport = async (format: 'csv' | 'pdf') => {
    try {
      const token = getSessionToken();
      const res = await fetch(`/api/faculty/my-students/export?format=${format}&tab=${tab}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VVCE-${tab === 'class' ? 'My-Class' : 'My-Mentees'}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download export.');
    }
  };

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-slate-500">
        Loading your assigned students...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-6 text-sm text-amber-900 dark:text-amber-200">
        {error}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Faculty Mentorship &amp; Class Stewardship
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5 flex items-center gap-2">
            <Users className="w-6 h-6 text-[#0F294A] dark:text-amber-400" />
            My Students
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Signed in as {data?.facultyName || user.fullName}. Click any student row to inspect private issues, add notes, or log a mentoring session.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.isClassTeacher &&
            data.classSections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => setLabBatchSectionId(sec.id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-950/30 text-xs font-semibold text-teal-800 dark:text-teal-200 hover:bg-teal-100 dark:hover:bg-teal-900/40 cursor-pointer"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                Assign Lab Batches (Sem {sec.semester} Sec {sec.name})
              </button>
            ))}
          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('pdf')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            Export PDF
          </button>
        </div>
      </div>

      <LabBatchAssignmentModal
        open={labBatchSectionId !== null}
        sectionId={labBatchSectionId}
        onClose={() => setLabBatchSectionId(null)}
        onSaved={loadRoster}
      />

      {/* Tabs + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-1">
          <button
            type="button"
            onClick={() => setTab('class')}
            className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              tab === 'class'
                ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
            }`}
          >
            My Class ({data?.myClass.length || 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('mentees')}
            className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              tab === 'mentees'
                ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
            }`}
          >
            My Mentees ({data?.myMentees.length || 0})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by USN, name, section, phone..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          />
        </div>
      </div>

      {/* Roster Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-3 px-3.5">USN</th>
                <th className="py-3 px-3.5">Name</th>
                <th className="py-3 px-3.5">Section</th>
                <th className="py-3 px-3.5">Phone</th>
                <th className="py-3 px-3.5">Guardian Phone</th>
                <th className="py-3 px-3.5">Email</th>
                <th className="py-3 px-3.5">Class Teacher</th>
                <th className="py-3 px-3.5">Mentor</th>
                <th className="py-3 px-3.5">Open Issues</th>
                <th className="py-3 px-3.5">Last Meeting</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    {tab === 'class'
                      ? 'You are not assigned as Class Teacher for any section.'
                      : 'No mentees assigned to you yet.'}
                  </td>
                </tr>
              ) : (
                rows.map((st) => (
                  <tr
                    key={st.userId}
                    onClick={() => openStudentDrawer(st)}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-3.5 font-mono font-semibold text-[#0F294A] dark:text-amber-400">
                      {st.prn}
                    </td>
                    <td className="py-3 px-3.5 font-semibold text-slate-900 dark:text-white">
                      {st.fullName}
                    </td>
                    <td className="py-3 px-3.5 text-slate-700 dark:text-slate-300">{st.sectionName}</td>
                    <td className="py-3 px-3.5 font-mono text-slate-700 dark:text-slate-300">{st.phone}</td>
                    <td className="py-3 px-3.5 font-mono text-slate-700 dark:text-slate-300">
                      {st.guardianPhone}
                    </td>
                    <td className="py-3 px-3.5 text-slate-600 dark:text-slate-400">{st.email}</td>
                    <td className="py-3 px-3.5 text-slate-700 dark:text-slate-300">{st.classTeacherName}</td>
                    <td className="py-3 px-3.5 text-slate-700 dark:text-slate-300">{st.mentorName}</td>
                    <td className="py-3 px-3.5">
                      <span
                        className={`font-mono font-bold ${
                          st.openIssuesCount > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {st.openIssuesCount}
                      </span>
                    </td>
                    <td className="py-3 px-3.5 font-mono text-slate-600 dark:text-slate-400">
                      {st.lastMeetingDate || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Student Detail & Private Issues Slide-Over Drawer */}
      {selectedStudent && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex justify-end"
          onClick={() => setSelectedStudent(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-white dark:bg-[#0F172A] h-full overflow-y-auto shadow-2xl border-l border-slate-200 dark:border-slate-800 p-6 space-y-6"
          >
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <div className="font-mono text-xs font-bold text-[#0F294A] dark:text-amber-400">
                  {selectedStudent.prn} · {selectedStudent.sectionName}
                </div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                  {selectedStudent.fullName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudent(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {drawerMsg && (
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                {drawerMsg}
              </div>
            )}

            {/* Contact & Stewardship Summary */}
            <div className="grid grid-cols-2 gap-3 text-xs rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-slate-50/70 dark:bg-slate-900/60">
              <div>
                <span className="text-slate-500 flex items-center gap-1">
                  <Phone className="w-3 h-3" /> Student Phone
                </span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white block mt-0.5">
                  {selectedStudent.phone}
                </span>
              </div>
              <div>
                <span className="text-slate-500 flex items-center gap-1">
                  <Shield className="w-3 h-3" /> Guardian ({selectedStudent.guardianName})
                </span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white block mt-0.5">
                  {selectedStudent.guardianPhone}
                </span>
              </div>
              <div>
                <span className="text-slate-500 flex items-center gap-1">
                  <Mail className="w-3 h-3" /> Email
                </span>
                <span className="text-slate-800 dark:text-slate-200 block mt-0.5 break-all">
                  {selectedStudent.email}
                </span>
              </div>
              <div>
                <span className="text-slate-500 flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> Last Mentor Meeting
                </span>
                <span className="font-mono text-slate-800 dark:text-slate-200 block mt-0.5">
                  {selectedStudent.lastMeetingDate || 'No meeting logged'}
                </span>
              </div>
            </div>

            {/* Private Issue Timeline */}
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                Private Issues ({studentIssues.length})
              </h3>
              {drawerLoading ? (
                <p className="text-xs text-slate-400">Loading private issues...</p>
              ) : studentIssues.length === 0 ? (
                <p className="text-xs text-slate-500">No private issues raised by this student.</p>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {studentIssues.map((iss) => (
                      <button
                        key={iss.id}
                        type="button"
                        onClick={() => selectIssueInDrawer(iss.id)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer ${
                          activeIssueId === iss.id
                            ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-600 dark:border-amber-600'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        #{iss.id} {iss.title} ({iss.status})
                      </button>
                    ))}
                  </div>

                  {activeIssueId && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                      {(() => {
                        const iss = studentIssues.find((x) => x.id === activeIssueId);
                        if (!iss) return null;
                        return (
                          <div className="text-xs space-y-1">
                            <div className="font-bold text-slate-900 dark:text-white">{iss.title}</div>
                            <div className="text-slate-600 dark:text-slate-300">{iss.details}</div>
                            <div className="text-[11px] text-slate-500">
                              Category: {iss.category} · Status: <strong>{iss.status}</strong> · Chain: {iss.escalatedToRole || 'MENTOR'}
                            </div>
                          </div>
                        );
                      })()}

                      <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-2 max-h-40 overflow-y-auto">
                        {issueUpdates.map((u) => (
                          <div key={u.id} className="text-xs bg-slate-50 dark:bg-slate-900 rounded-lg p-2.5">
                            <div className="flex justify-between text-[11px] text-slate-500">
                              <span className="font-semibold text-slate-700 dark:text-slate-300">
                                {u.actorName} ({u.actorRole})
                              </span>
                              <span>{new Date(u.createdAt).toLocaleString('en-IN')}</span>
                            </div>
                            <p className="mt-1 text-slate-800 dark:text-slate-200">{u.note}</p>
                          </div>
                        ))}
                      </div>

                      <form onSubmit={handleAddIssueNote} className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <textarea
                          rows={2}
                          value={noteText}
                          onChange={(e) => setNoteText(e.target.value)}
                          placeholder="Add confidential mentor / class teacher note..."
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <select
                            value={noteStatus}
                            onChange={(e) => setNoteStatus(e.target.value)}
                            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                          >
                            <option value="">Keep current status</option>
                            <option value="IN_PROGRESS">Mark In Progress</option>
                            <option value="RESOLVED">Mark Resolved</option>
                          </select>
                          <button
                            type="submit"
                            disabled={savingNote}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                          >
                            <MessageSquarePlus className="w-3.5 h-3.5" />
                            {savingNote ? 'Saving...' : 'Add Note'}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Quick Log Mentor Meeting */}
            <form
              onSubmit={handleQuickLogMeeting}
              className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Log Mentor Meeting with {selectedStudent.fullName}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  value={meetingTopics}
                  onChange={(e) => setMeetingTopics(e.target.value)}
                  placeholder="Meeting topic (e.g., Internal marks review)"
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                />
                <select
                  value={meetingMode}
                  onChange={(e) => setMeetingMode(e.target.value as 'IN_PERSON' | 'ONLINE' | 'PHONE')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="IN_PERSON">In Person</option>
                  <option value="ONLINE">Online</option>
                  <option value="PHONE">Phone</option>
                </select>
              </div>
              <textarea
                rows={2}
                value={meetingNotes}
                onChange={(e) => setMeetingNotes(e.target.value)}
                placeholder="Action items / follow-up notes..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
              />
              <button
                type="submit"
                disabled={savingMeeting}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {savingMeeting ? 'Logging...' : 'Log Meeting'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
