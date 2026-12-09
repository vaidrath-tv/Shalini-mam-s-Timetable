import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  FileText,
  History,
  Plus,
  Send,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type { AuthUser, ClaimDocumentMeta, EventParticipationClaim, ReferenceData } from '../types';
import { apiFetch, getSessionToken } from '../lib/api';
import { can } from '../lib/permissions';

interface EventClaimsModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  canManage?: boolean;
  onRefresh?: () => void;
}

const EVENT_CATEGORIES = [
  { value: 'HACKATHON', label: 'Hackathon' },
  { value: 'WORKSHOP', label: 'Technical Workshop' },
  { value: 'COMPETITION', label: 'Competition / Symposium' },
  { value: 'SEMINAR', label: 'Seminar / Conference' },
  { value: 'SPORTS', label: 'Sports Tournament' },
  { value: 'CULTURAL', label: 'Cultural / Fest' },
  { value: 'NSS_NCC', label: 'NSS / NCC Activity' },
  { value: 'CLUB', label: 'Club Activity' },
];

const PARTICIPATION_TYPES = [
  { value: 'PARTICIPANT', label: 'Participant' },
  { value: 'FINALIST', label: 'Finalist / Winner' },
  { value: 'PRESENTER', label: 'Paper / Project Presenter' },
  { value: 'ORGANIZER', label: 'Student Organizer / Volunteer' },
  { value: 'REPRESENTATIVE', label: 'College Representative' },
];

const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);

interface DraftUpload {
  docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
}

function statusTone(status: string): string {
  if (status === 'RESOLVED' || status === 'APPROVED') return 'text-emerald-700 dark:text-emerald-400';
  if (status === 'REJECTED') return 'text-rose-600 dark:text-rose-400';
  if (status === 'INFO_REQUESTED') return 'text-sky-700 dark:text-sky-400';
  if (status === 'VERIFIED') return 'text-indigo-700 dark:text-indigo-400';
  return 'text-amber-700 dark:text-amber-400';
}

