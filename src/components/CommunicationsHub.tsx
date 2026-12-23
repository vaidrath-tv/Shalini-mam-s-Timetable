import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  FileText,
  GitPullRequest,
  History,
  MessageSquare,
  Plus,
  Send,
  Settings2,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  ChangeRequestItem,
  NavSection,
  NotificationItem,
  ReferenceData,
  RequestRoutingConfig,
} from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedModal, PressableButton, useToast } from './MotionPrimitives';

interface CommunicationsHubProps {
  user: AuthUser;
  reference: ReferenceData;
  notifications: NotificationItem[];
  view: 'notifications' | 'requests';
  prefillRequestType?: string | null;
  onPrefillHandled?: () => void;
  onNavigate?: (sec: NavSection) => void;
  onRefresh: () => void;
}

interface ReviewerOption {
  id: number;
  fullName: string;
  email: string;
  role: string;
  departmentId: number | null;
}

const REQUEST_TYPES: Array<{ value: string; label: string; staffOnly?: boolean }> = [
  { value: 'PROFILE_CHANGE', label: 'Profile / Record Change (Name, DOB, Dept, Section, Phone)' },
  { value: 'PHONE_CHANGE', label: 'Phone Number Change' },
  { value: 'PROFILE_CORRECTION', label: 'Profile Information Correction' },
  { value: 'TIMETABLE_CHANGE', label: 'Timetable Correction / Reschedule' },
  { value: 'ROOM_MISMATCH', label: 'Room / Lab Correction' },
  { value: 'FACULTY_CORRECTION', label: 'Faculty Information Correction' },
  { value: 'ACADEMIC_CORRECTION', label: 'Academic Record Correction' },
  { value: 'EVENT_CORRECTION', label: 'Event Information Correction' },
  { value: 'GENERAL_REQUEST', label: 'General College Request' },
  { value: 'SUBSTITUTION', label: 'Faculty Substitution', staffOnly: true },
  { value: 'LEAVE_REQUEST', label: 'Faculty Leave / Unavailability', staffOnly: true },
  { value: 'ERROR_REPORT', label: 'Class Timetable Error Report' },
];

const FIELD_DIFF_LABELS: Record<string, string> = {
  prn: 'PRN / USN',
  employeeId: 'Employee ID',
  fullName: 'Full Name',
  dob: 'Date of Birth',
  fatherName: "Father's Name",
  department: 'Department',
  section: 'Section',
  phone: 'Contact Phone',
};

function extractOldNewPairs(pc?: Record<string, unknown> | null): Array<{ label: string; oldVal: string; newVal: string }> {
  if (!pc || typeof pc !== 'object') return [];
  const oldVals = (pc.oldValues && typeof pc.oldValues === 'object' ? pc.oldValues : null) as Record<string, unknown> | null;
  const newVals = (pc.newValues && typeof pc.newValues === 'object' ? pc.newValues : null) as Record<string, unknown> | null;
  const pairs: Array<{ label: string; oldVal: string; newVal: string }> = [];
  if (newVals) {
    for (const key of Object.keys(newVals)) {
      const nv = newVals[key];
      if (nv === undefined || nv === null || nv === '') continue;
      const ov = oldVals ? oldVals[key] : undefined;
      pairs.push({
        label: FIELD_DIFF_LABELS[key] || key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
        oldVal: ov !== undefined && ov !== null && String(ov).trim() !== '' ? String(ov) : 'Not set',
        newVal: String(nv),
      });
    }
  } else if (typeof pc.newPhone === 'string' && pc.newPhone.trim()) {
    pairs.push({
      label: 'Contact Phone',
      oldVal: typeof pc.oldPhone === 'string' && pc.oldPhone.trim() ? pc.oldPhone : 'Not set',
      newVal: pc.newPhone.trim(),
    });
  }
  return pairs;
}

const ROUTING_TARGETS = [
  { value: 'CLASS_TEACHER_OR_ADMIN', label: 'Class Teacher / Admin' },
  { value: 'FACULTY', label: 'Department Faculty' },
  { value: 'HOD', label: 'Head of Department (HOD)' },
  { value: 'DEPT_ADMIN', label: 'Department Admin' },
  { value: 'DEAN', label: 'Dean' },
  { value: 'ADMIN', label: 'Central Admin' },
];

function getStatusTone(status: string): string {
  if (status === 'APPROVED' || status === 'RESOLVED') return 'text-emerald-700 dark:text-emerald-400';
  if (status === 'REJECTED') return 'text-rose-600 dark:text-rose-400';
  if (status === 'INFO_REQUESTED') return 'text-sky-700 dark:text-sky-400';
  return 'text-amber-700 dark:text-amber-400';
}

