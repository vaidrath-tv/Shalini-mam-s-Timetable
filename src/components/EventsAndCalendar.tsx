import React, { useMemo, useState } from 'react';
import {
  Archive,
  Ban,
  Bookmark,
  Calendar as CalendarIcon,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  List,
  MapPin,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  AcademicCalendarBlock,
  AuthUser,
  CalendarDayOverride,
  CampusEvent,
  EventAttachmentMeta,
  ReferenceData,
  RoomBookingItem,
  TimetableEntry,
} from '../types';
import { apiFetch, getSessionToken } from '../lib/api';
import { can } from '../lib/permissions';
import { PersonalCalendarView } from './PersonalCalendarView';
import { SaturdayPlannerModule } from './SaturdayPlannerModule';
import { AnimatedTabs, MotionCard, StaggerGrid } from './MotionPrimitives';

interface EventsAndCalendarProps {
  user: AuthUser;
  reference: ReferenceData;
  entries?: TimetableEntry[];
  events: CampusEvent[];
  calendarBlocks?: AcademicCalendarBlock[];
  calendarDayOverrides?: CalendarDayOverride[];
  approvedBookings?: RoomBookingItem[];
  mode: 'events' | 'calendar';
  canManage?: boolean;
  onRefresh: () => void;
}

const CATEGORIES = [
  { key: 'ALL', label: 'All Events' },
  { key: 'WORKSHOP', label: 'Workshops' },
  { key: 'SEMINAR', label: 'Seminars' },
  { key: 'GUEST_LECTURE', label: 'Guest Lectures' },
  { key: 'DEPARTMENT_EVENT', label: 'Department Events' },
  { key: 'TECHNICAL_COMPETITION', label: 'Tech Competitions' },
  { key: 'HACKATHON', label: 'Hackathons' },
  { key: 'CLUB_ACTIVITY', label: 'Club Activities' },
  { key: 'SPECIAL_CLASS', label: 'Special Classes' },
  { key: 'ACADEMIC_ACTIVITY', label: 'Academic Activities' },
  { key: 'SPORTS', label: 'Sports' },
  { key: 'CULTURAL', label: 'Cultural' },
  { key: 'EXAM', label: 'Exams' },
  { key: 'DEADLINE', label: 'Deadlines' },
  { key: 'HOLIDAY', label: 'Holidays' },
];

const FALLBACK_BANNERS: Record<string, string> = {
  HACKATHON: '/src/assets/images/event_hackathon_1795715627813.jpg',
  WORKSHOP: '/src/assets/images/event_workshop_1795715629317.jpg',
  SPORTS: '/src/assets/images/event_sports_1795715627753.jpg',
};

interface ParticipantItem {
  id: number;
  userId: number;
  fullName: string;
  prn: string | null;
  email: string;
  departmentCode: string;
  semester: number | null;
  registeredAt: string;
}

function getEventBanner(ev: CampusEvent): string | null {
  if (ev.bannerUrl) return ev.bannerUrl;
  return FALLBACK_BANNERS[ev.category] || null;
}

