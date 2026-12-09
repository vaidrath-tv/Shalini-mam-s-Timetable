import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  Lock,
  Plus,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AcademicCalendarBlock,
  AuthUser,
  CalendarDayOverride,
  PersonalCalendarEvent,
  ReferenceData,
  TimetableEntry,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  resolveEffectiveDay,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules';

interface PersonalCalendarViewProps {
  user: AuthUser;
  reference?: ReferenceData;
  entries?: TimetableEntry[];
  calendarBlocks?: AcademicCalendarBlock[];
  calendarDayOverrides?: CalendarDayOverride[];
}

const STUDENT_CATEGORIES = [
  { value: 'STUDY_SESSION', label: 'Study Session' },
  { value: 'ASSIGNMENT_DEADLINE', label: 'Assignment Deadline' },
  { value: 'PROJECT_MEETING', label: 'Project Meeting' },
  { value: 'TEST_PREP', label: 'Test Preparation' },
  { value: 'HACKATHON_PREP', label: 'Hackathon Prep' },
  { value: 'CLUB_ACTIVITY', label: 'Club Activity' },
  { value: 'PERSONAL_REMINDER', label: 'Personal Reminder' },
];

const FACULTY_CATEGORIES = [
  { value: 'LECTURE_PREP', label: 'Lecture Preparation' },
  { value: 'LAB_PREP', label: 'Lab Preparation' },
  { value: 'EVALUATION', label: 'Evaluation / Grading' },
  { value: 'DEPARTMENT_MEETING', label: 'Department Meeting' },
  { value: 'RESEARCH_WORK', label: 'Research Work' },
  { value: 'STUDENT_MENTORING', label: 'Student Mentoring' },
  { value: 'PERSONAL_REMINDER', label: 'Personal Reminder' },
];

const COLOR_SWATCHES = ['#0F294A', '#0284C7', '#059669', '#D97706', '#7C3AED', '#BE123C', '#475569'];

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function startOfWeek(d: Date): Date {
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day; // Monday start
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + diff);
}

function occursOnDate(ev: PersonalCalendarEvent, targetIso: string): boolean {
  if (ev.eventDate === targetIso) return true;
  if (ev.recurrence === 'NONE' || targetIso < ev.eventDate) return false;
  const start = parseIsoDate(ev.eventDate);
  const target = parseIsoDate(targetIso);
  if (ev.recurrence === 'DAILY') return true;
  if (ev.recurrence === 'WEEKLY') return start.getDay() === target.getDay();
  if (ev.recurrence === 'MONTHLY') return start.getDate() === target.getDate();
  return false;
}

