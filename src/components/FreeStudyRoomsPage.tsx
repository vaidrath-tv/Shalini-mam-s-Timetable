import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Layers,
  MapPin,
  RefreshCw,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, FreeStudyRoomItem, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';
import { MotionCard, StaggerGrid } from './MotionPrimitives';

interface FreeStudyRoomsPageProps {
  user: AuthUser;
  reference: ReferenceData;
  onRefreshWorkspace?: () => void;
}

interface FreeStudyRoomsResponse {
  date: string;
  dayOfWeek: string;
  startTime: string;
  isExamDay: boolean;
  examBlockTitle?: string | null;
  excludedExamHallCount: number;
  totalFreeRooms: number;
  dedicatedStudyRoomCount: number;
  rooms: FreeStudyRoomItem[];
}

function getLocalTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getLocalNowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function addOneHour(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const total = Math.min(20 * 60, (h || 9) * 60 + (m || 0) + 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export const FreeStudyRoomsPage: React.FC<FreeStudyRoomsPageProps> = ({
  user,
  reference,
  onRefreshWorkspace,
}) => {
  const [mode, setMode] = useState<'NOW' | 'CUSTOM'>('NOW');
  const [date, setDate] = useState<string>(getLocalTodayIso);
  const [time, setTime] = useState<string>(getLocalNowHHMM);
  const [building, setBuilding] = useState<string>('');
  const [minCapacity, setMinCapacity] = useState<string>('');
  const [studyRoomsOnly, setStudyRoomsOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [data, setData] = useState<FreeStudyRoomsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Quick group-study booking modal
  const [bookingRoom, setBookingRoom] = useState<FreeStudyRoomItem | null>(null);
  const [bookTitle, setBookTitle] = useState('Group Study Session');
  const [bookStart, setBookStart] = useState(getLocalNowHHMM);
  const [bookEnd, setBookEnd] = useState(() => addOneHour(getLocalNowHHMM()));
  const [bookPurpose, setBookPurpose] = useState('');
  const [bookingSubmitting, setBookingSubmitting] = useState(false);

  const buildings = useMemo(
    () => Array.from(new Set(reference.rooms.map((r) => r.building).filter(Boolean))).sort(),
    [reference.rooms]
  );

  const loadFreeRooms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const effectiveDate = mode === 'NOW' ? getLocalTodayIso() : date;
      const effectiveTime = mode === 'NOW' ? getLocalNowHHMM() : time;
      const params = new URLSearchParams({
        date: effectiveDate,
        startTime: effectiveTime,
        onlyStudyRooms: studyRoomsOnly ? 'true' : 'false',
      });
      if (building) params.set('building', building);
      if (minCapacity) params.set('minCapacity', minCapacity);

      const res = await apiFetch<FreeStudyRoomsResponse>(`/api/study-rooms/free?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check free study rooms right now.');
    } finally {
      setLoading(false);
    }
  }, [mode, date, time, building, minCapacity, studyRoomsOnly]);

  useEffect(() => {
    void loadFreeRooms();
  }, [loadFreeRooms]);

  const filteredRooms = useMemo(() => {
    const list = data?.rooms || [];
    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase();
    return list.filter(
      (r) =>
        r.roomNumber.toLowerCase().includes(q) ||
        r.building.toLowerCase().includes(q) ||
        (r.floor || '').toLowerCase().includes(q) ||
        (Array.isArray(r.equipment) ? r.equipment.join(' ') : '').toLowerCase().includes(q)
    );
  }, [data, searchQuery]);

  const openBookModal = (rm: FreeStudyRoomItem) => {
    const start = mode === 'NOW' ? getLocalNowHHMM() : time;
    const candidateEnd = addOneHour(start);
    const cappedEnd = rm.freeUntil && rm.freeUntil < candidateEnd && rm.freeUntil > start ? rm.freeUntil : candidateEnd;
    setBookingRoom(rm);
    setBookTitle(`Group Study — ${rm.roomNumber}`);
    setBookStart(start);
    setBookEnd(cappedEnd);
    setBookPurpose('Quiet self-study / exam preparation');
    setError(null);
  };

  const handleBookRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingRoom) return;
    setBookingSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const bookingDate = mode === 'NOW' ? getLocalTodayIso() : date;
      await apiFetch('/api/room-bookings', {
        method: 'POST',
        body: JSON.stringify({
          roomId: bookingRoom.roomId,
          bookingDate,
          startTime: bookStart,
          endTime: bookEnd,
          title: bookTitle.trim() || `Study Session (${bookingRoom.roomNumber})`,
          purpose: bookPurpose.trim() || 'Student study session',
        }),
      });
      setNotice(
        `Study reservation request submitted for ${bookingRoom.roomNumber} (${bookingRoom.building}) on ${bookingDate}, ${bookStart}–${bookEnd}.`
      );
      setBookingRoom(null);
      await loadFreeRooms();
      onRefreshWorkspace?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit room booking request.');
    } finally {
      setBookingSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            VVCE Campus Spaces · Library Overflow &amp; Quiet Study Finder
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Free Study Rooms
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Find open study rooms and empty classrooms across VVCE blocks right now or for a planned study slot.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadFreeRooms()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Availability
        </button>
      </div>

      {/* Exam Day Notice Banner */}
      {data?.isExamDay && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
            <p className="font-bold text-sm">
              Exam Day Schedule Active ({data.date}{data.examBlockTitle ? ` · ${data.examBlockTitle}` : ''})
            </p>
            <p className="mt-0.5">
              {data.excludedExamHallCount > 0
                ? `${data.excludedExamHallCount} room(s) assigned as examination halls have been automatically excluded from this list so you only see genuinely free study spaces.`
                : 'Examination dates are active today. Any room allocated as an exam hall is automatically hidden.'}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Filter & Time Selector Panel */}
      <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5 self-start">
            <button
              type="button"
              onClick={() => setMode('NOW')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                mode === 'NOW'
                  ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              Free Right Now
            </button>
            <button
              type="button"
              onClick={() => setMode('CUSTOM')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                mode === 'CUSTOM'
                  ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              Choose Date &amp; Time
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <Clock className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
              Checking: <strong className="text-slate-900 dark:text-white">{data?.dayOfWeek || '—'} {data?.date || date} @ {data?.startTime || time}</strong>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {mode === 'CUSTOM' && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Date</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Time</label>
                <input
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Campus Block / Building</label>
            <select
              value={building}
              onChange={(e) => setBuilding(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            >
              <option value="">All Campus Blocks</option>
              {buildings.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Min Capacity</label>
            <input
              type="number"
              min={1}
              max={200}
              value={minCapacity}
              onChange={(e) => setMinCapacity(e.target.value)}
              placeholder="e.g. 6"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>

          <div className={mode === 'NOW' ? 'lg:col-span-3' : ''}>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Search Room or Equipment</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Room code, block, floor, whiteboard, AC..."
                className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100 dark:border-slate-800">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={studyRoomsOnly}
              onChange={(e) => setStudyRoomsOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            Show dedicated Study Rooms only (hide empty classrooms)
          </label>
          <div className="flex items-center gap-4 text-xs">
            <span className="text-slate-500">
              Dedicated Study Rooms: <strong className="font-mono text-emerald-700 dark:text-emerald-400">{data?.dedicatedStudyRoomCount ?? 0}</strong>
            </span>
            <span className="text-slate-500">
              Total Open Spaces: <strong className="font-mono text-slate-900 dark:text-white">{filteredRooms.length}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Results Grid */}
      {loading && !data ? (
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-12 text-center text-sm text-slate-500">
          Checking live timetables, approved bookings, and exam hall schedules...
        </div>
      ) : filteredRooms.length === 0 ? (
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
          <BookOpen className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">No free study rooms match your filters</p>
          <p className="text-xs text-slate-500">
            Try unchecking &quot;Study Rooms only&quot;, choosing a different campus block, or checking another time slot.
          </p>
        </div>
      ) : (
        <StaggerGrid className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredRooms.map((rm) => (
            <MotionCard key={rm.roomId} interactive className="h-full">
              <div className="h-full bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                          {rm.roomNumber}
                        </h3>
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded ${
                            rm.isDedicatedStudyRoom
                              ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                              : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {rm.isDedicatedStudyRoom ? 'Study Room' : rm.roomType.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{rm.building}</span>
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        Free
                      </span>
                      <div className="text-xs font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                        Until {rm.freeUntil}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                    <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>{rm.floor || 'Ground Floor'}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="font-mono tabular-nums">Cap: {rm.capacity}</span>
                    </div>
                  </div>

                  {rm.equipment && rm.equipment.length > 0 && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      <Sparkles className="w-3 h-3 inline mr-1 text-amber-600 dark:text-amber-400" />
                      {rm.equipment.join(' · ')}
                    </p>
                  )}

                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      {rm.freeDurationMinutes != null ? (
                        <>
                          Open for{' '}
                          <strong className="font-mono text-slate-900 dark:text-white">
                            {rm.freeDurationMinutes >= 60
                              ? `${Math.floor(rm.freeDurationMinutes / 60)}h ${rm.freeDurationMinutes % 60}m`
                              : `${rm.freeDurationMinutes}m`}
                          </strong>
                        </>
                      ) : (
                        <strong className="text-slate-900 dark:text-white">Free all day</strong>
                      )}
                    </span>
                    {rm.nextActivity && (
                      <span
                        className="truncate text-slate-500"
                        title={`${rm.nextActivity.label} (${rm.nextActivity.startTime}–${rm.nextActivity.endTime})`}
                      >
                        Next: {rm.nextActivity.label} ({rm.nextActivity.startTime})
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                    <MapPin className="w-3 h-3" />
                    Walk-in study allowed
                  </span>
                  <button
                    type="button"
                    onClick={() => openBookModal(rm)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-[#0F294A] hover:text-white dark:hover:bg-amber-500 dark:hover:text-slate-950 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                  >
                    <CalendarPlus className="w-3.5 h-3.5" />
                    Reserve Slot
                  </button>
                </div>
              </div>
            </MotionCard>
          ))}
        </StaggerGrid>
      )}

      {/* Reserve Study Slot Modal */}
      {bookingRoom && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleBookRoom}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-md w-full shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Reserve {bookingRoom.roomNumber}
                </h2>
                <p className="text-xs text-slate-500">
                  {bookingRoom.building} · {bookingRoom.floor} · Free until {bookingRoom.freeUntil}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBookingRoom(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Session Title *</label>
                <input
                  required
                  type="text"
                  value={bookTitle}
                  onChange={(e) => setBookTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Start Time *</label>
                  <input
                    required
                    type="time"
                    value={bookStart}
                    onChange={(e) => setBookStart(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">End Time *</label>
                  <input
                    required
                    type="time"
                    value={bookEnd}
                    onChange={(e) => setBookEnd(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Purpose / Study Group Size</label>
                <textarea
                  rows={2}
                  value={bookPurpose}
                  onChange={(e) => setBookPurpose(e.target.value)}
                  placeholder="e.g., DSA exam preparation for 6 students"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 shrink-0" />
                Date: <strong className="font-mono">{mode === 'NOW' ? getLocalTodayIso() : date}</strong> · Requested by {user.fullName}
              </p>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setBookingRoom(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bookingSubmitting}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {bookingSubmitting ? 'Submitting...' : 'Submit Reservation'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
