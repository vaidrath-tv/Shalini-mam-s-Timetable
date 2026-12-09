import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Edit3,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type { AuthUser, FacultyMeetingItem, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';
import { useToast } from './MotionPrimitives';

interface FacultyMeetingsViewProps {
  user: AuthUser;
  reference: ReferenceData;
  onRefreshWorkspace?: () => void;
}

interface AvailabilityResult {
  dayCode: string;
  date: string;
  facultyDetails: Array<{
    facultyId: number;
    fullName: string;
    designation: string;
    busyIntervals: Array<{ startTime: string; endTime: string; source: 'CLASS' | 'MEETING'; label: string }>;
  }>;
  availableSlots: Array<{ startTime: string; endTime: string }>;
}

const MEETING_TYPES = [
  { value: 'ACADEMIC', label: 'Academic' },
  { value: 'DEPARTMENT', label: 'Department' },
  { value: 'RESEARCH', label: 'Research' },
  { value: 'PROJECT_DISCUSSION', label: 'Project Discussion' },
  { value: 'ADMINISTRATIVE', label: 'Administrative' },
  { value: 'OTHER', label: 'Other' },
];

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function statusBadgeStyle(status: string): string {
  switch (status) {
    case 'ACCEPTED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
    case 'RESCHEDULED':
      return 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800';
    case 'REJECTED':
    case 'CANCELLED':
      return 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800';
    case 'TIME_SUGGESTED':
      return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
}

export const FacultyMeetingsView: React.FC<FacultyMeetingsViewProps> = ({
  user,
  reference,
  onRefreshWorkspace,
}) => {
  const toast = useToast();
  const [meetings, setMeetings] = useState<FacultyMeetingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  // Create Meeting Modal
  const [showCreate, setShowCreate] = useState(false);
  const [facSearch, setFacSearch] = useState('');
  const [invitedIds, setInvitedIds] = useState<number[]>([]);
  const [form, setForm] = useState({
    title: '',
    meetingType: 'DEPARTMENT',
    meetingDate: todayIso(),
    startTime: '14:00',
    endTime: '15:00',
    preferredLocation: '',
    description: '',
    departmentId: user.departmentId ? String(user.departmentId) : '',
  });
  const [checkingAvail, setCheckingAvail] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Participant Respond modal (Reject or Suggest Time)
  const [respondTarget, setRespondTarget] = useState<{
    meeting: FacultyMeetingItem;
    mode: 'REJECTED' | 'TIME_SUGGESTED';
  } | null>(null);
  const [respNote, setRespNote] = useState('');
  const [respDate, setRespDate] = useState(todayIso());
  const [respStart, setRespStart] = useState('15:00');
  const [respEnd, setRespEnd] = useState('16:00');
  const [respSaving, setRespSaving] = useState(false);

  // Reschedule modal (Organizer / Admin)
  const [editTarget, setEditTarget] = useState<FacultyMeetingItem | null>(null);
  const [editForm, setEditForm] = useState({
    title: '',
    meetingDate: todayIso(),
    startTime: '14:00',
    endTime: '15:00',
    preferredLocation: '',
    description: '',
  });
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const loadMeetings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<FacultyMeetingItem[]>('/api/meetings');
      setMeetings(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load faculty meetings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMeetings();
  }, [loadMeetings]);

  const myFaculty = useMemo(
    () =>
      reference.faculty.find(
        (f) =>
          (f.userId && f.userId === user.id) ||
          f.email.toLowerCase() === user.email.toLowerCase()
      ),
    [reference.faculty, user.id, user.email]
  );

  const selectableFaculty = useMemo(() => {
    const q = facSearch.trim().toLowerCase();
    return reference.faculty
      .filter((f) => f.id !== myFaculty?.id)
      .filter((f) => {
        if (!q) return true;
        const dept = reference.departments.find((d) => d.id === f.departmentId);
        return (
          f.fullName.toLowerCase().includes(q) ||
          f.facultyCode.toLowerCase().includes(q) ||
          f.designation.toLowerCase().includes(q) ||
          (dept?.code || '').toLowerCase().includes(q)
        );
      });
  }, [reference.faculty, reference.departments, myFaculty?.id, facSearch]);

  const filteredMeetings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return meetings.filter((m) => {
      if (statusFilter !== 'ALL' && m.status !== statusFilter) return false;
      if (q) {
        const hay = `${m.title} ${m.description} ${m.organizerName} ${m.preferredLocation} ${m.participants
          .map((p) => p.facultyName)
          .join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [meetings, statusFilter, search]);

  const toggleInvite = (fid: number) => {
    setInvitedIds((prev) =>
      prev.includes(fid) ? prev.filter((id) => id !== fid) : [...prev, fid]
    );
    setAvailability(null);
  };

  const handleCheckAvailability = async () => {
    if (invitedIds.length === 0) {
      setCreateError('Select at least one faculty member before checking available slots.');
      return;
    }
    setCheckingAvail(true);
    setCreateError(null);
    try {
      const res = await apiFetch<AvailabilityResult>('/api/meetings/check-availability', {
        method: 'POST',
        body: JSON.stringify({
          facultyIds: invitedIds,
          date: form.meetingDate,
        }),
      });
      setAvailability(res);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to check schedule availability.');
    } finally {
      setCheckingAvail(false);
    }
  };

  const handleCreateMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (invitedIds.length === 0) {
      setCreateError('Select at least one faculty member to invite.');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          departmentId: form.departmentId ? Number(form.departmentId) : null,
          invitedFacultyIds: invitedIds,
        }),
      });
      toast.success('Faculty meeting scheduled and invitations sent');
      setShowCreate(false);
      setInvitedIds([]);
      setAvailability(null);
      setForm({
        title: '',
        meetingType: 'DEPARTMENT',
        meetingDate: todayIso(),
        startTime: '14:00',
        endTime: '15:00',
        preferredLocation: '',
        description: '',
        departmentId: user.departmentId ? String(user.departmentId) : '',
      });
      await loadMeetings();
      onRefreshWorkspace?.();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to schedule faculty meeting.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickAccept = async (meeting: FacultyMeetingItem) => {
    try {
      await apiFetch(`/api/meetings/${meeting.id}/respond`, {
        method: 'PATCH',
        body: JSON.stringify({ responseStatus: 'ACCEPTED' }),
      });
      toast.success('Meeting accepted and added to your Personal Calendar');
      await loadMeetings();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to accept meeting.');
    }
  };

  const handleSubmitRespond = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!respondTarget) return;
    setRespSaving(true);
    try {
      await apiFetch(`/api/meetings/${respondTarget.meeting.id}/respond`, {
        method: 'PATCH',
        body: JSON.stringify({
          responseStatus: respondTarget.mode,
          responseNote: respNote.trim(),
          ...(respondTarget.mode === 'TIME_SUGGESTED'
            ? {
                suggestedDate: respDate,
                suggestedStartTime: respStart,
                suggestedEndTime: respEnd,
              }
            : {}),
        }),
      });
      toast.success(
        respondTarget.mode === 'REJECTED'
          ? 'Meeting declined and organizer notified'
          : 'Alternate time suggestion sent to organizer'
      );
      setRespondTarget(null);
      setRespNote('');
      await loadMeetings();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to send response.');
    } finally {
      setRespSaving(false);
    }
  };

  const openEditModal = (m: FacultyMeetingItem) => {
    setEditTarget(m);
    setEditForm({
      title: m.title,
      meetingDate: m.meetingDate,
      startTime: m.startTime,
      endTime: m.endTime,
      preferredLocation: m.preferredLocation || '',
      description: m.description || '',
    });
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditSaving(true);
    setEditError(null);
    try {
      await apiFetch(`/api/meetings/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      toast.success('Meeting updated and participants notified');
      setEditTarget(null);
      await loadMeetings();
      onRefreshWorkspace?.();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Unable to update meeting.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleCancelMeeting = async (meeting: FacultyMeetingItem) => {
    try {
      await apiFetch(`/api/meetings/${meeting.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'CANCELLED' }),
      });
      toast.success('Meeting cancelled and participants notified');
      await loadMeetings();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to cancel meeting.');
    }
  };

  const pendingInvitesCount = meetings.filter(
    (m) => m.status !== 'CANCELLED' && m.myParticipant?.responseStatus === 'PENDING'
  ).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Timetable-Aware Staff Coordination
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Faculty Meetings
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Schedule department, research, and project meetings with live timetable conflict checks and calendar sync.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadMeetings()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateError(null);
              setAvailability(null);
              setShowCreate(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            SCHEDULE A FACULTY MEETING
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Total Meetings</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {meetings.length}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Pending Invitations</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {pendingInvitesCount}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Confirmed Meetings</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {meetings.filter((m) => m.status === 'ACCEPTED').length}
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search meeting title, organizer, participant, or venue..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
          />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {['ALL', 'PENDING', 'ACCEPTED', 'RESCHEDULED', 'CANCELLED'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                statusFilter === st
                  ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-4 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Meeting Cards */}
      {loading ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-12 text-center text-sm text-slate-500">
          Loading faculty meetings...
        </div>
      ) : filteredMeetings.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-12 text-center space-y-2">
          <CalendarClock className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">No faculty meetings found</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Schedule a meeting to automatically verify participant timetable availability and avoid double-booking.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredMeetings.map((m) => (
            <article
              key={m.id}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                      {m.meetingType.replace(/_/g, ' ')}
                    </span>
                    {m.departmentCode && (
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        · {m.departmentCode}
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${statusBadgeStyle(
                        m.status
                      )}`}
                    >
                      {m.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">{m.title}</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Organized by <strong className="text-slate-700 dark:text-slate-200">{m.organizerName}</strong>
                  </p>
                </div>

                <div className="flex flex-col sm:items-end gap-1 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    {m.meetingDate}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    {m.startTime} – {m.endTime}
                  </span>
                  {m.preferredLocation && (
                    <span className="inline-flex items-center gap-1.5 font-sans text-slate-500 dark:text-slate-400">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      {m.preferredLocation}
                    </span>
                  )}
                </div>
              </div>

              {m.description && (
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{m.description}</p>
              )}

              {/* Participants Table */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" />
                  Invited Faculty ({m.participants.length})
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {m.participants.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-lg border border-slate-200/80 dark:border-slate-800 px-3 py-2 flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-white truncate">{p.facultyName}</p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {p.designation}
                          {p.departmentCode ? ` · ${p.departmentCode}` : ''}
                        </p>
                        {p.responseNote && (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                            Note: &ldquo;{p.responseNote}&rdquo;
                          </p>
                        )}
                        {p.responseStatus === 'TIME_SUGGESTED' && p.suggestedStartTime && (
                          <p className="text-[11px] font-mono text-amber-700 dark:text-amber-400 mt-0.5">
                            Suggested: {p.suggestedDate || m.meetingDate} {p.suggestedStartTime}–{p.suggestedEndTime}
                          </p>
                        )}
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase shrink-0 ${statusBadgeStyle(
                          p.responseStatus
                        )}`}
                      >
                        {p.responseStatus.replace(/_/g, ' ')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Action Row */}
              {m.status !== 'CANCELLED' && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  {/* Participant Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    {m.myParticipant && (
                      <>
                        {m.myParticipant.responseStatus !== 'ACCEPTED' && (
                          <button
                            type="button"
                            onClick={() => void handleQuickAccept(m)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Accept &amp; Add to Calendar
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setRespondTarget({ meeting: m, mode: 'TIME_SUGGESTED' });
                            setRespDate(m.meetingDate);
                            setRespStart(m.startTime);
                            setRespEnd(m.endTime);
                            setRespNote('');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-xs font-medium cursor-pointer whitespace-nowrap"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          Suggest Another Time
                        </button>
                        {m.myParticipant.responseStatus !== 'REJECTED' && (
                          <button
                            type="button"
                            onClick={() => {
                              setRespondTarget({ meeting: m, mode: 'REJECTED' });
                              setRespNote('');
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-medium cursor-pointer whitespace-nowrap"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Decline
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Organizer / Admin Actions */}
                  {m.isOrganizer && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditModal(m)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Reschedule / Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCancelMeeting(m)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        Cancel Meeting
                      </button>
                    </div>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {/* CREATE FACULTY MEETING MODAL */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateMeeting}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[92vh] overflow-y-auto shadow-2xl my-6"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Schedule a Faculty Meeting
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Automatically checks participants&apos; official teaching timetables and existing meetings to prevent double-booking.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {createError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{createError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Meeting Title *
                  </label>
                  <input
                    required
                    type="text"
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="e.g., Sem 1 CIE Question Paper Review"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Meeting Type *
                  </label>
                  <select
                    value={form.meetingType}
                    onChange={(e) => setForm({ ...form, meetingType: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {MEETING_TYPES.map((mt) => (
                      <option key={mt.value} value={mt.value}>
                        {mt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Invite Faculty Multi-Select */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Invite Faculty Members * ({invitedIds.length} selected)
                  </label>
                  <input
                    type="text"
                    value={facSearch}
                    onChange={(e) => setFacSearch(e.target.value)}
                    placeholder="Filter faculty by name or dept..."
                    className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white w-56"
                  />
                </div>
                <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
                  {selectableFaculty.map((f) => {
                    const dept = reference.departments.find((d) => d.id === f.departmentId);
                    const checked = invitedIds.includes(f.id);
                    return (
                      <label
                        key={f.id}
                        className={`flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                          checked ? 'bg-[#0F294A]/5 dark:bg-amber-500/10' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleInvite(f.id)}
                            className="rounded border-slate-300"
                          />
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900 dark:text-white block truncate">
                              {f.fullName}
                            </span>
                            <span className="text-[11px] text-slate-500 block truncate">
                              {dept?.code || ''} · {f.designation}
                            </span>
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">{f.facultyCode}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Date & Time + Availability Checker */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Date *
                  </label>
                  <input
                    required
                    type="date"
                    value={form.meetingDate}
                    onChange={(e) => {
                      setForm({ ...form, meetingDate: e.target.value });
                      setAvailability(null);
                    }}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Start Time *
                  </label>
                  <input
                    required
                    type="time"
                    value={form.startTime}
                    onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    End Time *
                  </label>
                  <input
                    required
                    type="time"
                    value={form.endTime}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <button
                  type="button"
                  disabled={checkingAvail || invitedIds.length === 0}
                  onClick={() => void handleCheckAvailability()}
                  className="px-3 py-2 rounded-lg border border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400 hover:bg-[#0F294A] hover:text-white dark:hover:bg-amber-500 dark:hover:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {checkingAvail ? 'Checking...' : 'Check Available Slots'}
                </button>
              </div>

              {/* Availability Results */}
              {availability && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      Conflict-Free 1-Hour Slots on {availability.date} ({availability.dayCode})
                    </span>
                    <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                      {availability.availableSlots.length} open slot(s)
                    </span>
                  </div>

                  {availability.availableSlots.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {availability.availableSlots.slice(0, 12).map((slot) => {
                        const isSelected =
                          form.startTime === slot.startTime && form.endTime === slot.endTime;
                        return (
                          <button
                            key={`${slot.startTime}-${slot.endTime}`}
                            type="button"
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                startTime: slot.startTime,
                                endTime: slot.endTime,
                              }))
                            }
                            className={`px-2.5 py-1 rounded-md font-mono text-[11px] border cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-500 dark:text-slate-950 dark:border-amber-500'
                                : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-[#0F294A]'
                            }`}
                          >
                            {slot.startTime}–{slot.endTime}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-rose-700 dark:text-rose-300">
                      No common 1-hour slot is free across all selected faculty on this date. Try another date.
                    </p>
                  )}

                  <div className="space-y-1.5 pt-2 border-t border-slate-200/80 dark:border-slate-800">
                    <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Scheduled Classes &amp; Meetings Checked
                    </p>
                    {availability.facultyDetails.map((fd) => (
                      <div key={fd.facultyId} className="text-[11px] text-slate-600 dark:text-slate-300">
                        <strong className="text-slate-800 dark:text-slate-100">{fd.fullName}:</strong>{' '}
                        {fd.busyIntervals.length === 0
                          ? 'No scheduled classes or meetings on this day.'
                          : fd.busyIntervals
                              .map((b) => `${b.startTime}–${b.endTime} (${b.label})`)
                              .join(' · ')}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Preferred Room / Location
                  </label>
                  <input
                    type="text"
                    value={form.preferredLocation}
                    onChange={(e) => setForm({ ...form, preferredLocation: e.target.value })}
                    placeholder="e.g., M-Block Boardroom / HOD Cabin"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Department (Optional)
                  </label>
                  <select
                    value={form.departmentId}
                    onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="">Inter-Department / All</option>
                    {reference.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Agenda / Description
                </label>
                <textarea
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Key discussion points, documents to bring, or meeting objectives..."
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? 'Scheduling...' : 'Send Meeting Invitations'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* PARTICIPANT RESPOND MODAL (REJECT / SUGGEST TIME) */}
      {respondTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitRespond}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {respondTarget.mode === 'REJECTED'
                  ? 'Decline Meeting Invitation'
                  : 'Suggest Alternate Meeting Time'}
              </h3>
              <button
                type="button"
                onClick={() => setRespondTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-300 font-medium">{respondTarget.meeting.title}</p>
              {respondTarget.mode === 'TIME_SUGGESTED' && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Date</label>
                    <input
                      required
                      type="date"
                      value={respDate}
                      onChange={(e) => setRespDate(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Start</label>
                    <input
                      required
                      type="time"
                      value={respStart}
                      onChange={(e) => setRespStart(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">End</label>
                    <input
                      required
                      type="time"
                      value={respEnd}
                      onChange={(e) => setRespEnd(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                </div>
              )}
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {respondTarget.mode === 'REJECTED' ? 'Reason for Declining *' : 'Note for Organizer'}
                </label>
                <textarea
                  required={respondTarget.mode === 'REJECTED'}
                  minLength={respondTarget.mode === 'REJECTED' ? 3 : 0}
                  rows={3}
                  value={respNote}
                  onChange={(e) => setRespNote(e.target.value)}
                  placeholder={
                    respondTarget.mode === 'REJECTED'
                      ? 'e.g., Invigilation duty during this slot.'
                      : 'e.g., Free after 3:00 PM lab session.'
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setRespondTarget(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={respSaving}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 font-semibold cursor-pointer disabled:opacity-50"
                >
                  {respSaving ? 'Sending...' : 'Submit Response'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ORGANIZER RESCHEDULE / EDIT MODAL */}
      {editTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEdit}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Reschedule / Edit Meeting</h3>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {editError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-950/40 p-2.5 text-rose-700 dark:text-rose-300">
                  {editError}
                </div>
              )}
              <div>
                <label className="block font-medium mb-1">Meeting Title *</label>
                <input
                  required
                  type="text"
                  value={editForm.title}
                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium mb-1">Date *</label>
                  <input
                    required
                    type="date"
                    value={editForm.meetingDate}
                    onChange={(e) => setEditForm({ ...editForm, meetingDate: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Start *</label>
                  <input
                    required
                    type="time"
                    value={editForm.startTime}
                    onChange={(e) => setEditForm({ ...editForm, startTime: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">End *</label>
                  <input
                    required
                    type="time"
                    value={editForm.endTime}
                    onChange={(e) => setEditForm({ ...editForm, endTime: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium mb-1">Location</label>
                <input
                  type="text"
                  value={editForm.preferredLocation}
                  onChange={(e) => setEditForm({ ...editForm, preferredLocation: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div>
                <label className="block font-medium mb-1">Agenda / Notes</label>
                <textarea
                  rows={2}
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 font-semibold cursor-pointer disabled:opacity-50"
                >
                  {editSaving ? 'Updating...' : 'Save & Notify Participants'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
