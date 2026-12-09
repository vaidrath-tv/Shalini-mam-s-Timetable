import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Building2,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  Clock,
  DoorOpen,
  Edit3,
  HelpCircle,
  Mail,
  MapPin,
  Plus,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  FacultyConsultationSlot,
  FacultyDetailedProfile,
  ReferenceData,
} from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedTabs, useToast } from './MotionPrimitives';

interface FacultyProfileViewProps {
  facultyId: number;
  user: AuthUser;
  reference: ReferenceData;
  onBack: () => void;
  onRefreshWorkspace?: () => void;
  onNavigateDoubts?: () => void;
  onNavigateMeetings?: () => void;
}

type ProfileTab = 'PROFILE' | 'TEACHING' | 'TIMETABLE' | 'AVAILABILITY' | 'LOCATION';
const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const OFFICIAL_BLOCKS = ['A-Block', 'B-Block', 'C-Block', 'D-Block', 'M-Block'];

export const FacultyProfileView: React.FC<FacultyProfileViewProps> = ({
  facultyId,
  user,
  reference,
  onBack,
  onRefreshWorkspace,
  onNavigateDoubts,
  onNavigateMeetings,
}) => {
  const toast = useToast();
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const isStaff = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD', 'FACULTY'].includes(user.role);

  const [profile, setProfile] = useState<FacultyDetailedProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ProfileTab>('PROFILE');
  const [highlightLocation, setHighlightLocation] = useState(false);

  // Availability editor state
  const [editingAvail, setEditingAvail] = useState(false);
  const [availStatus, setAvailStatus] = useState('BY_APPOINTMENT');
  const [availNote, setAvailNote] = useState('');
  const [consultSlots, setConsultSlots] = useState<FacultyConsultationSlot[]>([]);
  const [savingAvail, setSavingAvail] = useState(false);

  // Admin profile edit modal state
  const [showEditProfile, setShowEditProfile] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [editForm, setEditForm] = useState({
    fullName: '',
    designation: '',
    qualification: '',
    dateOfJoining: '',
    experienceYears: '',
    specialization: '',
    photoUrl: '',
    showEmailPublic: true,
    status: 'ACTIVE',
  });

  // Ask a Doubt modal state (Students / CR)
  const [showDoubtModal, setShowDoubtModal] = useState(false);
  const [doubtSaving, setDoubtSaving] = useState(false);
  const [doubtForm, setDoubtForm] = useState({
    subjectId: '',
    title: '',
    description: '',
    consultationMethod: 'FACE_TO_FACE',
    preferredDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    preferredTime: '14:00',
  });

  // Schedule Faculty Meeting modal state (Staff)
  const [showMeetingModal, setShowMeetingModal] = useState(false);
  const [meetingSaving, setMeetingSaving] = useState(false);
  const [checkingSlots, setCheckingSlots] = useState(false);
  const [freeSlots, setFreeSlots] = useState<Array<{ startTime: string; endTime: string }>>([]);
  const [meetingForm, setMeetingForm] = useState({
    title: '',
    description: '',
    meetingType: 'ACADEMIC',
    meetingDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
    startTime: '14:00',
    endTime: '15:00',
    preferredLocation: '',
  });

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<FacultyDetailedProfile>(`/api/faculty/${facultyId}/profile`);
      setProfile(res);
      setAvailStatus(res.faculty.availabilityStatus || 'BY_APPOINTMENT');
      setAvailNote(res.faculty.personalAvailabilityNote || '');
      setConsultSlots(res.faculty.consultationHours || []);
      setEditForm({
        fullName: res.faculty.fullName || '',
        designation: res.faculty.designation || '',
        qualification: res.faculty.qualification || '',
        dateOfJoining: res.faculty.dateOfJoining || '',
        experienceYears:
          res.faculty.experienceYears !== null && res.faculty.experienceYears !== undefined
            ? String(res.faculty.experienceYears)
            : '',
        specialization: res.faculty.specialization || '',
        photoUrl: res.faculty.photoUrl || '',
        showEmailPublic: res.faculty.showEmailPublic !== false,
        status: res.faculty.status || 'ACTIVE',
      });
      if (res.faculty.assignedRoom) {
        setMeetingForm((f) => ({
          ...f,
          preferredLocation: `Room ${res.faculty.assignedRoom!.roomNumber}, ${res.faculty.assignedRoom!.building}`,
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load faculty profile.');
    } finally {
      setLoading(false);
    }
  }, [facultyId]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const handleFindLocation = () => {
    setTab('LOCATION');
    setHighlightLocation(true);
    setTimeout(() => setHighlightLocation(false), 3000);
  };

  const handleSaveAvailability = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAvail(true);
    try {
      await apiFetch(`/api/faculty/${facultyId}/availability`, {
        method: 'PATCH',
        body: JSON.stringify({
          availabilityStatus: availStatus,
          personalAvailabilityNote: availNote,
          consultationHours: consultSlots,
        }),
      });
      toast.success('Consultation hours and availability saved.');
      setEditingAvail(false);
      await loadProfile();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save availability.');
    } finally {
      setSavingAvail(false);
    }
  };

  const handleSaveProfileDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await apiFetch(`/api/faculty/${facultyId}/details`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      toast.success('Faculty profile updated.');
      setShowEditProfile(false);
      await loadProfile();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update faculty profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSubmitDoubt = async (e: React.FormEvent) => {
    e.preventDefault();
    setDoubtSaving(true);
    try {
      await apiFetch('/api/doubts', {
        method: 'POST',
        body: JSON.stringify({
          facultyId,
          departmentId: user.departmentId ?? profile?.faculty.departmentId,
          semester: user.semester,
          sectionId: user.sectionId,
          subjectId: doubtForm.subjectId ? Number(doubtForm.subjectId) : null,
          title: doubtForm.title,
          description: doubtForm.description,
          consultationMethod: doubtForm.consultationMethod,
          preferredDate: doubtForm.preferredDate,
          preferredTime: doubtForm.preferredTime,
        }),
      });
      toast.success(`Academic doubt submitted to ${profile?.faculty.fullName}.`);
      setShowDoubtModal(false);
      setDoubtForm({
        subjectId: '',
        title: '',
        description: '',
        consultationMethod: 'FACE_TO_FACE',
        preferredDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
        preferredTime: '14:00',
      });
      onRefreshWorkspace?.();
      onNavigateDoubts?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit doubt.');
    } finally {
      setDoubtSaving(false);
    }
  };

  const checkMeetingSlots = async (dateVal: string) => {
    setCheckingSlots(true);
    try {
      const res = await apiFetch<{ availableSlots: Array<{ startTime: string; endTime: string }> }>(
        '/api/meetings/check-availability',
        {
          method: 'POST',
          body: JSON.stringify({ facultyIds: [facultyId], date: dateVal }),
        }
      );
      setFreeSlots(res.availableSlots || []);
    } catch {
      setFreeSlots([]);
    } finally {
      setCheckingSlots(false);
    }
  };

  const handleScheduleMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    setMeetingSaving(true);
    try {
      await apiFetch('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          ...meetingForm,
          departmentId: profile?.faculty.departmentId ?? user.departmentId,
          invitedFacultyIds: [facultyId],
        }),
      });
      toast.success(`Meeting invitation sent to ${profile?.faculty.fullName}.`);
      setShowMeetingModal(false);
      onRefreshWorkspace?.();
      onNavigateMeetings?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to schedule meeting.');
    } finally {
      setMeetingSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" /> Back
        </button>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          Loading faculty profile...
        </div>
      </div>
    );
  }

  if (error || !profile) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" /> Back
        </button>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {error || 'Faculty profile unavailable.'}
        </div>
      </div>
    );
  }

  const { faculty } = profile;
  const studentSubjects = reference.subjects.filter(
    (s) =>
      (!user.departmentId || s.departmentId === user.departmentId || s.departmentId === faculty.departmentId) &&
      (!user.semester || s.semester === user.semester)
  );

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Directory
        </button>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            {faculty.photoUrl ? (
              <img
                src={faculty.photoUrl}
                alt={faculty.fullName}
                className="w-16 h-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-16 h-16 rounded-xl bg-[#0F294A] dark:bg-amber-600 text-white text-xl font-bold flex items-center justify-center shrink-0">
                {faculty.fullName.charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <div className="text-xs font-mono text-amber-700 dark:text-amber-400 font-semibold">
                {faculty.departmentCode} · {faculty.employeeId || faculty.facultyCode} · {faculty.status}
              </div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                {faculty.fullName}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {faculty.designation} · {faculty.departmentName}
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <DoorOpen className="w-3.5 h-3.5" />
                  {faculty.assignedRoom
                    ? `Room ${faculty.assignedRoom.roomNumber} (${faculty.assignedRoom.building}, ${faculty.assignedRoom.floor})`
                    : `${faculty.departmentBlock || 'Campus Block'} · Room Not Assigned`}
                </span>
                {faculty.email && (
                  <span className="inline-flex items-center gap-1">
                    <Mail className="w-3.5 h-3.5" />
                    {faculty.email}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleFindLocation}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap"
            >
              <MapPin className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
              FIND FACULTY LOCATION
            </button>

            {isStudentOrCr && (
              <button
                type="button"
                onClick={() => setShowDoubtModal(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                ASK A DOUBT
              </button>
            )}

            {isStaff && (
              <button
                type="button"
                onClick={() => {
                  setShowMeetingModal(true);
                  void checkMeetingSlots(meetingForm.meetingDate);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <CalendarPlus className="w-3.5 h-3.5" />
                SCHEDULE A FACULTY MEETING
              </button>
            )}

            {profile.canEditProfile && (
              <button
                type="button"
                onClick={() => setShowEditProfile(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Profile
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 5 Profile Tabs */}
      <AnimatedTabs
        layoutId="vvce-faculty-profile-tabs"
        variant="underline"
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'PROFILE', label: 'Profile' },
          { id: 'TEACHING', label: `Teaching (${profile.teachingAssignments.length})` },
          { id: 'TIMETABLE', label: 'Timetable' },
          { id: 'AVAILABILITY', label: 'Availability' },
          { id: 'LOCATION', label: 'Office Location' },
        ]}
      />

      {/* TAB 1: PERSONAL & PROFESSIONAL PROFILE */}
      {tab === 'PROFILE' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-4">
            Personal &amp; Professional Information
          </h2>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 text-xs">
            <div>
              <dt className="text-slate-500">Full Name</dt>
              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{faculty.fullName}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Employee ID</dt>
              <dd className="mt-1 text-sm font-mono font-semibold text-slate-900 dark:text-white">
                {faculty.employeeId || faculty.facultyCode}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Designation</dt>
              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{faculty.designation}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Department</dt>
              <dd className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">
                {faculty.departmentName} ({faculty.departmentCode})
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Date of Joining VVCE</dt>
              <dd className="mt-1 text-sm font-mono text-slate-800 dark:text-slate-200">
                {faculty.dateOfJoining || 'Not Available'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Verified Experience</dt>
              <dd className="mt-1 text-sm font-mono text-slate-800 dark:text-slate-200">
                {faculty.experienceYears !== null && faculty.experienceYears !== undefined
                  ? `${faculty.experienceYears} years`
                  : 'Not Available'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Educational Qualifications</dt>
              <dd className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">
                {faculty.qualification || 'Not Available'}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-slate-500">Specialization / Research Interests</dt>
              <dd className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">
                {faculty.specialization || 'Not Available'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Institutional Email</dt>
              <dd className="mt-1 text-sm font-mono text-slate-800 dark:text-slate-200">
                {faculty.email || 'Not Published'}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {/* TAB 2: TEACHING ASSIGNMENTS */}
      {tab === 'TEACHING' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          {profile.teachingAssignments.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No active timetable teaching assignments recorded for {faculty.fullName}.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                  <th className="py-3 px-4">Subject Code &amp; Name</th>
                  <th className="py-3 px-4">Semester &amp; Section</th>
                  <th className="py-3 px-4">Theory Slots</th>
                  <th className="py-3 px-4">Lab Slots</th>
                  <th className="py-3 px-4">Tutorial Slots</th>
                  <th className="py-3 px-4">Total Weekly</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {profile.teachingAssignments.map((a, idx) => (
                  <tr key={idx}>
                    <td className="py-3 px-4">
                      <div className="font-mono font-semibold text-[#0F294A] dark:text-amber-400">
                        {a.subjectCode}
                      </div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">{a.subjectName}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{a.sectionLabel}</td>
                    <td className="py-3 px-4 font-mono tabular-nums">{a.theorySlots}</td>
                    <td className="py-3 px-4 font-mono tabular-nums">{a.labSlots}</td>
                    <td className="py-3 px-4 font-mono tabular-nums">{a.tutorialSlots}</td>
                    <td className="py-3 px-4 font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                      {a.totalSlots} hrs
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* TAB 3: WEEKLY TIMETABLE */}
      {tab === 'TIMETABLE' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Weekly Teaching Timetable
            </h2>
            <span className="text-xs font-mono text-slate-500">
              {profile.weeklyTimetable.length} scheduled sessions
            </span>
          </div>
          {profile.weeklyTimetable.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No weekly timetable entries published for this faculty member.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {DAYS.map((day) => {
                const dayEntries = profile.weeklyTimetable.filter((e) => e.dayOfWeek === day);
                return (
                  <div
                    key={day}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 bg-slate-50/40 dark:bg-slate-950/30"
                  >
                    <div className="text-xs font-bold font-mono text-[#0F294A] dark:text-amber-400">
                      {day} ({dayEntries.length})
                    </div>
                    {dayEntries.length === 0 ? (
                      <div className="text-xs text-slate-400">No classes scheduled</div>
                    ) : (
                      dayEntries.map((e) => (
                        <div
                          key={e.id}
                          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 text-xs space-y-0.5"
                        >
                          <div className="font-mono text-[11px] font-semibold text-slate-500">
                            {e.startTime}–{e.endTime} · {e.entryType}
                          </div>
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {e.subjectCode ? `${e.subjectCode} · ` : ''}
                            {e.title}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {e.departmentCode} Sem {e.semester}-{e.sectionName} · Room {e.roomNumber}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: AVAILABILITY & CONSULTATION HOURS */}
      {tab === 'AVAILABILITY' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Real Timetable Schedule Status */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Timetable Schedule Today ({profile.todayDayCode})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Derived directly from the official VVCE timetable. Having no class scheduled does not automatically guarantee meeting availability — check consultation hours or request a slot.
              </p>
            </div>
            <div
              className={`rounded-lg border p-3.5 text-xs ${
                profile.currentTimetableStatus === 'IN_CLASS'
                  ? 'border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-slate-700 dark:text-slate-300'
              }`}
            >
              <div className="font-semibold">
                {profile.currentTimetableStatus === 'IN_CLASS'
                  ? 'Currently in Scheduled Class'
                  : 'No Class Currently Scheduled on Timetable'}
              </div>
              {profile.currentClassTitle && <div className="mt-1 font-mono">{profile.currentClassTitle}</div>}
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Today&apos;s Classes ({profile.todaySchedule.length})
              </div>
              {profile.todaySchedule.length === 0 ? (
                <div className="text-xs text-slate-500">No classes scheduled today.</div>
              ) : (
                profile.todaySchedule.map((e) => (
                  <div
                    key={e.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {e.subjectCode ? `${e.subjectCode} · ` : ''}
                        {e.title}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {e.departmentCode} Sem {e.semester}-{e.sectionName} · Room {e.roomNumber}
                      </div>
                    </div>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                      {e.startTime}–{e.endTime}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Faculty-Managed Consultation Hours & Personal Availability */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Faculty Consultation Hours &amp; Availability
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Preferred student doubt-clearing hours managed directly by faculty.
                </p>
              </div>
              {profile.canEditAvailability && !editingAvail && (
                <button
                  type="button"
                  onClick={() => setEditingAvail(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Manage
                </button>
              )}
            </div>

            {editingAvail ? (
              <form onSubmit={handleSaveAvailability} className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Current Availability Status
                  </label>
                  <select
                    value={availStatus}
                    onChange={(e) => setAvailStatus(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="AVAILABLE">Available for Consultation</option>
                    <option value="BY_APPOINTMENT">By Prior Appointment Only</option>
                    <option value="BUSY">Busy / Academic Work</option>
                    <option value="IN_MEETING">In Meeting</option>
                    <option value="ON_LEAVE">On Leave</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Availability Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={availNote}
                    onChange={(e) => setAvailNote(e.target.value)}
                    placeholder="e.g., Students may visit cabin after 2:30 PM on weekdays"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Consultation Time Slots
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setConsultSlots((prev) => [
                          ...prev,
                          { day: 'MON', startTime: '14:30', endTime: '15:30', mode: 'In-Person', note: '' },
                        ])
                      }
                      className="inline-flex items-center gap-1 text-[#0F294A] dark:text-amber-400 font-semibold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Slot
                    </button>
                  </div>
                  {consultSlots.map((slot, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                      <select
                        value={slot.day}
                        onChange={(e) =>
                          setConsultSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, day: e.target.value } : s))
                          )
                        }
                        className="col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {DAYS.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                      <input
                        type="time"
                        value={slot.startTime}
                        onChange={(e) =>
                          setConsultSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, startTime: e.target.value } : s))
                          )
                        }
                        className="col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                      <input
                        type="time"
                        value={slot.endTime}
                        onChange={(e) =>
                          setConsultSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, endTime: e.target.value } : s))
                          )
                        }
                        className="col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                      <select
                        value={slot.mode || 'In-Person'}
                        onChange={(e) =>
                          setConsultSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, mode: e.target.value } : s))
                          )
                        }
                        className="col-span-2 px-1.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="In-Person">Room</option>
                        <option value="Online">Online</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => setConsultSlots((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 text-slate-400 hover:text-rose-600 cursor-pointer flex justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingAvail(false)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingAvail}
                    className="px-4 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer"
                  >
                    {savingAvail ? 'Saving...' : 'Save Availability'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3">
                  <div className="text-slate-500">Declared Status</div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                    {faculty.availabilityStatus.replace(/_/g, ' ')}
                  </div>
                  {faculty.personalAvailabilityNote && (
                    <div className="text-slate-600 dark:text-slate-300 mt-1">
                      {faculty.personalAvailabilityNote}
                    </div>
                  )}
                </div>

                <div>
                  <div className="font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    Published Consultation Hours
                  </div>
                  {faculty.consultationHours.length === 0 ? (
                    <div className="text-slate-500">
                      Not Available — use &quot;Ask a Doubt&quot; or &quot;Schedule a Faculty Meeting&quot; to request an appointment.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {faculty.consultationHours.map((slot, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2"
                        >
                          <span className="font-mono font-semibold text-slate-900 dark:text-white">
                            {slot.day} · {slot.startTime}–{slot.endTime}
                          </span>
                          <span className="text-slate-500">{slot.mode || 'In-Person'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: OFFICE LOCATION & BLOCK LOCATOR */}
      {tab === 'LOCATION' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div
            className={`rounded-xl border p-5 space-y-4 transition-all ${
              highlightLocation
                ? 'border-[#0F294A] dark:border-amber-500 ring-2 ring-[#0F294A]/20 dark:ring-amber-500/30 bg-[#0F294A]/5 dark:bg-amber-500/10'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
            }`}
          >
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <MapPin className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
              Assigned Faculty Office Location
            </h2>
            <dl className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <dt className="text-slate-500">Assigned Room Number</dt>
                <dd className="mt-1 text-base font-mono font-bold text-[#0F294A] dark:text-amber-400">
                  {faculty.assignedRoom?.roomNumber || 'Not Assigned'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Building / Block</dt>
                <dd className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                  {faculty.assignedRoom?.building || faculty.departmentBlock || 'Not Available'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Floor</dt>
                <dd className="mt-1 font-semibold text-slate-800 dark:text-slate-200">
                  {faculty.assignedRoom?.floor || 'Not Available'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Department Office</dt>
                <dd className="mt-1 font-semibold text-slate-800 dark:text-slate-200">
                  {faculty.departmentOfficeRoom || `${faculty.departmentBlock} (${faculty.departmentCode})`}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Campus Block Highlight</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {OFFICIAL_BLOCKS.map((blk) => {
                const targetBlock = (faculty.assignedRoom?.building || faculty.departmentBlock || '').toLowerCase();
                const active = targetBlock === blk.toLowerCase();
                return (
                  <div
                    key={blk}
                    className={`rounded-lg border p-3 text-center ${
                      active
                        ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A] dark:bg-amber-600 text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <div className="text-xs font-bold font-mono">{blk}</div>
                    {active && <div className="text-[10px] mt-0.5 opacity-90">Faculty Block</div>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ASK A DOUBT MODAL (Students / CR) */}
      {showDoubtModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitDoubt}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Ask a Doubt — {faculty.fullName}
                </h3>
                <p className="text-xs text-slate-500">
                  Student: {user.fullName} {user.prn ? `(${user.prn})` : ''}
                </p>
              </div>
              <button type="button" onClick={() => setShowDoubtModal(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Subject</label>
                  <select
                    value={doubtForm.subjectId}
                    onChange={(e) => setDoubtForm({ ...doubtForm, subjectId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">General / Department Query</option>
                    {studentSubjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Consultation Method
                  </label>
                  <select
                    value={doubtForm.consultationMethod}
                    onChange={(e) => setDoubtForm({ ...doubtForm, consultationMethod: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="FACE_TO_FACE">Face-to-Face (Cabin / Dept)</option>
                    <option value="ONLINE">Online Consultation</option>
                    <option value="EMAIL">Email / Written Answer</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Doubt Title *</label>
                <input
                  required
                  type="text"
                  value={doubtForm.title}
                  onChange={(e) => setDoubtForm({ ...doubtForm, title: e.target.value })}
                  placeholder="e.g., Clarification on Module 3 Backpropagation derivation"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Detailed Description *
                </label>
                <textarea
                  required
                  rows={4}
                  value={doubtForm.description}
                  onChange={(e) => setDoubtForm({ ...doubtForm, description: e.target.value })}
                  placeholder="Explain your question clearly so the faculty can prepare or reply directly..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Preferred Date</label>
                  <input
                    type="date"
                    value={doubtForm.preferredDate}
                    onChange={(e) => setDoubtForm({ ...doubtForm, preferredDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Preferred Time</label>
                  <input
                    type="time"
                    value={doubtForm.preferredTime}
                    onChange={(e) => setDoubtForm({ ...doubtForm, preferredTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowDoubtModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={doubtSaving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer disabled:opacity-60"
              >
                {doubtSaving ? 'Submitting...' : 'Submit Academic Doubt'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SCHEDULE A FACULTY MEETING MODAL */}
      {showMeetingModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleScheduleMeeting}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Schedule Faculty Meeting
                </h3>
                <p className="text-xs text-slate-500">Inviting: {faculty.fullName} ({faculty.departmentCode})</p>
              </div>
              <button type="button" onClick={() => setShowMeetingModal(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Meeting Title *</label>
                <input
                  required
                  type="text"
                  value={meetingForm.title}
                  onChange={(e) => setMeetingForm({ ...meetingForm, title: e.target.value })}
                  placeholder="e.g., Lab Assessment & Curriculum Sync"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Meeting Type</label>
                  <select
                    value={meetingForm.meetingType}
                    onChange={(e) => setMeetingForm({ ...meetingForm, meetingType: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="ACADEMIC">Academic</option>
                    <option value="DEPARTMENT">Department</option>
                    <option value="RESEARCH">Research</option>
                    <option value="PROJECT_DISCUSSION">Project Discussion</option>
                    <option value="ADMINISTRATIVE">Administrative</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Date *</label>
                  <input
                    required
                    type="date"
                    value={meetingForm.meetingDate}
                    onChange={(e) => {
                      setMeetingForm({ ...meetingForm, meetingDate: e.target.value });
                      void checkMeetingSlots(e.target.value);
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>

              {/* Conflict-free slot suggestions */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  {checkingSlots
                    ? 'Checking timetable & meeting availability...'
                    : `Conflict-Free 1-Hour Slots (${freeSlots.length} available)`}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {freeSlots.slice(0, 8).map((s) => (
                    <button
                      key={`${s.startTime}-${s.endTime}`}
                      type="button"
                      onClick={() =>
                        setMeetingForm((f) => ({ ...f, startTime: s.startTime, endTime: s.endTime }))
                      }
                      className={`px-2 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                        meetingForm.startTime === s.startTime && meetingForm.endTime === s.endTime
                          ? 'bg-[#0F294A] border-[#0F294A] text-white dark:bg-amber-600 dark:border-amber-600'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {s.startTime}–{s.endTime}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Start Time *</label>
                  <input
                    required
                    type="time"
                    value={meetingForm.startTime}
                    onChange={(e) => setMeetingForm({ ...meetingForm, startTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">End Time *</label>
                  <input
                    required
                    type="time"
                    value={meetingForm.endTime}
                    onChange={(e) => setMeetingForm({ ...meetingForm, endTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Preferred Location
                </label>
                <input
                  type="text"
                  value={meetingForm.preferredLocation}
                  onChange={(e) => setMeetingForm({ ...meetingForm, preferredLocation: e.target.value })}
                  placeholder="e.g., M-Block Conference Room / Online"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Agenda / Notes</label>
                <textarea
                  rows={2}
                  value={meetingForm.description}
                  onChange={(e) => setMeetingForm({ ...meetingForm, description: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowMeetingModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={meetingSaving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer disabled:opacity-60"
              >
                {meetingSaving ? 'Scheduling...' : 'Send Meeting Invite'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADMIN EDIT FACULTY PROFILE MODAL */}
      {showEditProfile && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProfileDetails}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Faculty Profile</h3>
              <button type="button" onClick={() => setShowEditProfile(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Full Name</label>
                  <input
                    required
                    type="text"
                    value={editForm.fullName}
                    onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Designation</label>
                  <input
                    list="vvce-designations"
                    value={editForm.designation}
                    onChange={(e) => setEditForm({ ...editForm, designation: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <datalist id="vvce-designations">
                    <option value="Head of Department (HOD)" />
                    <option value="Professor" />
                    <option value="Associate Professor" />
                    <option value="Senior Assistant Professor" />
                    <option value="Assistant Professor" />
                    <option value="Lecturer" />
                    <option value="Visiting Faculty" />
                    <option value="Lab Instructor" />
                  </datalist>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Date of Joining</label>
                  <input
                    type="date"
                    value={editForm.dateOfJoining}
                    onChange={(e) => setEditForm({ ...editForm, dateOfJoining: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Verified Experience (Years)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={editForm.experienceYears}
                    onChange={(e) => setEditForm({ ...editForm, experienceYears: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Educational Qualifications
                </label>
                <input
                  type="text"
                  value={editForm.qualification}
                  onChange={(e) => setEditForm({ ...editForm, qualification: e.target.value })}
                  placeholder="e.g., Ph.D., M.Tech (CSE)"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Specialization / Research Interests
                </label>
                <input
                  type="text"
                  value={editForm.specialization}
                  onChange={(e) => setEditForm({ ...editForm, specialization: e.target.value })}
                  placeholder="e.g., Machine Learning, Computer Vision, Distributed Systems"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Status</label>
                  <select
                    value={editForm.status}
                    onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="ON_LEAVE">On Leave</option>
                    <option value="INACTIVE">Inactive</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editForm.showEmailPublic}
                    onChange={(e) => setEditForm({ ...editForm, showEmailPublic: e.target.checked })}
                  />
                  <span>Display institutional email publicly</span>
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEditProfile(false)}
                className="px-3.5 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer"
              >
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