export const PersonalCalendarView: React.FC<PersonalCalendarViewProps> = ({
  user,
  reference,
  entries = [],
  calendarBlocks = [],
  calendarDayOverrides = [],
}) => {
  const isStaff = ['FACULTY', 'HOD', 'DEAN', 'DEPT_ADMIN', 'COLLEGE_ADMIN', 'SUPER_ADMIN'].includes(user.role);
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const categories = isStaff ? FACULTY_CATEGORIES : STUDENT_CATEGORIES;

  const ownSection = reference?.sections.find((s) => s.id === user.sectionId) || (isStudentOrCr ? reference?.sections[0] : undefined);
  const ownDept = reference?.departments.find((d) => d.id === (ownSection?.departmentId ?? user.departmentId));
  const ownFaculty = reference?.faculty.find((f) => f.userId === user.id || f.email === user.email);

  const fixedClassLabel = useMemo(() => {
    if (!isStudentOrCr) return null;
    const parts = [
      ownDept?.code || ownSection?.departmentCode || 'VVCE',
      ownSection?.semester || user.semester ? `Sem ${ownSection?.semester ?? user.semester}` : null,
      ownSection?.name ? `Sec ${ownSection.name}` : null,
      user.labBatch ? `Batch ${user.labBatch}` : null,
    ].filter(Boolean);
    return parts.join(' · ');
  }, [isStudentOrCr, ownDept, ownSection, user.semester, user.labBatch]);

  const scopedClassEntries = useMemo(() => {
    const active = entries.filter((e) => !e.isCancelled);
    if (isStudentOrCr) {
      const targetSecId = user.sectionId || ownSection?.id;
      return active.filter(
        (e) =>
          (!targetSecId || e.sectionId === targetSecId) &&
          (!e.labBatch || !user.labBatch || e.labBatch === user.labBatch)
      );
    }
    if (user.role === 'FACULTY' && ownFaculty) {
      return active.filter((e) => e.facultyId === ownFaculty.id);
    }
    return [];
  }, [entries, isStudentOrCr, user.sectionId, user.labBatch, user.role, ownSection, ownFaculty]);

  const getOfficialDaySchedule = useCallback(
    (isoDate: string) => {
      const resolution = resolveEffectiveDay(
        isoDate,
        {
          departmentId: ownSection?.departmentId ?? user.departmentId ?? null,
          semester: ownSection?.semester ?? user.semester ?? null,
        },
        calendarDayOverrides as unknown as CalendarDayOverrideRecord[],
        calendarBlocks
      );
      const classes =
        resolution.isWorking && resolution.effectiveDay
          ? scopedClassEntries
              .filter((e) => e.dayOfWeek === resolution.effectiveDay)
              .sort((a, b) => a.startTime.localeCompare(b.startTime))
          : [];
      return { resolution, classes };
    },
    [ownSection, user.departmentId, user.semester, calendarDayOverrides, calendarBlocks, scopedClassEntries]
  );

  const [calView, setCalView] = useState<'DAY' | 'WEEK' | 'MONTH'>('WEEK');
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [items, setItems] = useState<PersonalCalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragEventId, setDragEventId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState<PersonalCalendarEvent | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [eventDate, setEventDate] = useState(toIsoDate(new Date()));
  const [startTime, setStartTime] = useState('16:00');
  const [endTime, setEndTime] = useState('17:00');
  const [category, setCategory] = useState(categories[0].value);
  const [color, setColor] = useState('#0F294A');
  const [reminderMinutes, setReminderMinutes] = useState<string>('15');
  const [recurrence, setRecurrence] = useState<'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY'>('NONE');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadPersonalEvents = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<PersonalCalendarEvent[]>('/api/personal-calendar');
      setItems(data || []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPersonalEvents();
  }, [loadPersonalEvents]);

  const notify = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback((prev) => (prev === msg ? null : prev)), 3200);
  };

  const openNewModal = (prefillDate?: string) => {
    setEditingItem(null);
    setTitle('');
    setDescription('');
    setEventDate(prefillDate || toIsoDate(anchorDate));
    setStartTime('16:00');
    setEndTime('17:00');
    setCategory(categories[0].value);
    setColor('#0F294A');
    setReminderMinutes('15');
    setRecurrence('NONE');
    setNotes('');
    setFormError(null);
    setShowModal(true);
  };

  const openEditModal = (ev: PersonalCalendarEvent) => {
    setEditingItem(ev);
    setTitle(ev.title);
    setDescription(ev.description || '');
    setEventDate(ev.eventDate);
    setStartTime(ev.startTime);
    setEndTime(ev.endTime);
    setCategory(ev.category);
    setColor(ev.color || '#0F294A');
    setReminderMinutes(ev.reminderMinutes !== null && ev.reminderMinutes !== undefined ? String(ev.reminderMinutes) : '');
    setRecurrence(ev.recurrence || 'NONE');
    setNotes(ev.notes || '');
    setFormError(null);
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!title.trim() || !eventDate || !startTime || !endTime) {
      setFormError('Title, date, start time, and end time are required.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim(),
        eventDate,
        startTime,
        endTime,
        category,
        color,
        reminderMinutes: reminderMinutes === '' ? null : Number(reminderMinutes),
        recurrence,
        notes: notes.trim(),
      };
      if (editingItem) {
        await apiFetch(`/api/personal-calendar/${editingItem.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        notify('Personal calendar item updated.');
      } else {
        await apiFetch('/api/personal-calendar', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        notify('Added to your personal calendar.');
      }
      setShowModal(false);
      await loadPersonalEvents();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save personal calendar item.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiFetch(`/api/personal-calendar/${id}`, { method: 'DELETE' });
      setShowModal(false);
      notify('Removed from personal calendar.');
      await loadPersonalEvents();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to delete item.');
    }
  };

  // Drag-and-drop rescheduling across dates
  const handleDropOnDate = async (targetIso: string) => {
    if (!dragEventId) return;
    const dragged = items.find((x) => x.id === dragEventId);
    setDragEventId(null);
    if (!dragged || dragged.eventDate === targetIso) return;
    try {
      await apiFetch(`/api/personal-calendar/${dragged.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ eventDate: targetIso }),
      });
      notify(`Rescheduled "${dragged.title}" to ${targetIso}.`);
      await loadPersonalEvents();
    } catch {
      notify('Could not reschedule item.');
    }
  };

  const stepCalendar = (direction: -1 | 1) => {
    setAnchorDate((prev) => {
      if (calView === 'DAY') return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + direction);
      if (calView === 'WEEK') return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + direction * 7);
      return new Date(prev.getFullYear(), prev.getMonth() + direction, 1);
    });
  };

  const weekDates = useMemo(() => {
    const start = startOfWeek(anchorDate);
    return Array.from({ length: 7 }, (_, i) => {
      const dt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return {
        date: dt,
        iso: toIsoDate(dt),
        label: dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }),
      };
    });
  }, [anchorDate]);

  const monthCells = useMemo(() => {
    const year = anchorDate.getFullYear();
    const month = anchorDate.getMonth();
    const first = new Date(year, month, 1);
    const startOffset = (first.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ iso: string; dayNum: number; inMonth: boolean }> = [];
    for (let i = startOffset - 1; i >= 0; i--) {
      const dt = new Date(year, month, -i);
      cells.push({ iso: toIsoDate(dt), dayNum: dt.getDate(), inMonth: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      cells.push({ iso: toIsoDate(dt), dayNum: d, inMonth: true });
    }
    while (cells.length % 7 !== 0) {
      const dt = new Date(year, month, daysInMonth + (cells.length - startOffset - daysInMonth) + 1);
      cells.push({ iso: toIsoDate(dt), dayNum: dt.getDate(), inMonth: false });
    }
    return cells;
  }, [anchorDate]);

  const todayStr = toIsoDate(new Date());
  const anchorIso = toIsoDate(anchorDate);

  return (
    <div className="space-y-5">
      {/* Privacy Distinction Header */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#0F294A]/10 dark:bg-amber-500/15 flex items-center justify-center shrink-0">
            <Lock className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#0F294A] dark:text-amber-400">
                PERSONAL CALENDAR · PRIVATE TO YOU
              </p>
              {fixedClassLabel && (
                <span className="rounded-md bg-[#0F294A]/10 dark:bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-[#0F294A] dark:text-amber-300">
                  {fixedClassLabel}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Privately managed by {user.fullName}. Adding, editing, or drag-rescheduling items here never modifies official VVCE timetables or calendars.
            </p>
            {isStudentOrCr && !user.labBatch && (
              <p className="mt-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                Your lab batch is not assigned. Contact your class teacher.
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => openNewModal()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white px-4 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Personal Item
        </button>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      {/* Calendar Navigation & View Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => stepCalendar(-1)}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Previous period"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setAnchorDate(new Date())}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => stepCalendar(1)}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Next period"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <h2 className="ml-2 text-sm font-bold text-slate-900 dark:text-white">
            {calView === 'DAY'
              ? anchorDate.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
              : calView === 'WEEK'
              ? `${weekDates[0].label} – ${weekDates[6].label}`
              : anchorDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
          </h2>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
          {(['DAY', 'WEEK', 'MONTH'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setCalView(v)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                calView === v
                  ? 'bg-white dark:bg-[#111C2E] text-[#0F294A] dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {v === 'DAY' ? 'Day' : v === 'WEEK' ? 'Week' : 'Month'}
            </button>
          ))}
        </div>
      </div>

      {/* DAY VIEW */}
      {calView === 'DAY' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
          {(() => {
            const { resolution, classes } = getOfficialDaySchedule(anchorIso);
            const dayItems = items
              .filter((ev) => occursOnDate(ev, anchorIso))
              .sort((a, b) => a.startTime.localeCompare(b.startTime));
            if (loading) {
              return <p className="text-xs text-slate-500">Loading personal schedule...</p>;
            }
            return (
              <>
                {resolution.badge && (
                  <div
                    className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
                      resolution.isWorking
                        ? 'bg-teal-50 text-teal-800 border border-teal-200 dark:bg-teal-950/30 dark:text-teal-200 dark:border-teal-800'
                        : 'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/30 dark:text-amber-200 dark:border-amber-800'
                    }`}
                  >
                    {resolution.badge}
                    {resolution.note ? ` · ${resolution.note}` : ''}
                  </div>
                )}

                {classes.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Official Classes ({resolution.effectiveDay})
                    </p>
                    {classes.map((cls) => (
                      <div
                        key={`cls-${cls.id}`}
                        className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {cls.subjectCode ? `${cls.subjectCode} · ` : ''}
                            {cls.title}
                            {cls.labBatch ? ` (Batch ${cls.labBatch})` : ''}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {cls.facultyName} · Room {cls.roomNumber} · {cls.entryType}
                          </p>
                        </div>
                        <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                          {cls.startTime}–{cls.endTime}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {dayItems.length === 0 ? (
                  <div className="py-8 text-center">
                    <Calendar className="w-7 h-7 text-slate-300 dark:text-slate-700 mx-auto mb-2" />
                    <p className="text-sm font-medium text-slate-600 dark:text-slate-300">No personal items on {anchorIso}</p>
                    <button
                      type="button"
                      onClick={() => openNewModal(anchorIso)}
                      className="mt-2.5 text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      + Add an item for this day
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {dayItems.map((ev) => (
                      <div
                        key={ev.id}
                        onClick={() => openEditModal(ev)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 p-4 hover:bg-slate-50 dark:hover:bg-slate-900/50 transition-colors cursor-pointer flex items-start justify-between gap-4"
                      >
                        <div className="flex items-start gap-3">
                          <span className="w-3 h-3 rounded-full mt-1 shrink-0" style={{ backgroundColor: ev.color }} />
                          <div>
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">{ev.title}</p>
                            <p className="mt-0.5 font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">
                              {ev.startTime} – {ev.endTime} · {ev.category.replace(/_/g, ' ')}
                              {ev.recurrence !== 'NONE' ? ` · Repeats ${ev.recurrence.toLowerCase()}` : ''}
                              {ev.sourceType !== 'PERSONAL' ? ' · Copied Reference' : ''}
                            </p>
                            {ev.description && <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">{ev.description}</p>}
                            {ev.notes && <p className="mt-1 text-[11px] text-slate-400">Notes: {ev.notes}</p>}
                          </div>
                        </div>
                        <Edit3 className="w-4 h-4 text-slate-400 shrink-0" />
                      </div>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {/* WEEK VIEW (Drag-and-drop rescheduling + Effective-Day classes & Saturday badges) */}
      {calView === 'WEEK' && (
        <div className="grid grid-cols-1 md:grid-cols-7 gap-2.5">
          {weekDates.map((wd) => {
            const { resolution, classes } = getOfficialDaySchedule(wd.iso);
            const dayItems = items
              .filter((ev) => occursOnDate(ev, wd.iso))
              .sort((a, b) => a.startTime.localeCompare(b.startTime));
            const isToday = wd.iso === todayStr;

            return (
              <div
                key={wd.iso}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => void handleDropOnDate(wd.iso)}
                className={`rounded-xl border p-3 min-h-[220px] flex flex-col bg-white dark:bg-[#111C2E] ${
                  isToday
                    ? 'border-[#0F294A] dark:border-amber-500'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100 dark:border-slate-800">
                  <div>
                    <span className={`text-xs font-bold ${isToday ? 'text-[#0F294A] dark:text-amber-400' : 'text-slate-700 dark:text-slate-200'}`}>
                      {wd.label}
                    </span>
                    {resolution.badge && (
                      <div
                        className={`mt-0.5 inline-block rounded px-1 py-0.5 text-[9px] font-bold ${
                          resolution.isWorking
                            ? 'bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                        }`}
                      >
                        {resolution.badge}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => openNewModal(wd.iso)}
                    title={`Add item on ${wd.iso}`}
                    className="p-1 text-slate-400 hover:text-[#0F294A] dark:hover:text-amber-400 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-1.5 flex-1">
                  {classes.map((cls) => (
                    <div
                      key={`wk-cls-${cls.id}`}
                      className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 px-2 py-1.5 text-[10px]"
                    >
                      <p className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {cls.subjectCode || cls.title}
                        {cls.labBatch ? ` · ${cls.labBatch}` : ''}
                      </p>
                      <p className="font-mono text-[9px] text-slate-500">
                        {cls.startTime}–{cls.endTime} · {cls.roomNumber}
                      </p>
                    </div>
                  ))}
                  {dayItems.length === 0 && classes.length === 0 ? (
                    <p className="text-[11px] text-slate-400 py-4 text-center">Drop or click +</p>
                  ) : (
                    dayItems.map((ev) => (
                      <div
                        key={ev.id}
                        draggable
                        onDragStart={() => setDragEventId(ev.id)}
                        onClick={() => openEditModal(ev)}
                        className="rounded-lg p-2 text-white text-[11px] cursor-grab active:cursor-grabbing shadow-xs hover:opacity-95 transition-opacity"
                        style={{ backgroundColor: ev.color || '#0F294A' }}
                      >
                        <p className="font-semibold leading-snug line-clamp-2">{ev.title}</p>
                        <p className="mt-1 font-mono tabular-nums text-[10px] opacity-90 flex items-center gap-1">
                          <Clock className="w-2.5 h-2.5 shrink-0" />
                          {ev.startTime}–{ev.endTime}
                          {ev.recurrence !== 'NONE' && <Repeat className="w-2.5 h-2.5 ml-auto shrink-0" />}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MONTH VIEW (Drag-and-drop rescheduling supported) */}
      {calView === 'MONTH' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
          <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-center text-[11px] font-semibold text-slate-500 dark:text-slate-400 py-2">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-slate-100 dark:divide-slate-800">
            {monthCells.map((cell) => {
              const cellItems = items
                .filter((ev) => occursOnDate(ev, cell.iso))
                .sort((a, b) => a.startTime.localeCompare(b.startTime));
              const isToday = cell.iso === todayStr;
              return (
                <div
                  key={cell.iso}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => void handleDropOnDate(cell.iso)}
                  onDoubleClick={() => openNewModal(cell.iso)}
                  className={`min-h-[105px] p-2 ${
                    cell.inMonth ? 'bg-white dark:bg-[#111C2E]' : 'bg-slate-50/60 dark:bg-slate-950/40 opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span
                      className={`text-xs font-mono tabular-nums font-semibold ${
                        isToday
                          ? 'px-1.5 py-0.5 rounded bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {cell.dayNum}
                    </span>
                    <button
                      type="button"
                      onClick={() => openNewModal(cell.iso)}
                      className="text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 cursor-pointer"
                      aria-label={`Add event on ${cell.iso}`}
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="space-y-1">
                    {cellItems.slice(0, 3).map((ev) => (
                      <div
                        key={ev.id}
                        draggable
                        onDragStart={() => setDragEventId(ev.id)}
                        onClick={() => openEditModal(ev)}
                        className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white truncate cursor-grab"
                        style={{ backgroundColor: ev.color || '#0F294A' }}
                      >
                        {ev.startTime} {ev.title}
                      </div>
                    ))}
                    {cellItems.length > 3 && (
                      <p className="text-[10px] text-slate-400 pl-1">+{cellItems.length - 3} more</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <p className="text-[11px] text-slate-400">
        Tip: Drag and drop any personal calendar item onto another date in Week or Month view to reschedule it.
      </p>

      {/* ADD / EDIT PERSONAL CALENDAR ITEM MODAL */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingItem ? 'Edit Personal Calendar Item' : 'Add Personal Calendar Item'}
              </h3>
              <button type="button" onClick={() => setShowModal(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. DSA Unit 3 Revision or Project Sync"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={eventDate}
                    onChange={(e) => setEventDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Start Time</label>
                  <input
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">End Time</label>
                  <input
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    {categories.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Reminder</label>
                  <select
                    value={reminderMinutes}
                    onChange={(e) => setReminderMinutes(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">No reminder</option>
                    <option value="10">10 minutes before</option>
                    <option value="15">15 minutes before</option>
                    <option value="30">30 minutes before</option>
                    <option value="60">1 hour before</option>
                    <option value="1440">1 day before</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Repeat</label>
                  <select
                    value={recurrence}
                    onChange={(e) => setRecurrence(e.target.value as 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="NONE">Does not repeat</option>
                    <option value="DAILY">Daily</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="MONTHLY">Monthly</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Color</label>
                <div className="flex items-center gap-2">
                  {COLOR_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => setColor(swatch)}
                      className={`w-6 h-6 rounded-full cursor-pointer transition-transform ${
                        color === swatch ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white scale-110' : ''
                      }`}
                      style={{ backgroundColor: swatch }}
                      aria-label={`Select color ${swatch}`}
                    />
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional details..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Private Notes</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Checklist, links, or study topics..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              {formError && <p className="text-xs text-rose-600 dark:text-rose-400">{formError}</p>}

              <div className="flex items-center justify-between pt-2">
                {editingItem ? (
                  <button
                    type="button"
                    onClick={() => void handleDelete(editingItem.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {saving ? 'Saving...' : editingItem ? 'Save Changes' : 'Add to Calendar'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