function formatCategoryLabel(cat: string): string {
  return cat
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function getStatusColor(status: string): string {
  if (status === 'UPCOMING' || status === 'ONGOING') return 'text-emerald-700 dark:text-emerald-400';
  if (status === 'PENDING_APPROVAL') return 'text-amber-700 dark:text-amber-400';
  if (status === 'CANCELLED' || status === 'REJECTED') return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-500 dark:text-slate-400';
}

export const EventsAndCalendar: React.FC<EventsAndCalendarProps> = ({
  user,
  reference,
  entries = [],
  events,
  calendarBlocks = [],
  calendarDayOverrides = [],
  approvedBookings = [],
  mode,
  canManage,
  onRefresh,
}) => {
  const canCreate = canManage ?? can(user, 'manageEvents');
  const isAdmin = canCreate && ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const canViewSaturdayPlanner = can(user, 'viewSaturdayPlanner');

  const [activeTab, setActiveTab] = useState<'DISCOVER' | 'MANAGE' | 'APPROVALS'>('DISCOVER');
  const [discoverScope, setDiscoverScope] = useState<'UPCOMING' | 'HISTORY'>('UPCOMING');
  const [category, setCategory] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [blockFilter, setBlockFilter] = useState<string>('ALL');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [semesterFilter, setSemesterFilter] = useState<string>('ALL');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');
  const [onlySaved, setOnlySaved] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<CampusEvent | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failedBanners, setFailedBanners] = useState<Record<number, boolean>>({});
  const [sweepingLifecycle, setSweepingLifecycle] = useState(false);

  // Cancel-event modal state (mandatory reason, cancel-only — never hard delete)
  const [cancelTarget, setCancelTarget] = useState<CampusEvent | null>(null);
  const [cancelReasonText, setCancelReasonText] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Event attachments state (max 10MB PDF/PPT/PPTX/DOC/DOCX/JPG/PNG)
  const [pendingFiles, setPendingFiles] = useState<
    Array<{ fileName: string; mimeType: string; size: number; dataBase64: string; attachmentKind: string }>
  >([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [editingAttachments, setEditingAttachments] = useState<EventAttachmentMeta[]>([]);

  // Participants modal state
  const [rosterEvent, setRosterEvent] = useState<CampusEvent | null>(null);
  const [participants, setParticipants] = useState<ParticipantItem[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(false);

  // Calendar state
  const [calendarScope, setCalendarScope] = useState<'OFFICIAL' | 'PERSONAL' | 'SATURDAY_PLANNER'>('OFFICIAL');
  const [calView, setCalView] = useState<'MONTH' | 'LIST'>('MONTH');
  const [showCalDownloadMenu, setShowCalDownloadMenu] = useState(false);
  const [downloadingCal, setDownloadingCal] = useState<string | null>(null);
  const [calExportYear, setCalExportYear] = useState<string>(
    () => reference.academicYears.find((y) => y.isCurrent)?.label || user.academicYear || '2026-27'
  );
  const [calExportSem, setCalExportSem] = useState<string>(
    () => (user.role === 'STUDENT' || user.role === 'CR') && user.semester ? String(user.semester) : ''
  );
  const [calExportDeptId, setCalExportDeptId] = useState<string>('');
  const [cursorDate, setCursorDate] = useState(() => {
    const first = events[0]?.eventDate ? new Date(`${events[0].eventDate}T00:00:00`) : new Date();
    return Number.isNaN(first.getTime()) ? new Date() : first;
  });

  const handleDownloadAcademicCalendar = async (format: 'pdf' | 'ics' | 'xlsx') => {
    setError(null);
    setDownloadingCal(format);
    try {
      const qs = new URLSearchParams({ format, academicYear: calExportYear || '2026-27' });
      if (calExportSem) qs.set('semester', calExportSem);
      if (isAdmin && calExportDeptId) qs.set('departmentId', calExportDeptId);
      const token = getSessionToken();
      const resp = await fetch(`/api/calendar/export?${qs.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error || 'Unable to download academic calendar.');
      }
      const blob = await resp.blob();
      const safeYear = (calExportYear || '2026-27').replace(/[^a-zA-Z0-9-]/g, '-');
      const fileName = `VVCE-Academic-Calendar-${safeYear}.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setShowCalDownloadMenu(false);
      setNotice(`Downloaded ${fileName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export academic calendar.');
    } finally {
      setDownloadingCal(null);
    }
  };

  const handleCopyEventToPersonal = async (ev: CampusEvent) => {
    setError(null);
    try {
      await apiFetch('/api/personal-calendar', {
        method: 'POST',
        body: JSON.stringify({
          title: ev.title,
          description: `${ev.organizer} · ${ev.venue}`,
          eventDate: ev.eventDate,
          startTime: ev.startTime,
          endTime: ev.endTime,
          category: ev.category === 'HACKATHON' ? 'HACKATHON_PREP' : 'CLUB_ACTIVITY',
          color: '#D97706',
          reminderMinutes: 30,
          recurrence: 'NONE',
          notes: 'Copied from Official VVCE College Calendar (Personal reference).',
          sourceType: 'OFFICIAL_EVENT',
          sourceId: ev.id,
        }),
      });
      setNotice(`Copied "${ev.title}" to your Personal Calendar without altering official schedules.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to copy event to personal calendar.');
    }
  };

  const emptyForm = () => {
    const defaultDept = reference.departments.find((d) => d.id === user.departmentId);
    return {
      title: '',
      description: '',
      organizer: defaultDept ? `Dept of ${defaultDept.name}` : user.fullName || '',
      category: 'WORKSHOP',
      eventDate: new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10),
      startTime: '10:00',
      endTime: '13:00',
      venue: '',
      venueBlock: defaultDept?.building || '',
      venueRoomNumber: '',
      targetAudience: user.role === 'FACULTY' ? 'DEPARTMENT' : 'COLLEGE_WIDE',
      departmentId: user.departmentId ? String(user.departmentId) : '',
      semester: '',
      sectionId: '',
      registrationDeadline: '',
      registrationUrl: '',
      howToApply: '',
      eligibility: 'All VVCE Students',
      contactInfo: user.email,
      bannerUrl: '',
      isFeatured: false,
      showOnTimetable: true,
    };
  };

  const [form, setForm] = useState(emptyForm);

  const pendingApprovals = useMemo(
    () => events.filter((e) => e.status === 'PENDING_APPROVAL'),
    [events]
  );

  const myManagedEvents = useMemo(
    () => (isAdmin ? events : events.filter((e) => e.createdBy === user.id)),
    [events, isAdmin, user.id]
  );

  const historyCount = useMemo(
    () => events.filter((e) => ['COMPLETED', 'ARCHIVED', 'CANCELLED'].includes(e.status)).length,
    [events]
  );

  const availableBlocks = useMemo(() => {
    const set = new Set<string>(['A-Block', 'B-Block', 'C-Block', 'D-Block', 'M-Block']);
    for (const d of reference.departments) if (d.building) set.add(d.building);
    for (const e of events) if (e.venueBlock) set.add(e.venueBlock);
    return Array.from(set);
  }, [reference.departments, events]);

  const filteredEvents = useMemo(() => {
    const base =
      mode === 'events' && activeTab === 'APPROVALS'
        ? pendingApprovals
        : mode === 'events' && activeTab === 'MANAGE'
        ? myManagedEvents
        : mode === 'events'
        ? events.filter((e) => {
            if (['PENDING_APPROVAL', 'REJECTED'].includes(e.status)) return false;
            if (discoverScope === 'UPCOMING') {
              return !['COMPLETED', 'ARCHIVED'].includes(e.status);
            }
            return ['COMPLETED', 'ARCHIVED', 'CANCELLED'].includes(e.status);
          })
        : events.filter((e) => !['PENDING_APPROVAL', 'REJECTED', 'ARCHIVED'].includes(e.status));

    return base.filter((ev) => {
      if (category !== 'ALL' && ev.category !== category) return false;
      if (deptFilter !== 'ALL' && String(ev.departmentId ?? '') !== deptFilter) return false;
      if (blockFilter !== 'ALL' && (ev.venueBlock || '') !== blockFilter) return false;
      if (dateFilter && ev.eventDate !== dateFilter) return false;
      if (semesterFilter !== 'ALL' && String(ev.semester ?? '') !== semesterFilter) return false;
      if (sectionFilter !== 'ALL' && String(ev.sectionId ?? '') !== sectionFilter) return false;
      if (onlySaved && activeTab === 'DISCOVER' && !ev.isSaved && !ev.isRegistered) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${ev.title} ${ev.description} ${ev.organizer} ${ev.venue} ${ev.venueBlock || ''} ${ev.venueRoomNumber || ''} ${ev.departmentCode || ''} ${ev.category} ${ev.howToApply || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    events,
    pendingApprovals,
    myManagedEvents,
    mode,
    activeTab,
    discoverScope,
    category,
    deptFilter,
    blockFilter,
    dateFilter,
    semesterFilter,
    sectionFilter,
    onlySaved,
    search,
  ]);

  const openCreateModal = () => {
    setEditingEventId(null);
    setForm(emptyForm());
    setPendingFiles([]);
    setEditingAttachments([]);
    setError(null);
    setShowEditor(true);
  };

  const openEditModal = (ev: CampusEvent) => {
    setEditingEventId(ev.id);
    setForm({
      title: ev.title,
      description: ev.description,
      organizer: ev.organizer,
      category: ev.category,
      eventDate: ev.eventDate,
      startTime: ev.startTime,
      endTime: ev.endTime,
      venue: ev.venue,
      venueBlock: ev.venueBlock || '',
      venueRoomNumber: ev.venueRoomNumber || '',
      targetAudience: ev.targetAudience || (ev.departmentId ? 'DEPARTMENT' : 'COLLEGE_WIDE'),
      departmentId: ev.departmentId ? String(ev.departmentId) : '',
      semester: ev.semester ? String(ev.semester) : '',
      sectionId: ev.sectionId ? String(ev.sectionId) : '',
      registrationDeadline: ev.registrationDeadline || '',
      registrationUrl: ev.registrationUrl || '',
      howToApply: ev.howToApply || '',
      eligibility: ev.eligibility || 'All VVCE Students',
      contactInfo: ev.contactInfo || user.email,
      bannerUrl: ev.bannerUrl || '',
      isFeatured: ev.isFeatured,
      showOnTimetable: ev.showOnTimetable,
    });
    setPendingFiles([]);
    setEditingAttachments(ev.attachments || []);
    setError(null);
    setShowEditor(true);
  };

  const handlePosterUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 500_000) {
      setError('Event poster image must be under 500 KB (PNG, JPG, or WebP).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setForm((prev) => ({ ...prev, bannerUrl: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const ALLOWED_ATT_EXTS = ['.pdf', '.ppt', '.pptx', '.doc', '.docx', '.jpg', '.jpeg', '.png'];

  const handleAttachmentSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!ALLOWED_ATT_EXTS.includes(ext)) {
      setError('Unsupported file type. Allowed formats: PDF, PPT, PPTX, DOC, DOCX, JPG, PNG.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Attachment exceeds the 10 MB maximum file size.');
      return;
    }

    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf('base64,');
        resolve(idx >= 0 ? res.slice(idx + 7) : res);
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });

    const attachmentKind =
      ext === '.jpg' || ext === '.jpeg' || ext === '.png'
        ? 'POSTER'
        : ext === '.ppt' || ext === '.pptx'
        ? 'PPT'
        : ext === '.pdf'
        ? 'PDF'
        : 'BROCHURE';

    if (editingEventId) {
      setUploadingAttachment(true);
      setError(null);
      try {
        const uploaded = await apiFetch<EventAttachmentMeta>(`/api/events/${editingEventId}/attachments`, {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            base64Data: dataBase64,
            kind: attachmentKind,
          }),
        });
        setEditingAttachments((prev) => [...prev, uploaded]);
        setNotice(`Attached "${uploaded.fileName}" to event.`);
        onRefresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to upload attachment.');
      } finally {
        setUploadingAttachment(false);
      }
    } else {
      setPendingFiles((prev) => [
        ...prev,
        { fileName: file.name, mimeType: file.type, size: file.size, dataBase64, attachmentKind },
      ]);
    }
  };

  const handleDeleteAttachment = async (eventId: number, attachmentUid: string) => {
    setError(null);
    try {
      await apiFetch(`/api/events/${eventId}/attachments/${attachmentUid}`, { method: 'DELETE' });
      setEditingAttachments((prev) => prev.filter((a) => a.attachmentUid !== attachmentUid));
      if (selectedEvent && selectedEvent.id === eventId) {
        setSelectedEvent((prev) =>
          prev
            ? { ...prev, attachments: (prev.attachments || []).filter((a) => a.attachmentUid !== attachmentUid) }
            : null
        );
      }
      setNotice('Attachment removed.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove attachment.');
    }
  };

  const handleDownloadAttachment = async (att: EventAttachmentMeta) => {
    setError(null);
    try {
      const token = getSessionToken();
      const res = await fetch(`/api/events/${att.eventId}/attachments/${att.attachmentUid}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Unable to download attachment.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download attachment.');
    }
  };

  const handleLifecycleSweep = async () => {
    setSweepingLifecycle(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ autoCompleted: number; autoArchived: number; deadlineRemindersSent: number }>(
        '/api/events/lifecycle-sweep',
        { method: 'POST' }
      );
      setNotice(
        `Lifecycle sweep complete: ${res.autoCompleted} auto-completed, ${res.autoArchived} auto-archived, ${res.deadlineRemindersSent} 2-day deadline reminder(s) sent.`
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run event lifecycle sweep.');
    } finally {
      setSweepingLifecycle(false);
    }
  };

  const handleToggle = async (eventId: number, action: 'register' | 'save') => {
    setTogglingId(eventId);
    setError(null);
    try {
      await apiFetch(`/api/events/${eventId}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      onRefresh();
      if (selectedEvent && selectedEvent.id === eventId) {
        setSelectedEvent((prev) =>
          prev
            ? {
                ...prev,
                isRegistered: action === 'register' ? !prev.isRegistered : prev.isRegistered,
                isSaved: action === 'save' ? !prev.isSaved : prev.isSaved,
              }
            : null
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update event action.');
    } finally {
      setTogglingId(null);
    }
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        ...form,
        departmentId: form.departmentId ? Number(form.departmentId) : null,
        venueBlock: form.venueBlock.trim() || null,
        venueRoomNumber: form.venueRoomNumber.trim() || null,
        semester: form.semester ? Number(form.semester) : null,
        sectionId: form.sectionId ? Number(form.sectionId) : null,
      };
      if (editingEventId) {
        const res = await apiFetch<CampusEvent & { whatChanged?: string[] }>(`/api/events/${editingEventId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice(
          res.whatChanged && res.whatChanged.length > 0
            ? `Event updated and notifications sent (${res.whatChanged.join(' · ')}).`
            : 'Event updated successfully.'
        );
      } else {
        const created = await apiFetch<CampusEvent>('/api/events', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        // Upload any queued attachments right after creation
        for (const pf of pendingFiles) {
          await apiFetch(`/api/events/${created.id}/attachments`, {
            method: 'POST',
            body: JSON.stringify({
              fileName: pf.fileName,
              base64Data: pf.dataBase64,
              kind: pf.attachmentKind,
            }),
          });
        }
        setPendingFiles([]);
        setNotice(
          created.status === 'PENDING_APPROVAL'
            ? 'College-wide event submitted for Administration approval. You can track its approval status in Manage Events.'
            : 'Event published and targeted notifications sent to the audience.'
        );
      }
      setShowEditor(false);
      setEditingEventId(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save event.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateEventStatus = async (ev: CampusEvent, status: 'UPCOMING' | 'REJECTED') => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/events/${ev.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(
        status === 'UPCOMING'
          ? `Approved and published "${ev.title}".`
          : `Declined event proposal "${ev.title}".`
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update event status.');
    }
  };

  const handleConfirmCancelEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    if (cancelReasonText.trim().length < 3) {
      setError('Please enter a cancellation reason (at least 3 characters).');
      return;
    }
    setCancelling(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/events/${cancelTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'CANCELLED', cancelReason: cancelReasonText.trim() }),
      });
      setNotice(`Cancelled "${cancelTarget.title}" with reason shown to students and logged in audit trail.`);
      setCancelTarget(null);
      setCancelReasonText('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel event.');
    } finally {
      setCancelling(false);
    }
  };

  const openParticipants = async (ev: CampusEvent) => {
    setRosterEvent(ev);
    setLoadingRoster(true);
    try {
      const data = await apiFetch<ParticipantItem[]>(`/api/events/${ev.id}/registrations`);
      setParticipants(data || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load registered participants.');
      setRosterEvent(null);
    } finally {
      setLoadingRoster(false);
    }
  };

  // Calendar grid helper
  const monthDays = useMemo(() => {
    const year = cursorDate.getFullYear();
    const month = cursorDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ dateStr: string | null; dayNum: number | null; items: CampusEvent[] }> = [];

    for (let i = 0; i < startOffset; i++) {
      cells.push({ dateStr: null, dayNum: null, items: [] });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({
        dateStr: iso,
        dayNum: d,
        items: filteredEvents.filter((ev) => ev.eventDate === iso),
      });
    }
    return cells;
  }, [cursorDate, filteredEvents]);

  const monthTitle = cursorDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

  const filteredSectionsForForm = reference.sections.filter(
    (s) =>
      (!form.departmentId || s.departmentId === Number(form.departmentId)) &&
      (!form.semester || s.semester === Number(form.semester))
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            {mode === 'calendar' ? 'VVCE Mysuru · Academic Year 2026–27' : 'Campus Life & Event Management'}
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            {mode === 'calendar'
              ? 'Unified Academic Calendar'
              : canCreate
              ? 'Events & Activities Management'
              : 'Campus Events & Activities'}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {mode === 'calendar'
              ? 'Examinations, hackathons, technical workshops, sports fixtures, holidays, and key academic deadlines.'
              : canCreate
              ? 'Create, edit, approve, and manage registrations for department workshops, seminars, guest lectures, and college-wide events.'
              : 'Discover official VVCE workshops, hackathons, guest lectures, sports tournaments, and club activities.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {mode === 'calendar' && calendarScope === 'OFFICIAL' && (
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setCalView('MONTH')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors cursor-pointer ${
                  calView === 'MONTH'
                    ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                }`}
              >
                <CalendarIcon className="w-3.5 h-3.5" />
                Month
              </button>
              <button
                type="button"
                onClick={() => setCalView('LIST')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors cursor-pointer ${
                  calView === 'LIST'
                    ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                Agenda
              </button>
            </div>
          )}

          {mode === 'calendar' && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowCalDownloadMenu((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                {downloadingCal ? `Exporting ${downloadingCal.toUpperCase()}...` : 'Download'}
              </button>
              {showCalDownloadMenu && (
                <div className="absolute right-0 mt-2 w-72 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] shadow-xl p-3.5 z-40 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-white">Download Academic Calendar</span>
                    <button
                      type="button"
                      onClick={() => setShowCalDownloadMenu(false)}
                      className="text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="space-y-2 text-[11px]">
                    <div>
                      <label className="block font-medium text-slate-600 dark:text-slate-400 mb-0.5">Academic Year</label>
                      <input
                        type="text"
                        value={calExportYear}
                        onChange={(e) => setCalExportYear(e.target.value)}
                        placeholder="2026-27"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                    {isAdmin && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-400 mb-0.5">Department</label>
                          <select
                            value={calExportDeptId}
                            onChange={(e) => setCalExportDeptId(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-900 dark:text-white"
                          >
                            <option value="">All Depts</option>
                            {reference.departments.map((d) => (
                              <option key={d.id} value={d.id}>{d.code}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block font-medium text-slate-600 dark:text-slate-400 mb-0.5">Semester</label>
                          <select
                            value={calExportSem}
                            onChange={(e) => setCalExportSem(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-900 dark:text-white"
                          >
                            <option value="">All</option>
                            {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                              <option key={s} value={s}>Sem {s}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={Boolean(downloadingCal)}
                      onClick={() => void handleDownloadAcademicCalendar('pdf')}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      <span>Print-Ready PDF</span>
                      <span className="font-mono text-[10px] opacity-80">.pdf</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(downloadingCal)}
                      onClick={() => void handleDownloadAcademicCalendar('ics')}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      <span>Google / Apple / Outlook Calendar</span>
                      <span className="font-mono text-[10px] text-slate-500">.ics</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(downloadingCal)}
                      onClick={() => void handleDownloadAcademicCalendar('xlsx')}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      <span>Excel Spreadsheet</span>
                      <span className="font-mono text-[10px] text-slate-500">.xlsx</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {isAdmin && mode === 'events' && (
            <button
              type="button"
              disabled={sweepingLifecycle}
              onClick={() => void handleLifecycleSweep()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${sweepingLifecycle ? 'animate-spin' : ''}`} />
              Run Lifecycle Check
            </button>
          )}

          {canCreate && (mode !== 'calendar' || calendarScope === 'OFFICIAL') && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create Event
            </button>
          )}
        </div>
      </div>

      {/* Clear Distinction: OFFICIAL COLLEGE CALENDAR vs PERSONAL CALENDAR (+ SATURDAY PLANNER) */}
      {mode === 'calendar' && (
        <div className={`grid grid-cols-1 gap-3 ${canViewSaturdayPlanner ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          <button
            type="button"
            onClick={() => setCalendarScope('OFFICIAL')}
            className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
              calendarScope === 'OFFICIAL'
                ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800/40'
            }`}
          >
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F294A] dark:text-amber-400">
              OFFICIAL COLLEGE CALENDAR
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
              Institutionally managed exams, holidays, workshops, and verified VVCE events.
            </p>
          </button>
          <button
            type="button"
            onClick={() => setCalendarScope('PERSONAL')}
            className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
              calendarScope === 'PERSONAL'
                ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800/40'
            }`}
          >
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F294A] dark:text-amber-400">
              PERSONAL CALENDAR
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
              Privately managed study sessions, reminders, and your scoped class schedule.
            </p>
          </button>
          {canViewSaturdayPlanner && (
            <button
              type="button"
              onClick={() => setCalendarScope('SATURDAY_PLANNER')}
              className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                calendarScope === 'SATURDAY_PLANNER'
                  ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800/40'
              }`}
            >
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F294A] dark:text-amber-400">
                SATURDAY PLANNER
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                Plan 1st/2nd Saturday holidays, compensatory weekday mappings, and clash checks.
              </p>
            </button>
          )}
        </div>
      )}

      {mode === 'calendar' && calendarScope === 'SATURDAY_PLANNER' && canViewSaturdayPlanner ? (
        <SaturdayPlannerModule user={user} reference={reference} onRefresh={onRefresh} />
      ) : mode === 'calendar' && calendarScope === 'PERSONAL' ? (
        <PersonalCalendarView
          user={user}
          reference={reference}
          entries={entries}
          calendarBlocks={calendarBlocks}
          calendarDayOverrides={calendarDayOverrides}
        />
      ) : (
        <>

      {/* Holidays / Exam Weeks & Approved Room Bookings on Official Calendar */}
      {mode === 'calendar' && calendarScope === 'OFFICIAL' && (calendarBlocks.length > 0 || approvedBookings.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {calendarBlocks.length > 0 && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20 p-3.5 text-xs space-y-1.5">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                Academic Setup Blocked Dates ({calendarBlocks.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {calendarBlocks.map((b) => (
                  <span
                    key={b.id}
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-[11px]"
                  >
                    <strong>{b.blockType === 'EXAM_WEEK' ? 'Exam' : 'Holiday'}:</strong> {b.title} ({b.startDate}
                    {b.endDate !== b.startDate ? ` → ${b.endDate}` : ''})
                  </span>
                ))}
              </div>
            </div>
          )}
          {approvedBookings.length > 0 && (
            <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/50 dark:bg-sky-950/20 p-3.5 text-xs space-y-1.5">
              <div className="font-bold text-sky-900 dark:text-sky-300">
                Approved Room &amp; Lab Reservations ({approvedBookings.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {approvedBookings.slice(0, 6).map((b) => (
                  <span
                    key={b.id}
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 text-[11px]"
                  >
                    {b.roomNumber} · {b.title} ({b.bookingDate} {b.startTime}–{b.endTime})
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Staff Event Management Tabs with sliding underline */}
      {mode === 'events' && canCreate && (
        <AnimatedTabs
          layoutId="vvce-events-staff-tabs"
          variant="underline"
          active={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: 'DISCOVER', label: 'Published Events' },
            {
              id: 'MANAGE',
              label: isAdmin ? 'All Managed Events' : 'My Created Events',
              badge: myManagedEvents.length,
            },
            ...(isAdmin
              ? [{ id: 'APPROVALS' as const, label: 'Pending Approvals', badge: pendingApprovals.length }]
              : []),
          ]}
        />
      )}

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="underline">Dismiss</button>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between">
          <span className="inline-flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" />{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline">Dismiss</button>
        </div>
      )}

      {/* Search & Category Filter Bar */}
      <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search workshops, seminars, hackathons, organizers, or venues..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0F294A]/30"
            />
          </div>
          {mode === 'events' && activeTab === 'DISCOVER' && (
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setDiscoverScope('UPCOMING')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  discoverScope === 'UPCOMING'
                    ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Upcoming
              </button>
              <button
                type="button"
                onClick={() => setDiscoverScope('HISTORY')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors inline-flex items-center gap-1 cursor-pointer ${
                  discoverScope === 'HISTORY'
                    ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Archive className="w-3.5 h-3.5" />
                History ({historyCount})
              </button>
            </div>
          )}
          {activeTab === 'DISCOVER' && (
            <button
              type="button"
              onClick={() => setOnlySaved((v) => !v)}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors inline-flex items-center gap-2 cursor-pointer ${
                onlySaved
                  ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Bookmark className="w-4 h-4" />
              My Saved &amp; Registered
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {CATEGORIES.map((c) => {
            const active = category === c.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setCategory(c.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        {/* Structured Campus Event Filters: Department, Venue Block, Date, Semester, Section */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <select
            aria-label="Filter by organizing department"
            value={deptFilter}
            onChange={(e) => {
              setDeptFilter(e.target.value);
              setSectionFilter('ALL');
            }}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Departments</option>
            {reference.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} — {d.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by building or block"
            value={blockFilter}
            onChange={(e) => setBlockFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Campus Blocks</option>
            {availableBlocks.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <input
            type="date"
            aria-label="Filter by date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          />
          <select
            aria-label="Filter by semester"
            value={semesterFilter}
            onChange={(e) => setSemesterFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Semesters</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
              <option key={s} value={s}>
                Semester {s}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by section"
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Sections</option>
            {reference.sections
              .filter((sec) => deptFilter === 'ALL' || String(sec.departmentId) === deptFilter)
              .map((sec) => (
                <option key={sec.id} value={sec.id}>
                  Sem {sec.semester}-{sec.name}
                </option>
              ))}
          </select>
          {(deptFilter !== 'ALL' ||
            blockFilter !== 'ALL' ||
            dateFilter !== '' ||
            semesterFilter !== 'ALL' ||
            sectionFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setDeptFilter('ALL');
                setBlockFilter('ALL');
                setDateFilter('');
                setSemesterFilter('ALL');
                setSectionFilter('ALL');
              }}
              className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* MANAGEMENT & APPROVALS TABLE VIEW */}
      {mode === 'events' && canCreate && (activeTab === 'MANAGE' || activeTab === 'APPROVALS') ? (
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filteredEvents.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              {activeTab === 'APPROVALS'
                ? 'No college-wide events are currently awaiting approval.'
                : 'You have not created any events yet. Click "Create Event" to publish one.'}
            </div>
          ) : (
            filteredEvents.map((ev) => {
              const canEditThis = isAdmin || ev.createdBy === user.id;
              return (
                <div key={ev.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                        {formatCategoryLabel(ev.category)}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className={`font-semibold ${getStatusColor(ev.status)}`}>
                        {ev.status.replace(/_/g, ' ')}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500">
                        Audience: {(ev.targetAudience || (ev.departmentCode !== 'ALL' ? ev.departmentCode : 'COLLEGE_WIDE'))?.replace(/_/g, ' ')}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {ev.registrationCount ?? 0} registered
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">{ev.title}</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-3">
                      <span className="font-mono tabular-nums inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {ev.eventDate} ({ev.startTime}–{ev.endTime})
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5" />
                        {ev.venue}
                      </span>
                      <span>Organizer: {ev.organizer}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    {isAdmin && ev.status === 'PENDING_APPROVAL' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleUpdateEventStatus(ev, 'UPCOMING')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          Approve &amp; Publish
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdateEventStatus(ev, 'REJECTED')}
                          className="px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-medium cursor-pointer"
                        >
                          Reject
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => openParticipants(ev)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" />
                      Participants ({ev.registrationCount ?? 0})
                    </button>
                    {canEditThis && ev.status !== 'CANCELLED' && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(ev)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCancelTarget(ev);
                            setCancelReasonText('');
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : mode === 'calendar' && calView === 'MONTH' ? (
        /* CALENDAR MONTH MODE */
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">{monthTitle}</h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCursorDate((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
                aria-label="Previous month"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setCursorDate(new Date())}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => setCursorDate((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
                aria-label="Next month"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d} className="py-2 text-center text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7">
            {monthDays.map((cell, idx) => (
              <div
                key={idx}
                className={`min-h-[96px] sm:min-h-[112px] p-2 border-b border-r border-slate-100 dark:border-slate-800/80 ${
                  cell.dayNum === null ? 'bg-slate-50/50 dark:bg-slate-950/30' : ''
                }`}
              >
                {cell.dayNum !== null && (
                  <>
                    <div className="text-xs font-mono tabular-nums font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                      {cell.dayNum}
                    </div>
                    <div className="space-y-1">
                      {cell.items.slice(0, 3).map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => setSelectedEvent(ev)}
                          className="w-full text-left px-1.5 py-1 rounded text-[11px] font-medium truncate bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-300 hover:bg-[#0F294A]/20 dark:hover:bg-amber-500/25 transition-colors cursor-pointer"
                        >
                          {ev.title}
                        </button>
                      ))}
                      {cell.items.length > 3 && (
                        <p className="text-[10px] text-slate-500 px-1">+{cell.items.length - 3} more</p>
                      )}
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : mode === 'calendar' && calView === 'LIST' ? (
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filteredEvents.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No calendar items match your current filter.</div>
          ) : (
            filteredEvents.map((ev) => (
              <div key={ev.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                <div className="flex items-start gap-4">
                  <div className="w-14 shrink-0 text-center rounded-lg border border-slate-200 dark:border-slate-700 py-1.5 bg-slate-50 dark:bg-slate-950">
                    <div className="text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-400">
                      {new Date(`${ev.eventDate}T00:00:00`).toLocaleDateString('en-IN', { month: 'short' })}
                    </div>
                    <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white leading-tight">
                      {ev.eventDate.slice(8, 10)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {formatCategoryLabel(ev.category)} · {ev.organizer}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedEvent(ev)}
                      className="text-base font-semibold text-slate-900 dark:text-white hover:text-[#0F294A] dark:hover:text-amber-400 text-left mt-0.5 cursor-pointer"
                    >
                      {ev.title}
                    </button>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 flex items-center gap-3 flex-wrap">
                      <span className="font-mono tabular-nums inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {ev.startTime}–{ev.endTime}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5" />
                        {ev.venue}
                      </span>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 self-end sm:self-center">
                  <button
                    type="button"
                    disabled={togglingId === ev.id}
                    onClick={() => handleToggle(ev.id, 'save')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      ev.isSaved
                        ? 'border-amber-500 text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {ev.isSaved ? 'Saved' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedEvent(ev)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#0F294A] text-white dark:bg-slate-800 hover:bg-[#163A66] cursor-pointer"
                  >
                    Details
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        /* EVENTS DISCOVERY GRID */
        <StaggerGrid className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredEvents.length === 0 ? (
            <div className="col-span-full bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-12 text-center">
              <Sparkles className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-900 dark:text-white">No matching campus events</p>
              <p className="text-xs text-slate-500 mt-1">Try adjusting your category filter or search query.</p>
            </div>
          ) : (
            filteredEvents.map((ev) => {
              const banner = getEventBanner(ev);
              const showBanner = Boolean(banner) && !failedBanners[ev.id];
              const isCancelled = ev.status === 'CANCELLED';
              return (
                <MotionCard key={ev.id} interactive className="h-full">
                  <article
                    className={`group h-full vvce-card vvce-card-interactive bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col justify-between ${
                      isCancelled ? 'opacity-65' : ''
                    }`}
                  >
                    <div>
                      {showBanner ? (
                        <div className="h-40 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden relative">
                          <img
                            src={banner!}
                            alt={ev.title}
                            referrerPolicy="no-referrer"
                            onError={() => setFailedBanners((prev) => ({ ...prev, [ev.id]: true }))}
                            className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-105"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-slate-950/15 to-transparent" />
                          <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-xs text-white/95 font-medium">
                            <span>{formatCategoryLabel(ev.category)}</span>
                            <span className="font-mono tabular-nums">{ev.eventDate}</span>
                          </div>
                        </div>
                    ) : (
                      <div className="px-5 pt-5 pb-2 flex items-center justify-between text-xs text-amber-700 dark:text-amber-400 font-semibold uppercase tracking-wide">
                        <span>{formatCategoryLabel(ev.category)}</span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {ev.eventDate}
                        </span>
                      </div>
                    )}

                    <div className="p-5">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {ev.organizer}
                        {ev.departmentCode && ev.departmentCode !== 'ALL' ? ` · ${ev.departmentCode}` : ''}
                        {isCancelled ? ' · CANCELLED' : ''}
                      </p>
                      <h3
                        onClick={() => setSelectedEvent(ev)}
                        className="text-base font-semibold text-slate-900 dark:text-white mt-1 cursor-pointer hover:text-[#0F294A] dark:hover:text-amber-400 line-clamp-2"
                      >
                        {ev.title}
                      </h3>
                      <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 line-clamp-2">
                        {ev.description}
                      </p>

                      {isCancelled && ev.cancelReason && (
                        <div className="mt-3 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                          <strong>Cancellation Reason:</strong> {ev.cancelReason}
                        </div>
                      )}

                      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                        <div className="flex items-center gap-2 font-mono tabular-nums">
                          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{ev.eventDate} · {ev.startTime}–{ev.endTime}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {ev.venueBlock ? `${ev.venueBlock} · ` : ''}
                            {ev.venue}
                            {ev.venueRoomNumber ? ` (${ev.venueRoomNumber})` : ''}
                          </span>
                        </div>
                        {ev.eligibility && (
                          <div className="flex items-center gap-2">
                            <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{ev.eligibility}</span>
                          </div>
                        )}
                        {ev.attachments && ev.attachments.length > 0 && (
                          <div className="flex items-center gap-2 text-[#0F294A] dark:text-amber-400 font-medium">
                            <Paperclip className="w-3.5 h-3.5 shrink-0" />
                            <span>{ev.attachments.length} attachment(s) available</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="px-5 pb-5 flex items-center gap-2">
                    {!isCancelled && ev.registrationUrl && /^https?:\/\//i.test(ev.registrationUrl) ? (
                      <a
                        href={ev.registrationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          if (!ev.isRegistered) void handleToggle(ev.id, 'register');
                        }}
                        className="flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white"
                      >
                        {ev.isRegistered ? 'Registered · Open Link' : 'Register'}
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled={togglingId === ev.id || isCancelled || ev.status === 'ARCHIVED'}
                        onClick={() => handleToggle(ev.id, 'register')}
                        className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                          ev.isRegistered
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            : 'bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white'
                        }`}
                      >
                        {isCancelled ? (
                          'Cancelled'
                        ) : ev.status === 'ARCHIVED' ? (
                          'Archived'
                        ) : ev.isRegistered ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Registered
                          </>
                        ) : (
                          'Register'
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={togglingId === ev.id}
                      onClick={() => handleToggle(ev.id, 'save')}
                      className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                        ev.isSaved
                          ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                      aria-label={ev.isSaved ? 'Remove bookmark' : 'Save event'}
                    >
                      <Bookmark className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyEventToPersonal(ev)}
                      title="Copy to Personal Calendar"
                      aria-label="Copy to Personal Calendar"
                      className="px-2.5 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedEvent(ev)}
                      className="px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Details
                    </button>
                  </div>
                </article>
                </MotionCard>
              );
            })
          )}
        </StaggerGrid>
      )}
        </>
      )}

      {/* Event Detail Modal */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-xl w-full max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                {formatCategoryLabel(selectedEvent.category)} · {selectedEvent.status.replace(/_/g, ' ')}
              </span>
              <button type="button" onClick={() => setSelectedEvent(null)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              {selectedEvent.bannerUrl && (
                <img src={selectedEvent.bannerUrl} alt={selectedEvent.title} className="w-full h-44 object-cover rounded-lg" />
              )}
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">{selectedEvent.title}</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Organized by {selectedEvent.organizer}</p>
              </div>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{selectedEvent.description}</p>

              {selectedEvent.status === 'CANCELLED' && selectedEvent.cancelReason && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3.5 text-xs text-rose-800 dark:text-rose-200">
                  <div className="font-bold text-rose-900 dark:text-rose-300">Event Cancelled</div>
                  <p className="mt-0.5">Reason: {selectedEvent.cancelReason}</p>
                </div>
              )}

              {selectedEvent.howToApply && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 p-3.5 text-xs space-y-1">
                  <div className="font-bold text-[#0F294A] dark:text-amber-400">How to Apply</div>
                  <p className="text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                    {selectedEvent.howToApply}
                  </p>
                </div>
              )}

              {selectedEvent.attachments && selectedEvent.attachments.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                    Brochures, Slides &amp; Event Attachments ({selectedEvent.attachments.length})
                  </div>
                  <div className="space-y-1.5">
                    {selectedEvent.attachments.map((att) => (
                      <div
                        key={att.attachmentUid}
                        className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 dark:text-white truncate">{att.fileName}</p>
                            <p className="text-[10px] text-slate-500 font-mono">
                              {att.kind} · {Math.max(1, Math.round(att.sizeBytes / 1024))} KB
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleDownloadAttachment(att)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950 font-semibold text-[11px] cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            Download
                          </button>
                          {canCreate && (isAdmin || selectedEvent.createdBy === user.id) && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteAttachment(selectedEvent.id, att.attachmentUid)}
                              className="p-1 rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                              aria-label="Remove attachment"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-sm">
                <div>
                  <dt className="text-xs text-slate-500">Date &amp; Time</dt>
                  <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-white mt-0.5">
                    {selectedEvent.eventDate} · {selectedEvent.startTime}–{selectedEvent.endTime}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Organizing Department</dt>
                  <dd className="font-medium text-slate-900 dark:text-white mt-0.5">
                    {selectedEvent.departmentName || selectedEvent.departmentCode || 'College-Wide / General'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Event Venue &amp; Block</dt>
                  <dd className="font-medium text-slate-900 dark:text-white mt-0.5">
                    {selectedEvent.venueBlock ? `${selectedEvent.venueBlock} — ` : ''}
                    {selectedEvent.venue}
                    {selectedEvent.venueRoomNumber ? ` (Room ${selectedEvent.venueRoomNumber})` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Target Audience &amp; Eligibility</dt>
                  <dd className="font-medium text-slate-900 dark:text-white mt-0.5">
                    {selectedEvent.eligibility || 'Open to VVCE Students'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Registration Deadline</dt>
                  <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-white mt-0.5">
                    {selectedEvent.registrationDeadline || 'Open until event start'}
                  </dd>
                </div>
                {selectedEvent.contactInfo && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-slate-500">Coordinator Contact</dt>
                    <dd className="font-medium text-slate-900 dark:text-white mt-0.5">{selectedEvent.contactInfo}</dd>
                  </div>
                )}
              </dl>

              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2.5 flex-wrap">
                {selectedEvent.status !== 'CANCELLED' && selectedEvent.status !== 'ARCHIVED' && (
                  <>
                    {selectedEvent.registrationUrl && /^https?:\/\//i.test(selectedEvent.registrationUrl) && (
                      <a
                        href={selectedEvent.registrationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          if (!selectedEvent.isRegistered) void handleToggle(selectedEvent.id, 'register');
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white transition-colors"
                      >
                        Register Now <ExternalLink className="w-4 h-4" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => handleToggle(selectedEvent.id, 'register')}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                        selectedEvent.isRegistered
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          : selectedEvent.registrationUrl
                          ? 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          : 'bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white'
                      }`}
                    >
                      {selectedEvent.isRegistered ? 'Registered (Click to Cancel)' : 'Mark Registered in SmartCampus'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => handleToggle(selectedEvent.id, 'save')}
                  className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  {selectedEvent.isSaved ? 'Saved' : 'Save Bookmark'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Event Modal (Faculty & Admin) */}
      {showEditor && canCreate && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveEvent}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[92vh] overflow-y-auto shadow-2xl my-6"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {editingEventId ? 'Edit Campus Event' : 'Create Campus Event'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {user.role === 'FACULTY'
                    ? 'Department and section events publish immediately. College-wide events are routed to Administration for approval.'
                    : 'Published events immediately appear on calendars and notify the target audience.'}
                </p>
              </div>
              <button type="button" onClick={() => setShowEditor(false)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Event Title *</label>
                <input
                  required
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g., Hands-On Workshop on Embedded Linux & Edge AI"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Category *</label>
                  <select
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {CATEGORIES.filter((c) => c.key !== 'ALL').map((c) => (
                      <option key={c.key} value={c.key}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Organizer / Club / Dept *</label>
                  <input
                    required
                    type="text"
                    value={form.organizer}
                    onChange={(e) => setForm({ ...form, organizer: e.target.value })}
                    placeholder="e.g., Dept of CSE (AI & ML)"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Event Date *</label>
                  <input
                    required
                    type="date"
                    value={form.eventDate}
                    onChange={(e) => setForm({ ...form, eventDate: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Start Time *</label>
                  <input
                    required
                    type="time"
                    value={form.startTime}
                    onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">End Time *</label>
                  <input
                    required
                    type="time"
                    value={form.endTime}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Organizing Department (Independent of Event Venue / Block) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Organizing Department
                  </label>
                  <select
                    value={form.departmentId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const matchedDept = reference.departments.find((d) => String(d.id) === nextId);
                      setForm((prev) => ({
                        ...prev,
                        departmentId: nextId,
                        sectionId: '',
                        venueBlock: matchedDept?.building || prev.venueBlock,
                      }));
                    }}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="">College-Wide / Inter-Department</option>
                    {reference.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Target Audience
                  </label>
                  <select
                    value={form.targetAudience}
                    onChange={(e) => setForm({ ...form, targetAudience: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="DEPARTMENT">Department Students</option>
                    <option value="SECTION">Specific Section / Class</option>
                    <option value="SEMESTER">Specific Semester</option>
                    <option value="COLLEGE_WIDE">
                      College-Wide (All VVCE){user.role === 'FACULTY' ? ' — Admin Approval' : ''}
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Event Building / Block (Editable)
                  </label>
                  <input
                    type="text"
                    list="vvce-blocks-list"
                    value={form.venueBlock}
                    onChange={(e) => setForm({ ...form, venueBlock: e.target.value })}
                    placeholder="e.g., A-Block, M-Block..."
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                  <datalist id="vvce-blocks-list">
                    {availableBlocks.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Event Venue / Hall *
                  </label>
                  <input
                    required
                    type="text"
                    value={form.venue}
                    onChange={(e) => setForm({ ...form, venue: e.target.value })}
                    placeholder="e.g., Main Auditorium / Seminar Hall 2 / AI-LAB-01"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Room Number (Optional)
                  </label>
                  <input
                    type="text"
                    value={form.venueRoomNumber}
                    onChange={(e) => setForm({ ...form, venueRoomNumber: e.target.value })}
                    placeholder="e.g., A-101, M-302"
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {form.targetAudience !== 'COLLEGE_WIDE' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Semester (Optional)
                    </label>
                    <select
                      value={form.semester}
                      onChange={(e) => setForm({ ...form, semester: e.target.value, sectionId: '' })}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">All Semesters</option>
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                        <option key={s} value={s}>
                          Semester {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Section (Optional)
                    </label>
                    <select
                      value={form.sectionId}
                      onChange={(e) => setForm({ ...form, sectionId: e.target.value })}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">All Sections</option>
                      {filteredSectionsForForm.map((sec) => (
                        <option key={sec.id} value={sec.id}>
                          Sem {sec.semester} - Sec {sec.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Registration Deadline</label>
                  <input
                    type="date"
                    value={form.registrationDeadline}
                    onChange={(e) => setForm({ ...form, registrationDeadline: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">External Registration Link (Optional)</label>
                  <input
                    type="url"
                    value={form.registrationUrl}
                    onChange={(e) => setForm({ ...form, registrationUrl: e.target.value })}
                    placeholder="https://forms.gle/..."
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Eligibility</label>
                  <input
                    type="text"
                    value={form.eligibility}
                    onChange={(e) => setForm({ ...form, eligibility: e.target.value })}
                    placeholder="e.g., 3rd & 5th Sem CSE/AIML Students"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Coordinator Contact Details</label>
                  <input
                    type="text"
                    value={form.contactInfo}
                    onChange={(e) => setForm({ ...form, contactInfo: e.target.value })}
                    placeholder="Email or phone number"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Event Poster Upload */}
              <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                <div className="flex items-center gap-3 min-w-0">
                  <ImageIcon className="w-5 h-5 text-slate-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                      {form.bannerUrl ? 'Event poster attached' : 'Upload Event Poster / Banner (Optional)'}
                    </p>
                    <p className="text-[11px] text-slate-500">PNG, JPG, or WebP up to 500 KB</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {form.bannerUrl && (
                    <button
                      type="button"
                      onClick={() => setForm({ ...form, bannerUrl: '' })}
                      className="text-xs text-rose-600 hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                  <label className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                    Choose Image
                    <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePosterUpload} className="hidden" />
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Description *</label>
                <textarea
                  required
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Agenda, speaker details, prerequisites, and registration guidelines..."
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  How to Apply (Steps / Team Size / Documents Needed)
                </label>
                <textarea
                  rows={2}
                  value={form.howToApply}
                  onChange={(e) => setForm({ ...form, howToApply: e.target.value })}
                  placeholder="e.g., 1. Form a team of 2–4 students. 2. Submit abstract via registration link before the deadline."
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              {/* Event Brochure / PPT / PDF / Poster Attachments (max 10 MB) */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Paperclip className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Event Brochure, PPT, PDF or Poster Attachments
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Max 10 MB · Allowed: PDF, PPT, PPTX, DOC, DOCX, JPG, PNG
                      </p>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5" />
                    {uploadingAttachment ? 'Uploading...' : 'Attach File'}
                    <input
                      type="file"
                      accept=".pdf,.ppt,.pptx,.doc,.docx,.jpg,.jpeg,.png"
                      disabled={uploadingAttachment}
                      onChange={(e) => void handleAttachmentSelect(e)}
                      className="hidden"
                    />
                  </label>
                </div>

                {editingEventId && editingAttachments.length > 0 && (
                  <div className="space-y-1">
                    {editingAttachments.map((att) => (
                      <div
                        key={att.attachmentUid}
                        className="flex items-center justify-between gap-2 text-xs bg-slate-50 dark:bg-slate-900 rounded px-2.5 py-1.5"
                      >
                        <span className="truncate font-medium">
                          {att.fileName} ({Math.max(1, Math.round(att.sizeBytes / 1024))} KB)
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteAttachment(editingEventId, att.attachmentUid)}
                          className="text-rose-600 hover:underline shrink-0 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {!editingEventId && pendingFiles.length > 0 && (
                  <div className="space-y-1">
                    {pendingFiles.map((pf, idx) => (
                      <div
                        key={`${pf.fileName}-${idx}`}
                        className="flex items-center justify-between gap-2 text-xs bg-slate-50 dark:bg-slate-900 rounded px-2.5 py-1.5"
                      >
                        <span className="truncate font-medium">
                          {pf.fileName} ({Math.max(1, Math.round(pf.size / 1024))} KB — queued)
                        </span>
                        <button
                          type="button"
                          onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-rose-600 hover:underline shrink-0 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowEditor(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 text-white dark:text-slate-950 disabled:opacity-60 cursor-pointer"
                >
                  {saving
                    ? 'Saving...'
                    : editingEventId
                    ? 'Save Event Changes'
                    : user.role === 'FACULTY' && form.targetAudience === 'COLLEGE_WIDE'
                    ? 'Submit for Approval'
                    : 'Publish Event'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Mandatory Reason Cancel Event Modal (Cancel-Only — No Hard Delete) */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmCancelEvent}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Cancel Event</h3>
                <p className="text-xs text-slate-500 mt-0.5">{cancelTarget.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 text-xs">
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                Events are never permanently deleted so institutional history stays intact. Enter the cancellation reason — it will be displayed directly to students and sent to all registered participants.
              </p>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Cancellation Reason *
                </label>
                <textarea
                  required
                  minLength={3}
                  rows={3}
                  value={cancelReasonText}
                  onChange={(e) => setCancelReasonText(e.target.value)}
                  placeholder="e.g., Postponed due to university exam schedule clash. New date will be announced soon."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  Keep Event
                </button>
                <button
                  type="submit"
                  disabled={cancelling || cancelReasonText.trim().length < 3}
                  className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Registered Participants Modal */}
      {rosterEvent && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-xl w-full max-h-[85vh] flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Registered Participants</h3>
                <p className="text-xs text-slate-500 mt-0.5">{rosterEvent.title}</p>
              </div>
              <button type="button" onClick={() => setRosterEvent(null)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6">
              {loadingRoster ? (
                <div className="py-8 text-center text-xs text-slate-500">Loading participants...</div>
              ) : participants.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">No students have registered for this event yet.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {participants.map((p) => (
                    <div key={p.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{p.fullName}</div>
                        <div className="font-mono text-slate-500">
                          {p.prn || p.email} · {p.departmentCode}
                          {p.semester ? ` · Sem ${p.semester}` : ''}
                        </div>
                      </div>
                      <span className="font-mono text-slate-400 shrink-0">
                        {new Date(p.registeredAt).toLocaleDateString('en-IN')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