export const CommunicationsHub: React.FC<CommunicationsHubProps> = ({
  user,
  reference,
  notifications,
  view,
  prefillRequestType,
  onPrefillHandled,
  onNavigate,
  onRefresh,
}) => {
  const toast = useToast();
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isFaculty = user.role === 'FACULTY';
  const isStaff = isAdmin || isFaculty;

  // Notifications & Broadcaster state
  const [notifCategory, setNotifCategory] = useState<string>('ALL');
  const [showAnnouncement, setShowAnnouncement] = useState(false);
  const [publishingAnn, setPublishingAnn] = useState(false);
  const [broadcastStats, setBroadcastStats] = useState<
    Array<{
      id: number;
      title: string;
      priority: string;
      deliveryStatus: 'ACTIVE' | 'SCHEDULED' | 'EXPIRED';
      targetRole: string | null;
      targetDepartmentCode: string | null;
      targetSemester: number | null;
      targetSectionLabel: string | null;
      scheduledFor: string | null;
      expiresAt: string | null;
      totalRecipients: number;
      readCount: number;
      unreadCount: number;
      createdAt: string;
    }>
  >([]);
  const [ackingId, setAckingId] = useState<number | null>(null);
  const [ackViewer, setAckViewer] = useState<{
    notificationTitle: string;
    count: number;
    acknowledgments: Array<{ userId: number; fullName: string; prn: string | null; role: string; acknowledgedAt: string }>;
  } | null>(null);
  const [annForm, setAnnForm] = useState({
    title: '',
    message: '',
    category: 'OFFICIAL_NOTICE',
    priority: 'NORMAL',
    targetRole: '',
    targetDepartmentId: '',
    targetSemester: '',
    targetSectionId: '',
    scheduledFor: '',
    expiresAt: '',
    requiresAck: false,
  });

  const loadBroadcastStats = async () => {
    if (!isAdmin) return;
    try {
      const data = await apiFetch<typeof broadcastStats>('/api/admin/announcements');
      setBroadcastStats(data || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (view === 'notifications' && isAdmin) {
      void loadBroadcastStats();
    }
  }, [view, isAdmin]);

  // Change requests state
  const [requests, setRequests] = useState<ChangeRequestItem[]>([]);
  const [reqFilter, setReqFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'INFO_REQUESTED'>('ALL');
  const [expandedHistory, setExpandedHistory] = useState<Record<number, boolean>>({});
  const [showReqModal, setShowReqModal] = useState(false);
  const [submittingReq, setSubmittingReq] = useState(false);
  const [issuedTempCred, setIssuedTempCred] = useState<{
    requesterName: string;
    loginId: string;
    tempPassword: string;
  } | null>(null);
  const [reqForm, setReqForm] = useState({
    requestType: 'TIMETABLE_CHANGE',
    title: '',
    description: '',
    newPhone: '',
    priority: 'NORMAL',
    sectionId: String(user.sectionId || reference.sections[0]?.id || ''),
  });

  // Review modal state
  const [reviewTarget, setReviewTarget] = useState<ChangeRequestItem | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewers, setReviewers] = useState<ReviewerOption[]>([]);
  const [reassignId, setReassignId] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);

  // Student reply to INFO_REQUESTED state
  const [replyTextById, setReplyTextById] = useState<Record<number, string>>({});
  const [replySendingId, setReplySendingId] = useState<number | null>(null);

  // Admin request routing config
  const [showRouting, setShowRouting] = useState(false);
  const [routingConfig, setRoutingConfig] = useState<RequestRoutingConfig | null>(null);
  const [savingRouting, setSavingRouting] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadRequests = async () => {
    try {
      const res = await apiFetch<ChangeRequestItem[]>('/api/change-requests');
      setRequests(res || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load change requests.');
    }
  };

  useEffect(() => {
    if (view === 'requests') {
      loadRequests();
      if (isAdmin) {
        apiFetch<ReviewerOption[]>('/api/change-requests/reviewers').then(setReviewers).catch(() => {});
        apiFetch<RequestRoutingConfig>('/api/request-routing').then(setRoutingConfig).catch(() => {});
      }
    }
  }, [view, isAdmin]);

  useEffect(() => {
    if (view === 'requests' && prefillRequestType) {
      setReqForm((prev) => ({
        ...prev,
        requestType: prefillRequestType,
      }));
      setShowReqModal(true);
      onPrefillHandled?.();
    }
  }, [view, prefillRequestType, onPrefillHandled]);

  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (reqFilter === 'PENDING') return ['PENDING', 'PENDING_REVIEW', 'SUBMITTED'].includes(r.status);
      if (reqFilter === 'APPROVED') return ['APPROVED', 'RESOLVED'].includes(r.status);
      if (reqFilter === 'REJECTED') return r.status === 'REJECTED';
      if (reqFilter === 'INFO_REQUESTED') return r.status === 'INFO_REQUESTED';
      return true;
    });
  }, [requests, reqFilter]);

  const handleMarkRead = async (id: number) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    onRefresh();
  };

  const handleMarkAllRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    onRefresh();
  };

  const handleAcknowledge = async (id: number) => {
    setAckingId(id);
    setError(null);
    try {
      await apiFetch(`/api/notifications/${id}/acknowledge`, { method: 'POST' });
      setNotice('Acknowledgment recorded ("I have seen this update").');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record acknowledgment.');
    } finally {
      setAckingId(null);
    }
  };

  const handleOpenAcknowledgments = async (n: NotificationItem) => {
    setError(null);
    try {
      const res = await apiFetch<{
        count: number;
        acknowledgments: Array<{ userId: number; fullName: string; prn: string | null; role: string; acknowledgedAt: string }>;
      }>(`/api/notifications/${n.id}/acknowledgments`);
      setAckViewer({
        notificationTitle: n.title,
        count: res.count,
        acknowledgments: res.acknowledgments || [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load acknowledgments.');
    }
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setPublishingAnn(true);
    try {
      await apiFetch('/api/admin/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: annForm.title,
          message: annForm.message,
          category: annForm.category,
          priority: annForm.priority,
          targetRole: annForm.targetRole || null,
          targetDepartmentId: annForm.targetDepartmentId ? Number(annForm.targetDepartmentId) : null,
          targetSemester: annForm.targetSemester ? Number(annForm.targetSemester) : null,
          targetSectionId: annForm.targetSectionId ? Number(annForm.targetSectionId) : null,
          scheduledFor: annForm.scheduledFor || null,
          expiresAt: annForm.expiresAt || null,
          requiresAck: annForm.requiresAck,
        }),
      });
      setShowAnnouncement(false);
      setAnnForm({
        title: '',
        message: '',
        category: 'OFFICIAL_NOTICE',
        priority: 'NORMAL',
        targetRole: '',
        targetDepartmentId: '',
        targetSemester: '',
        targetSectionId: '',
        scheduledFor: '',
        expiresAt: '',
        requiresAck: false,
      });
      toast.success(
        annForm.scheduledFor ? 'Announcement scheduled' : 'Announcement broadcasted',
        'Targeted recipients and read analytics updated.'
      );
      await loadBroadcastStats();
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to publish announcement.';
      setError(msg);
      toast.error('Broadcast failed', msg);
    } finally {
      setPublishingAnn(false);
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmittingReq(true);
    try {
      await apiFetch('/api/change-requests', {
        method: 'POST',
        body: JSON.stringify({
          requestType: reqForm.requestType,
          title: reqForm.title.trim(),
          description: reqForm.description.trim(),
          priority: reqForm.priority,
          sectionId: reqForm.sectionId ? Number(reqForm.sectionId) : null,
          ...(reqForm.requestType === 'PHONE_CHANGE' ? { newPhone: reqForm.newPhone.trim() } : {}),
        }),
      });
      setShowReqModal(false);
      setReqForm({
        requestType: 'TIMETABLE_CHANGE',
        title: '',
        description: '',
        newPhone: '',
        priority: 'NORMAL',
        sectionId: String(user.sectionId || reference.sections[0]?.id || ''),
      });
      setNotice('Request submitted, logged in history, and routed to the authorized reviewer.');
      await loadRequests();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit request.');
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleReviewAction = async (status: 'APPROVED' | 'REJECTED' | 'INFO_REQUESTED' | 'RESOLVED') => {
    if (!reviewTarget) return;
    if (status === 'REJECTED' && !reviewNotes.trim()) {
      setError('Please enter a brief reason in Reviewer Remarks before rejecting a request.');
      return;
    }
    setReviewSaving(true);
    setError(null);
    try {
      const res = await apiFetch<ChangeRequestItem & { generatedTempPassword?: string | null }>(
        `/api/change-requests/${reviewTarget.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status,
            reviewNotes: reviewNotes.trim() || undefined,
          }),
        }
      );
      if (res.generatedTempPassword) {
        setIssuedTempCred({
          requesterName: reviewTarget.requesterName || 'VVCE User',
          loginId: reviewTarget.requesterPrn || reviewTarget.requesterEmail || 'Account ID',
          tempPassword: res.generatedTempPassword,
        });
      }
      setReviewTarget(null);
      setReviewNotes('');
      setReassignId('');
      setNotice(
        res.generatedTempPassword
          ? `Password reset approved for ${reviewTarget.requesterName}. Share the one-time temporary password shown below securely.`
          : `Request #${reviewTarget.id} updated to ${status.replace(/_/g, ' ').toLowerCase()}. Requester has been notified.`
      );
      await loadRequests();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update request.');
    } finally {
      setReviewSaving(false);
    }
  };

  const handleReassign = async () => {
    if (!reviewTarget || !reassignId) return;
    setReviewSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/change-requests/${reviewTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          reassignToUserId: Number(reassignId),
          reviewNotes: reviewNotes.trim() || 'Reassigned for departmental review.',
        }),
      });
      setReviewTarget(null);
      setReviewNotes('');
      setReassignId('');
      setNotice(`Request #${reviewTarget.id} reassigned and notification sent to the new reviewer.`);
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reassign request.');
    } finally {
      setReviewSaving(false);
    }
  };

  const handleRequesterReply = async (id: number) => {
    const msg = (replyTextById[id] || '').trim();
    if (!msg) return;
    setReplySendingId(id);
    setError(null);
    try {
      await apiFetch(`/api/change-requests/${id}/reply`, {
        method: 'POST',
        body: JSON.stringify({ message: msg }),
      });
      setReplyTextById((prev) => ({ ...prev, [id]: '' }));
      setNotice('Additional details sent to the reviewer.');
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send reply.');
    } finally {
      setReplySendingId(null);
    }
  };

  const handleSaveRouting = async () => {
    if (!routingConfig) return;
    setSavingRouting(true);
    setError(null);
    try {
      const updated = await apiFetch<RequestRoutingConfig>('/api/request-routing', {
        method: 'PUT',
        body: JSON.stringify(routingConfig),
      });
      setRoutingConfig(updated);
      setShowRouting(false);
      setNotice('Institutional request routing rules updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save routing configuration.');
    } finally {
      setSavingRouting(false);
    }
  };

  // =========================================================================
  // VIEW 1: CENTRAL REQUEST & APPROVAL SYSTEM + REQUEST HISTORY
  // =========================================================================
  if (view === 'requests') {
    const pendingCount = requests.filter((r) => ['PENDING', 'PENDING_REVIEW', 'SUBMITTED'].includes(r.status)).length;
    const infoCount = requests.filter((r) => r.status === 'INFO_REQUESTED').length;

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              {isStaff ? 'Institutional Request Inbox & Governance' : 'Student & Academic Request Portal'}
            </p>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
              {isAdmin ? 'Request Management & Approvals' : isFaculty ? 'Request Inbox' : 'Change Requests'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              {isStaff
                ? 'Review, approve, reject, request additional details, or reassign campus requests with complete audit history.'
                : 'Submit profile, phone number, timetable, room, or academic correction requests and track live status.'}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isAdmin && routingConfig && (
              <button
                type="button"
                onClick={() => setShowRouting((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Settings2 className="w-3.5 h-3.5" />
                Routing Rules
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowReqModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Request
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </div>
        )}

        {/* Admin Configurable Request Routing Panel */}
        {isAdmin && showRouting && routingConfig && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Automated Request Routing Configuration
                </h2>
                <p className="text-xs text-slate-500">
                  Define which authorized role automatically receives each category of student or faculty request.
                </p>
              </div>
              <button type="button" onClick={() => setShowRouting(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {Object.keys(routingConfig).map((reqKey) => (
                <div key={reqKey}>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {reqKey.replace(/_/g, ' ')}
                  </label>
                  <select
                    value={routingConfig[reqKey]}
                    onChange={(e) => setRoutingConfig({ ...routingConfig, [reqKey]: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {ROUTING_TARGETS.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingRouting}
                onClick={handleSaveRouting}
                className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {savingRouting ? 'Saving...' : 'Save Routing Rules'}
              </button>
            </div>
          </div>
        )}

        {issuedTempCred && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-amber-950 dark:text-amber-200 space-y-1">
              <div className="font-bold text-sm">One-Time Temporary Password Issued</div>
              <p>
                User: <strong>{issuedTempCred.requesterName}</strong> ({issuedTempCred.loginId}) · Temporary Password:{' '}
                <code className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 font-mono font-bold text-slate-900 dark:text-amber-300 select-all">
                  {issuedTempCred.tempPassword}
                </code>
              </p>
              <p className="text-[11px] opacity-80">
                Shown once only (SMTP is unavailable). Expires in 72 hours and the user must set a new password immediately on first sign-in.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(issuedTempCred.tempPassword);
                  toast.success('Copied', 'Temporary password copied to clipboard.');
                }}
                className="px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
              >
                Copy Password
              </button>
              <button
                type="button"
                onClick={() => setIssuedTempCred(null)}
                className="px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-xs font-medium cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {(
            [
              { id: 'ALL', label: `All (${requests.length})` },
              { id: 'PENDING', label: `Pending (${pendingCount})` },
              {
                id: 'APPROVED',
                label: `Approved (${requests.filter((r) => ['APPROVED', 'RESOLVED'].includes(r.status)).length})`,
              },
              {
                id: 'REJECTED',
                label: `Rejected (${requests.filter((r) => r.status === 'REJECTED').length})`,
              },
              { id: 'INFO_REQUESTED', label: `Info Requested (${infoCount})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setReqFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
                reqFilter === f.id
                  ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Request List */}
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filteredRequests.length === 0 ? (
            <div className="p-10 text-center">
              <GitPullRequest className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-900 dark:text-white">No requests in this view</p>
              <p className="text-xs text-slate-500 mt-1">Click &ldquo;New Request&rdquo; to submit a verified campus request.</p>
            </div>
          ) : (
            filteredRequests.map((r) => {
              const canReviewThis =
                isAdmin || (isFaculty && r.assignedReviewerId === user.id);
              const isOpen = ['PENDING', 'PENDING_REVIEW', 'SUBMITTED', 'INFO_REQUESTED'].includes(r.status);
              const showHist = Boolean(expandedHistory[r.id]);
              const proposedPhone = r.proposedChanges?.newPhone;

              return (
                <div key={r.id} className="p-5 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">#{r.id}</span>
                        <span>·</span>
                        <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                          {r.requestType.replace(/_/g, ' ')}
                        </span>
                        <span>·</span>
                        <span className={`font-semibold ${getStatusTone(r.status)}`}>
                          {r.status.replace(/_/g, ' ')}
                        </span>
                        <span>·</span>
                        <span>
                          {r.requesterName}
                          {r.requesterPrn ? ` (${r.requesterPrn})` : ` (${r.requesterRole})`}
                        </span>
                        <span>·</span>
                        <span className="font-mono">
                          {new Date(r.createdAt).toLocaleString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>

                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{r.title}</h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{r.description}</p>

                      {(() => {
                        const diffPairs = extractOldNewPairs(r.proposedChanges as Record<string, unknown> | undefined);
                        if (diffPairs.length === 0) return null;
                        return (
                          <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700/80 overflow-hidden max-w-xl">
                            <table className="w-full text-left text-[11px]">
                              <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 uppercase tracking-wider">
                                <tr>
                                  <th className="py-1.5 px-2.5">Field</th>
                                  <th className="py-1.5 px-2.5">Current (Old)</th>
                                  <th className="py-1.5 px-2.5">Proposed (New)</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {diffPairs.map((pair) => (
                                  <tr key={pair.label}>
                                    <td className="py-1.5 px-2.5 font-semibold text-slate-700 dark:text-slate-300">
                                      {pair.label}
                                    </td>
                                    <td className="py-1.5 px-2.5 font-mono text-slate-500 line-through decoration-rose-400">
                                      {pair.oldVal}
                                    </td>
                                    <td className="py-1.5 px-2.5 font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                                      {pair.newVal}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                      })()}
                      {r.requestType === 'ROOM_CHANGE' && r.proposedChanges && Boolean(r.proposedChanges.newRoomNumber) && (
                        <div className="text-xs font-mono text-[#0F294A] dark:text-amber-400">
                          Venue Change: <strong>{String(r.proposedChanges.oldRoomNumber || 'TBA')} → {String(r.proposedChanges.newRoomNumber)}</strong>
                          {r.proposedChanges.changeDate ? ` · ${String(r.proposedChanges.changeDate)}` : ''}
                          {r.proposedChanges.startTime ? ` (${String(r.proposedChanges.startTime)}–${String(r.proposedChanges.endTime)})` : ''}
                        </div>
                      )}

                      <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-3 pt-0.5">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          Assigned Reviewer: <strong className="text-slate-700 dark:text-slate-200">{r.assignedReviewerName || 'Administration'}</strong>
                        </span>
                        {r.reviewNotes && (
                          <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300">
                            <MessageSquare className="w-3.5 h-3.5 text-amber-600" />
                            Remarks: {r.reviewNotes}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {canReviewThis && isOpen && (
                        <button
                          type="button"
                          onClick={() => {
                            setReviewTarget(r);
                            setReviewNotes(r.reviewNotes || '');
                            setReassignId('');
                          }}
                          className="px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                        >
                          Review Request
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHistory((prev) => ({ ...prev, [r.id]: !prev[r.id] }))
                        }
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5" />
                        History ({r.history?.length || 0})
                        {showHist ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  {/* Requester Reply Box when INFO_REQUESTED */}
                  {r.status === 'INFO_REQUESTED' && r.requesterId === user.id && (
                    <div className="rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 p-3.5 space-y-2">
                      <p className="text-xs font-semibold text-sky-900 dark:text-sky-300">
                        Reviewer requested additional information
                      </p>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={replyTextById[r.id] || ''}
                          onChange={(e) => setReplyTextById((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          placeholder="Provide the requested clarification or details..."
                          className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-sky-200 dark:border-sky-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={replySendingId === r.id}
                          onClick={() => handleRequesterReply(r.id)}
                          className="px-3.5 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                        >
                          Send Reply
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Request History Timeline */}
                  {showHist && (
                    <div className="mt-2 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Request Audit Trail &amp; History
                      </p>
                      {!r.history || r.history.length === 0 ? (
                        <p className="text-xs text-slate-500">Submitted on {new Date(r.createdAt).toLocaleString('en-IN')}.</p>
                      ) : (
                        <ol className="space-y-2 border-l-2 border-slate-200 dark:border-slate-700 pl-3.5 ml-1">
                          {r.history.map((h, idx) => (
                            <li key={idx} className="text-xs">
                              <div className="flex flex-wrap items-center gap-x-2 text-slate-900 dark:text-white font-medium">
                                <span>{h.action}</span>
                                <span className="text-slate-400 font-normal">·</span>
                                <span className="text-slate-500 dark:text-slate-400 font-normal">
                                  {h.actorName} ({h.actorRole})
                                </span>
                                <span className="text-slate-400 font-normal">·</span>
                                <span className="font-mono text-[11px] text-slate-400 font-normal">
                                  {new Date(h.timestamp).toLocaleString('en-IN')}
                                </span>
                              </div>
                              {h.remarks && (
                                <p className="text-slate-600 dark:text-slate-400 mt-0.5">{h.remarks}</p>
                              )}
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* New Request Modal */}
        {showReqModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
            <form
              onSubmit={handleSubmitRequest}
              className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl my-6"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Submit Institutional Request</h3>
                <button type="button" onClick={() => setShowReqModal(false)} className="text-slate-400 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Request Type</label>
                  <select
                    value={reqForm.requestType}
                    onChange={(e) => setReqForm({ ...reqForm, requestType: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {REQUEST_TYPES.filter((rt) => !rt.staffOnly || isStaff).map((rt) => (
                      <option key={rt.value} value={rt.value}>{rt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Priority</label>
                  <select
                    value={reqForm.priority}
                    onChange={(e) => setReqForm({ ...reqForm, priority: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="NORMAL">Normal</option>
                    <option value="HIGH">High</option>
                    <option value="URGENT">Urgent</option>
                    <option value="LOW">Low</option>
                  </select>
                </div>
              </div>

              {reqForm.requestType === 'PHONE_CHANGE' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    New Phone Number *
                  </label>
                  <input
                    required
                    type="tel"
                    value={reqForm.newPhone}
                    onChange={(e) => setReqForm({ ...reqForm, newPhone: e.target.value })}
                    placeholder="+91 98XXXXXXXX"
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Subject / Title *</label>
                <input
                  required
                  placeholder="Short summary of your request"
                  value={reqForm.title}
                  onChange={(e) => setReqForm({ ...reqForm, title: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Details &amp; Reason *</label>
                <textarea
                  required
                  rows={3}
                  placeholder="Provide specific dates, slot details, or verification context..."
                  value={reqForm.description}
                  onChange={(e) => setReqForm({ ...reqForm, description: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowReqModal(false)}
                  className="px-4 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReq}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  {submittingReq ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Reviewer Action Modal */}
        {reviewTarget && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl my-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Review Request #{reviewTarget.id}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {reviewTarget.requesterName} {reviewTarget.requesterPrn ? `· ${reviewTarget.requesterPrn}` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => setReviewTarget(null)} className="text-slate-400 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 text-xs">
                <div className="font-semibold text-slate-900 dark:text-white">{reviewTarget.title}</div>
                <div className="text-slate-600 dark:text-slate-400">{reviewTarget.description}</div>
                {(() => {
                  const modalDiffs = extractOldNewPairs(reviewTarget.proposedChanges as Record<string, unknown> | undefined);
                  if (modalDiffs.length === 0) return null;
                  return (
                    <div className="rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-slate-100 dark:bg-slate-800 text-slate-500">
                          <tr>
                            <th className="py-1 px-2">Field</th>
                            <th className="py-1 px-2">Old Value</th>
                            <th className="py-1 px-2">New Value</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {modalDiffs.map((d) => (
                            <tr key={d.label}>
                              <td className="py-1 px-2 font-medium text-slate-700 dark:text-slate-300">{d.label}</td>
                              <td className="py-1 px-2 font-mono text-slate-500">{d.oldVal}</td>
                              <td className="py-1 px-2 font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                                {d.newVal}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Reviewer Remarks / Reason (Required for Rejection)
                </label>
                <textarea
                  rows={3}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Add verification notes, approval remarks, or rejection reason..."
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              {/* Admin Reassignment Option */}
              {isAdmin && reviewers.length > 0 && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Reassign to Another Reviewer (Optional)
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={reassignId}
                      onChange={(e) => setReassignId(e.target.value)}
                      className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">Select staff reviewer...</option>
                      {reviewers.map((rev) => (
                        <option key={rev.id} value={rev.id}>
                          {rev.fullName} ({rev.role.replace(/_/g, ' ')})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!reassignId || reviewSaving}
                      onClick={handleReassign}
                      className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                    >
                      Reassign
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={reviewSaving}
                  onClick={() => handleReviewAction('INFO_REQUESTED')}
                  className="px-3 py-2 rounded-lg border border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-xs font-semibold cursor-pointer"
                >
                  Request More Info
                </button>
                <button
                  type="button"
                  disabled={reviewSaving}
                  onClick={() => handleReviewAction('REJECTED')}
                  className="px-3 py-2 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer"
                >
                  Reject
                </button>
                <button
                  type="button"
                  disabled={reviewSaving}
                  onClick={() => handleReviewAction('RESOLVED')}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
                >
                  Mark Resolved
                </button>
                <button
                  type="button"
                  disabled={reviewSaving}
                  onClick={() => handleReviewAction('APPROVED')}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                >
                  {reviewTarget.requestType === 'PHONE_CHANGE'
                    ? 'Approve & Update Phone'
                    : reviewTarget.requestType === 'PROFILE_CHANGE'
                    ? 'Approve & Apply Changes'
                    : reviewTarget.requestType === 'PASSWORD_RESET_REQUEST'
                    ? 'Approve & Issue Temp Password'
                    : reviewTarget.requestType === 'ROOM_CHANGE'
                    ? 'Approve & Publish Room Change'
                    : 'Approve'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: TARGETED NOTIFICATION CENTER & OFFICIAL ANNOUNCEMENTS
  // =========================================================================
  const filteredNotifs = notifications.filter((n) =>
    notifCategory === 'ALL' ? true : n.category === notifCategory
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            VVCE Targeted Alerts
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Notifications &amp; Announcements
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Role- and section-scoped timetable alerts, request updates, event notices, and official college circulars.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleMarkAllRead}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            Mark All Read
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowAnnouncement(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Publish Announcement
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Admin Broadcast Read / Unread Analytics */}
      {isAdmin && broadcastStats.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Recent Broadcast Delivery &amp; Read/Unread Stats
            </h2>
            <span className="text-[11px] text-slate-400 tabular-nums">{broadcastStats.length} broadcast(s)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[10px] uppercase text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Notice</th>
                  <th className="py-2 pr-3">Audience</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Read / Unread</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {broadcastStats.slice(0, 6).map((b) => {
                  const pct = b.totalRecipients > 0 ? Math.round((b.readCount / b.totalRecipients) * 100) : 0;
                  return (
                    <tr key={b.id}>
                      <td className="py-2 pr-3">
                        <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          {b.priority === 'URGENT' && (
                            <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                              URGENT
                            </span>
                          )}
                          <span className="truncate max-w-xs">{b.title}</span>
                        </div>
                        {b.expiresAt && (
                          <div className="text-[10px] text-slate-400">
                            Expires {new Date(b.expiresAt).toLocaleDateString('en-IN')}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-[11px] text-slate-600 dark:text-slate-300">
                        {[
                          b.targetDepartmentCode || 'All Depts',
                          b.targetSemester ? `Sem ${b.targetSemester}` : null,
                          b.targetSectionLabel,
                          b.targetRole || 'All Roles',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      <td className="py-2 pr-3">
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                            b.deliveryStatus === 'ACTIVE'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : b.deliveryStatus === 'SCHEDULED'
                              ? 'bg-sky-100 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300'
                              : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {b.deliveryStatus}
                        </span>
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">{b.readCount} read</span>
                        <span className="text-slate-400"> / </span>
                        <span className="text-amber-700 dark:text-amber-400">{b.unreadCount} unread</span>
                        <span className="text-[10px] text-slate-400 ml-1">({pct}%)</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1.5 overflow-x-auto">
        {['ALL', 'ROOM_CHANGE', 'EVENT_CLAIM', 'FACULTY_MEETING', 'ROOM_BOOKING', 'TIMETABLE_CHANGE', 'REQUEST', 'OFFICIAL_NOTICE', 'EVENT'].map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setNotifCategory(c)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
              notifCategory === c
                ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {c === 'ALL' ? 'All Alerts' : c.replace(/_/g, ' ')}
          </button>
        ))}
      </div>

      <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
        {filteredNotifs.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            <Bell className="w-7 h-7 text-slate-300 mx-auto mb-2" />
            No notifications in this category.
          </div>
        ) : (
          filteredNotifs.map((n) => {
            const actionView =
              n.metadata && typeof n.metadata.actionView === 'string'
                ? (n.metadata.actionView as NavSection)
                : null;
            const canViewAckList = isStaff || user.role === 'CR';
            return (
              <div
                key={n.id}
                className={`p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 ${
                  !n.isRead ? 'bg-slate-50/80 dark:bg-slate-800/30' : ''
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                      {n.category.replace(/_/g, ' ')}
                    </span>
                    <span>·</span>
                    <span className="font-mono">
                      {new Date(n.createdAt).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    {n.priority === 'HIGH' || n.priority === 'URGENT' ? (
                      <>
                        <span>·</span>
                        <span className="font-semibold text-amber-700 dark:text-amber-400">{n.priority}</span>
                      </>
                    ) : null}
                    {n.requiresAck && (
                      <>
                        <span>·</span>
                        <span className="font-mono text-slate-500">
                          {n.acknowledgmentCount || 0} acknowledged
                        </span>
                      </>
                    )}
                  </div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{n.title}</h3>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 whitespace-pre-line leading-relaxed">
                    {n.message}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {n.requiresAck && (
                    n.acknowledgedByMe ? (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Seen
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={ackingId === n.id}
                        onClick={() => void handleAcknowledge(n.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {ackingId === n.id ? 'Recording...' : 'I have seen this update'}
                      </button>
                    )
                  )}
                  {n.requiresAck && canViewAckList && (
                    <button
                      type="button"
                      onClick={() => void handleOpenAcknowledgments(n)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Seen ({n.acknowledgmentCount || 0})
                    </button>
                  )}
                  {actionView && onNavigate && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!n.isRead) handleMarkRead(n.id);
                        onNavigate(actionView);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                    >
                      Open <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => handleMarkRead(n.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Read
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Acknowledgment Status Modal (CR, Faculty, Admin) */}
      {ackViewer && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Acknowledgment Status</h3>
                <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{ackViewer.notificationTitle}</p>
              </div>
              <button type="button" onClick={() => setAckViewer(null)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            {ackViewer.acknowledgments.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">No recipients have acknowledged this update yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
                {ackViewer.acknowledgments.map((a) => (
                  <div key={a.userId} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">{a.fullName}</p>
                      <p className="text-[11px] text-slate-500">
                        {a.role.replace(/_/g, ' ')}{a.prn ? ` · ${a.prn}` : ''}
                      </p>
                    </div>
                    <span className="font-mono text-[10px] text-slate-400 shrink-0">
                      {new Date(a.acknowledgedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <AnimatedModal
        open={showAnnouncement && isAdmin}
        onClose={() => setShowAnnouncement(false)}
        maxWidthClass="max-w-xl"
        title="Announcements Broadcaster"
        subtitle="Target everyone or narrow by department, semester, section, or role with scheduling & expiry."
      >
        <form onSubmit={handlePublishAnnouncement} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              required
              placeholder="Announcement Title"
              value={annForm.title}
              onChange={(e) => setAnnForm({ ...annForm, title: e.target.value })}
              className="sm:col-span-2 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <select
              value={annForm.priority}
              onChange={(e) => setAnnForm({ ...annForm, priority: e.target.value })}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white font-semibold"
            >
              <option value="NORMAL">Priority: Normal</option>
              <option value="URGENT">Priority: Urgent</option>
            </select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <select
              value={annForm.targetDepartmentId}
              onChange={(e) => setAnnForm({ ...annForm, targetDepartmentId: e.target.value })}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="">All Departments</option>
              {reference.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.code}
                </option>
              ))}
            </select>
            <select
              value={annForm.targetSemester}
              onChange={(e) => setAnnForm({ ...annForm, targetSemester: e.target.value })}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="">All Semesters</option>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
                <option key={sem} value={sem}>
                  Semester {sem}
                </option>
              ))}
            </select>
            <select
              value={annForm.targetSectionId}
              onChange={(e) => setAnnForm({ ...annForm, targetSectionId: e.target.value })}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="">All Sections</option>
              {reference.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.departmentCode} S{s.semester}-{s.name}
                </option>
              ))}
            </select>
            <select
              value={annForm.targetRole}
              onChange={(e) => setAnnForm({ ...annForm, targetRole: e.target.value })}
              className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="">All Roles</option>
              <option value="STUDENT">Students</option>
              <option value="CR">Class Reps (CR)</option>
              <option value="FACULTY">Faculty</option>
              <option value="NON_FACULTY">Non-Faculty Staff</option>
              <option value="HOD">HODs</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                Schedule for Later (Optional)
              </label>
              <input
                type="datetime-local"
                value={annForm.scheduledFor}
                onChange={(e) => setAnnForm({ ...annForm, scheduledFor: e.target.value })}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                Expiry Date (Optional)
              </label>
              <input
                type="datetime-local"
                value={annForm.expiresAt}
                onChange={(e) => setAnnForm({ ...annForm, expiresAt: e.target.value })}
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <textarea
            required
            rows={3}
            placeholder="Write the official VVCE notice message..."
            value={annForm.message}
            onChange={(e) => setAnnForm({ ...annForm, message: e.target.value })}
            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
          />

          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={annForm.requiresAck}
              onChange={(e) => setAnnForm({ ...annForm, requiresAck: e.target.checked })}
            />
            Require &ldquo;I have seen this update&rdquo; acknowledgment from recipients
          </label>

          <div className="flex justify-end gap-2 pt-1">
            <PressableButton variant="secondary" onClick={() => setShowAnnouncement(false)}>
              Cancel
            </PressableButton>
            <PressableButton type="submit" variant="primary" loading={publishingAnn} loadingLabel="Broadcasting...">
              <Send className="w-3.5 h-3.5" />
              {annForm.scheduledFor ? 'Schedule Notice' : 'Broadcast Notice'}
            </PressableButton>
          </div>
        </form>
      </AnimatedModal>
    </div>
  );
};
