import React, { useCallback, useEffect, useMemo, useState } from 'react';
import writeXlsxFile, { type SheetData } from 'write-excel-file/browser';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Building2,
  Calendar as CalendarIcon,
  CalendarOff,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  FlaskConical,
  Lock,
  MapPin,
  Printer,
  Search,
  Send,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AcademicCalendarBlock,
  AuthUser,
  CalendarDayOverride,
  CampusEvent,
  ConflictItem,
  FacultyAvailabilityResult,
  NavSection,
  ReferenceData,
  RoomAvailabilityResult,
  RoomBookingItem,
  TimetableEntry,
  TimingSlot,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  addDaysIso,
  resolveEffectiveDay,
  toIsoDateLocal,
  type CalendarDayOverrideRecord,
  type EffectiveDayResolution,
} from '../lib/calendarRules';
import { AnimatedTabs, useToast } from './MotionPrimitives';
import { TimetableDownloadModal } from './TimetableDownloadModal';

interface TimetableModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  entries: TimetableEntry[];
  conflicts: ConflictItem[];
  events: CampusEvent[];
  calendarBlocks?: AcademicCalendarBlock[];
  calendarDayOverrides?: CalendarDayOverride[];
  approvedBookings?: RoomBookingItem[];
  initialViewMode?: 'WEEKLY' | 'FREE_TIME';
  onRefresh?: () => void;
  onNavigate?: (sec: NavSection) => void;
  onOpenDepartment?: (deptId: number) => void;
  onOpenFaculty?: (facultyId: number) => void;
}

type ViewMode = 'WEEKLY' | 'DAILY' | 'FACULTY' | 'ROOM' | 'FREE_TIME';
const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const BOOKING_PURPOSES = [
  { value: 'INDIVIDUAL_STUDY', label: 'Individual Study' },
  { value: 'TEST_PREPARATION', label: 'Test Preparation' },
  { value: 'GROUP_STUDY', label: 'Group Study' },
  { value: 'GROUP_PROJECT', label: 'Group Project' },
  { value: 'HACKATHON_PREP', label: 'Hackathon Preparation' },
  { value: 'DISCUSSION', label: 'Academic Discussion' },
  { value: 'CLUB_ACTIVITY', label: 'Club Activity' },
];

