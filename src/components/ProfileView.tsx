import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  DoorOpen,
  Eye,
  EyeOff,
  GitPullRequest,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  Phone,
  Send,
  ShieldCheck,
  Sparkles,
  UserCircle,
  UserPlus,
} from 'lucide-react';
import type {
  AuthUser,
  BrandingConfig,
  ChangeRequestItem,
  FacultyRoomSummary,
  ReferenceData,
  StudentAcademicRecordItem,
  StudentBacklogSubject,
  UserRole,
} from '../types';
import { apiFetch, setSessionToken } from '../lib/api';
import { checkStrongPassword, generateStrongPassword } from '../lib/passwordPolicy';
import { VVCELogo } from './VVCELogo';

interface ProfileViewProps {
  user: AuthUser;
  branding: BrandingConfig;
  reference: ReferenceData;
  onUserUpdated: (next: AuthUser) => void;
  onOpenCreateAccount?: () => void;
  onOpenRequests?: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Admin (Super Admin)',
  COLLEGE_ADMIN: 'College Admin',
  DEAN: 'Dean',
  DEPT_ADMIN: 'Department Admin',
  HOD: 'Head of Department (HOD)',
  FACULTY: 'Faculty',
  NON_FACULTY: 'Non-Faculty Staff',
  CR: 'Class Representative (CR)',
  STUDENT: 'Student',
};