function formatStatus(s: string): string {
  return s
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export const EventClaimsModule: React.FC<EventClaimsModuleProps> = ({ user, reference, canManage, onRefresh }) => {
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const canReviewClaims = canManage ?? can(user, 'reviewEventClaims');
  const isAdmin = canReviewClaims && ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isStaff = !isStudentOrCr || canReviewClaims;

  const [claims, setClaims] = useState<EventParticipationClaim[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [selectedClaim, setSelectedClaim] = useState<EventParticipationClaim | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Student submit claim modal
  const [showSubmit, setShowSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [draftDocs, setDraftDocs] = useState<DraftUpload[]>([]);
  const [form, setForm] = useState({
    eventName: '',
    organizer: '',
    eventCategory: 'HACKATHON',
    eventDate: new Date().toISOString().slice(0, 10),
    startTime: '09:00',
    endTime: '16:00',
    venue: '',
    participationType: 'PARTICIPANT',
    teamName: '',
    facultyCoordinatorId: '',
    description: '',
  });

  // Student supplement reply (when INFO_REQUESTED)
  const [suppMessage, setSuppMessage] = useState('');
  const [suppDocs, setSuppDocs] = useState<DraftUpload[]>([]);
  const [suppSaving, setSuppSaving] = useState(false);

  // Staff review state
  const [reviewRemarks, setReviewRemarks] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);

  // Authenticated secure document preview modal
  const [docPreview, setDocPreview] = useState<{
    fileName: string;
    mimeType: string;
    blobUrl: string;
  } | null>(null);

  const loadClaims = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<EventParticipationClaim[]>('/api/event-claims');
      setClaims(data || []);
      setSelectedClaim((prev) => (prev ? (data || []).find((c) => c.id === prev.id) || null : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load event participation claims.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadClaims();
  }, [loadClaims]);

  // Clean up blob preview URL
  useEffect(() => {
    return () => {
      if (docPreview?.blobUrl) URL.revokeObjectURL(docPreview.blobUrl);
    };
  }, [docPreview]);

  const handleFileSelect = (
    e: React.ChangeEvent<HTMLInputElement>,
    docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE',
    target: 'NEW' | 'SUPPLEMENT'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);

    if (!ALLOWED_MIME.has(file.type)) {
      setError('Only PDF, PNG, JPEG, or WebP documents are accepted.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`"${file.name}" exceeds the 3 MB per-file limit.`);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const item: DraftUpload = {
        docType,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        dataUrl: reader.result,
      };
      if (target === 'NEW') {
        setDraftDocs((prev) => [...prev.slice(0, 4), item]);
      } else {
        setSuppDocs((prev) => [...prev.slice(0, 2), item]);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/event-claims', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          facultyCoordinatorId: form.facultyCoordinatorId ? Number(form.facultyCoordinatorId) : null,
          documents: draftDocs,
        }),
      });
      setShowSubmit(false);
      setDraftDocs([]);
      setForm({
        eventName: '',
        organizer: '',
        eventCategory: 'HACKATHON',
        eventDate: new Date().toISOString().slice(0, 10),
        startTime: '09:00',
        endTime: '16:00',
        venue: '',
        participationType: 'PARTICIPANT',
        teamName: '',
        facultyCoordinatorId: '',
        description: '',
      });
      setNotice('Event participation claim submitted for faculty verification.');
      await loadClaims();
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit event claim.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenSecureDocument = async (claimId: number, doc: ClaimDocumentMeta) => {
    setError(null);
    try {
      const token = getSessionToken();
      const res = await fetch(`/api/event-claims/${claimId}/documents/${encodeURIComponent(doc.id)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || 'Unable to access document.');
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      if (docPreview?.blobUrl) URL.revokeObjectURL(docPreview.blobUrl);
      setDocPreview({ fileName: doc.fileName, mimeType: doc.mimeType, blobUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open document.');
    }
  };

  const handleSendSupplement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClaim) return;
    setSuppSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/event-claims/${selectedClaim.id}/supplement`, {
        method: 'POST',
        body: JSON.stringify({ message: suppMessage.trim(), documents: suppDocs }),
      });
      setSuppMessage('');
      setSuppDocs([]);
      setNotice('Supplemental information sent back to reviewer for verification.');
      await loadClaims();
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit supplemental details.');
    } finally {
      setSuppSaving(false);
    }
  };

  const handleReviewDecision = async (action: 'APPROVE' | 'REQUEST_INFO' | 'REJECT') => {
    if (!selectedClaim) return;
    setReviewSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/event-claims/${selectedClaim.id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({
          action: action === 'APPROVE' ? 'VERIFY_AND_FORWARD' : action,
          remarks: reviewRemarks.trim() || undefined,
        }),
      });
      setReviewRemarks('');
      setNotice(
        action === 'APPROVE'
          ? 'Event participation claim verified and approved. Student has been notified.'
          : action === 'REQUEST_INFO'
          ? 'Additional proof requested from the student.'
          : 'Event claim rejected and student notified.'
      );
      await loadClaims();
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update claim status.');
    } finally {
      setReviewSaving(false);
    }
  };

  const filteredClaims = useMemo(() => {
    if (statusFilter === 'ALL') return claims;
    if (statusFilter === 'PENDING') {
      return claims.filter((c) => ['SUBMITTED', 'PENDING_VERIFICATION', 'INFO_REQUESTED'].includes(c.status));
    }
    return claims.filter((c) => ['RESOLVED', 'APPROVED', 'REJECTED'].includes(c.status));
  }, [claims, statusFilter]);

  const counts = useMemo(
    () => ({
      total: claims.length,
      pending: claims.filter((c) => ['SUBMITTED', 'PENDING_VERIFICATION', 'INFO_REQUESTED'].includes(c.status)).length,
      resolved: claims.filter((c) => c.status === 'RESOLVED' || c.status === 'APPROVED').length,
      rejected: claims.filter((c) => c.status === 'REJECTED').length,
    }),
    [claims]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            VVCE Verified Event Participation Workflow
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Event Participation Claims
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {isStudentOrCr
              ? 'Submit verified proof of event participation for faculty review and institutional record.'
              : 'Verify student event participation documents and record official institutional approval.'}
          </p>
        </div>

        {isStudentOrCr && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowSubmit(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Submit Event Claim
          </button>
        )}
      </div>

      {/* Policy Notice */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] px-4 py-3 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
        <ShieldCheck className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
        <span>
          Uploading a certificate or participation letter requires authorized faculty or event coordinator verification before the claim is marked approved.
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Total Claims', value: counts.total },
          { label: 'Pending Verification', value: counts.pending },
          { label: 'Approved / Verified', value: counts.resolved },
          { label: 'Rejected', value: counts.rejected },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4"
          >
            <p className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</p>
            <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {kpi.value}
            </p>
          </div>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="underline cursor-pointer">Dismiss</button>
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
          <span className="inline-flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" />{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline cursor-pointer">Dismiss</button>
        </div>
      )}

      {/* Filter Strip */}
      <div className="flex items-center gap-1.5 overflow-x-auto">
        {[
          { id: 'ALL', label: `All Claims (${counts.total})` },
          { id: 'PENDING', label: `Pending / Info Requested (${counts.pending})` },
          { id: 'CLOSED', label: 'Approved / Rejected' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStatusFilter(tab.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
              statusFilter === tab.id
                ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Event Participation Dashboard Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading event participation claims...</div>
        ) : filteredClaims.length === 0 ? (
          <div className="p-12 text-center">
            <Award className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <p className="text-sm font-semibold text-slate-900 dark:text-white">No event participation claims found</p>
            <p className="text-xs text-slate-500 mt-1">
              {isStudentOrCr
                ? 'Click "Submit Event Claim" to submit participation proof for faculty review.'
                : 'Claims assigned to you for verification will appear here.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4 font-semibold">Event</th>
                  {isStaff && <th className="py-3 px-4 font-semibold">Student</th>}
                  <th className="py-3 px-4 font-semibold">Event Date</th>
                  <th className="py-3 px-4 font-semibold">Participation Type</th>
                  <th className="py-3 px-4 font-semibold">Submission Date</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Reviewer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredClaims.map((claim) => (
                  <tr
                    key={claim.id}
                    onClick={() => {
                      setSelectedClaim(claim);
                      setReviewRemarks('');
                    }}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <span className="font-semibold text-slate-900 dark:text-white block">{claim.eventName}</span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {claim.organizer} · {claim.documents.length} doc(s)
                      </span>
                    </td>
                    {isStaff && (
                      <td className="py-3.5 px-4">
                        <span className="font-medium text-slate-800 dark:text-slate-200 block">{claim.studentName}</span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {claim.studentPrn || claim.studentEmail}
                        </span>
                      </td>
                    )}
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {claim.eventDate}
                      <span className="block text-[10px] text-slate-400">{claim.startTime}–{claim.endTime}</span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                      {formatStatus(claim.participationType)}
                      {claim.teamName ? <span className="block text-[10px] text-slate-400">Team: {claim.teamName}</span> : null}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {new Date(claim.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className={`font-semibold ${statusTone(claim.status)}`}>
                        {formatStatus(claim.status)}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                      {claim.assignedReviewerName || 'Department Reviewer'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* MODAL 1: SUBMIT NEW EVENT PARTICIPATION CLAIM                         */}
      {/* ===================================================================== */}
      {showSubmit && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmitClaim}
            className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl my-8 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Submit Event Participation Claim
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Provide complete event details and attach verified proof (PDF or Image, max 3 MB each).
                </p>
              </div>
              <button type="button" onClick={() => setShowSubmit(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Event Name *</label>
                <input
                  type="text"
                  required
                  value={form.eventName}
                  onChange={(e) => setForm({ ...form, eventName: e.target.value })}
                  placeholder="e.g. Smart India Hackathon Internal Round"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Organizer *</label>
                <input
                  type="text"
                  required
                  value={form.organizer}
                  onChange={(e) => setForm({ ...form, organizer: e.target.value })}
                  placeholder="e.g. VVCE IEEE Student Branch"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Event Category *</label>
                <select
                  value={form.eventCategory}
                  onChange={(e) => setForm({ ...form, eventCategory: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  {EVENT_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Participation Type *</label>
                <select
                  value={form.participationType}
                  onChange={(e) => setForm({ ...form, participationType: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  {PARTICIPATION_TYPES.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Event Date *</label>
                <input
                  type="date"
                  required
                  value={form.eventDate}
                  onChange={(e) => setForm({ ...form, eventDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Start Time *</label>
                  <input
                    type="time"
                    required
                    value={form.startTime}
                    onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">End Time *</label>
                  <input
                    type="time"
                    required
                    value={form.endTime}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Venue *</label>
                <input
                  type="text"
                  required
                  value={form.venue}
                  onChange={(e) => setForm({ ...form, venue: e.target.value })}
                  placeholder="e.g. H. Kempegowda Auditorium, VVCE"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Team Name (if applicable)</label>
                <input
                  type="text"
                  value={form.teamName}
                  onChange={(e) => setForm({ ...form, teamName: e.target.value })}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Faculty Coordinator (Reviewer)
                </label>
                <select
                  value={form.facultyCoordinatorId}
                  onChange={(e) => setForm({ ...form, facultyCoordinatorId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  <option value="">Auto-route to Department HOD / Coordinator</option>
                  {reference.faculty.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.fullName} ({f.designation})
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Participation Description &amp; Missed Periods *
                </label>
                <textarea
                  rows={3}
                  required
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Describe your participation and mention which classes/labs overlapped with the event..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {/* Secure Document Uploaders */}
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Attach Supporting Proof (PDF / PNG / JPG / WebP · Max 3 MB each)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(
                  [
                    { type: 'SUPPORTING', label: 'Supporting Document' },
                    { type: 'PERMISSION_LETTER', label: 'Permission Letter' },
                    { type: 'CERTIFICATE', label: 'Certificate (Optional)' },
                  ] as const
                ).map((slot) => (
                  <label
                    key={slot.type}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-3 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{slot.label}</span>
                    <input
                      type="file"
                      accept=".pdf,image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => handleFileSelect(e, slot.type, 'NEW')}
                    />
                  </label>
                ))}
              </div>
              {draftDocs.length > 0 && (
                <div className="space-y-1.5">
                  {draftDocs.map((d, idx) => (
                    <div
                      key={`${d.fileName}-${idx}`}
                      className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-xs"
                    >
                      <span className="inline-flex items-center gap-2 truncate text-slate-700 dark:text-slate-200">
                        <FileText className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400 shrink-0" />
                        <span className="truncate">{d.fileName}</span>
                        <span className="text-[10px] text-slate-400">({formatStatus(d.docType)})</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setDraftDocs((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSubmit(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                {submitting ? 'Submitting...' : 'Submit Claim'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: CLAIM DETAIL, SECURE DOCUMENTS, HISTORY & REVIEWER ACTIONS   */}
      {/* ===================================================================== */}
      {selectedClaim && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl my-8 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-mono text-slate-400">
                  Claim #{selectedClaim.id} · {formatStatus(selectedClaim.eventCategory)} · {formatStatus(selectedClaim.status)}
                </p>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                  {selectedClaim.eventName}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedClaim.studentName} {selectedClaim.studentPrn ? `(${selectedClaim.studentPrn})` : ''} · {selectedClaim.sectionLabel || selectedClaim.departmentCode || 'VVCE'}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedClaim(null)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4">
              <div>
                <dt className="text-slate-400">Organizer</dt>
                <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">{selectedClaim.organizer}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Event Date &amp; Time</dt>
                <dd className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-0.5">
                  {selectedClaim.eventDate} · {selectedClaim.startTime}–{selectedClaim.endTime}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Venue</dt>
                <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">{selectedClaim.venue}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Participation &amp; Team</dt>
                <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                  {formatStatus(selectedClaim.participationType)}
                  {selectedClaim.teamName ? ` (${selectedClaim.teamName})` : ''}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-slate-400">Assigned Reviewer</dt>
                <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                  {selectedClaim.assignedReviewerName || 'Department Reviewer'}
                </dd>
              </div>
              <div className="sm:col-span-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                <dt className="text-slate-400">Description</dt>
                <dd className="text-slate-700 dark:text-slate-300 mt-1 leading-relaxed">{selectedClaim.description}</dd>
              </div>
              {selectedClaim.reviewerRemarks && (
                <div className="sm:col-span-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                  <dt className="text-amber-700 dark:text-amber-400 font-semibold">Latest Reviewer Remarks</dt>
                  <dd className="text-slate-800 dark:text-slate-200 mt-0.5">{selectedClaim.reviewerRemarks}</dd>
                </div>
              )}
            </dl>

            {/* Uploaded Private Documents */}
            <div>
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2 flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                Verified Documents ({selectedClaim.documents.length})
              </h3>
              {selectedClaim.documents.length === 0 ? (
                <p className="text-xs text-slate-400">No documents attached.</p>
              ) : (
                <div className="space-y-1.5">
                  {selectedClaim.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-slate-800 dark:text-slate-200 truncate">{doc.fileName}</p>
                        <p className="text-[11px] text-slate-400">
                          {formatStatus(doc.docType)} · {(doc.sizeBytes / 1024).toFixed(1)} KB
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleOpenSecureDocument(selectedClaim.id, doc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Inspect
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Student Supplemental Submission Box (only when INFO_REQUESTED) */}
            {selectedClaim.studentUserId === user.id && selectedClaim.status === 'INFO_REQUESTED' && (
              <form
                onSubmit={handleSendSupplement}
                className="rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 p-4 space-y-3"
              >
                <p className="text-xs font-semibold text-sky-900 dark:text-sky-200">
                  Reviewer requested additional information or proof
                </p>
                <textarea
                  rows={2}
                  value={suppMessage}
                  onChange={(e) => setSuppMessage(e.target.value)}
                  placeholder="Provide clarification or notes..."
                  className="w-full rounded-lg border border-sky-200 dark:border-sky-800 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-900 text-xs font-medium text-sky-800 dark:text-sky-300 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    Attach Additional Document ({suppDocs.length})
                    <input
                      type="file"
                      accept=".pdf,image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => handleFileSelect(e, 'SUPPORTING', 'SUPPLEMENT')}
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={suppSaving}
                    className="px-4 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {suppSaving ? 'Sending...' : 'Resubmit for Verification'}
                  </button>
                </div>
              </form>
            )}

            {/* Reviewer Actions (Admin or Granted Event Manager Verification) */}
            {canReviewClaims &&
              ['SUBMITTED', 'PENDING_VERIFICATION', 'INFO_REQUESTED'].includes(selectedClaim.status) && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 p-4 space-y-3">
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    Event &amp; Document Verification
                  </p>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Verification Remarks / Reason
                    </label>
                    <input
                      type="text"
                      value={reviewRemarks}
                      onChange={(e) => setReviewRemarks(e.target.value)}
                      placeholder="Required for Reject or Info Request..."
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      disabled={reviewSaving}
                      onClick={() => void handleReviewDecision('REQUEST_INFO')}
                      className="px-3 py-1.5 rounded-lg border border-sky-300 text-sky-700 dark:text-sky-300 text-xs font-semibold cursor-pointer"
                    >
                      Request Additional Info
                    </button>
                    <button
                      type="button"
                      disabled={reviewSaving}
                      onClick={() => void handleReviewDecision('REJECT')}
                      className="px-3 py-1.5 rounded-lg border border-rose-300 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer"
                    >
                      Reject Claim
                    </button>
                    <button
                      type="button"
                      disabled={reviewSaving}
                      onClick={() => void handleReviewDecision('APPROVE')}
                      className="px-3.5 py-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer"
                    >
                      Verify &amp; Approve Claim
                    </button>
                  </div>
                </div>
              )}

            {/* History Timeline */}
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2.5 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                Verification History
              </h3>
              <ol className="space-y-2.5 border-l-2 border-slate-200 dark:border-slate-700 pl-3.5 ml-1">
                {(selectedClaim.history || []).map((h, i) => (
                  <li key={i} className="text-xs">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      {h.action}{' '}
                      <span className="font-normal text-slate-500 dark:text-slate-400">
                        · {h.actorName} ({h.actorRole})
                      </span>
                    </p>
                    <p className="font-mono text-[10px] text-slate-400">
                      <Clock className="w-2.5 h-2.5 inline mr-1" />
                      {new Date(h.timestamp).toLocaleString('en-IN')}
                    </p>
                    {h.remarks && <p className="text-slate-600 dark:text-slate-300 mt-0.5">{h.remarks}</p>}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: SECURE AUTHENTICATED DOCUMENT PREVIEW                        */}
      {/* ===================================================================== */}
      {docPreview && (
        <div className="fixed inset-0 z-[60] bg-slate-950/75 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] overflow-hidden shadow-2xl">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{docPreview.fileName}</p>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={docPreview.blobUrl}
                  download={docPreview.fileName}
                  className="px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold"
                >
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => {
                    URL.revokeObjectURL(docPreview.blobUrl);
                    setDocPreview(null);
                  }}
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 bg-slate-100 dark:bg-slate-950 max-h-[75vh] overflow-auto flex items-center justify-center">
              {docPreview.mimeType.startsWith('image/') ? (
                <img src={docPreview.blobUrl} alt={docPreview.fileName} className="max-w-full max-h-[68vh] rounded-lg" />
              ) : (
                <iframe
                  src={docPreview.blobUrl}
                  title={docPreview.fileName}
                  className="w-full h-[68vh] rounded-lg bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
