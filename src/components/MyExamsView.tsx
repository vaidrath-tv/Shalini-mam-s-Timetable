import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calendar,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  Info,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type {
  AuthUser,
  ExamBlockSummaryItem,
  ExamScheduleItem,
  ExamSeatAllocationRoom,
  ExamSeatSlipItem,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  exportNoticeBoardChartPdf,
  exportRoomWiseSeatingListsPdf,
  exportSeatSlipsPdf,
  exportSeatingPlanAndSlipsExcel,
  exportSeatingPlanPdf,
} from '../lib/examExport';
import { AnimatedModal, PressableButton, useToast } from './MotionPrimitives';

interface MyExamsViewProps {
  user: AuthUser;
}

interface SeatingDetailResponse {
  exam: ExamScheduleItem;
  blockSummary: ExamBlockSummaryItem[];
  seatAllocations: ExamSeatAllocationRoom[];
  seatSlips: ExamSeatSlipItem[];
}

export const MyExamsView: React.FC<MyExamsViewProps> = ({ user }) => {
  const toast = useToast();
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const isFaculty = user.role === 'FACULTY';

  const [exams, setExams] = useState<ExamScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterType, setFilterType] = useState<string>('ALL');
  const [facultyTab, setFacultyTab] = useState<'INVIGILATION' | 'TAUGHT'>('INVIGILATION');

  const [seatingDetail, setSeatingDetail] = useState<SeatingDetailResponse | null>(null);
  const [loadingSeating, setLoadingSeating] = useState(false);

  const loadExams = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ exams: ExamScheduleItem[] }>('/api/builder/exams');
      setExams(res.exams || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load exams.');
      setExams([]);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadExams();
  }, [loadExams]);

  const filteredExams = useMemo(() => {
    let list = exams;
    if (filterType !== 'ALL') {
      list = list.filter((e) => e.examType === filterType);
    }
    if (isFaculty) {
      list =
        facultyTab === 'INVIGILATION'
          ? list.filter((e) => e.isInvigilator)
          : list.filter((e) => !e.isInvigilator);
    }
    return list;
  }, [exams, filterType, isFaculty, facultyTab]);

  const invigilationCount = useMemo(() => exams.filter((e) => e.isInvigilator).length, [exams]);
  const taughtCount = useMemo(() => exams.filter((e) => !e.isInvigilator).length, [exams]);

  const openSeatingPlan = async (examId: number) => {
    setLoadingSeating(true);
    try {
      const detail = await apiFetch<SeatingDetailResponse>(`/api/builder/exams/${examId}/seating`);
      setSeatingDetail(detail);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to open seating plan.');
    } finally {
      setLoadingSeating(false);
    }
  };

  const downloadMyPersonalSeatSlip = (exam: ExamScheduleItem) => {
    const slip: ExamSeatSlipItem = {
      studentUserId: user.id,
      studentName: exam.mySeat?.studentName || user.fullName,
      prn: exam.mySeat?.prn || user.prn || '—',
      sectionId: user.sectionId,
      sectionName: exam.mySeat?.sectionName || exam.sectionLabel || (user.semester ? `Sem ${user.semester}` : ''),
      subjectCode: exam.subjectCode || '',
      subjectName: exam.subjectName || exam.title,
      building: exam.mySeat?.building || exam.blockName || 'Academic Block',
      floor: exam.mySeat?.floor || undefined,
      roomId: exam.roomId,
      roomNumber: exam.mySeat?.roomNumber || exam.roomNumber || 'TBA',
      seatNumber: exam.mySeat?.seatNumber || exam.seatRange || 'Assigned Hall',
      seatIndex: 1,
      invigilatorFacultyId: exam.invigilatorFacultyId,
      invigilatorName: exam.mySeat?.invigilatorName || exam.invigilatorName || 'TBA',
    };
    exportSeatSlipsPdf(exam, [slip], `my_seat_${(user.prn || 'student').toLowerCase()}`);
    toast.success('Downloaded your personal exam seat slip (PDF).');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            VVCE Examination Cell
          </p>
          <h1 className="text-2xl font-bold text-[#0F294A] dark:text-white mt-0.5 flex items-center gap-2">
            <GraduationCap className="w-6 h-6 text-amber-600 dark:text-amber-400" />
            {isStudentOrCr ? 'My Examinations & Seat Slips' : 'Exams & Invigilation Duties'}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {isStudentOrCr
              ? `Showing official CCE, CIE, and SEE exam schedules strictly for your semester${user.semester ? ` (Semester ${user.semester})` : ''} along with your assigned block, room, and seat.`
              : 'View your assigned invigilation duties (with hall seating & PRN rosters) and upcoming exams for the sections you teach.'}
          </p>
        </div>
        <button
          type="button"
          onClick={loadExams}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Scope Banner */}
      <div className="rounded-xl border border-[#0F294A]/15 dark:border-amber-500/25 bg-[#0F294A]/[0.03] dark:bg-slate-900/80 px-4 py-3 flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300">
        <ShieldCheck className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
        <div>
          {isStudentOrCr ? (
            <span>
              <strong>Semester-Scoped &amp; Private:</strong> Only exams for your department, semester, and section appear here. Your seat slip shows only your own seat — full hall seating rosters and other students&apos; PRNs are visible exclusively to exam administrators and assigned invigilators.
            </span>
          ) : (
            <span>
              <strong>Role-Scoped Access:</strong> You can inspect and export full hall seating plans and PRN lists for exams where you are an assigned invigilator. For other exams of your taught sections, schedule details are shown without student rosters.
            </span>
          )}
        </div>
      </div>

      {/* Filters & Faculty Switch */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {isFaculty ? (
          <div className="inline-flex items-center gap-1.5 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setFacultyTab('INVIGILATION')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                facultyTab === 'INVIGILATION'
                  ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              My Invigilation Duties ({invigilationCount})
            </button>
            <button
              type="button"
              onClick={() => setFacultyTab('TAUGHT')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                facultyTab === 'TAUGHT'
                  ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Taught Sections&apos; Exams ({taughtCount})
            </button>
          </div>
        ) : (
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            {filteredExams.length} scheduled exam{filteredExams.length === 1 ? '' : 's'}
          </div>
        )}

        <div className="flex items-center gap-1.5 flex-wrap">
          {['ALL', 'CIE', 'CCE', 'SEE', 'CLASS_TEST'].map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilterType(t)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                filterType === t
                  ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-600 dark:border-amber-600'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {t === 'ALL' ? 'All Exams' : t}
            </button>
          ))}
        </div>
      </div>

      {/* Exam Cards */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-44 rounded-xl bg-slate-200/70 dark:bg-slate-800/70 animate-pulse" />
          ))}
        </div>
      ) : filteredExams.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
          <GraduationCap className="w-8 h-8 mx-auto text-slate-400" />
          <div className="text-sm font-semibold text-slate-900 dark:text-white">No upcoming exams found</div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {isStudentOrCr
              ? 'No published CCE, CIE, or SEE exams are currently scheduled for your semester. You will receive an in-app and email alert as soon as the Examination Cell publishes one.'
              : facultyTab === 'INVIGILATION'
              ? 'You do not have any invigilation duties assigned right now.'
              : 'No exams are currently published for your taught sections.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredExams.map((exam) => {
            const seatNum = exam.mySeat?.seatNumber || exam.seatRange;
            const blockDisplay = exam.mySeat?.building || exam.blockName || exam.blockSummary?.[0]?.building || 'Academic Block';
            const floorDisplay = exam.mySeat?.floor || exam.seatAllocations?.[0]?.floor || null;
            const roomDisplay = exam.mySeat?.roomNumber || exam.roomNumber || 'TBA';
            const isCancelled = exam.status === 'CANCELLED';

            return (
              <div
                key={exam.id}
                className={`bg-white dark:bg-slate-900 rounded-xl border ${
                  isCancelled
                    ? 'border-rose-300 dark:border-rose-800 opacity-80'
                    : 'border-slate-200 dark:border-slate-800'
                } overflow-hidden flex flex-col justify-between shadow-sm`}
              >
                <div className="p-5 space-y-4">
                  {/* Top row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded bg-[#0F294A] dark:bg-amber-600 text-white text-[11px] font-mono font-bold">
                          {exam.examType}
                        </span>
                        <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                          {exam.testLabel}
                        </span>
                        {exam.isInvigilator && (
                          <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold">
                            Invigilator Duty
                          </span>
                        )}
                        {isCancelled && (
                          <span className="px-2 py-0.5 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 text-[11px] font-semibold">
                            CANCELLED
                          </span>
                        )}
                      </div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-white leading-snug">
                        {exam.subjectCode ? `${exam.subjectCode} — ${exam.subjectName || exam.title}` : exam.title}
                      </h2>
                      {(exam.departmentCode || exam.semester) && (
                        <div className="text-xs text-slate-500">
                          {exam.departmentCode || ''} {exam.semester ? `· Semester ${exam.semester}` : ''}
                          {exam.sectionLabel ? ` · ${exam.sectionLabel}` : ''}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Metadata Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
                      <Calendar className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0" />
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-slate-500">Exam Date</div>
                        <div className="font-mono font-semibold text-slate-900 dark:text-white">{exam.examDate}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
                      <Clock className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0" />
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-slate-500">Session &amp; Time</div>
                        <div className="font-mono font-semibold text-slate-900 dark:text-white">
                          {exam.session} · {exam.startTime}–{exam.endTime}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
                      <Building2 className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0" />
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-slate-500">Block, Floor &amp; Room</div>
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {blockDisplay}
                          {floorDisplay ? ` · ${floorDisplay}` : ''} · Room {roomDisplay}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60">
                      <MapPin className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-amber-800 dark:text-amber-300">
                          {isStudentOrCr ? 'Your Seat / Range' : 'Halls Assigned'}
                        </div>
                        <div className="font-mono font-bold text-[#0F294A] dark:text-amber-300">
                          {isStudentOrCr
                            ? seatNum || 'Assigned at Hall'
                            : exam.blockSummary && exam.blockSummary.length > 0
                            ? exam.blockSummary.map((b) => `${b.building}: ${b.roomRange}`).join(' | ')
                            : `${exam.seatAllocations?.length || 1} Room(s)`}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Instructions */}
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200/70 dark:border-slate-800 p-3 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2">
                    <Info className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-slate-800 dark:text-slate-200">Instructions: </span>
                      {exam.instructions?.trim() ||
                        'Report to your allotted exam hall 15 minutes before the start time with your VVCE Student ID card. Mobile phones and smartwatches are not permitted.'}
                    </div>
                  </div>
                </div>

                {/* Action Footer */}
                <div className="px-5 py-3 bg-slate-50/80 dark:bg-slate-950/60 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-[11px] text-slate-500">
                    {exam.invigilatorName ? `Invigilator: ${exam.invigilatorName}` : 'VVCE Examination Cell'}
                  </div>
                  <div className="flex items-center gap-2">
                    {isStudentOrCr && !isCancelled && (
                      <PressableButton
                        type="button"
                        onClick={() => downloadMyPersonalSeatSlip(exam)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download Seat Slip (PDF)
                      </PressableButton>
                    )}
                    {exam.canViewSeating && (
                      <PressableButton
                        type="button"
                        disabled={loadingSeating}
                        onClick={() => openSeatingPlan(exam.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Users className="w-3.5 h-3.5" />
                        View Seating Plan &amp; PRN List
                      </PressableButton>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Invigilator Seating Plan & PRN Roster Modal */}
      <AnimatedModal
        open={Boolean(seatingDetail)}
        onClose={() => setSeatingDetail(null)}
        maxWidthClass="max-w-4xl"
      >
        {seatingDetail && (
          <div className="p-5 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Exam Seating Plan &amp; Student Seat Roster
                </h3>
                <p className="text-xs text-slate-500">
                  {seatingDetail.exam.title} · {seatingDetail.exam.examDate} ({seatingDetail.exam.startTime}–
                  {seatingDetail.exam.endTime})
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() =>
                    exportNoticeBoardChartPdf(
                      seatingDetail.exam,
                      seatingDetail.seatAllocations,
                      seatingDetail.blockSummary
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Notice-Board PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportRoomWiseSeatingListsPdf(
                      seatingDetail.exam,
                      seatingDetail.seatAllocations,
                      seatingDetail.seatSlips
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5" />
                  Room Lists PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportSeatingPlanPdf(
                      seatingDetail.exam,
                      seatingDetail.seatAllocations,
                      seatingDetail.blockSummary
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Plan PDF
                </button>
                <button
                  type="button"
                  disabled={seatingDetail.seatSlips.length === 0}
                  onClick={() => exportSeatSlipsPdf(seatingDetail.exam, seatingDetail.seatSlips)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Seat Slips PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportSeatingPlanAndSlipsExcel(
                      seatingDetail.exam,
                      seatingDetail.seatAllocations,
                      seatingDetail.blockSummary,
                      seatingDetail.seatSlips
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Excel
                </button>
              </div>
            </div>

            {seatingDetail.blockSummary.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {seatingDetail.blockSummary.map((b, idx) => (
                  <div
                    key={idx}
                    className="px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-900 dark:text-amber-300"
                  >
                    {b.building}: {b.roomRange} ({b.totalSeats} seats)
                  </div>
                ))}
              </div>
            )}

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="p-2.5 font-semibold">Block</th>
                    <th className="p-2.5 font-semibold">Room</th>
                    <th className="p-2.5 font-semibold">Seats Used</th>
                    <th className="p-2.5 font-semibold">PRN Range</th>
                    <th className="p-2.5 font-semibold">Invigilator</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {seatingDetail.seatAllocations.map((sa, idx) => (
                    <tr key={idx}>
                      <td className="p-2.5 text-slate-600 dark:text-slate-300">{sa.building}</td>
                      <td className="p-2.5 font-mono font-bold text-slate-900 dark:text-white">{sa.roomNumber}</td>
                      <td className="p-2.5 font-mono">
                        {sa.allocatedSeats}/{sa.capacity}
                      </td>
                      <td className="p-2.5 font-mono text-slate-700 dark:text-slate-300">
                        {sa.prnFrom && sa.prnTo ? `${sa.prnFrom} – ${sa.prnTo}` : '—'}
                      </td>
                      <td className="p-2.5 font-medium text-[#0F294A] dark:text-amber-400">{sa.invigilatorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {seatingDetail.seatSlips.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Student Seat Slips ({seatingDetail.seatSlips.length})
                </div>
                <div className="overflow-x-auto max-h-64 border border-slate-200 dark:border-slate-800 rounded-lg">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 sticky top-0">
                      <tr>
                        <th className="p-2 font-semibold">PRN</th>
                        <th className="p-2 font-semibold">Student Name</th>
                        <th className="p-2 font-semibold">Block</th>
                        <th className="p-2 font-semibold">Room</th>
                        <th className="p-2 font-semibold">Seat #</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {seatingDetail.seatSlips.map((s, idx) => (
                        <tr key={idx}>
                          <td className="p-2 font-mono font-semibold text-slate-900 dark:text-white">{s.prn}</td>
                          <td className="p-2 text-slate-700 dark:text-slate-300">{s.studentName}</td>
                          <td className="p-2 text-slate-600 dark:text-slate-400">{s.building}</td>
                          <td className="p-2 font-mono font-semibold">{s.roomNumber}</td>
                          <td className="p-2 font-mono font-bold text-[#0F294A] dark:text-amber-400">{s.seatNumber}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setSeatingDetail(null)}
                className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
};