const ENTRY_TYPE_STYLES: Record<string, string> = {
  LECTURE: 'bg-slate-50/90 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700',
  LAB: 'bg-sky-50/80 dark:bg-sky-950/35 border-sky-200 dark:border-sky-800/70',
  TUTORIAL: 'bg-indigo-50/70 dark:bg-indigo-950/35 border-indigo-200 dark:border-indigo-800/70',
  WORKSHOP: 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70',
  HACKATHON: 'bg-amber-100/70 dark:bg-amber-950/45 border-amber-300 dark:border-amber-700',
  SEMINAR: 'bg-teal-50/80 dark:bg-teal-950/35 border-teal-200 dark:border-teal-800/70',
  EXAM: 'bg-rose-50/80 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70',
  CIE: 'bg-rose-50/90 dark:bg-rose-950/45 border-rose-300 dark:border-rose-800',
  CCE: 'bg-pink-50/90 dark:bg-pink-950/45 border-pink-300 dark:border-pink-800',
  CLASS_TEST: 'bg-orange-50/90 dark:bg-orange-950/45 border-orange-300 dark:border-orange-800',
  SEE: 'bg-purple-50/90 dark:bg-purple-950/45 border-purple-300 dark:border-purple-800',
  EVENT: 'bg-amber-50/90 dark:bg-amber-950/45 border-amber-300 dark:border-amber-700',
  SUBSTITUTION: 'bg-orange-50/80 dark:bg-orange-950/35 border-orange-200 dark:border-orange-800/70',
  SPECIAL_CLASS: 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70',
};

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function nextWeekdayIso(dayCode: string): string {
  const targetIdx = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].indexOf(dayCode);
  const now = new Date();
  if (targetIdx < 0) return todayIso();
  const diff = (targetIdx - now.getDay() + 7) % 7;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(target.getDate()).padStart(2, '0')}`;
}

function computeSafeRowSpan(
  startSlotIndex: number,
  requestedDuration: number,
  allSlots: TimingSlot[]
): number {
  let span = 1;
  for (let offset = 1; offset < requestedDuration; offset++) {
    const nextSlot = allSlots.find((s) => s.index === startSlotIndex + offset);
    if (!nextSlot || nextSlot.isBreak) break;
    span++;
  }
  return span;
}

export const TimetableModule: React.FC<TimetableModuleProps> = ({
  user,
  reference,
  entries,
  conflicts,
  events,
  calendarBlocks = [],
  calendarDayOverrides = [],
  approvedBookings = [],
  initialViewMode = 'WEEKLY',
  onRefresh,
  onNavigate,
  onOpenDepartment,
  onOpenFaculty,
}) => {
  const globalToast = useToast();
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isCR = user.role === 'CR';
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const isFaculty = user.role === 'FACULTY';
  const canManageRoomChange = isCR || isFaculty || isAdmin;
  const myFaculty = reference.faculty.find((f) => f.userId === user.id || f.email === user.email);

  const defaultInitialView: ViewMode =
    initialViewMode === 'FREE_TIME'
      ? 'FREE_TIME'
      : isFaculty
        ? 'FACULTY'
        : 'WEEKLY';

  const [viewMode, setViewMode] = useState<ViewMode>(defaultInitialView);
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [weekOffset, setWeekOffset] = useState<number>(0);

  useEffect(() => {
    setViewMode(
      initialViewMode === 'FREE_TIME'
        ? 'FREE_TIME'
        : isFaculty
          ? 'FACULTY'
          : 'WEEKLY'
    );
  }, [initialViewMode, isFaculty]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 4000);
  };

  const [selectedDay, setSelectedDay] = useState<string>(() => {
    const idx = new Date().getDay();
    return idx === 0 ? 'MON' : DAYS[Math.min(5, idx - 1)];
  });
  const [sectionId, setSectionId] = useState<number>(
    isStudentOrCr ? user.sectionId || 0 : user.sectionId || reference.sections[0]?.id || 0
  );
  const [labBatch, setLabBatch] = useState<string>(user.labBatch || 'ALL');
  const [facultyId, setFacultyId] = useState<number>(myFaculty?.id || reference.faculty[0]?.id || 0);
  const [roomId, setRoomId] = useState<number>(reference.rooms[0]?.id || 0);
  const [entryTypeFilter, setEntryTypeFilter] = useState<string>('ALL');

  const studentMissingFields = useMemo(() => {
    if (!isStudentOrCr) return [] as Array<'branch' | 'semester' | 'section'>;
    const missing: Array<'branch' | 'semester' | 'section'> = [];
    if (!user.departmentId) missing.push('branch');
    if (!user.semester) missing.push('semester');
    if (!user.sectionId) missing.push('section');
    return missing;
  }, [isStudentOrCr, user.departmentId, user.semester, user.sectionId]);

  const studentMissingMessage = useMemo(() => {
    if (studentMissingFields.length === 0) return null;
    const joined =
      studentMissingFields.length === 1
        ? studentMissingFields[0]
        : studentMissingFields.length === 2
        ? `${studentMissingFields[0]} and ${studentMissingFields[1]}`
        : `${studentMissingFields[0]}, ${studentMissingFields[1]}, and ${studentMissingFields[2]}`;
    return `Your timetable is not available yet because your ${joined} ${
      studentMissingFields.length === 1 ? 'is' : 'are'
    } not assigned. Please contact VVCE Administration.`;
  }, [studentMissingFields]);

  // Lock student/CR section & lab batch strictly to their own assigned class (never fall back to another section)
  useEffect(() => {
    if (isStudentOrCr) {
      const ownSecId = user.sectionId || 0;
      if (sectionId !== ownSecId) setSectionId(ownSecId);
      const ownBatch = user.labBatch || 'ALL';
      if (labBatch !== ownBatch) setLabBatch(ownBatch);
    } else if (!sectionId && reference.sections[0]?.id) {
      setSectionId(reference.sections[0].id);
    }
    if (isFaculty && myFaculty?.id && facultyId !== myFaculty.id) {
      setFacultyId(myFaculty.id);
    }
  }, [isStudentOrCr, isFaculty, user.sectionId, user.labBatch, reference.sections, myFaculty, sectionId, labBatch, facultyId]);

  // ============================================================================
  // FREE TIME & CAMPUS FINDER — 3 MODES (FIND FACULTY | FIND DEPARTMENT | FIND FREE ROOMS)
  // ============================================================================
  const [finderTab, setFinderTab] = useState<'FACULTY' | 'DEPARTMENTS' | 'ROOMS'>('FACULTY');
  const [deptFinderSearch, setDeptFinderSearch] = useState('');
  const [activeBlockHighlight, setActiveBlockHighlight] = useState<string | null>(null);
  const [directoryData, setDirectoryData] = useState<{
    departments: Array<{
      id: number;
      code: string;
      name: string;
      building: string;
      hodName: string | null;
      officeRoom: string | null;
      facultyCount: number;
    }>;
    blocks: Array<{
      blockName: string;
      isOfficial: boolean;
      departments: Array<{ id: number; code: string; name: string; officeRoom: string | null }>;
    }>;
  } | null>(null);

  useEffect(() => {
    if (viewMode !== 'FREE_TIME') return;
    let active = true;
    apiFetch<{
      departments: Array<{
        id: number;
        code: string;
        name: string;
        building: string;
        hodName: string | null;
        officeRoom: string | null;
        facultyCount: number;
      }>;
      blocks: Array<{
        blockName: string;
        isOfficial: boolean;
        departments: Array<{ id: number; code: string; name: string; officeRoom: string | null }>;
      }>;
    }>('/api/directory/finder')
      .then((res) => {
        if (active) setDirectoryData(res);
      })
      .catch(() => {
        /* fallback to reference.departments */
      });
    return () => {
      active = false;
    };
  }, [viewMode]);

  // Mode A: Find Faculty filters
  const [facSearch, setFacSearch] = useState('');
  const [facDeptId, setFacDeptId] = useState<string>('');
  const [facSubjectId, setFacSubjectId] = useState<string>('');
  const [facDate, setFacDate] = useState<string>(todayIso());
  const [facDay, setFacDay] = useState<string>(() => {
    const idx = new Date().getDay();
    return idx === 0 ? 'MON' : DAYS[Math.min(5, idx - 1)];
  });
  const [facStartTime, setFacStartTime] = useState<string>('11:00');
  const [facEndTime, setFacEndTime] = useState<string>('12:00');
  const [facOnlyAvailable, setFacOnlyAvailable] = useState(false);
  const [facOnlyMyFaculty, setFacOnlyMyFaculty] = useState(false);
  const [facLoading, setFacLoading] = useState(false);
  const [facResults, setFacResults] = useState<FacultyAvailabilityResult[]>([]);

  // Meeting Request Modal
  const [meetingTarget, setMeetingTarget] = useState<FacultyAvailabilityResult | null>(null);
  const [meetingTopic, setMeetingTopic] = useState('');
  const [meetingNotes, setMeetingNotes] = useState('');
  const [meetingDate, setMeetingDate] = useState(todayIso());
  const [meetingStart, setMeetingStart] = useState('11:00');
  const [meetingEnd, setMeetingEnd] = useState('11:30');
  const [meetingSubmitting, setMeetingSubmitting] = useState(false);
  const [meetingError, setMeetingError] = useState<string | null>(null);

  // Mode B: Find Free Rooms filters
  const [rmDate, setRmDate] = useState<string>(todayIso());
  const [rmStartTime, setRmStartTime] = useState<string>('11:00');
  const [rmEndTime, setRmEndTime] = useState<string>('12:00');
  const [rmBuilding, setRmBuilding] = useState<string>('');
  const [rmMinCapacity, setRmMinCapacity] = useState<string>('');
  const [rmType, setRmType] = useState<string>('ALL');
  const [rmOnlyAvailable, setRmOnlyAvailable] = useState(false);
  const [rmLoading, setRmLoading] = useState(false);
  const [rmResults, setRmResults] = useState<RoomAvailabilityResult[]>([]);
  const [bookings, setBookings] = useState<RoomBookingItem[]>([]);

  // Book Room Modal
  const [bookingRoom, setBookingRoom] = useState<RoomAvailabilityResult | null>(null);
  const [bookingPurpose, setBookingPurpose] = useState('GROUP_STUDY');
  const [bookingTitle, setBookingTitle] = useState('');
  const [bookingAttendees, setBookingAttendees] = useState(6);
  const [bookingNotes, setBookingNotes] = useState('');
  const [bookingSubmitting, setBookingSubmitting] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);

  // ============================================================================
  // ROOM CHANGE MANAGEMENT MODAL (CR / FACULTY / ADMIN)
  // ============================================================================
  const [showRoomChangeModal, setShowRoomChangeModal] = useState(false);
  const [rcEntryId, setRcEntryId] = useState<number>(0);
  const [rcDate, setRcDate] = useState<string>(todayIso());
  const [rcNewRoomId, setRcNewRoomId] = useState<number>(0);
  const [rcReason, setRcReason] = useState('');
  const [rcPublishNow, setRcPublishNow] = useState(isAdmin || isFaculty);
  const [rcValidating, setRcValidating] = useState(false);
  const [rcValidation, setRcValidation] = useState<{
    valid: boolean;
    conflicts: string[];
    warnings: string[];
    suggestedRooms: Array<{ id: number; roomNumber: string; building: string; capacity: number; roomType: string }>;
  } | null>(null);
  const [rcSubmitting, setRcSubmitting] = useState(false);
  const [rcError, setRcError] = useState<string | null>(null);

  const currentSection = isStudentOrCr
    ? user.sectionId
      ? reference.sections.find((s) => s.id === user.sectionId)
      : undefined
    : reference.sections.find((s) => s.id === sectionId) || reference.sections[0];
  const currentDept = user.departmentId || currentSection?.departmentId
    ? reference.departments.find((d) => d.id === (currentSection?.departmentId ?? user.departmentId))
    : undefined;
  const activeTiming =
    reference.timings.find((t) => t.groupName === (currentSection?.timingGroup || 'B')) || reference.timings[0];

  const fixedStudentClassHeader = useMemo(() => {
    const deptCode = currentDept?.code || currentSection?.departmentCode || 'Branch Unassigned';
    const sem = currentSection?.semester ?? user.semester;
    const secName = currentSection?.name;
    const parts: string[] = [deptCode];
    parts.push(sem ? `Sem ${sem}` : 'Sem Unassigned');
    parts.push(secName ? `Sec ${secName}` : 'Section Unassigned');
    if (user.labBatch) parts.push(`Batch ${user.labBatch}`);
    return parts.join(' · ');
  }, [currentDept, currentSection, user.semester, user.labBatch]);

  // Week-aware dates (Monday..Saturday of current week + weekOffset)
  const weekDays = useMemo(() => {
    const now = new Date();
    const dayOfWeek = now.getDay(); // 0=Sun..6=Sat
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMon + weekOffset * 7);
    const mondayIso = toIsoDateLocal(monday);

    const ctx =
      viewMode === 'WEEKLY' || viewMode === 'DAILY'
        ? {
            departmentId: currentSection?.departmentId ?? user.departmentId ?? null,
            semester: currentSection?.semester ?? user.semester ?? null,
          }
        : {
            departmentId: user.departmentId ?? null,
            semester: user.semester ?? null,
          };

    const overridesTyped = calendarDayOverrides as unknown as CalendarDayOverrideRecord[];
    return DAYS.map((dayCode, idx) => {
      const dateIso = addDaysIso(mondayIso, idx);
      const [y, m, d] = dateIso.split('-').map(Number);
      const shortDate = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      });
      const resolution: EffectiveDayResolution = resolveEffectiveDay(
        dateIso,
        ctx,
        overridesTyped,
        calendarBlocks
      );
      return {
        dayCode,
        dateIso,
        shortDate,
        resolution,
      };
    });
  }, [weekOffset, viewMode, currentSection, user.departmentId, user.semester, calendarDayOverrides, calendarBlocks]);

  // Saturday column appears ONLY in weeks where Saturday is a working day
  const visibleWeekDays = useMemo(() => {
    return weekDays.filter((wd) => wd.dayCode !== 'SAT' || wd.resolution.isWorking);
  }, [weekDays]);

  const saturdaySummary = useMemo(() => {
    return weekDays.find((wd) => wd.dayCode === 'SAT') || null;
  }, [weekDays]);

  const weekRangeLabel = useMemo(() => {
    const first = visibleWeekDays[0];
    const last = visibleWeekDays[visibleWeekDays.length - 1];
    if (!first || !last) return '';
    return `${first.shortDate} – ${last.shortDate}`;
  }, [visibleWeekDays]);

  const buildings = useMemo(() => {
    return Array.from(new Set(reference.rooms.map((r) => r.building))).sort();
  }, [reference.rooms]);

  const filteredEntries = useMemo(() => {
    let list = entries;
    if (viewMode === 'FACULTY') {
      list = list.filter((e) => e.facultyId === facultyId);
    } else if (viewMode === 'ROOM') {
      list = list.filter((e) => e.roomId === roomId);
    } else {
      if (isStudentOrCr) {
        if (studentMissingFields.length > 0 || !user.sectionId || !user.departmentId || !user.semester) {
          return [];
        }
        list = list.filter(
          (e) =>
            e.sectionId === user.sectionId &&
            e.departmentId === user.departmentId &&
            e.semester === user.semester
        );
      } else {
        list = list.filter((e) => e.sectionId === sectionId);
      }
      const effectiveBatch = isStudentOrCr ? user.labBatch || 'ALL' : labBatch;
      if (effectiveBatch !== 'ALL') {
        list = list.filter((e) => !e.labBatch || e.labBatch === effectiveBatch);
      }
    }
    if (entryTypeFilter !== 'ALL') {
      list = list.filter((e) => e.entryType === entryTypeFilter);
    }
    return list;
  }, [entries, viewMode, sectionId, labBatch, facultyId, roomId, entryTypeFilter, isStudentOrCr, studentMissingFields.length, user.departmentId, user.semester, user.sectionId, user.labBatch]);

  const changeableEntries = useMemo(() => {
    if (isAdmin) return entries.filter((e) => !e.isCancelled);
    if (isFaculty && myFaculty) {
      return entries.filter((e) => !e.isCancelled && e.facultyId === myFaculty.id);
    }
    if (isCR && user.sectionId) {
      return entries.filter((e) => !e.isCancelled && e.sectionId === user.sectionId);
    }
    return [];
  }, [entries, isAdmin, isFaculty, isCR, myFaculty, user.sectionId]);

  const fetchFacultyAvailability = useCallback(async () => {
    setFacLoading(true);
    try {
      const qs = new URLSearchParams({
        day: facDay,
        date: facDate,
        startTime: facStartTime,
        endTime: facEndTime,
        onlyAvailable: String(facOnlyAvailable),
        onlyMyFaculty: String(facOnlyMyFaculty),
      });
      if (facSearch.trim()) qs.set('search', facSearch.trim());
      if (facDeptId) qs.set('departmentId', facDeptId);
      if (facSubjectId) qs.set('subjectId', facSubjectId);

      const res = await apiFetch<{ results: FacultyAvailabilityResult[] }>(`/api/free-time/faculty?${qs.toString()}`);
      setFacResults(res.results || []);
    } catch {
      setFacResults([]);
    } finally {
      setFacLoading(false);
    }
  }, [facDay, facDate, facStartTime, facEndTime, facOnlyAvailable, facOnlyMyFaculty, facSearch, facDeptId, facSubjectId]);

  const fetchFreeRooms = useCallback(async () => {
    setRmLoading(true);
    try {
      const qs = new URLSearchParams({
        date: rmDate,
        startTime: rmStartTime,
        endTime: rmEndTime,
        onlyAvailable: String(rmOnlyAvailable),
      });
      if (rmBuilding) qs.set('building', rmBuilding);
      if (rmMinCapacity) qs.set('minCapacity', rmMinCapacity);
      if (rmType !== 'ALL') qs.set('roomType', rmType);

      const [roomRes, bookingList] = await Promise.all([
        apiFetch<{ results: RoomAvailabilityResult[] }>(`/api/free-time/rooms?${qs.toString()}`),
        apiFetch<RoomBookingItem[]>('/api/room-bookings'),
      ]);
      setRmResults(roomRes.results || []);
      setBookings(bookingList || []);
    } catch {
      setRmResults([]);
    } finally {
      setRmLoading(false);
    }
  }, [rmDate, rmStartTime, rmEndTime, rmBuilding, rmMinCapacity, rmType, rmOnlyAvailable]);

  useEffect(() => {
    if (viewMode === 'FREE_TIME') {
      if (finderTab === 'FACULTY') {
        void fetchFacultyAvailability();
      } else {
        void fetchFreeRooms();
      }
    }
  }, [viewMode, finderTab, fetchFacultyAvailability, fetchFreeRooms]);

  const openRoomChangeForEntry = (entry?: TimetableEntry) => {
    const target = entry || changeableEntries[0];
    if (!target) {
      showToast('No authorized scheduled classes available for room change.');
      return;
    }
    setRcEntryId(target.id);
    setRcDate(nextWeekdayIso(target.dayOfWeek));
    const alternateRoom = reference.rooms.find((r) => r.active && r.id !== target.roomId);
    setRcNewRoomId(alternateRoom?.id || 0);
    setRcReason('');
    setRcPublishNow(isAdmin || isFaculty);
    setRcValidation(null);
    setRcError(null);
    setShowRoomChangeModal(true);
  };

  const runRoomValidation = async (entryIdVal: number, newRoomVal: number, dateVal: string) => {
    if (!entryIdVal || !newRoomVal) return;
    setRcValidating(true);
    setRcError(null);
    try {
      const res = await apiFetch<{
        valid: boolean;
        conflicts: string[];
        warnings: string[];
        suggestedRooms: Array<{ id: number; roomNumber: string; building: string; capacity: number; roomType: string }>;
      }>('/api/room-changes/validate', {
        method: 'POST',
        body: JSON.stringify({ entryId: entryIdVal, newRoomId: newRoomVal, date: dateVal }),
      });
      setRcValidation(res);
    } catch (err) {
      setRcError(err instanceof Error ? err.message : 'Unable to verify room availability.');
    } finally {
      setRcValidating(false);
    }
  };

  const handleSubmitRoomChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setRcError(null);
    if (!rcEntryId || !rcNewRoomId || !rcReason.trim()) {
      setRcError('Select the class, proposed room, and enter a clear reason.');
      return;
    }
    setRcSubmitting(true);
    try {
      const res = await apiFetch<{ mode: string; message: string }>('/api/room-changes', {
        method: 'POST',
        body: JSON.stringify({
          entryId: rcEntryId,
          newRoomId: rcNewRoomId,
          date: rcDate,
          reason: rcReason.trim(),
          publishImmediately: (isAdmin || isFaculty) && rcPublishNow,
        }),
      });
      setShowRoomChangeModal(false);
      showToast(res.message || 'Room change processed.');
      onRefresh?.();
    } catch (err) {
      setRcError(err instanceof Error ? err.message : 'Room change could not be completed.');
    } finally {
      setRcSubmitting(false);
    }
  };

  const handleSendMeetingRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meetingTarget) return;
    setMeetingError(null);
    if (!meetingTopic.trim()) {
      setMeetingError('Please enter a meeting topic.');
      return;
    }
    setMeetingSubmitting(true);
    try {
      await apiFetch('/api/free-time/meeting-request', {
        method: 'POST',
        body: JSON.stringify({
          facultyId: meetingTarget.facultyId,
          date: meetingDate,
          startTime: meetingStart,
          endTime: meetingEnd,
          topic: meetingTopic.trim(),
          notes: meetingNotes.trim(),
        }),
      });
      setMeetingTarget(null);
      setMeetingTopic('');
      setMeetingNotes('');
      showToast(`Meeting request sent to ${meetingTarget.fullName}.`);
      onRefresh?.();
    } catch (err) {
      setMeetingError(err instanceof Error ? err.message : 'Failed to send meeting request.');
    } finally {
      setMeetingSubmitting(false);
    }
  };

  const handleCreateRoomBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingRoom) return;
    setBookingError(null);
    if (!bookingTitle.trim()) {
      setBookingError('Enter a short title for your reservation.');
      return;
    }
    setBookingSubmitting(true);
    try {
      await apiFetch('/api/room-bookings', {
        method: 'POST',
        body: JSON.stringify({
          roomId: bookingRoom.roomId,
          purpose: bookingPurpose,
          title: bookingTitle.trim(),
          bookingDate: rmDate,
          startTime: rmStartTime,
          endTime: rmEndTime,
          attendeeCount: bookingAttendees,
          notes: bookingNotes.trim(),
        }),
      });
      setBookingRoom(null);
      setBookingTitle('');
      setBookingNotes('');
      showToast(
        isAdmin
          ? `Room ${bookingRoom.roomNumber} reserved for ${rmDate} (${rmStartTime}–${rmEndTime}).`
          : `Booking request submitted for ${bookingRoom.roomNumber}. Pending admin confirmation.`
      );
      await fetchFreeRooms();
      onRefresh?.();
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : 'Unable to book this room.');
    } finally {
      setBookingSubmitting(false);
    }
  };

  const handleUpdateBookingStatus = async (bookingId: number, status: 'APPROVED' | 'REJECTED' | 'CANCELLED') => {
    try {
      await apiFetch(`/api/room-bookings/${bookingId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast(`Room booking marked ${status.toLowerCase()}.`);
      await fetchFreeRooms();
      onRefresh?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update booking.');
    }
  };

  const handleCopyToPersonalCalendar = async (entry: TimetableEntry) => {
    try {
      await apiFetch('/api/personal-calendar', {
        method: 'POST',
        body: JSON.stringify({
          title: `${entry.subjectCode ? `${entry.subjectCode} — ` : ''}${entry.title}`,
          description: `${entry.facultyName || 'Faculty'} · Room ${entry.roomNumber || 'TBA'}`,
          eventDate: nextWeekdayIso(entry.dayOfWeek),
          startTime: entry.startTime,
          endTime: entry.endTime,
          category: user.role === 'FACULTY' ? 'LECTURE_PREP' : 'STUDY_SESSION',
          color: '#0F294A',
          reminderMinutes: 15,
          recurrence: 'WEEKLY',
          notes: 'Copied from Official VVCE Timetable (Personal reference only).',
          sourceType: 'OFFICIAL_TIMETABLE',
          sourceId: entry.id,
        }),
      });
      showToast(`Copied "${entry.title}" to your Personal Calendar.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to copy to personal calendar.');
    }
  };

  const handleExportICS = async () => {
    try {
      const icsUrl = isStudentOrCr
        ? '/api/timetable/export.ics'
        : `/api/timetable/export.ics?sectionId=${sectionId}`;
      const icsText = await apiFetch<string>(icsUrl);
      const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vvce-timetable-sec-${currentSection?.name || 'schedule'}.ics`;
      a.click();
      URL.revokeObjectURL(url);
      globalToast.success('ICS calendar exported');
    } catch {
      globalToast.error('Unable to export .ics file');
    }
  };

  const handleExportExcel = async () => {
    try {
      const secDeptCode =
        currentSection?.departmentCode ||
        reference.departments.find((d) => d.id === currentSection?.departmentId)?.code ||
        'VVCE';
      const scopeLabel =
        viewMode === 'FACULTY'
          ? reference.faculty.find((f) => f.id === facultyId)?.fullName || 'Faculty'
          : viewMode === 'ROOM'
          ? reference.rooms.find((r) => r.id === roomId)?.roomNumber || 'Room'
          : `${secDeptCode}_Sem${currentSection?.semester || ''}_${currentSection?.name || 'Sec'}`;

      const sheet: SheetData = [
        [
          { value: 'Day', fontWeight: 'bold' },
          { value: 'Start Time', fontWeight: 'bold' },
          { value: 'End Time', fontWeight: 'bold' },
          { value: 'Subject / Activity', fontWeight: 'bold' },
          { value: 'Type', fontWeight: 'bold' },
          { value: 'Section', fontWeight: 'bold' },
          { value: 'Batch', fontWeight: 'bold' },
          { value: 'Faculty', fontWeight: 'bold' },
          { value: 'Room', fontWeight: 'bold' },
        ],
        ...filteredEntries
          .filter((e) => !e.isCancelled)
          .sort((a, b) => DAYS.indexOf(a.dayOfWeek) - DAYS.indexOf(b.dayOfWeek) || a.slotIndex - b.slotIndex)
          .map((e) => [
            { value: e.dayOfWeek },
            { value: e.startTime },
            { value: e.endTime },
            { value: e.title },
            { value: e.entryType },
            { value: `${e.departmentCode || ''} Sem ${e.semester}-${e.sectionName || ''}`.trim() },
            { value: e.labBatch || 'All' },
            { value: e.facultyName || 'TBA' },
            { value: e.roomNumber || 'TBA' },
          ]),
      ];
      const safeName = scopeLabel.replace(/[^a-zA-Z0-9_-]+/g, '_');
      const fileName = `VVCE_Timetable_${safeName}.xlsx`;
      await writeXlsxFile([{ data: sheet, sheet: 'Timetable' }]).toFile(fileName);
      globalToast.success('Timetable exported to Excel', fileName);
    } catch {
      globalToast.error('Excel export failed');
    }
  };

  const slots = activeTiming?.slots || [];

  const dailyHoursMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const wd of weekDays) {
      if (!wd.resolution.isWorking || !wd.resolution.effectiveDay) {
        map[wd.dayCode] = 0;
        continue;
      }
      const effDay = wd.resolution.effectiveDay;
      const occupied = new Set<number>();
      for (const e of filteredEntries) {
        if (e.dayOfWeek !== effDay || e.isCancelled) continue;
        for (let k = 0; k < e.durationSlots; k++) {
          occupied.add(e.slotIndex + k);
        }
      }
      map[wd.dayCode] = occupied.size;
    }
    return map;
  }, [filteredEntries, weekDays]);

  const selectedRcEntry = changeableEntries.find((e) => e.id === rcEntryId) || null;

  return (
    <div className="space-y-6">
      {/* Inline Status Toast */}
      {toast && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 flex items-center justify-between gap-3 text-xs font-medium text-emerald-900 dark:text-emerald-200">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            {toast}
          </span>
          <button type="button" onClick={() => setToast(null)} className="p-0.5 hover:opacity-75 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {activeTiming ? `${activeTiming.label} · ${activeTiming.startTime} – ${activeTiming.endTime}` : 'VVCE Academic Timetable'}
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            {viewMode === 'FREE_TIME'
              ? 'Campus Finder — Faculty, Departments & Free Rooms'
              : 'Academic Timetable & Room Coordination'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManageRoomChange && viewMode !== 'FREE_TIME' && (
            <button
              type="button"
              onClick={() => openRoomChangeForEntry()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              {isCR ? 'Request Room Change' : 'Change Classroom'}
            </button>
          )}
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('calendar')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <CalendarIcon className="w-3.5 h-3.5" />
              Personal Calendar
            </button>
          )}
          {viewMode !== 'FREE_TIME' && (
            <>
              <button
                type="button"
                onClick={() => setShowDownloadModal(true)}
                className="no-print inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download Timetable
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="no-print inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleExportICS}
            className="no-print inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            .ics
          </button>
        </div>
      </div>

      {/* View Mode Tabs & Scoped Filters */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        {initialViewMode !== 'FREE_TIME' && (
          <AnimatedTabs
            layoutId="vvce-tt-viewmode"
            active={viewMode}
            onChange={setViewMode}
            tabs={
              isStudentOrCr
                ? [
                    { id: 'WEEKLY', label: 'Weekly Grid' },
                    { id: 'DAILY', label: 'Daily View' },
                  ]
                : isFaculty
                  ? [
                      { id: 'FACULTY', label: 'My Teaching' },
                      { id: 'WEEKLY', label: 'My Sections' },
                      { id: 'DAILY', label: 'Daily View' },
                    ]
                  : [
                      { id: 'WEEKLY', label: 'Weekly Grid' },
                      { id: 'DAILY', label: 'Daily View' },
                      { id: 'FACULTY', label: 'Faculty View' },
                      { id: 'ROOM', label: 'Room Schedule' },
                      { id: 'FREE_TIME', label: 'Free-Time Finder' },
                    ]
            }
          />
        )}

        {/* Dynamic Filters */}
        {viewMode !== 'FREE_TIME' && (
          <div className="flex flex-wrap items-center gap-2">
            {/* Fixed own-class header for Students & CR */}
            {isStudentOrCr && (
              <div className="inline-flex items-center gap-2 rounded-lg border border-[#0F294A]/20 dark:border-amber-500/30 bg-[#0F294A]/5 dark:bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-[#0F294A] dark:text-amber-300">
                <span>{fixedStudentClassHeader}</span>
              </div>
            )}

            {/* Section & Lab Batch pickers hidden for Student/CR */}
            {!isStudentOrCr && (viewMode === 'WEEKLY' || viewMode === 'DAILY') && (
              <>
                <select
                  aria-label="Filter by section"
                  value={sectionId}
                  onChange={(e) => setSectionId(Number(e.target.value))}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
                >
                  {reference.sections.map((s) => {
                    const d = reference.departments.find((x) => x.id === s.departmentId);
                    return (
                      <option key={s.id} value={s.id}>
                        {d?.code} · Sem {s.semester} Sec {s.name} (Group {s.timingGroup})
                      </option>
                    );
                  })}
                </select>
                <select
                  aria-label="Filter by lab batch"
                  value={labBatch}
                  onChange={(e) => setLabBatch(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
                >
                  <option value="ALL">All Lab Batches</option>
                  <option value="B1">Batch B1</option>
                  <option value="B2">Batch B2</option>
                  <option value="B3">Batch B3</option>
                </select>
              </>
            )}

            {viewMode === 'FACULTY' && !isFaculty && (
              <select
                aria-label="Filter by faculty"
                value={facultyId}
                onChange={(e) => setFacultyId(Number(e.target.value))}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
              >
                {reference.faculty.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fullName}
                  </option>
                ))}
              </select>
            )}

            {viewMode === 'ROOM' && isAdmin && (
              <select
                aria-label="Filter by room"
                value={roomId}
                onChange={(e) => setRoomId(Number(e.target.value))}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
              >
                {reference.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.roomNumber} · {r.roomType.replace('_', ' ')} (Cap {r.capacity})
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Filter by activity type"
              value={entryTypeFilter}
              onChange={(e) => setEntryTypeFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Session Types</option>
              <option value="LECTURE">Lectures</option>
              <option value="LAB">Laboratories</option>
              <option value="TUTORIAL">Tutorials</option>
              <option value="WORKSHOP">Workshops</option>
              <option value="HACKATHON">Hackathons</option>
              <option value="SEMINAR">Seminars</option>
              <option value="EXAM">Internal Exams</option>
              <option value="SUBSTITUTION">Substitutions</option>
            </select>
          </div>
        )}
      </div>

      {/* Unassigned lab batch notice for Student / CR */}
      {isStudentOrCr && !user.labBatch && viewMode !== 'FREE_TIME' && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 flex items-center gap-2.5 text-xs font-medium text-amber-900 dark:text-amber-200">
          <FlaskConical className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>Your lab batch is not assigned. Contact your class teacher.</span>
        </div>
      )}

      {/* Week Navigator (Real Dates + Saturday Policy Status) */}
      {viewMode !== 'FREE_TIME' && (
        <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w - 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev Week
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                weekOffset === 0
                  ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              This Week
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Next Week
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <span className="ml-1 text-xs font-semibold text-slate-800 dark:text-slate-200">
              {weekRangeLabel}
            </span>
          </div>
          {saturdaySummary && (
            <span
              className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                saturdaySummary.resolution.isWorking
                  ? 'bg-teal-50 text-teal-800 border border-teal-200 dark:bg-teal-950/40 dark:text-teal-200 dark:border-teal-800'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Sat ({saturdaySummary.shortDate}):{' '}
              {saturdaySummary.resolution.badge || saturdaySummary.resolution.note || 'Non-working'}
            </span>
          )}
        </div>
      )}

      {/* Conflict Banner if any */}
      {isAdmin && conflicts.length > 0 && viewMode !== 'FREE_TIME' && (
        <div className="no-print rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 flex items-start justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">{conflicts.length} scheduling conflict(s) detected:</span>{' '}
              {conflicts[0].message}
            </div>
          </div>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('conflicts')}
              className="shrink-0 font-semibold underline cursor-pointer"
            >
              Resolve Now
            </button>
          )}
        </div>
      )}

      {/* Active Holidays / Exam Weeks & Approved Room Bookings Banner */}
      {viewMode !== 'FREE_TIME' && (calendarBlocks.length > 0 || approvedBookings.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {calendarBlocks.length > 0 && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20 px-4 py-3 text-xs space-y-1">
              <div className="font-bold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                <CalendarOff className="w-3.5 h-3.5" />
                Blocked Dates (Holidays &amp; Exam Weeks)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {calendarBlocks.slice(0, 4).map((b) => (
                  <span
                    key={b.id}
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-900 dark:text-rose-200"
                  >
                    {b.title} ({b.startDate}
                    {b.endDate !== b.startDate ? ` → ${b.endDate}` : ''})
                  </span>
                ))}
              </div>
            </div>
          )}
          {approvedBookings.length > 0 && (
            <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-950/20 px-4 py-3 text-xs space-y-1">
              <div className="font-bold text-sky-900 dark:text-sky-300 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5" />
                Approved Room Bookings on Schedule ({approvedBookings.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {approvedBookings.slice(0, 4).map((b) => (
                  <span
                    key={b.id}
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 text-[11px] text-sky-900 dark:text-sky-200"
                  >
                    {b.roomNumber}: {b.title} ({b.bookingDate} {b.startTime}–{b.endTime})
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ======================================================================== */}
      {/* UPGRADED FREE-TIME FINDER: MODE A (FIND FACULTY) & MODE B (FREE ROOMS)   */}
      {/* ======================================================================== */}
      {viewMode === 'FREE_TIME' && (
        <div className="space-y-5">
          {/* Dual-Mode Switcher with sliding pill */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <AnimatedTabs
              layoutId="vvce-freetime-dual"
              active={finderTab}
              onChange={setFinderTab}
              tabs={[
                { id: 'FACULTY', label: 'Find Faculty', icon: UserCheck },
                { id: 'DEPARTMENTS', label: 'Find Department & Blocks', icon: MapPin },
                { id: 'ROOMS', label: 'Find Free Rooms', icon: Building2 },
              ]}
            />
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {finderTab === 'FACULTY'
                ? 'Availability is derived from live VVCE timetables. Open any faculty profile or send a meeting request.'
                : finderTab === 'DEPARTMENTS'
                ? 'Locate VVCE departments, office rooms, and official campus blocks (A, B, C, D & M-Block).'
                : 'Checked against official timetables, campus events, room reservations, and maintenance flags.'}
            </p>
          </div>

          {/* MODE A: FIND FACULTY */}
          {finderTab === 'FACULTY' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {(user.role === 'STUDENT' || user.role === 'CR') && (
                      <button
                        type="button"
                        onClick={() => setFacOnlyMyFaculty((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold border transition-colors cursor-pointer ${
                          facOnlyMyFaculty
                            ? 'bg-[#0F294A] border-[#0F294A] text-white dark:bg-amber-500 dark:border-amber-500 dark:text-slate-950'
                            : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        Find My Subject Faculty
                      </button>
                    )}
                    <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={facOnlyAvailable}
                        onChange={(e) => setFacOnlyAvailable(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Currently available (Free)
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchFacultyAvailability()}
                    disabled={facLoading}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white px-4 py-2 text-xs font-semibold cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    {facLoading ? 'Checking...' : 'Search Faculty'}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                  <div className="lg:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Faculty Name or Keyword
                    </label>
                    <input
                      type="text"
                      value={facSearch}
                      onChange={(e) => setFacSearch(e.target.value)}
                      placeholder="Search by faculty name or subject..."
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Department</label>
                    <select
                      value={facDeptId}
                      onChange={(e) => setFacDeptId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="">All Departments</option>
                      {reference.departments.map((d) => (
                        <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Subject</label>
                    <select
                      value={facSubjectId}
                      onChange={(e) => setFacSubjectId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="">All Subjects</option>
                      {reference.subjects.map((s) => (
                        <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Day &amp; Date</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        value={facDay}
                        onChange={(e) => setFacDay(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs text-slate-900 dark:text-white"
                      >
                        {DAYS.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                      <input
                        type="date"
                        value={facDate}
                        onChange={(e) => {
                          setFacDate(e.target.value);
                          const dt = new Date(`${e.target.value}T00:00:00`);
                          const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                          const dCode = map[dt.getDay()];
                          if (dCode && dCode !== 'SUN') setFacDay(dCode);
                        }}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-1.5 py-2 text-[11px] text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Time Window</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="time"
                        value={facStartTime}
                        onChange={(e) => setFacStartTime(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs font-mono text-slate-900 dark:text-white"
                      />
                      <input
                        type="time"
                        value={facEndTime}
                        onChange={(e) => setFacEndTime(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Faculty Results Grid */}
              {facResults.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  {facLoading ? 'Checking faculty schedules...' : 'No faculty members match the selected filters.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {facResults.map((fac) => {
                    const statusStyle =
                      fac.status === 'FREE'
                        ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800'
                        : fac.status === 'IN_CLASS'
                        ? 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800'
                        : fac.status === 'BUSY'
                        ? 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800'
                        : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700';

                    return (
                      <div
                        key={fac.facultyId}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 flex flex-col justify-between gap-4"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                                {fac.fullName}
                              </h3>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                {fac.designation} · {fac.departmentCode}
                                {fac.teachesMySection ? ' · Teaches Your Section' : ''}
                              </p>
                            </div>
                            <span className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold shrink-0 ${statusStyle}`}>
                              {fac.status === 'FREE'
                                ? 'Free'
                                : fac.status === 'IN_CLASS'
                                ? 'In Class'
                                : fac.status === 'BUSY'
                                ? 'Busy'
                                : 'Availability unknown'}
                            </span>
                          </div>

                          {fac.currentActivity && (
                            <p className="mt-2.5 text-xs text-slate-600 dark:text-slate-300">
                              {fac.currentActivity}
                            </p>
                          )}

                          <div className="mt-3 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                            {fac.subjectsHandled.length > 0 && (
                              <p>
                                <span className="font-semibold text-slate-800 dark:text-slate-200">Subjects:</span>{' '}
                                {fac.subjectsHandled.slice(0, 3).join(', ')}
                                {fac.subjectsHandled.length > 3 ? ` +${fac.subjectsHandled.length - 3} more` : ''}
                              </p>
                            )}
                            {fac.location && (
                              <p className="inline-flex items-center gap-1.5">
                                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span>{fac.location}</span>
                              </p>
                            )}
                            {fac.nextClass && (
                              <p className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 block">
                                <Clock className="w-3.5 h-3.5 shrink-0 inline mr-1" />
                                Next class: {fac.nextClass.title} ({fac.nextClass.startTime}–{fac.nextClass.endTime}, Room {fac.nextClass.roomNumber})
                              </p>
                            )}
                          </div>

                          {fac.availableTimeSlots.length > 0 && (
                            <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                                Unscheduled Slots ({facDay})
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {fac.availableTimeSlots.map((slot) => (
                                  <span
                                    key={slot.label}
                                    className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-300"
                                  >
                                    {slot.label}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-400 leading-tight">
                            No scheduled class does not guarantee meeting availability.
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            {onOpenFaculty && (
                              <button
                                type="button"
                                onClick={() => onOpenFaculty(fac.facultyId)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer"
                              >
                                View Profile
                                <ArrowRight className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setMeetingTarget(fac);
                                setMeetingDate(facDate);
                                setMeetingStart(fac.availableTimeSlots[0]?.startTime || facStartTime);
                                setMeetingEnd(fac.availableTimeSlots[0]?.endTime || facEndTime);
                                setMeetingTopic('');
                                setMeetingNotes('');
                                setMeetingError(null);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400 hover:bg-[#0F294A] hover:text-white dark:hover:bg-amber-500 dark:hover:text-slate-950 px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
                            >
                              <Send className="w-3.5 h-3.5" />
                              Request Meeting
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* MODE B: FIND DEPARTMENT & VVCE CAMPUS BLOCK LOCATOR */}
          {finderTab === 'DEPARTMENTS' && (
            <div className="space-y-5">
              {/* Search Departments */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                      VVCE Campus Block Directory &amp; Department Finder
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Click any campus block to highlight its departments, or click a department card to view faculty and details.
                    </p>
                  </div>
                  <div className="relative w-full sm:w-72">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={deptFinderSearch}
                      onChange={(e) => setDeptFinderSearch(e.target.value)}
                      placeholder="Search CSE, AIML, ECE, M-Block..."
                      className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                {/* VVCE Campus Block Locator Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  {(directoryData?.blocks || []).map((blk) => {
                    const isSelected = activeBlockHighlight === blk.blockName;
                    return (
                      <button
                        key={blk.blockName}
                        type="button"
                        onClick={() =>
                          setActiveBlockHighlight((prev) => (prev === blk.blockName ? null : blk.blockName))
                        }
                        className={`text-left rounded-xl border p-3.5 transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#0F294A] dark:text-amber-400">
                            {blk.blockName}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {blk.departments.length} dept(s)
                          </span>
                        </div>
                        <div className="mt-2 space-y-1">
                          {blk.departments.length === 0 ? (
                            <p className="text-[11px] text-slate-400">No departments listed</p>
                          ) : (
                            blk.departments.map((d) => (
                              <p
                                key={d.id}
                                className="text-[11px] text-slate-700 dark:text-slate-300 truncate"
                                title={d.name}
                              >
                                <span className="font-mono font-semibold">{d.code}</span> · {d.name}
                              </p>
                            ))
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Matching Department Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {(directoryData?.departments ||
                  reference.departments.map((d) => ({
                    id: d.id,
                    code: d.code,
                    name: d.name,
                    building: d.building,
                    hodName: d.hodName,
                    officeRoom: d.officeRoom || null,
                    facultyCount: reference.faculty.filter((f) => f.departmentId === d.id).length,
                  })))
                  .filter((d) => {
                    if (activeBlockHighlight && d.building !== activeBlockHighlight) return false;
                    const q = deptFinderSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      d.name.toLowerCase().includes(q) ||
                      d.code.toLowerCase().includes(q) ||
                      d.building.toLowerCase().includes(q) ||
                      (d.hodName || '').toLowerCase().includes(q)
                    );
                  })
                  .map((dept) => (
                    <button
                      key={dept.id}
                      type="button"
                      onClick={() => onOpenDepartment?.(dept.id)}
                      className="group text-left rounded-xl border border-slate-200 dark:border-slate-800 hover:border-[#0F294A] dark:hover:border-amber-500 bg-white dark:bg-[#111C2E] p-4 flex flex-col justify-between gap-3 transition-colors cursor-pointer"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-bold text-[#0F294A] dark:text-amber-400">
                            {dept.code}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                            <MapPin className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            {dept.building}
                          </span>
                        </div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-[#0F294A] dark:group-hover:text-amber-400">
                          {dept.name}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          HOD: {dept.hodName || 'Not Available'}
                          {dept.officeRoom ? ` · Office ${dept.officeRoom}` : ''}
                        </p>
                      </div>
                      <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                        <span className="font-mono text-slate-500">{dept.facultyCount} Faculty</span>
                        <span className="inline-flex items-center gap-1 font-semibold text-[#0F294A] dark:text-amber-400">
                          Open Department
                          <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                      </div>
                    </button>
                  ))}
              </div>
            </div>
          )}

          {/* MODE B: FIND FREE ROOMS + BOOKINGS */}
          {finderTab === 'ROOMS' && (
            <div className="space-y-5">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Date</label>
                    <input
                      type="date"
                      value={rmDate}
                      onChange={(e) => setRmDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Start – End Time</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="time"
                        value={rmStartTime}
                        onChange={(e) => setRmStartTime(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs font-mono text-slate-900 dark:text-white"
                      />
                      <input
                        type="time"
                        value={rmEndTime}
                        onChange={(e) => setRmEndTime(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Building</label>
                    <select
                      value={rmBuilding}
                      onChange={(e) => setRmBuilding(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="">All Campus Blocks</option>
                      {buildings.map((b) => (
                        <option key={b} value={b}>{b}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Room Type</label>
                    <select
                      value={rmType}
                      onChange={(e) => setRmType(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="ALL">All Types</option>
                      <option value="STUDY_ROOM">Study Room</option>
                      <option value="CLASSROOM">Classroom</option>
                      <option value="COMPUTER_LAB">Computer Lab</option>
                      <option value="SEMINAR_HALL">Seminar Hall</option>
                      <option value="AUDITORIUM">Auditorium</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Min Capacity</label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={rmMinCapacity}
                      onChange={(e) => setRmMinCapacity(e.target.value)}
                      placeholder="e.g. 20"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void fetchFreeRooms()}
                      disabled={rmLoading}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white px-4 py-2 text-xs font-semibold cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5" />
                      {rmLoading ? 'Checking...' : 'Check Rooms'}
                    </button>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rmOnlyAvailable}
                      onChange={(e) => setRmOnlyAvailable(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Show only currently available rooms
                  </label>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('study_rooms')}
                      className="text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer text-left sm:text-right"
                    >
                      Library full? Open Free Study Rooms (exam-hall aware) →
                    </button>
                  )}
                </div>
              </div>

              {/* Room Results Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {rmResults.map((rm) => {
                  const isFree = rm.status === 'AVAILABLE';
                  const statusColor = isFree
                    ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
                    : rm.status === 'UNVERIFIED'
                    ? 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                    : 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800';

                  return (
                    <div
                      key={rm.roomId}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h3 className="text-sm font-bold text-slate-900 dark:text-white">{rm.roomNumber}</h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {rm.building} · {rm.floor}
                            </p>
                          </div>
                          <span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold shrink-0 ${statusColor}`}>
                            {rm.statusLabel}
                          </span>
                        </div>

                        <div className="mt-3 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                          <p className="font-mono tabular-nums text-[11px]">
                            {rm.roomType.replace(/_/g, ' ')} · Capacity {rm.capacity} · Window {rm.availableTime}
                          </p>
                          {rm.currentConflict && (
                            <p className="text-rose-600 dark:text-rose-400 text-[11px]">{rm.currentConflict}</p>
                          )}
                          {rm.nextBooking && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Next scheduled: {rm.nextBooking.label} ({rm.nextBooking.startTime}–{rm.nextBooking.endTime})
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-400">
                          {isFree ? 'Ready for study or project use' : 'Unavailable for booking'}
                        </span>
                        {isFree && (
                          <button
                            type="button"
                            onClick={() => {
                              setBookingRoom(rm);
                              setBookingTitle('');
                              setBookingPurpose('GROUP_STUDY');
                              setBookingAttendees(Math.min(8, rm.capacity));
                              setBookingNotes('');
                              setBookingError(null);
                            }}
                            className="rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white px-3 py-1.5 text-xs font-semibold cursor-pointer"
                          >
                            Book Room
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Active Room Bookings Table */}
              {bookings.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {isAdmin ? 'Campus Room Reservations & Approvals' : 'My Room Booking Requests'}
                    </h2>
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{bookings.length} record(s)</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="py-2.5 px-4 font-semibold">Room</th>
                          <th className="py-2.5 px-4 font-semibold">Title &amp; Purpose</th>
                          <th className="py-2.5 px-4 font-semibold">Date &amp; Time</th>
                          {isAdmin && <th className="py-2.5 px-4 font-semibold">Requester</th>}
                          <th className="py-2.5 px-4 font-semibold">Status</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {bookings.slice(0, 12).map((b) => (
                          <tr key={b.id}>
                            <td className="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                              {b.roomNumber}
                              <span className="block text-[11px] font-normal text-slate-400">{b.building}</span>
                            </td>
                            <td className="py-3 px-4">
                              <span className="font-medium text-slate-800 dark:text-slate-200">{b.title}</span>
                              <span className="block text-[11px] text-slate-400">
                                {b.purpose.replace(/_/g, ' ')} · {b.attendeeCount} attendees
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                              {b.bookingDate}
                              <span className="block text-[11px] text-slate-400">{b.startTime}–{b.endTime}</span>
                            </td>
                            {isAdmin && (
                              <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                                {b.requesterName}
                                {b.requesterPrn ? <span className="block font-mono text-[10px] text-slate-400">{b.requesterPrn}</span> : null}
                              </td>
                            )}
                            <td className="py-3 px-4">
                              <span
                                className={`font-semibold text-[11px] ${
                                  b.status === 'APPROVED'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : b.status === 'REJECTED' || b.status === 'CANCELLED'
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {b.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                              {isAdmin && b.status === 'PENDING' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleUpdateBookingStatus(b.id, 'APPROVED')}
                                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleUpdateBookingStatus(b.id, 'REJECTED')}
                                    className="px-2.5 py-1 rounded border border-rose-300 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                              {(b.requesterId === user.id || isAdmin) && (b.status === 'PENDING' || b.status === 'APPROVED') && (
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateBookingStatus(b.id, 'CANCELLED')}
                                  className="px-2 py-1 rounded text-slate-500 hover:text-rose-600 text-[11px] font-medium cursor-pointer"
                                >
                                  Cancel
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* CLEAR STUDENT MISSING ASSIGNMENT / UNPUBLISHED TIMETABLE MESSAGE */}
      {isStudentOrCr && (viewMode === 'WEEKLY' || viewMode === 'DAILY') && (studentMissingMessage || filteredEntries.length === 0) && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <p className="font-bold text-amber-900 dark:text-amber-200">
              {studentMissingMessage ? 'Timetable Pending Assignment' : 'No Timetable Published Yet'}
            </p>
            <p className="text-amber-800 dark:text-amber-300">
              {studentMissingMessage ||
                `No classes have been published yet for ${fixedStudentClassHeader}. No other section's timetable will be shown.`}
            </p>
          </div>
        </div>
      )}

      {/* DAILY VIEW (Week-Aware + Enriched Lab Cards) */}
      {viewMode === 'DAILY' && !studentMissingMessage && (() => {
        const activeWeekDay =
          weekDays.find((wd) => wd.dayCode === selectedDay) ||
          visibleWeekDays[0] ||
          weekDays[0];
        const effDay = activeWeekDay?.resolution.effectiveDay;
        const isWorkingDay = Boolean(activeWeekDay?.resolution.isWorking && effDay);

        return (
          <div className="space-y-4">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {weekDays.map((wd) => (
                <button
                  key={wd.dayCode}
                  type="button"
                  onClick={() => setSelectedDay(wd.dayCode)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
                    selectedDay === wd.dayCode
                      ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                      : 'bg-white dark:bg-[#111C2E] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span>{wd.dayCode}</span>
                  <span className="opacity-75 font-mono text-[10px]">{wd.shortDate}</span>
                  {wd.resolution.badge && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold">
                      {wd.resolution.badge}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {!isWorkingDay ? (
              <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/20 p-8 text-center space-y-1.5">
                <CalendarOff className="w-6 h-6 mx-auto text-amber-600 dark:text-amber-400" />
                <p className="text-sm font-bold text-slate-900 dark:text-white">
                  {activeWeekDay?.resolution.badge || activeWeekDay?.resolution.note || 'Non-Working Day'}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {activeWeekDay?.shortDate} ({activeWeekDay?.dayCode}) — No regular classes scheduled.
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] divide-y divide-slate-100 dark:divide-slate-800">
                {activeWeekDay?.resolution.badge && (
                  <div className="px-5 py-2.5 bg-teal-50/70 dark:bg-teal-950/30 text-xs font-semibold text-teal-800 dark:text-teal-200 flex items-center justify-between">
                    <span>
                      {activeWeekDay.resolution.badge}
                      {activeWeekDay.resolution.note ? ` · ${activeWeekDay.resolution.note}` : ''}
                    </span>
                    <span className="font-mono text-[11px]">{activeWeekDay.shortDate}</span>
                  </div>
                )}
                {slots.map((slot) => {
                  if (slot.isBreak) {
                    return (
                      <div key={slot.index} className="px-5 py-3 bg-slate-50/90 dark:bg-slate-900/50 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-medium">{slot.label}</span>
                        <span className="font-mono tabular-nums">{slot.startTime} – {slot.endTime}</span>
                      </div>
                    );
                  }
                  const startingEntries = filteredEntries
                    .filter((e) => e.dayOfWeek === effDay && e.slotIndex === slot.index)
                    .sort((a, b) => (a.labBatch || '').localeCompare(b.labBatch || ''));
                  const continuingEntries = filteredEntries.filter(
                    (e) =>
                      e.dayOfWeek === effDay &&
                      e.slotIndex < slot.index &&
                      e.slotIndex + e.durationSlots > slot.index
                  );
                  return (
                    <div key={slot.index} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-3">
                      <div className="w-32 shrink-0">
                        <p className="font-mono tabular-nums text-xs font-semibold text-slate-700 dark:text-slate-300">
                          {slot.startTime} – {slot.endTime}
                        </p>
                        <p className="text-[11px] text-slate-400">{slot.label}</p>
                      </div>
                      <div className="flex-1 space-y-2">
                        {startingEntries.length === 0 && continuingEntries.length === 0 ? (
                          <p className="text-xs text-slate-400">Free Period</p>
                        ) : startingEntries.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-sky-200 dark:border-sky-800/60 bg-sky-50/40 dark:bg-sky-950/20 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                            {continuingEntries.map((ce) => (
                              <p key={ce.id}>
                                <span className="font-semibold text-sky-800 dark:text-sky-300">Continued:</span> {ce.title}
                                {ce.labBatch ? ` (Batch ${ce.labBatch})` : ''} · {ce.startTime}–{ce.endTime} · Room {ce.roomNumber}
                              </p>
                            ))}
                          </div>
                        ) : (
                          startingEntries.map((e) => {
                            const canEditThisEntry =
                              isAdmin ||
                              (isFaculty && myFaculty && e.facultyId === myFaculty.id) ||
                              (isCR && user.sectionId === e.sectionId);
                            const isLab = e.entryType === 'LAB';
                            return (
                              <div
                                key={e.id}
                                className={`rounded-lg border p-3 ${ENTRY_TYPE_STYLES[e.entryType] || ENTRY_TYPE_STYLES.LECTURE}`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p className={`text-sm font-semibold ${e.isCancelled ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'}`}>
                                      {e.subjectCode && (
                                        <span className="font-mono text-xs text-[#0F294A] dark:text-amber-400 mr-1.5">
                                          {e.subjectCode}
                                        </span>
                                      )}
                                      {e.title}
                                    </p>
                                    {e.labBatch && (
                                      <span className="rounded bg-sky-100 dark:bg-sky-900/70 px-1.5 py-0.5 text-[10px] font-bold text-sky-800 dark:text-sky-200">
                                        Batch {e.labBatch}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyToPersonalCalendar(e)}
                                      title="Add to Personal Calendar"
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-[#0F294A] dark:hover:text-amber-400 cursor-pointer"
                                    >
                                      <CalendarPlus className="w-3.5 h-3.5" />
                                      Add to Personal
                                    </button>
                                    {canEditThisEntry && !e.isCancelled && (
                                      <button
                                        type="button"
                                        onClick={() => openRoomChangeForEntry(e)}
                                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                                      >
                                        <ArrowLeftRight className="w-3 h-3" />
                                        {isCR ? 'Request Room' : 'Change Room'}
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                                  {isLab ? `Lab Room ${e.roomNumber}` : `Room ${e.roomNumber}`}
                                  {e.roomBuilding ? ` (${e.roomBuilding})` : ''}
                                  {e.durationSlots > 1 ? ` · ${e.durationSlots} hrs (${e.startTime}–${e.endTime})` : ''}
                                </p>
                                {isLab && e.labInstructors && e.labInstructors.length > 0 ? (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 dark:text-slate-300">
                                    {e.labInstructors.map((inst) => (
                                      <span key={`${inst.facultyId}-${inst.role}`} className="inline-flex items-center gap-1">
                                        <span className="font-semibold">
                                          {inst.role}:
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onOpenFaculty
                                              ? onOpenFaculty(inst.facultyId)
                                              : onNavigate?.('faculty_rooms')
                                          }
                                          className="text-[#0F294A] dark:text-amber-400 hover:underline font-medium cursor-pointer"
                                        >
                                          {inst.fullName}
                                          {inst.cabin ? ` (${inst.cabin})` : ' · Cabin'}
                                        </button>
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                                    {e.facultyName}
                                    {e.facultyId && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenFaculty
                                            ? onOpenFaculty(e.facultyId!)
                                            : onNavigate?.('faculty_rooms')
                                        }
                                        className="ml-2 text-[#0F294A] dark:text-amber-400 hover:underline font-medium cursor-pointer"
                                      >
                                        {e.facultyCabin ? `Cabin ${e.facultyCabin}` : 'Cabin & Contact'}
                                      </button>
                                    )}
                                  </p>
                                )}
                                {e.substitutionReason && (
                                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{e.substitutionReason}</p>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* WEEKLY / FACULTY / ROOM MATRIX GRID (Week-Aware; Saturday shown ONLY when working) */}
      {!(isStudentOrCr && studentMissingMessage) && (viewMode === 'WEEKLY' || viewMode === 'FACULTY' || viewMode === 'ROOM') && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              {viewMode === 'WEEKLY' && isStudentOrCr
                ? `${fixedStudentClassHeader}${currentSection ? ` · Group ${currentSection.timingGroup}` : ''}`
                : viewMode === 'WEEKLY' && currentSection
                  ? `${reference.departments.find((d) => d.id === currentSection.departmentId)?.code || ''} · Sem ${currentSection.semester} Section ${currentSection.name} · Group ${currentSection.timingGroup}`
                  : viewMode === 'FACULTY'
                    ? `Faculty Timetable · ${reference.faculty.find((f) => f.id === facultyId)?.fullName || ''}`
                    : `Room Schedule · ${reference.rooms.find((r) => r.id === roomId)?.roomNumber || ''}`}
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <span>Lecture</span>
              <span>·</span>
              <span>2-hr Lab</span>
              <span>·</span>
              <span>Tutorial</span>
              <span>·</span>
              <span>Workshop / Event</span>
              <span>·</span>
              <span>Exam</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
                  <th className="py-3 px-4 text-xs font-semibold text-slate-600 dark:text-slate-300 w-36">
                    Time Slot
                  </th>
                  {visibleWeekDays.map((wd) => (
                    <th key={wd.dayCode} className="py-2.5 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 border-l border-slate-200/70 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          {wd.dayCode}{' '}
                          <span className="font-mono text-[10px] font-normal text-slate-400">
                            {wd.shortDate}
                          </span>
                        </span>
                        <span className="font-mono text-[10px] font-medium text-slate-400">
                          {dailyHoursMap[wd.dayCode] || 0}h
                        </span>
                      </div>
                      {wd.resolution.badge && (
                        <div
                          className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            wd.resolution.isWorking
                              ? 'bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-200'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200'
                          }`}
                        >
                          {wd.resolution.badge}
                        </div>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                {slots.map((slot, slotPos) => {
                  if (slot.isBreak) {
                    return (
                      <tr key={slot.index} className="bg-slate-50/90 dark:bg-slate-900/50">
                        <td className="py-2 px-4 font-mono tabular-nums text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          {slot.startTime}–{slot.endTime}
                        </td>
                        <td
                          colSpan={visibleWeekDays.length}
                          className="py-2 px-4 text-center text-xs font-medium text-slate-500 dark:text-slate-400 border-l border-slate-200/70 dark:border-slate-800"
                        >
                          {slot.label} (Protected VVCE Group {activeTiming?.groupName} Break)
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={slot.index} className="align-top">
                      <td className="py-3 px-4 bg-slate-50/40 dark:bg-slate-900/20">
                        <p className="font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
                          {slot.startTime}–{slot.endTime}
                        </p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{slot.label}</p>
                      </td>
                      {visibleWeekDays.map((wd) => {
                        if (!wd.resolution.isWorking || !wd.resolution.effectiveDay) {
                          return (
                            <td
                              key={wd.dayCode}
                              className="p-2 border-l border-slate-200/70 dark:border-slate-800 bg-amber-50/30 dark:bg-amber-950/10 text-center align-middle"
                            >
                              {slotPos === 0 ? (
                                <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                  {wd.resolution.badge || wd.resolution.note || 'Holiday'}
                                </span>
                              ) : (
                                <span className="text-[10px] text-slate-300 dark:text-slate-700">—</span>
                              )}
                            </td>
                          );
                        }

                        const effDay = wd.resolution.effectiveDay;
                        const coveredByEarlier = filteredEntries.some(
                          (e) =>
                            e.dayOfWeek === effDay &&
                            e.slotIndex < slot.index &&
                            e.slotIndex + computeSafeRowSpan(e.slotIndex, e.durationSlots, slots) > slot.index
                        );
                        if (coveredByEarlier) {
                          return null;
                        }

                        const cellEntries = filteredEntries
                          .filter((e) => e.dayOfWeek === effDay && e.slotIndex === slot.index)
                          .sort((a, b) => (a.labBatch || '').localeCompare(b.labBatch || ''));

                        const span =
                          cellEntries.length > 0
                            ? Math.max(
                                1,
                                ...cellEntries.map((e) => computeSafeRowSpan(slot.index, e.durationSlots, slots))
                              )
                            : 1;

                        return (
                          <td
                            key={wd.dayCode}
                            rowSpan={span}
                            className={`p-2 border-l border-slate-200/70 dark:border-slate-800 min-w-[146px] ${
                              span > 1 ? 'align-middle' : 'align-top'
                            }`}
                          >
                            {cellEntries.length === 0 ? (
                              <span className="block py-3 text-center text-[11px] text-slate-300 dark:text-slate-700">—</span>
                            ) : (
                              <div className="space-y-1.5">
                                {cellEntries.map((e) => {
                                  const canEditThisEntry =
                                    isAdmin ||
                                    (isFaculty && myFaculty && e.facultyId === myFaculty.id) ||
                                    (isCR && user.sectionId === e.sectionId);
                                  const isLab = e.entryType === 'LAB';
                                  return (
                                    <div
                                      key={e.id}
                                      className={`group rounded-lg border p-2.5 text-xs ${ENTRY_TYPE_STYLES[e.entryType] || ENTRY_TYPE_STYLES.LECTURE}`}
                                    >
                                      <div className="flex items-center justify-between gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400 mb-0.5">
                                        <span className="font-semibold text-[#0F294A] dark:text-amber-400 truncate">
                                          {e.subjectCode || e.entryType.replace('_', ' ')}
                                        </span>
                                        <span className="inline-flex items-center gap-1 shrink-0">
                                          {e.labBatch && (
                                            <span className="px-1.5 py-0.2 rounded bg-sky-100 dark:bg-sky-900/70 text-sky-800 dark:text-sky-200 font-semibold">
                                              Batch {e.labBatch}
                                            </span>
                                          )}
                                          {e.isLocked && <Lock className="w-3 h-3 text-slate-400" />}
                                        </span>
                                      </div>
                                      <p className={`font-semibold leading-snug ${e.isCancelled ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'}`}>
                                        {e.title}
                                      </p>
                                      {isLab && e.labInstructors && e.labInstructors.length > 0 ? (
                                        <div className="mt-1 space-y-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                                          {e.labInstructors.map((inst) => (
                                            <div key={`${inst.facultyId}-${inst.role}`} className="flex items-center justify-between gap-1 truncate">
                                              <span className="truncate">
                                                <strong className="font-semibold">
                                                  {inst.role === 'Lab In-Charge' ? 'In-Charge:' : 'Inst:'}
                                                </strong>{' '}
                                                {inst.fullName}
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  onOpenFaculty
                                                    ? onOpenFaculty(inst.facultyId)
                                                    : onNavigate?.('faculty_rooms')
                                                }
                                                className="shrink-0 text-[#0F294A] dark:text-amber-400 hover:underline font-medium cursor-pointer"
                                                title="View cabin & contact"
                                              >
                                                {inst.cabin || 'Cabin'}
                                              </button>
                                            </div>
                                          ))}
                                        </div>
                                      ) : (
                                        <div className="mt-1 flex items-center justify-between gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                                          <span className="truncate">{e.facultyName}</span>
                                          {isLab && e.facultyId && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                onOpenFaculty
                                                  ? onOpenFaculty(e.facultyId!)
                                                  : onNavigate?.('faculty_rooms')
                                              }
                                              className="shrink-0 text-[10px] text-[#0F294A] dark:text-amber-400 hover:underline font-medium cursor-pointer"
                                            >
                                              {e.facultyCabin || 'Cabin'}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                      <div className="mt-1 flex items-center justify-between gap-1 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                        <span>{isLab ? `Lab ${e.roomNumber}` : `Room ${e.roomNumber}`}</span>
                                        <span>
                                          {e.durationSlots > 1
                                            ? `${e.startTime}–${e.endTime} (${e.durationSlots}h)`
                                            : e.entryType.replace('_', ' ')}
                                        </span>
                                      </div>
                                      {e.substitutionReason && (
                                        <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-400 line-clamp-2">
                                          {e.substitutionReason}
                                        </p>
                                      )}
                                      {viewMode !== 'WEEKLY' && (
                                        <p className="mt-1 text-[10px] text-[#0F294A] dark:text-amber-400 font-semibold">
                                          {e.departmentCode} Sem {e.semester}-{e.sectionName}
                                        </p>
                                      )}
                                      <div className="mt-1.5 pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 flex items-center justify-between gap-1 opacity-80 group-hover:opacity-100">
                                        <button
                                          type="button"
                                          onClick={() => void handleCopyToPersonalCalendar(e)}
                                          className="text-[10px] font-medium text-slate-500 hover:text-[#0F294A] dark:hover:text-amber-400 cursor-pointer"
                                          title="Copy to Personal Calendar"
                                        >
                                          + Personal
                                        </button>
                                        {canEditThisEntry && !e.isCancelled && (
                                          <button
                                            type="button"
                                            onClick={() => openRoomChangeForEntry(e)}
                                            className="text-[10px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                                          >
                                            {isCR ? 'Room Req' : 'Change Room'}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Integrated Upcoming Events Overlay Strip */}
      {events.length > 0 && viewMode !== 'FREE_TIME' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5">
          <div className="flex items-center gap-2 mb-3">
            <CalendarIcon className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Calendar-Integrated Campus Events &amp; Deadlines
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {events.filter((e) => e.showOnTimetable).slice(0, 3).map((ev) => (
              <div key={ev.id} className="rounded-lg border border-slate-200/80 dark:border-slate-800 p-3.5">
                <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  {ev.category.replace('_', ' ')} · {ev.eventDate} · {ev.startTime}
                </p>
                <p className="mt-1 text-xs font-semibold text-slate-900 dark:text-white line-clamp-1">{ev.title}</p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">{ev.venue}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ======================================================================== */}
      {/* MODAL 1: FACULTY MEETING REQUEST                                         */}
      {/* ======================================================================== */}
      {meetingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Request Faculty Meeting</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  To: {meetingTarget.fullName} ({meetingTarget.departmentCode})
                </p>
              </div>
              <button type="button" onClick={() => setMeetingTarget(null)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSendMeetingRequest} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Topic / Purpose</label>
                <input
                  type="text"
                  required
                  value={meetingTopic}
                  onChange={(e) => setMeetingTopic(e.target.value)}
                  placeholder="e.g. Project review or subject doubt clarification"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={meetingDate}
                    onChange={(e) => setMeetingDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Start</label>
                  <input
                    type="time"
                    required
                    value={meetingStart}
                    onChange={(e) => setMeetingStart(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">End</label>
                  <input
                    type="time"
                    required
                    value={meetingEnd}
                    onChange={(e) => setMeetingEnd(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-2 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Additional Notes</label>
                <textarea
                  rows={3}
                  value={meetingNotes}
                  onChange={(e) => setMeetingNotes(e.target.value)}
                  placeholder="Optional context for the faculty member..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              {meetingError && <p className="text-xs text-rose-600 dark:text-rose-400">{meetingError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setMeetingTarget(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={meetingSubmitting}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {meetingSubmitting ? 'Sending...' : 'Send Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================================== */}
      {/* MODAL 2: BOOK FREE ROOM                                                  */}
      {/* ======================================================================== */}
      {bookingRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Reserve {bookingRoom.roomNumber}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {bookingRoom.building} · {rmDate} · {rmStartTime}–{rmEndTime} (Cap {bookingRoom.capacity})
                </p>
              </div>
              <button type="button" onClick={() => setBookingRoom(null)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateRoomBooking} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Purpose</label>
                <select
                  value={bookingPurpose}
                  onChange={(e) => setBookingPurpose(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  {BOOKING_PURPOSES.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Session Title</label>
                <input
                  type="text"
                  required
                  value={bookingTitle}
                  onChange={(e) => setBookingTitle(e.target.value)}
                  placeholder="e.g. SIH Hackathon Team Brainstorming"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Expected Attendees (Max {bookingRoom.capacity})
                </label>
                <input
                  type="number"
                  min={1}
                  max={bookingRoom.capacity}
                  value={bookingAttendees}
                  onChange={(e) => setBookingAttendees(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={bookingNotes}
                  onChange={(e) => setBookingNotes(e.target.value)}
                  placeholder="Any special requirements..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              {bookingError && <p className="text-xs text-rose-600 dark:text-rose-400">{bookingError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBookingRoom(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bookingSubmitting}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {bookingSubmitting ? 'Submitting...' : isAdmin ? 'Confirm Reservation' : 'Request Booking'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================================== */}
      {/* MODAL 3: ROOM CHANGE MANAGEMENT (CR / FACULTY / ADMIN)                   */}
      {/* ======================================================================== */}
      {showRoomChangeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-xl my-8">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {isCR ? 'Request Classroom Change' : 'Classroom Venue Change'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isCR
                    ? 'Submitted for faculty/admin approval. Students will be notified automatically once approved.'
                    : 'Automatic validation checks timetable conflicts, events, capacity, and room restrictions before publishing.'}
                </p>
              </div>
              <button type="button" onClick={() => setShowRoomChangeModal(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitRoomChange} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Affected Class</label>
                <select
                  value={rcEntryId}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setRcEntryId(id);
                    const found = changeableEntries.find((x) => x.id === id);
                    if (found) setRcDate(nextWeekdayIso(found.dayOfWeek));
                    setRcValidation(null);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  {changeableEntries.map((ce) => (
                    <option key={ce.id} value={ce.id}>
                      {ce.dayOfWeek} {ce.startTime}–{ce.endTime} · {ce.title} (Current: Room {ce.roomNumber || 'TBA'})
                    </option>
                  ))}
                </select>
              </div>

              {selectedRcEntry && (
                <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong className="text-slate-900 dark:text-white">Original Room:</strong> {selectedRcEntry.roomNumber || 'TBA'}
                  </span>
                  <span className="font-mono tabular-nums">
                    {selectedRcEntry.dayOfWeek} · {selectedRcEntry.startTime}–{selectedRcEntry.endTime}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Effective Date</label>
                  <input
                    type="date"
                    required
                    value={rcDate}
                    onChange={(e) => {
                      setRcDate(e.target.value);
                      setRcValidation(null);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Proposed New Room</label>
                  <select
                    value={rcNewRoomId}
                    onChange={(e) => {
                      const rid = Number(e.target.value);
                      setRcNewRoomId(rid);
                      void runRoomValidation(rcEntryId, rid, rcDate);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value={0}>Select room...</option>
                    {reference.rooms
                      .filter((r) => r.id !== selectedRcEntry?.roomId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.roomNumber} · {r.building} (Cap {r.capacity}{!r.active ? ' — Inactive' : ''})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <button
                  type="button"
                  disabled={rcValidating || !rcEntryId || !rcNewRoomId}
                  onClick={() => void runRoomValidation(rcEntryId, rcNewRoomId, rcDate)}
                  className="text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50"
                >
                  {rcValidating ? 'Validating room availability...' : 'Check Room Availability & Capacity'}
                </button>
              </div>

              {rcValidation && (
                <div
                  className={`rounded-lg border px-3.5 py-2.5 text-xs space-y-2 ${
                    rcValidation.valid
                      ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                      : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                  }`}
                >
                  <p className="font-semibold">
                    {rcValidation.valid
                      ? 'Validated: Room is available and meets section capacity.'
                      : 'Conflict detected — cannot move class to this room:'}
                  </p>
                  {rcValidation.conflicts.map((c, idx) => (
                    <p key={idx}>• {c}</p>
                  ))}
                  {rcValidation.warnings.map((w, idx) => (
                    <p key={idx} className="text-amber-700 dark:text-amber-300">• {w}</p>
                  ))}
                  {!rcValidation.valid && rcValidation.suggestedRooms.length > 0 && (
                    <div className="pt-1">
                      <p className="font-semibold text-slate-700 dark:text-slate-200 mb-1">Suggested Available Rooms:</p>
                      <div className="flex flex-wrap gap-1.5">
                        {rcValidation.suggestedRooms.map((sr) => (
                          <button
                            key={sr.id}
                            type="button"
                            onClick={() => {
                              setRcNewRoomId(sr.id);
                              void runRoomValidation(rcEntryId, sr.id, rcDate);
                            }}
                            className="px-2.5 py-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-[11px] font-semibold cursor-pointer"
                          >
                            {sr.roomNumber} (Cap {sr.capacity})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Reason for Room Change</label>
                <textarea
                  rows={2}
                  required
                  value={rcReason}
                  onChange={(e) => setRcReason(e.target.value)}
                  placeholder="e.g. Projector maintenance in original classroom / lab hardware requirement"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              {(isAdmin || isFaculty) && (
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rcPublishNow}
                    onChange={(e) => setRcPublishNow(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <strong className="text-slate-900 dark:text-white">Publish immediately &amp; notify class</strong>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Updates timetable immediately and broadcasts CLASSROOM CHANGE notice with acknowledgment tracking.
                    </span>
                  </span>
                </label>
              )}

              {rcError && (
                <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {rcError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowRoomChangeModal(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rcSubmitting || (rcValidation !== null && !rcValidation.valid)}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:text-slate-950 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {rcSubmitting
                    ? 'Processing...'
                    : (isAdmin || isFaculty) && rcPublishNow
                    ? 'Publish Room Change'
                    : 'Submit for Approval'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <TimetableDownloadModal
        open={showDownloadModal}
        onClose={() => setShowDownloadModal(false)}
        user={user}
        reference={reference}
        defaultScope={
          viewMode === 'FACULTY'
            ? isFaculty
              ? 'MY_TEACHING'
              : 'FACULTY'
            : viewMode === 'ROOM'
            ? 'ROOM'
            : user.role === 'STUDENT' || user.role === 'CR'
            ? 'MY_SECTION'
            : 'SECTION'
        }
        defaultDepartmentId={currentSection?.departmentId ?? user.departmentId ?? null}
        defaultSectionId={sectionId || null}
        defaultFacultyId={facultyId || null}
        defaultRoomId={roomId || null}
      />
    </div>
  );
};