export const ProfileView: React.FC<ProfileViewProps> = ({
  user,
  branding,
  reference,
  onUserUpdated,
  onOpenCreateAccount,
  onOpenRequests,
}) => {
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isStaff = isAdmin || user.role === 'FACULTY';
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const canRequestProfileChange = !isAdmin; // Students, CRs, Faculty, Non-Faculty

  const myDept = reference.departments.find((d) => d.id === user.departmentId);
  const mySection = reference.sections.find((s) => s.id === user.sectionId);
  const myFaculty = reference.faculty.find((f) => f.userId === user.id || f.email === user.email);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [wasGenerated, setWasGenerated] = useState(false);
  const [copiedNewPass, setCopiedNewPass] = useState(false);
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [passSaving, setPassSaving] = useState(false);
  const [passError, setPassError] = useState<string | null>(null);
  const [passSuccess, setPassSuccess] = useState<string | null>(null);
  const passwordStrength = checkStrongPassword(newPassword);

  // Admin direct contact update state
  const [phone, setPhone] = useState(user.phone || '');
  const [designation, setDesignation] = useState(user.designation || myFaculty?.designation || '');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

  // Multi-field Profile Change Request state (PRN/ID, Name, DOB, Dept, Section, Father's Name, Phone + note)
  const [reqPrn, setReqPrn] = useState('');
  const [reqFullName, setReqFullName] = useState('');
  const [reqDob, setReqDob] = useState('');
  const [reqFatherName, setReqFatherName] = useState('');
  const [reqDepartmentId, setReqDepartmentId] = useState('');
  const [reqSectionId, setReqSectionId] = useState('');
  const [reqPhone, setReqPhone] = useState('');
  const [reqNote, setReqNote] = useState('');
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [reqError, setReqError] = useState<string | null>(null);
  const [reqSuccess, setReqSuccess] = useState<string | null>(null);
  const [profileRequests, setProfileRequests] = useState<ChangeRequestItem[]>([]);
  const [academicHistory, setAcademicHistory] = useState<StudentAcademicRecordItem[]>([]);
  const [pendingBacklogs, setPendingBacklogs] = useState<StudentBacklogSubject[]>([]);
  const [myAssignedRoom, setMyAssignedRoom] = useState<FacultyRoomSummary | null>(myFaculty?.assignedRoom || null);
  const [myRoomLoaded, setMyRoomLoaded] = useState(false);

  // Student academic mentoring & subjects profile
  const [studentProfileData, setStudentProfileData] = useState<{
    homeRoom: { roomNumber: string; building: string; floor: string } | null;
    guardianName: string;
    guardianPhone: string;
    classTeacher: {
      fullName: string;
      designation: string;
      email: string;
      phone: string | null;
      cabin: { roomNumber: string; building: string; floor: string; visitingHours: string } | null;
    } | null;
    mentor: {
      fullName: string;
      designation: string;
      email: string;
      phone: string | null;
      cabin: { roomNumber: string; building: string; floor: string; visitingHours: string } | null;
    } | null;
    subjects: Array<{
      subjectId: number;
      code: string;
      name: string;
      credits: number;
      type: string;
      isAssigned: boolean;
      facultyName: string;
      facultyEmail: string | null;
      facultyCabin: string;
    }>;
    totalCredits: number;
  } | null>(null);
  const [guardianName, setGuardianName] = useState(user.guardianName || '');
  const [guardianPhone, setGuardianPhone] = useState(user.guardianPhone || '');
  const [savingGuardian, setSavingGuardian] = useState(false);
  const [guardianMsg, setGuardianMsg] = useState<string | null>(null);

  const isFacultyLike = ['FACULTY', 'HOD', 'DEAN'].includes(user.role) || Boolean(myFaculty);

  const loadMyProfileRequests = async () => {
    if (!canRequestProfileChange) return;
    try {
      const list = await apiFetch<ChangeRequestItem[]>('/api/change-requests');
      setProfileRequests(
        (list || []).filter(
          (r) =>
            r.requesterId === user.id &&
            ['PROFILE_CHANGE', 'PHONE_CHANGE', 'PROFILE_CORRECTION'].includes(r.requestType)
        )
      );
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setPhone(user.phone || '');
  }, [user.phone]);

  useEffect(() => {
    loadMyProfileRequests();
  }, [canRequestProfileChange, user.id]);

  useEffect(() => {
    if (!isStudentOrCr) return;
    apiFetch<{
      activeSupplementaryBacklogs: StudentBacklogSubject[];
      records: StudentAcademicRecordItem[];
    }>(`/api/students/${user.id}/academic-history`)
      .then((res) => {
        setAcademicHistory(res.records || []);
        setPendingBacklogs(res.activeSupplementaryBacklogs || []);
      })
      .catch(() => {});

    apiFetch<NonNullable<typeof studentProfileData>>('/api/student/academic-profile')
      .then((res) => {
        setStudentProfileData(res);
        setGuardianName(res.guardianName || user.guardianName || '');
        setGuardianPhone(res.guardianPhone || user.guardianPhone || '');
      })
      .catch(() => {});
  }, [isStudentOrCr, user.id, user.guardianName, user.guardianPhone]);

  const handleSaveGuardian = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGuardian(true);
    setGuardianMsg(null);
    try {
      const res = await apiFetch<{ guardianName: string | null; guardianPhone: string | null }>(
        '/api/profile/guardian',
        {
          method: 'PATCH',
          body: JSON.stringify({ guardianName: guardianName.trim(), guardianPhone: guardianPhone.trim() }),
        }
      );
      onUserUpdated({
        ...user,
        guardianName: res.guardianName,
        guardianPhone: res.guardianPhone,
      });
      setGuardianMsg('Guardian contact details updated.');
    } catch (err) {
      setGuardianMsg(err instanceof Error ? err.message : 'Unable to save guardian contact.');
    } finally {
      setSavingGuardian(false);
    }
  };

  useEffect(() => {
    if (!isFacultyLike) return;
    apiFetch<{ assignedRoom: FacultyRoomSummary | null }>('/api/faculty-rooms/my-room')
      .then((res) => {
        setMyAssignedRoom(res.assignedRoom || myFaculty?.assignedRoom || null);
        setMyRoomLoaded(true);
      })
      .catch(() => {
        setMyAssignedRoom(myFaculty?.assignedRoom || null);
        setMyRoomLoaded(true);
      });
  }, [isFacultyLike, user.id, myFaculty]);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassError(null);
    setPassSuccess(null);

    if (!currentPassword || !newPassword || !confirmPassword) {
      setPassError('Please fill in all password fields.');
      return;
    }
    if (!passwordStrength.valid) {
      setPassError(passwordStrength.error || 'Choose a stronger password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPassError('New password and confirmation do not match.');
      return;
    }

    setPassSaving(true);
    try {
      const res = await apiFetch<{
        updated: boolean;
        token?: string;
        user: AuthUser;
        emailedGeneratedPassword?: boolean;
      }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword, wasGenerated }),
      });
      if (res.token) {
        setSessionToken(res.token);
      }
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setWasGenerated(false);
      setCopiedNewPass(false);
      setPassSuccess(
        res.emailedGeneratedPassword
          ? `Password updated successfully and your generated password was emailed to ${user.email}.`
          : 'Password updated successfully. Use your new password on your next sign-in.'
      );
    } catch (err) {
      setPassError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setPassSaving(false);
    }
  };

  const handleStaffProfileUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setProfileSuccess(null);

    setProfileSaving(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          phone: phone.trim(),
          designation: designation.trim(),
        }),
      });
      onUserUpdated(res.user);
      setProfileSuccess('Institutional staff profile updated.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to update profile details.');
    } finally {
      setProfileSaving(false);
    }
  };

  const handleSubmitProfileChangeRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setReqError(null);
    setReqSuccess(null);

    const fieldUpdates: Record<string, string | number> = {};
    if (!isStudentOrCr && reqPrn.trim()) fieldUpdates.prn = reqPrn.trim().replace(/\s+/g, '').toUpperCase();
    if (reqFullName.trim()) fieldUpdates.fullName = reqFullName.trim();
    if (reqDob.trim()) fieldUpdates.dob = reqDob.trim();
    if (reqFatherName.trim()) fieldUpdates.fatherName = reqFatherName.trim();
    if (reqDepartmentId) fieldUpdates.departmentId = Number(reqDepartmentId);
    if (isStudentOrCr && reqSectionId) fieldUpdates.sectionId = Number(reqSectionId);
    if (reqPhone.trim()) {
      const digits = reqPhone.replace(/[^0-9]/g, '');
      if (digits.length < 10 || digits.length > 15) {
        setReqError('Phone number must contain 10 to 15 digits.');
        return;
      }
      fieldUpdates.phone = reqPhone.trim();
    }

    if (Object.keys(fieldUpdates).length === 0) {
      setReqError('Fill in at least one field you want Administration to update.');
      return;
    }

    const changedLabels = Object.keys(fieldUpdates).map((k) =>
      k === 'prn'
        ? isStudentOrCr
          ? 'PRN'
          : 'Employee ID'
        : k === 'fullName'
        ? 'Full Name'
        : k === 'dob'
        ? 'Date of Birth'
        : k === 'fatherName'
        ? "Father's Name"
        : k === 'departmentId'
        ? 'Department'
        : k === 'sectionId'
        ? 'Section'
        : 'Phone'
    );

    setReqSubmitting(true);
    try {
      await apiFetch('/api/change-requests', {
        method: 'POST',
        body: JSON.stringify({
          requestType: 'PROFILE_CHANGE',
          title: `Profile Update Request (${changedLabels.join(', ')})`,
          description: reqNote.trim() || `Requested update to ${changedLabels.join(', ')}.`,
          fieldUpdates,
          priority: 'NORMAL',
        }),
      });
      setReqPrn('');
      setReqFullName('');
      setReqDob('');
      setReqFatherName('');
      setReqDepartmentId('');
      setReqSectionId('');
      setReqPhone('');
      setReqNote('');
      setReqSuccess('Profile change request submitted to VVCE Administration for approval.');
      await loadMyProfileRequests();
    } catch (err) {
      setReqError(err instanceof Error ? err.message : 'Unable to submit profile change request.');
    } finally {
      setReqSubmitting(false);
    }
  };

  const loginIdentifierDisplay = isStudentOrCr
    ? user.prn || 'Not assigned'
    : user.employeeId || myFaculty?.facultyCode || 'Institutional Staff';

  const accountStatusLabel = (user.accountStatus || 'ACTIVE').replace(/_/g, ' ');

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Institutional Account
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            My Profile &amp; Account Security
          </h1>
        </div>
        {isAdmin && onOpenCreateAccount && (
          <button
            type="button"
            onClick={onOpenCreateAccount}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            Manage Campus Accounts
          </button>
        )}
      </div>

      {/* First-login password reminder */}
      {user.mustResetPassword && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
            <p className="font-semibold text-sm">Action Required: Update Your Temporary Password</p>
            <p className="mt-0.5">
              You signed in with an initial or administrator-reset password. Use the <strong>Change Password</strong> panel below to set a private password for your account.
            </p>
          </div>
        </div>
      )}

      {/* Identity Overview Banner */}
      <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-xl bg-[#0F294A] dark:bg-amber-600 text-white text-xl font-bold flex items-center justify-center shrink-0">
              {user.fullName.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">{user.fullName}</h2>
                <span className="text-xs font-semibold text-[#0F294A] dark:text-amber-400">
                  · {ROLE_LABELS[user.role] || user.role}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5 font-mono">
                <Mail className="w-3.5 h-3.5" />
                {user.email}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5 self-start sm:self-center">
            <VVCELogo logoUrl={branding.logoUrl} size="md" />
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <p className="font-semibold text-slate-800 dark:text-slate-200">{branding.shortName}, Mysuru</p>
              <p>Academic Year {user.academicYear || '2026-27'}</p>
            </div>
          </div>
        </div>

        {/* Institutional Details Grid */}
        <dl className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 text-sm">
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <GraduationCap className="w-3.5 h-3.5" />
              {isStudentOrCr ? 'PRN / USN (Login ID)' : 'Employee / College ID'}
            </dt>
            <dd className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-1">
              {loginIdentifierDisplay}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5" />
              Department
            </dt>
            <dd className="font-medium text-slate-900 dark:text-white mt-1">
              {myDept ? `${myDept.code} — ${myDept.name}` : 'All Departments / Central Administration'}
            </dd>
          </div>

          {mySection ? (
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Semester / Section / Batch</dt>
              <dd className="font-medium text-slate-900 dark:text-white mt-1">
                Semester {mySection.semester} · Section {mySection.name}
                {user.labBatch ? ` · Lab Batch ${user.labBatch}` : ''}
              </dd>
            </div>
          ) : (
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Designation / Role</dt>
              <dd className="font-medium text-slate-900 dark:text-white mt-1">
                {user.designation || myFaculty?.designation || ROLE_LABELS[user.role]}
              </dd>
            </div>
          )}

          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5" />
              Date of Birth
            </dt>
            <dd className="font-mono text-sm font-medium text-slate-900 dark:text-white mt-1">
              {user.dob || <span className="text-slate-400 font-sans text-xs font-normal">Not on file</span>}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <UserCircle className="w-3.5 h-3.5" />
              Father&apos;s Name
            </dt>
            <dd className="font-medium text-slate-900 dark:text-white mt-1">
              {user.fatherName || <span className="text-slate-400 text-xs font-normal">Not on file</span>}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5" />
              Verified Contact Phone
            </dt>
            <dd className="font-mono text-sm font-medium text-slate-900 dark:text-white mt-1">
              {user.phone || <span className="text-slate-400 font-sans text-xs font-normal">Not on file</span>}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5" />
              Login Status
            </dt>
            <dd className="text-sm font-semibold text-emerald-700 dark:text-emerald-400 mt-1">
              {accountStatusLabel}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              Last Sign-In
            </dt>
            <dd className="font-mono text-xs font-medium text-slate-700 dark:text-slate-300 mt-1">
              {user.lastLoginAt
                ? new Date(user.lastLoginAt).toLocaleString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : 'Current session'}
            </dd>
          </div>
        </dl>

        {canRequestProfileChange && (
          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              Institutional records are protected. Submit a verified change request below to update PRN/ID, Name, DOB, Department, Section, or Father&apos;s Name.
            </span>
            {onOpenRequests && (
              <button
                type="button"
                onClick={onOpenRequests}
                className="font-semibold text-[#0F294A] dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
              >
                Open Change Requests
              </button>
            )}
          </div>
        )}
      </div>

      {/* Student Class Teacher, Mentor, Home Classroom, Guardian & Semester Subjects */}
      {isStudentOrCr && studentProfileData && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Class Teacher Card */}
            <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                Class Teacher
              </div>
              {studentProfileData.classTeacher ? (
                <div className="space-y-1.5 text-xs">
                  <div className="text-base font-bold text-slate-900 dark:text-white">
                    {studentProfileData.classTeacher.fullName}
                  </div>
                  <div className="text-slate-500">{studentProfileData.classTeacher.designation}</div>
                  <div className="font-mono text-slate-700 dark:text-slate-300">
                    Email: {studentProfileData.classTeacher.email}
                  </div>
                  <div className="font-mono text-slate-700 dark:text-slate-300">
                    Phone: {studentProfileData.classTeacher.phone || 'Not on file'}
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">
                    Cabin:{' '}
                    {studentProfileData.classTeacher.cabin
                      ? `${studentProfileData.classTeacher.cabin.roomNumber} (${studentProfileData.classTeacher.cabin.building}, ${studentProfileData.classTeacher.cabin.floor})`
                      : 'Not assigned'}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Not assigned yet for your section.</p>
              )}
            </div>

            {/* Mentor Card */}
            <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                Assigned Mentor
              </div>
              {studentProfileData.mentor ? (
                <div className="space-y-1.5 text-xs">
                  <div className="text-base font-bold text-slate-900 dark:text-white">
                    {studentProfileData.mentor.fullName}
                  </div>
                  <div className="text-slate-500">{studentProfileData.mentor.designation}</div>
                  <div className="font-mono text-slate-700 dark:text-slate-300">
                    Email: {studentProfileData.mentor.email}
                  </div>
                  <div className="font-mono text-slate-700 dark:text-slate-300">
                    Phone: {studentProfileData.mentor.phone || 'Not on file'}
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">
                    Cabin:{' '}
                    {studentProfileData.mentor.cabin
                      ? `${studentProfileData.mentor.cabin.roomNumber} (${studentProfileData.mentor.cabin.building}, ${studentProfileData.mentor.cabin.floor})`
                      : 'Not assigned'}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Not assigned yet.</p>
              )}
            </div>
          </div>

          {/* Guardian Contact Editor + Section Home Classroom */}
          <form
            onSubmit={handleSaveGuardian}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-3"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Parent / Guardian Contact &amp; Home Classroom
                </h2>
                <p className="text-xs text-slate-500">
                  Shared only with your Mentor, Class Teacher, and College Administration.
                </p>
              </div>
              {studentProfileData.homeRoom && (
                <span className="text-xs font-semibold text-[#0F294A] dark:text-amber-400">
                  Home Classroom: {studentProfileData.homeRoom.roomNumber} ({studentProfileData.homeRoom.building}, {studentProfileData.homeRoom.floor})
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Guardian Name
                </label>
                <input
                  type="text"
                  value={guardianName}
                  onChange={(e) => setGuardianName(e.target.value)}
                  placeholder="Parent / Guardian full name"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Guardian Phone
                </label>
                <input
                  type="tel"
                  value={guardianPhone}
                  onChange={(e) => setGuardianPhone(e.target.value)}
                  placeholder="+91 98XXXXXXXX"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <button
                type="submit"
                disabled={savingGuardian}
                className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {savingGuardian ? 'Saving...' : 'Save Guardian Contact'}
              </button>
            </div>
            {guardianMsg && <p className="text-xs text-emerald-700 dark:text-emerald-400">{guardianMsg}</p>}
          </form>

          {/* Subjects & Handling Faculty Table */}
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Current Semester Subjects &amp; Handling Faculty
                </h2>
                <p className="text-xs text-slate-500">
                  Registered subjects for your semester and section with faculty contact and cabin locations.
                </p>
              </div>
              <div className="text-right">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">Total Credits</div>
                <div className="text-lg font-bold font-mono text-[#0F294A] dark:text-amber-400">
                  {studentProfileData.totalCredits}
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-2.5 px-4">Code</th>
                    <th className="py-2.5 px-4">Subject Name</th>
                    <th className="py-2.5 px-4">Credits</th>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4">Handling Faculty</th>
                    <th className="py-2.5 px-4">Faculty Email &amp; Cabin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {studentProfileData.subjects.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        No subjects found for your semester yet.
                      </td>
                    </tr>
                  ) : (
                    studentProfileData.subjects.map((sub) => (
                      <tr key={sub.subjectId}>
                        <td className="py-2.5 px-4 font-mono font-bold text-[#0F294A] dark:text-amber-400">
                          {sub.code}
                        </td>
                        <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-white">{sub.name}</td>
                        <td className="py-2.5 px-4 font-mono font-semibold">{sub.credits}</td>
                        <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{sub.type}</td>
                        <td className="py-2.5 px-4">
                          <span className={sub.isAssigned ? 'font-medium text-slate-900 dark:text-white' : 'text-slate-400 italic'}>
                            {sub.facultyName}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                          {sub.isAssigned ? (
                            <div>
                              <div className="font-mono text-[11px]">{sub.facultyEmail || '—'}</div>
                              <div className="text-[11px] text-slate-500">{sub.facultyCabin}</div>
                            </div>
                          ) : (
                            <span className="text-slate-400 italic">Not assigned</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Assigned Faculty Room (Read-only for Faculty / HOD / Dean) */}
      {isFacultyLike && (
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2.5">
              <DoorOpen className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Assigned Faculty Room
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Official cabin/office assignment maintained by VVCE Administration.
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <Lock className="w-3.5 h-3.5" />
              Read-only (Admin managed)
            </span>
          </div>

          {myAssignedRoom ? (
            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Assigned Room</dt>
                <dd className="font-mono text-base font-bold text-[#0F294A] dark:text-amber-400 mt-1">
                  Room {myAssignedRoom.roomNumber}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Building / Block &amp; Floor</dt>
                <dd className="font-medium text-slate-900 dark:text-white mt-1">
                  {myAssignedRoom.building} · {myAssignedRoom.floor}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Room Type &amp; Capacity</dt>
                <dd className="font-medium text-slate-900 dark:text-white mt-1">
                  {myAssignedRoom.roomType.replace(/_/g, ' ')} · {myAssignedRoom.capacity} seat(s)
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Allocation Details</dt>
                <dd className="text-xs font-medium text-slate-800 dark:text-slate-200 mt-1">
                  {myAssignedRoom.allocationType === 'AUTOMATIC'
                    ? 'Automatic'
                    : myAssignedRoom.allocationType === 'TRANSFER'
                    ? 'Transfer'
                    : 'Manual'}
                  {' · '}
                  {myAssignedRoom.allocationDate
                    ? new Date(myAssignedRoom.allocationDate).toLocaleDateString('en-IN')
                    : 'Active'}
                </dd>
              </div>
              {myAssignedRoom.facilities && myAssignedRoom.facilities.length > 0 && (
                <div className="sm:col-span-2 lg:col-span-4 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <dt className="text-xs text-slate-500 dark:text-slate-400">Room Facilities</dt>
                  <dd className="text-xs text-slate-700 dark:text-slate-300 mt-1">
                    {myAssignedRoom.facilities.join(' · ')}
                  </dd>
                </div>
              )}
            </dl>
          ) : (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
              {myRoomLoaded
                ? 'No faculty room has been assigned to your profile yet. Please contact VVCE Administration.'
                : 'Loading assigned faculty room...'}
            </div>
          )}
        </div>
      )}

      {/* Two-Column Action Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Change Password Card */}
        <form
          onSubmit={handleChangePassword}
          className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 self-start"
        >
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">Change Password</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Update your login password anytime. Passwords are stored using cryptographic hashing.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Current Password
            </label>
            <div className="relative">
              <input
                type={showCurrent ? 'text' : 'password'}
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter your current password"
                autoComplete="current-password"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3 pr-10 py-2 text-sm text-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                New Strong Password
              </label>
              <button
                type="button"
                onClick={() => {
                  const pwd = generateStrongPassword(12);
                  setNewPassword(pwd);
                  setConfirmPassword(pwd);
                  setWasGenerated(true);
                  setShowNew(true);
                  setCopiedNewPass(false);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                Generate strong password
              </button>
            </div>
            <div className="relative">
              <input
                type={showNew ? 'text' : 'password'}
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  setWasGenerated(false);
                  setCopiedNewPass(false);
                }}
                placeholder="Min 8 chars with A-Z, a-z, 0-9, symbol"
                autoComplete="new-password"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3 pr-16 py-2 text-sm font-mono text-slate-900 dark:text-white"
              />
              <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {newPassword && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(newPassword);
                      setCopiedNewPass(true);
                    }}
                    className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                    title="Copy password"
                  >
                    {copiedNewPass ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowNew((v) => !v)}
                  className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label={showNew ? 'Hide new password' : 'Show new password'}
                >
                  {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
              {[
                ['8+ characters', passwordStrength.checks.length],
                ['Uppercase (A-Z)', passwordStrength.checks.upper],
                ['Lowercase (a-z)', passwordStrength.checks.lower],
                ['Number (0-9)', passwordStrength.checks.number],
                ['Symbol (@#$!)', passwordStrength.checks.symbol],
              ].map(([label, ok]) => (
                <span
                  key={String(label)}
                  className={ok ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-400'}
                >
                  {ok ? '✓' : '○'} {label}
                </span>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              {wasGenerated
                ? `This generated password will be emailed to ${user.email} when you save.`
                : 'Passwords you type yourself are never emailed.'}
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Confirm New Password
            </label>
            <input
              type={showNew ? 'text' : 'password'}
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your new password"
              autoComplete="new-password"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>

          {passError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {passError}
            </div>
          )}
          {passSuccess && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {passSuccess}
            </div>
          )}

          <button
            type="submit"
            disabled={passSaving || !passwordStrength.valid}
            className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
          >
            {passSaving ? 'Updating Password...' : 'Update Password'}
          </button>
        </form>

        {/* Right Card: Profile Change Request (Student / CR / Faculty / Non-Faculty) OR Admin Contact Edit */}
        {canRequestProfileChange ? (
          <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <GitPullRequest className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Request Profile / Record Change
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Fill only the fields you want corrected. Requests go to Administration with an old-to-new comparison and full audit trail.
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmitProfileChangeRequest} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  {isStudentOrCr ? (
                    <>
                      <label className="flex items-center justify-between text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                        <span>USN / PRN</span>
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                          <Lock className="w-3 h-3" />
                          Fixed
                        </span>
                      </label>
                      <div
                        aria-label="Fixed USN / PRN"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-100 dark:bg-slate-900/70 px-3 py-1.5 text-xs font-mono font-semibold text-slate-700 dark:text-slate-300 select-all cursor-not-allowed"
                      >
                        {loginIdentifierDisplay}
                      </div>
                    </>
                  ) : (
                    <>
                      <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Proposed Employee ID
                      </label>
                      <input
                        type="text"
                        value={reqPrn}
                        onChange={(e) => setReqPrn(e.target.value)}
                        placeholder={`Current: ${loginIdentifierDisplay}`}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Proposed Full Name
                  </label>
                  <input
                    type="text"
                    value={reqFullName}
                    onChange={(e) => setReqFullName(e.target.value)}
                    placeholder={`Current: ${user.fullName}`}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Proposed Date of Birth
                  </label>
                  <input
                    type="date"
                    value={reqDob}
                    onChange={(e) => setReqDob(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Proposed Father&apos;s Name
                  </label>
                  <input
                    type="text"
                    value={reqFatherName}
                    onChange={(e) => setReqFatherName(e.target.value)}
                    placeholder={user.fatherName || "Enter father's full name"}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Proposed Department
                  </label>
                  <select
                    value={reqDepartmentId}
                    onChange={(e) => setReqDepartmentId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">Keep current ({myDept?.code || 'None'})</option>
                    {reference.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                {isStudentOrCr ? (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Proposed Section
                    </label>
                    <select
                      value={reqSectionId}
                      onChange={(e) => setReqSectionId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="">Keep current ({mySection ? `Sem ${mySection.semester} - ${mySection.name}` : 'None'})</option>
                      {reference.sections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.departmentCode || 'VVCE'} · Sem {s.semester} · Sec {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Proposed Phone Number
                    </label>
                    <input
                      type="tel"
                      value={reqPhone}
                      onChange={(e) => setReqPhone(e.target.value)}
                      placeholder={user.phone || '+91 98XXXXXXXX'}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                )}
              </div>

              {isStudentOrCr && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Proposed Phone Number
                  </label>
                  <input
                    type="tel"
                    value={reqPhone}
                    onChange={(e) => setReqPhone(e.target.value)}
                    placeholder={user.phone || '+91 98XXXXXXXX'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Note / Supporting Reason (Optional)
                </label>
                <textarea
                  rows={2}
                  value={reqNote}
                  onChange={(e) => setReqNote(e.target.value)}
                  placeholder="e.g., Spelling correction per SSLC marks card or section transfer order"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                />
              </div>

              {reqError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {reqError}
                </div>
              )}
              {reqSuccess && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {reqSuccess}
                </div>
              )}

              <button
                type="submit"
                disabled={reqSubmitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                {reqSubmitting ? 'Submitting Request...' : 'Submit Profile Change Request'}
              </button>
            </form>

            {/* Live Tracker of Recent Profile Change Requests */}
            {profileRequests.length > 0 && (
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Your Recent Profile Change Requests
                </p>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {profileRequests.slice(0, 4).map((r) => (
                    <div key={r.id} className="py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-white truncate">{r.title}</span>
                        <span
                          className={`font-semibold shrink-0 ${
                            r.status === 'APPROVED' || r.status === 'RESOLVED'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : r.status === 'REJECTED'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {r.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                        <Clock className="w-3 h-3" />
                        Assigned to {r.assignedReviewerName || 'Administration'} ·{' '}
                        {new Date(r.createdAt).toLocaleDateString('en-IN')}
                      </div>
                      {r.reviewNotes && (
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                          Reviewer Remarks: {r.reviewNotes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <form
            onSubmit={handleStaffProfileUpdate}
            className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 self-start"
          >
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Administrator Contact &amp; Designation
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Keep your institutional contact details up to date for timetable and department notices.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Phone Number
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98XXXXXXXX"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              />
            </div>

            {isStaff && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Institutional Designation
                </label>
                <input
                  type="text"
                  value={designation}
                  onChange={(e) => setDesignation(e.target.value)}
                  placeholder="e.g. Professor, HOD, Dean of Academics"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
            )}

            {profileError && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {profileError}
              </div>
            )}
            {profileSuccess && (
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {profileSuccess}
              </div>
            )}

            <button
              type="submit"
              disabled={profileSaving}
              className="w-full sm:w-auto px-5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
            >
              {profileSaving ? 'Saving...' : 'Save Contact Details'}
            </button>
          </form>
        )}
      </div>

      {/* Multi-Semester Academic History & Supplementary Backlogs (Students & CRs) */}
      {isStudentOrCr && (academicHistory.length > 0 || pendingBacklogs.length > 0) && (
        <div className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <GraduationCap className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Multi-Semester Academic History
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Official semester-by-semester progression record and supplementary exam backlog tracking.
              </p>
            </div>
          </div>

          {pendingBacklogs.length > 0 && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 text-xs space-y-1.5">
              <div className="font-bold text-amber-900 dark:text-amber-300">
                Supplementary Exam Backlog Subjects ({pendingBacklogs.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {pendingBacklogs.map((b, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 font-mono text-[11px]"
                  >
                    {b.subjectCode} — {b.subjectName} (Sem {b.semester})
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[600px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-4">Semester</th>
                  <th className="py-2 px-3">Academic Year</th>
                  <th className="py-2 px-3">Section</th>
                  <th className="py-2 px-3">Internal Marks</th>
                  <th className="py-2 px-3">Backlogs</th>
                  <th className="py-2 pl-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {academicHistory.map((rec) => (
                  <tr key={rec.id}>
                    <td className="py-2.5 pr-4 font-semibold text-slate-900 dark:text-white">
                      Semester {rec.semester}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                      {rec.academicYear}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                      {rec.sectionName || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono">{rec.internalMarksAvg}%</td>
                    <td className="py-2.5 px-3 font-mono">
                      {(rec.backlogSubjects || []).filter((b) => !b.cleared).length}
                    </td>
                    <td className="py-2.5 pl-3 font-semibold text-[#0F294A] dark:text-amber-400">
                      {rec.outcome.replace(/_/g, ' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
