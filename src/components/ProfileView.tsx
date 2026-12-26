import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Briefcase,
  Building2,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  DoorOpen,
  Droplets,
  Eye,
  EyeOff,
  FileText,
  GitPullRequest,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  MapPin,
  Pencil,
  Phone,
  PhoneCall,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  UserCircle,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  BrandingConfig,
  ChangeRequestItem,
  FacultyRoomSummary,
  ReferenceData,
  StudentAcademicRecordItem,
  StudentBacklogSubject,
  UserProfileDetails,
  UserRole,
} from '../types';
import { apiFetch, setCsrfToken } from '../lib/api';
import { isGoogleAuthConfigured, signInWithGoogleIdentity } from '../lib/firebase';
import { checkStrongPassword, generateStrongPassword } from '../lib/passwordPolicy';
import { VVCELogo } from './VVCELogo';

interface ProfileViewProps {
  user: AuthUser;
  branding: BrandingConfig;
  reference: ReferenceData;
  initialTab?: ProfileTab;
  onUserUpdated: (next: AuthUser) => void;
  onOpenCreateAccount?: () => void;
  onOpenRequests?: () => void;
}

type ProfileTab = 'OVERVIEW' | 'PERSONAL' | 'PROFESSIONAL' | 'SECURITY';

const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Principal (Super Admin)',
  COLLEGE_ADMIN: 'College Admin',
  DEAN: 'Dean',
  DEPT_ADMIN: 'Department Admin',
  HOD: 'Head of Department (HOD)',
  FACULTY: 'Faculty',
  NON_FACULTY: 'Non-Faculty Staff',
  CR: 'Class Representative (CR)',
  STUDENT: 'Student',
};

const GENDER_OPTIONS = ['Male', 'Female', 'Non-Binary', 'Prefer not to say'] as const;
const BLOOD_GROUP_OPTIONS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
const MAX_PHOTO_BYTES = 1_048_576; // 1 MB

interface PrincipalDraft {
  fullName: string;
  designation: string;
  dob: string;
  gender: string;
  fatherName: string;
  phone: string;
  personalEmail: string;
  address: string;
  bloodGroup: string;
  emergencyContact: string;
  qualification: string;
  specialization: string;
  experienceYears: string;
  joiningDate: string;
  bio: string;
  profilePhotoData: string | null;
}

function createDraftFromProfile(profile: UserProfileDetails | null, user: AuthUser, fallbackDesignation: string): PrincipalDraft {
  return {
    fullName: profile?.fullName ?? user.fullName ?? '',
    designation: profile?.designation ?? user.designation ?? fallbackDesignation ?? '',
    dob: profile?.dob ?? user.dob ?? '',
    gender: profile?.gender ?? '',
    fatherName: profile?.fatherName ?? user.fatherName ?? '',
    phone: profile?.phone ?? user.phone ?? '',
    personalEmail: profile?.personalEmail ?? '',
    address: profile?.address ?? '',
    bloodGroup: profile?.bloodGroup ?? '',
    emergencyContact: profile?.emergencyContact ?? '',
    qualification: profile?.qualification ?? '',
    specialization: profile?.specialization ?? '',
    experienceYears:
      profile?.experienceYears !== null && profile?.experienceYears !== undefined
        ? String(profile.experienceYears)
        : '',
    joiningDate: profile?.joiningDate ?? '',
    bio: profile?.bio ?? '',
    profilePhotoData: profile?.profilePhotoData ?? null,
  };
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'V';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatReadableDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const dt = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

interface InfoRowProps {
  icon: React.ReactNode;
  label: string;
  value: string | null | undefined;
  mono?: boolean;
  readOnly?: boolean;
}

const InfoRow: React.FC<InfoRowProps> = ({ icon, label, value, mono = false, readOnly = false }) => (
  <div className="min-w-0">
    <dt className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
      <span className="text-slate-400 dark:text-slate-500 shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
      {readOnly && <Lock className="w-3 h-3 text-slate-400 dark:text-slate-500 shrink-0" aria-label="Read-only" />}
    </dt>
    <dd
      className={`mt-1 text-sm font-medium break-words ${
        mono ? 'font-mono text-[13px]' : ''
      } ${value ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500 text-xs font-normal italic'}`}
    >
      {value || 'Not added yet'}
    </dd>
  </div>
);

export const ProfileView: React.FC<ProfileViewProps> = ({
  user,
  branding,
  reference,
  initialTab,
  onUserUpdated,
  onOpenCreateAccount,
  onOpenRequests,
}) => {
  const isPrincipal = user.role === 'SUPER_ADMIN';
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isStaff = isAdmin || user.role === 'FACULTY';
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';
  const canRequestProfileChange = !isAdmin;

  const myDept = reference.departments.find((d) => d.id === user.departmentId);
  const mySection = reference.sections.find((s) => s.id === user.sectionId);
  const myFaculty = reference.faculty.find((f) => f.userId === user.id || f.email === user.email);
  const isFacultyLike = ['FACULTY', 'HOD', 'DEAN'].includes(user.role) || Boolean(myFaculty);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Navigation tab (default to Security if temporary password reset is required or requested via reminder)
  const [activeTab, setActiveTab] = useState<ProfileTab>(
    user.mustResetPassword ? 'SECURITY' : initialTab || 'OVERVIEW'
  );
  useEffect(() => {
    if (initialTab && initialTab !== 'OVERVIEW') {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Owner-only private profile state (fetched via GET /api/auth/profile)
  const [profile, setProfile] = useState<UserProfileDetails | null>(null);
  const [profileLoading, setProfileLoading] = useState<boolean>(isPrincipal);
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [photoImgFailed, setPhotoImgFailed] = useState(false);

  // Principal Edit Mode state
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState<PrincipalDraft>(() =>
    createDraftFromProfile(null, user, myFaculty?.designation || '')
  );
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [saveLoading, setSaveLoading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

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

  // Set/Reset password via Google re-verification (Rule 9)
  const [googleNewPassword, setGoogleNewPassword] = useState('');
  const [googleConfirmPassword, setGoogleConfirmPassword] = useState('');
  const [showGooglePass, setShowGooglePass] = useState(false);
  const [googlePassSaving, setGooglePassSaving] = useState(false);
  const [googlePassError, setGooglePassError] = useState<string | null>(null);
  const [googlePassSuccess, setGooglePassSuccess] = useState<string | null>(null);
  const googlePasswordStrength = checkStrongPassword(googleNewPassword);

  // Other Staff Admin contact update state
  const [phone, setPhone] = useState(user.phone || '');
  const [designation, setDesignation] = useState(user.designation || myFaculty?.designation || '');
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [staffSuccess, setStaffSuccess] = useState<string | null>(null);

  // Multi-field Profile Change Request state (Student / CR / Faculty / Non-Faculty)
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

  const loadPrivateProfile = async () => {
    setProfileLoading(true);
    setProfileLoadError(null);
    try {
      const res = await apiFetch<{ profile: UserProfileDetails }>('/api/auth/profile');
      setProfile(res.profile);
      setPhotoImgFailed(false);
      setDraft(createDraftFromProfile(res.profile, user, myFaculty?.designation || ''));
    } catch (err) {
      setProfileLoadError(err instanceof Error ? err.message : 'Unable to load your profile details.');
    } finally {
      setProfileLoading(false);
    }
  };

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
    if (!isPrincipal) return;
    loadPrivateProfile();
  }, [isPrincipal, user.id]);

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

  // Derived display values
  const displayName = profile?.fullName || user.fullName;
  const displayDesignation = profile?.designation || user.designation || myFaculty?.designation || ROLE_LABELS[user.role];
  const activePhotoUrl = isEditing ? draft.profilePhotoData : profile?.profilePhotoData ?? null;
  const loginIdentifierDisplay = isStudentOrCr
    ? user.prn || 'Not assigned'
    : user.employeeId || myFaculty?.facultyCode || 'Institutional Staff';
  const accountStatusLabel = (user.accountStatus || 'ACTIVE').replace(/_/g, ' ');
  const isAccountActive = (user.accountStatus || 'ACTIVE') === 'ACTIVE';

  const completionStats = useMemo(() => {
    if (isPrincipal) {
      const checks: Array<{ label: string; filled: boolean; tab: ProfileTab }> = [
        { label: 'Full Name', filled: Boolean((profile?.fullName ?? user.fullName)?.trim()), tab: 'PERSONAL' },
        {
          label: 'Designation',
          filled: Boolean((profile?.designation ?? user.designation)?.trim()),
          tab: 'PROFESSIONAL',
        },
        { label: 'Profile Photo', filled: Boolean(profile?.profilePhotoData?.trim()), tab: 'PERSONAL' },
        { label: 'Date of Birth', filled: Boolean((profile?.dob ?? user.dob)?.trim()), tab: 'PERSONAL' },
        { label: 'Gender', filled: Boolean(profile?.gender?.trim()), tab: 'PERSONAL' },
        {
          label: "Father's Name",
          filled: Boolean((profile?.fatherName ?? user.fatherName)?.trim()),
          tab: 'PERSONAL',
        },
        { label: 'Phone Number', filled: Boolean((profile?.phone ?? user.phone)?.trim()), tab: 'PERSONAL' },
        { label: 'Personal Email', filled: Boolean(profile?.personalEmail?.trim()), tab: 'PERSONAL' },
        { label: 'Address', filled: Boolean(profile?.address?.trim()), tab: 'PERSONAL' },
        { label: 'Blood Group', filled: Boolean(profile?.bloodGroup?.trim()), tab: 'PERSONAL' },
        { label: 'Emergency Contact', filled: Boolean(profile?.emergencyContact?.trim()), tab: 'PERSONAL' },
        { label: 'Qualification', filled: Boolean(profile?.qualification?.trim()), tab: 'PROFESSIONAL' },
        { label: 'Specialisation', filled: Boolean(profile?.specialization?.trim()), tab: 'PROFESSIONAL' },
        {
          label: 'Years of Experience',
          filled: profile?.experienceYears !== null && profile?.experienceYears !== undefined,
          tab: 'PROFESSIONAL',
        },
        { label: 'Joining Date', filled: Boolean(profile?.joiningDate?.trim()), tab: 'PROFESSIONAL' },
        { label: 'Short Bio', filled: Boolean(profile?.bio?.trim()), tab: 'PROFESSIONAL' },
      ];
      const completed = checks.filter((c) => c.filled).length;
      return {
        completed,
        total: checks.length,
        percentage: Math.round((completed / checks.length) * 100),
        missing: checks.filter((c) => !c.filled),
      };
    }

    const baseChecks: Array<{ label: string; filled: boolean; tab: ProfileTab }> = [
      { label: 'Full Name', filled: Boolean(user.fullName?.trim()), tab: 'OVERVIEW' },
      { label: 'College Email', filled: Boolean(user.email?.trim()), tab: 'OVERVIEW' },
      { label: 'Date of Birth', filled: Boolean(user.dob?.trim()), tab: 'PERSONAL' },
      { label: "Father's Name", filled: Boolean(user.fatherName?.trim()), tab: 'PERSONAL' },
      { label: 'Phone Number', filled: Boolean(user.phone?.trim()), tab: 'PERSONAL' },
      { label: 'Designation', filled: Boolean(displayDesignation?.trim()), tab: 'PROFESSIONAL' },
    ];
    const completed = baseChecks.filter((c) => c.filled).length;
    return {
      completed,
      total: baseChecks.length,
      percentage: Math.round((completed / baseChecks.length) * 100),
      missing: baseChecks.filter((c) => !c.filled),
    };
  }, [isPrincipal, profile, user, displayDesignation]);

  const handleStartEdit = (targetTab?: ProfileTab) => {
    setDraft(createDraftFromProfile(profile, user, myFaculty?.designation || ''));
    setPhotoError(null);
    setSaveError(null);
    setSaveSuccess(null);
    setPhotoImgFailed(false);
    setIsEditing(true);
    if (targetTab) {
      setActiveTab(targetTab);
    } else if (activeTab === 'OVERVIEW' || activeTab === 'SECURITY') {
      setActiveTab('PERSONAL');
    }
  };

  const handleCancelEdit = () => {
    setDraft(createDraftFromProfile(profile, user, myFaculty?.designation || ''));
    setPhotoError(null);
    setSaveError(null);
    setPhotoImgFailed(false);
    setIsEditing(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePhotoSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPhotoError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    const validMime = file.type === 'image/jpeg' || file.type === 'image/png';
    if (!validMime) {
      setPhotoError('Please upload a JPG or PNG image file.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError('Profile photo must be 1 MB or smaller.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === 'string' && /^data:image\/(jpeg|png);base64,/.test(result)) {
        setPhotoImgFailed(false);
        setDraft((prev) => ({ ...prev, profilePhotoData: result }));
        if (!isEditing) setIsEditing(true);
      } else {
        setPhotoError('Unable to read the selected image. Try another JPG or PNG file.');
      }
    };
    reader.onerror = () => {
      setPhotoError('Failed to read the selected image file.');
    };
    reader.readAsDataURL(file);
  };

  const handleRemovePhoto = () => {
    setPhotoError(null);
    setPhotoImgFailed(false);
    setDraft((prev) => ({ ...prev, profilePhotoData: null }));
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!isEditing) setIsEditing(true);
  };

  const handleSavePrincipalProfile = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSaveError(null);
    setSaveSuccess(null);
    setPhotoError(null);

    const trimmedName = draft.fullName.trim();
    if (trimmedName.length < 2) {
      setSaveError('Full name must be at least 2 characters.');
      setActiveTab('PERSONAL');
      return;
    }

    if (draft.personalEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(draft.personalEmail.trim())) {
      setSaveError('Please enter a valid personal email address.');
      setActiveTab('PERSONAL');
      return;
    }

    if (draft.phone.trim()) {
      const digits = draft.phone.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        setSaveError('Phone number must contain 10 to 15 digits.');
        setActiveTab('PERSONAL');
        return;
      }
    }

    if (draft.emergencyContact.trim()) {
      const digits = draft.emergencyContact.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        setSaveError('Emergency contact must include a valid 10 to 15 digit phone number.');
        setActiveTab('PERSONAL');
        return;
      }
    }

    let expValue: number | null = null;
    if (draft.experienceYears.trim() !== '') {
      const parsed = Number(draft.experienceYears.trim());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 70) {
        setSaveError('Years of experience must be a number between 0 and 70.');
        setActiveTab('PROFESSIONAL');
        return;
      }
      expValue = Math.round(parsed * 10) / 10;
    }

    setSaveLoading(true);
    try {
      const payload = {
        fullName: trimmedName,
        designation: draft.designation.trim() || null,
        dob: draft.dob.trim() || null,
        gender: draft.gender.trim() || null,
        fatherName: draft.fatherName.trim() || null,
        phone: draft.phone.trim() || null,
        personalEmail: draft.personalEmail.trim() || null,
        address: draft.address.trim() || null,
        bloodGroup: draft.bloodGroup.trim() || null,
        emergencyContact: draft.emergencyContact.trim() || null,
        qualification: draft.qualification.trim() || null,
        specialization: draft.specialization.trim() || null,
        experienceYears: expValue,
        joiningDate: draft.joiningDate.trim() || null,
        bio: draft.bio.trim() || null,
        profilePhotoData: draft.profilePhotoData,
      };

      const res = await apiFetch<{ user: AuthUser; profile: UserProfileDetails }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });

      setProfile(res.profile);
      setPhotoImgFailed(false);
      setDraft(createDraftFromProfile(res.profile, res.user, myFaculty?.designation || ''));
      onUserUpdated(res.user);
      setIsEditing(false);
      setSaveSuccess('Your profile has been saved securely.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save profile changes.');
    } finally {
      setSaveLoading(false);
    }
  };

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
        csrfToken?: string | null;
        user: AuthUser;
        emailedGeneratedPassword?: boolean;
      }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword, wasGenerated }),
      });
      if (res.csrfToken) {
        setCsrfToken(res.csrfToken);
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

  const handleSetPasswordViaGoogle = async (e: React.FormEvent) => {
    e.preventDefault();
    setGooglePassError(null);
    setGooglePassSuccess(null);

    if (!isGoogleAuthConfigured) {
      setGooglePassError('Google re-verification is currently unavailable. Please contact VVCE Administration.');
      return;
    }
    if (!googlePasswordStrength.valid) {
      setGooglePassError(googlePasswordStrength.error || 'Choose a stronger password.');
      return;
    }
    if (googleNewPassword !== googleConfirmPassword) {
      setGooglePassError('New password and confirmation do not match.');
      return;
    }

    setGooglePassSaving(true);
    try {
      const { idToken } = await signInWithGoogleIdentity();
      const res = await apiFetch<{
        updated: boolean;
        csrfToken?: string | null;
        user: AuthUser;
      }>('/api/auth/set-password-google', {
        method: 'POST',
        body: JSON.stringify({ idToken, newPassword: googleNewPassword }),
      });
      if (res.csrfToken) {
        setCsrfToken(res.csrfToken);
      }
      onUserUpdated(res.user);
      setGoogleNewPassword('');
      setGoogleConfirmPassword('');
      setGooglePassSuccess('Password saved. You can now sign in using either Google or your password.');
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      if (rawMsg.includes('popup-closed-by-user')) {
        setGooglePassError('Google re-verification window was closed before completion.');
      } else {
        setGooglePassError(rawMsg || 'Unable to set password after Google re-verification.');
      }
    } finally {
      setGooglePassSaving(false);
    }
  };

  const handleStaffProfileUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setStaffError(null);
    setStaffSuccess(null);

    setStaffSaving(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          phone: phone.trim(),
          designation: designation.trim(),
        }),
      });
      onUserUpdated(res.user);
      setStaffSuccess('Institutional staff profile updated.');
    } catch (err) {
      setStaffError(err instanceof Error ? err.message : 'Unable to update profile details.');
    } finally {
      setStaffSaving(false);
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

  const tabs: Array<{ id: ProfileTab; label: string; icon: React.ReactNode }> = [
    { id: 'OVERVIEW', label: 'Overview', icon: <UserCircle className="w-4 h-4 shrink-0" /> },
    { id: 'PERSONAL', label: 'Personal', icon: <User className="w-4 h-4 shrink-0" /> },
    { id: 'PROFESSIONAL', label: 'Professional', icon: <Briefcase className="w-4 h-4 shrink-0" /> },
    { id: 'SECURITY', label: 'Security', icon: <ShieldCheck className="w-4 h-4 shrink-0" /> },
  ];

  const inputCls =
    'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0F294A]/30 dark:focus:ring-amber-500/40 focus:border-[#0F294A] dark:focus:border-amber-500 transition-colors motion-reduce:transition-none';
  const labelCls = 'block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5';

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Hidden photo file input (used by Principal photo upload controls) */}
      {isPrincipal && (
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          onChange={handlePhotoSelected}
          className="hidden"
          aria-label="Upload profile photo"
        />
      )}

      {/* First-login password reminder */}
      {user.mustResetPassword && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
              <p className="font-semibold text-sm">Action Required: Update Your Temporary Password</p>
              <p className="mt-0.5">
                You signed in with an initial or administrator-reset password. Set a private password in the{' '}
                <strong>Security</strong> tab to protect your account.
              </p>
            </div>
          </div>
          {activeTab !== 'SECURITY' && (
            <button
              type="button"
              onClick={() => setActiveTab('SECURITY')}
              className="px-3.5 py-2 rounded-lg bg-amber-700 hover:bg-amber-800 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors motion-reduce:transition-none"
            >
              Go to Security
            </button>
          )}
        </div>
      )}

      {/* Optional reminder for accounts still on the default password */}
      {!user.mustResetPassword && user.usingDefaultPassword && activeTab !== 'SECURITY' && (
        <div className="rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200 leading-relaxed">
            <KeyRound className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0 mt-0.5" />
            <span>
              You are currently using the default password. It does not expire, and you can set a personal password
              anytime in the <strong>Security</strong> tab.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('SECURITY')}
            className="px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 dark:bg-sky-500 dark:hover:bg-sky-400 text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors motion-reduce:transition-none"
          >
            Go to Security
          </button>
        </div>
      )}

      {/* Profile Header with Soft Navy Gradient Cover */}
      <section className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
        {/* Soft Navy Gradient Cover */}
        <div className="relative h-32 sm:h-40 bg-gradient-to-br from-[#0F294A] via-[#163A66] to-[#1E4A7D] dark:from-[#0B1E36] dark:via-[#112B4C] dark:to-[#183862] px-5 sm:px-8 pt-5 overflow-hidden">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[radial-gradient(circle_at_85%_20%,rgba(200,138,30,0.22),transparent_45%)] pointer-events-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-amber-400/50 to-transparent pointer-events-none"
          />
          <div className="relative flex items-start justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-1.5 rounded-xl bg-white/95 shadow-xs shrink-0">
                <VVCELogo logoUrl={branding.logoUrl} size="sm" />
              </div>
              <div className="min-w-0 text-white">
                <p className="text-xs font-semibold tracking-wide uppercase text-amber-300/95 truncate">
                  {branding.shortName || 'VVCE'}, Mysuru
                </p>
                <p className="text-[11px] text-slate-200/90 truncate">
                  Academic Year {user.academicYear || '2026-27'}
                </p>
              </div>
            </div>

            {isAdmin && onOpenCreateAccount && (
              <button
                type="button"
                onClick={onOpenCreateAccount}
                className="inline-flex items-center gap-2 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/20 px-3.5 py-2 text-xs font-semibold transition-colors motion-reduce:transition-none whitespace-nowrap shrink-0 cursor-pointer backdrop-blur-xs"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Manage Campus Accounts</span>
                <span className="sm:hidden">Accounts</span>
              </button>
            )}
          </div>
        </div>

        {/* Identity Row (only the round avatar overlaps the cover edge; all text sits fully below the navy cover) */}
        <div className="px-5 sm:px-8 pt-3 sm:pt-4 pb-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 relative">
            <div className="flex flex-col sm:flex-row sm:items-start gap-4 min-w-0 flex-1">
              {/* Large Round Profile Photo or Initials */}
              <div className="relative z-10 shrink-0 self-start -mt-14 sm:-mt-16">
                <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full ring-4 ring-white dark:ring-[#111C2E] bg-[#0F294A] dark:bg-amber-600 text-white flex items-center justify-center overflow-hidden shadow-md">
                  {activePhotoUrl && !photoImgFailed ? (
                    <img
                      src={activePhotoUrl}
                      alt={`${displayName} profile photo`}
                      referrerPolicy="no-referrer"
                      onError={() => setPhotoImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-2xl sm:text-3xl font-bold tracking-tight select-none">
                      {getInitials(displayName)}
                    </span>
                  )}
                </div>

                {isPrincipal && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Upload profile photo (JPG or PNG, max 1 MB)"
                    aria-label="Upload profile photo"
                    className="absolute bottom-0.5 right-0.5 w-8 h-8 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F294A] dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-700 shadow-sm flex items-center justify-center cursor-pointer transition-colors motion-reduce:transition-none"
                  >
                    <Camera className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Name, Designation & Status (always below the navy cover) */}
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight break-words">
                    {displayName}
                  </h1>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${
                      isAccountActive
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                        : 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
                    }`}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    {accountStatusLabel}
                  </span>
                </div>
                <p className="text-sm font-medium text-slate-600 dark:text-slate-300 mt-0.5">
                  {displayDesignation}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
                  <span className="inline-flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    {user.email}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <GraduationCap className="w-3.5 h-3.5 text-slate-400" />
                    {loginIdentifierDisplay}
                  </span>
                </p>
              </div>
            </div>

            {/* Principal Action Buttons */}
            {isPrincipal && (
              <div className="flex flex-wrap items-center gap-2 sm:pt-0.5 shrink-0">
                {isEditing ? (
                  <>
                    <button
                      type="button"
                      onClick={handleCancelEdit}
                      disabled={saveLoading}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-60 transition-colors motion-reduce:transition-none"
                    >
                      <X className="w-3.5 h-3.5" />
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSavePrincipalProfile()}
                      disabled={saveLoading}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60 transition-colors motion-reduce:transition-none"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {saveLoading ? 'Saving...' : 'Save Changes'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleStartEdit()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer transition-colors motion-reduce:transition-none"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Edit Profile
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Profile Completion Bar */}
          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between gap-3 text-xs mb-1.5">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Profile Completion
              </span>
              <span className="font-semibold text-[#0F294A] dark:text-amber-400 tabular-nums">
                {completionStats.percentage}% · {completionStats.completed}/{completionStats.total}
              </span>
            </div>
            <div
              className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"
              role="progressbar"
              aria-valuenow={completionStats.percentage}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Profile completion"
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#0F294A] to-[#C88A1E] dark:from-amber-500 dark:to-amber-300 transition-all duration-500 ease-out motion-reduce:transition-none"
                style={{ width: `${completionStats.percentage}%` }}
              />
            </div>
          </div>
        </div>

        {/* Tab Bar */}
        <div
          role="tablist"
          aria-label="Profile sections"
          className="flex items-center gap-1 px-4 sm:px-6 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`relative inline-flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer border-b-2 transition-colors motion-reduce:transition-none ${
                  active
                    ? 'border-[#0F294A] dark:border-amber-400 text-[#0F294A] dark:text-amber-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Global Save / Load Feedback Banners (Principal) */}
      {isPrincipal && profileLoadError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-4 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
          <span>{profileLoadError}</span>
          <button
            type="button"
            onClick={loadPrivateProfile}
            className="inline-flex items-center gap-1.5 font-semibold underline whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {photoError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{photoError}</span>
          <button type="button" onClick={() => setPhotoError(null)} className="cursor-pointer" aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{saveError}</span>
          <button type="button" onClick={() => setSaveError(null)} className="cursor-pointer" aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {saveSuccess && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {saveSuccess}
          </span>
          <button type="button" onClick={() => setSaveSuccess(null)} className="cursor-pointer" aria-label="Dismiss message">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Loading Skeleton for Principal Profile */}
      {isPrincipal && profileLoading && !profile && (
        <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
          <div className="h-4 w-40 rounded bg-slate-200 dark:bg-slate-800 animate-pulse motion-reduce:animate-none" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div key={n} className="space-y-2">
                <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/80 animate-pulse motion-reduce:animate-none" />
                <div className="h-4 w-44 rounded bg-slate-200 dark:bg-slate-800 animate-pulse motion-reduce:animate-none" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'OVERVIEW' && (
        <div className="space-y-6 transition-opacity duration-200 motion-reduce:transition-none">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Institutional Record Summary */}
            <div className="lg:col-span-2 bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <Building2 className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Institutional Account Summary
                  </h2>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <Lock className="w-3 h-3" />
                  Verified
                </span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <InfoRow
                  icon={<GraduationCap className="w-3.5 h-3.5" />}
                  label={isStudentOrCr ? 'PRN / USN (Login ID)' : 'Employee ID'}
                  value={loginIdentifierDisplay}
                  mono
                  readOnly
                />
                <InfoRow
                  icon={<Mail className="w-3.5 h-3.5" />}
                  label="College Email"
                  value={user.email}
                  mono
                  readOnly
                />
                <InfoRow
                  icon={<ShieldCheck className="w-3.5 h-3.5" />}
                  label="Assigned Role"
                  value={ROLE_LABELS[user.role] || user.role}
                  readOnly
                />
                <InfoRow
                  icon={<Building2 className="w-3.5 h-3.5" />}
                  label="Department"
                  value={myDept ? `${myDept.code} — ${myDept.name}` : 'All Departments / Central Administration'}
                  readOnly
                />
                {mySection ? (
                  <InfoRow
                    icon={<GraduationCap className="w-3.5 h-3.5" />}
                    label="Semester / Section / Batch"
                    value={`Semester ${mySection.semester} · Section ${mySection.name}${
                      user.labBatch ? ` · Lab Batch ${user.labBatch}` : ''
                    }`}
                    readOnly
                  />
                ) : (
                  <InfoRow
                    icon={<Briefcase className="w-3.5 h-3.5" />}
                    label="Designation"
                    value={displayDesignation}
                  />
                )}
                <InfoRow
                  icon={<Clock className="w-3.5 h-3.5" />}
                  label="Last Sign-In"
                  value={
                    user.lastLoginAt
                      ? new Date(user.lastLoginAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Current session'
                  }
                  mono
                  readOnly
                />
              </dl>

              {canRequestProfileChange && (
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    Institutional records are protected. Submit a change request in the Personal tab.
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setActiveTab('PERSONAL')}
                      className="font-semibold text-[#0F294A] dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
                    >
                      Request Update
                    </button>
                    {onOpenRequests && (
                      <button
                        type="button"
                        onClick={onOpenRequests}
                        className="font-semibold text-[#0F294A] dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Open Requests
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Completion & Bio Side Card */}
            <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5 self-start">
              <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100 dark:border-slate-800">
                <Award className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {isPrincipal ? 'Leadership Snapshot' : 'Profile Status'}
                </h2>
              </div>

              {isPrincipal && (
                <div className="space-y-3 text-sm">
                  {profile?.bio ? (
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                      {profile.bio}
                    </p>
                  ) : (
                    <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                      Add a short bio in the Professional tab to summarize your academic leadership profile.
                    </p>
                  )}

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                    {profile?.qualification && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Qualification</span>
                        <span className="font-medium text-slate-900 dark:text-slate-100 text-right">
                          {profile.qualification}
                        </span>
                      </div>
                    )}
                    {profile?.specialization && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Specialisation</span>
                        <span className="font-medium text-slate-900 dark:text-slate-100 text-right">
                          {profile.specialization}
                        </span>
                      </div>
                    )}
                    {profile?.experienceYears !== null && profile?.experienceYears !== undefined && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Experience</span>
                        <span className="font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                          {profile.experienceYears} yrs
                        </span>
                      </div>
                    )}
                    {profile?.phone && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Phone</span>
                        <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          {profile.phone}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {completionStats.missing.length > 0 ? (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    Still to complete ({completionStats.missing.length})
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {completionStats.missing.slice(0, 5).map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          if (isPrincipal) {
                            handleStartEdit(item.tab);
                          } else {
                            setActiveTab(item.tab);
                          }
                        }}
                        className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-[#0F294A] dark:hover:border-amber-400 cursor-pointer transition-colors motion-reduce:transition-none"
                      >
                        + {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  All profile details are complete.
                </div>
              )}
            </div>
          </div>

          {/* Assigned Faculty Room (Read-only for Faculty / HOD / Dean) */}
          {isFacultyLike && (
            <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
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

          {/* Student Class Teacher, Mentor, Home Classroom, Guardian & Semester Subjects */}
          {isStudentOrCr && studentProfileData && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                    Class Teacher
                  </div>
                  {studentProfileData.classTeacher ? (
                    <div className="space-y-1.5 text-xs">
                      <div className="text-base font-bold text-slate-900 dark:text-white">
                        {studentProfileData.classTeacher.fullName}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">{studentProfileData.classTeacher.designation}</div>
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
                    <p className="text-xs text-slate-500 dark:text-slate-400">Not assigned yet for your section.</p>
                  )}
                </div>

                <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                    Assigned Mentor
                  </div>
                  {studentProfileData.mentor ? (
                    <div className="space-y-1.5 text-xs">
                      <div className="text-base font-bold text-slate-900 dark:text-white">
                        {studentProfileData.mentor.fullName}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">{studentProfileData.mentor.designation}</div>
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
                    <p className="text-xs text-slate-500 dark:text-slate-400">Not assigned yet.</p>
                  )}
                </div>
              </div>

              <form
                onSubmit={handleSaveGuardian}
                className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                      Parent / Guardian Contact &amp; Home Classroom
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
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

              <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">
                      Current Semester Subjects &amp; Handling Faculty
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Registered subjects for your semester and section with faculty contact and cabin locations.
                    </p>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">Total Credits</div>
                    <div className="text-lg font-bold font-mono text-[#0F294A] dark:text-amber-400 tabular-nums">
                      {studentProfileData.totalCredits}
                    </div>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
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
                          <td colSpan={6} className="py-8 text-center text-slate-500 dark:text-slate-400">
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
                            <td className="py-2.5 px-4 font-mono font-semibold tabular-nums">{sub.credits}</td>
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
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{sub.facultyCabin}</div>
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

          {/* Multi-Semester Academic History & Supplementary Backlogs (Students & CRs) */}
          {isStudentOrCr && (academicHistory.length > 0 || pendingBacklogs.length > 0) && (
            <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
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
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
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
                        <td className="py-2.5 px-3 font-mono tabular-nums">{rec.internalMarksAvg}%</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums">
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
      )}

      {/* TAB 2: PERSONAL */}
      {activeTab === 'PERSONAL' && (
        <div className="space-y-6 transition-opacity duration-200 motion-reduce:transition-none">
          {isPrincipal ? (
            <form onSubmit={handleSavePrincipalProfile} className="space-y-6">
              {/* Profile Photo Card */}
              <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <div className="w-16 h-16 rounded-full bg-[#0F294A] dark:bg-amber-600 text-white flex items-center justify-center overflow-hidden shrink-0 border border-slate-200 dark:border-slate-700">
                      {activePhotoUrl && !photoImgFailed ? (
                        <img
                          src={activePhotoUrl}
                          alt="Profile photo preview"
                          referrerPolicy="no-referrer"
                          onError={() => setPhotoImgFailed(true)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-lg font-bold">{getInitials(displayName)}</span>
                      )}
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                        <Camera className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                        Profile Photo
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        JPG or PNG, max 1 MB. Stored privately in PostgreSQL so it persists across redeploys.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer transition-colors motion-reduce:transition-none"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      {activePhotoUrl ? 'Change Photo' : 'Upload Photo'}
                    </button>
                    {activePhotoUrl && (
                      <button
                        type="button"
                        onClick={handleRemovePhoto}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer transition-colors motion-reduce:transition-none"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    )}
                  </div>
                </div>
                {isEditing && draft.profilePhotoData !== (profile?.profilePhotoData ?? null) && (
                  <p className="mt-3 text-xs text-amber-700 dark:text-amber-400 font-medium">
                    Photo update staged — click <strong>Save Changes</strong> to persist it.
                  </p>
                )}
              </div>

              {/* Personal Details Card */}
              <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <User className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                        Personal Information
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Visible only to your account and never shared with other users or Campus AI.
                      </p>
                    </div>
                  </div>
                  {!isEditing && (
                    <button
                      type="button"
                      onClick={() => handleStartEdit('PERSONAL')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer self-start sm:self-center transition-colors motion-reduce:transition-none"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit Profile
                    </button>
                  )}
                </div>

                {isEditing ? (
                  <div className="space-y-5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <div>
                        <label htmlFor="pf-full-name" className={labelCls}>
                          Full Name
                        </label>
                        <input
                          id="pf-full-name"
                          type="text"
                          required
                          maxLength={120}
                          value={draft.fullName}
                          onChange={(e) => setDraft({ ...draft, fullName: e.target.value })}
                          className={inputCls}
                          placeholder="Dr. Full Name"
                        />
                      </div>

                      <div>
                        <label htmlFor="pf-dob" className={labelCls}>
                          Date of Birth
                        </label>
                        <input
                          id="pf-dob"
                          type="date"
                          value={draft.dob}
                          onChange={(e) => setDraft({ ...draft, dob: e.target.value })}
                          className={inputCls}
                        />
                      </div>

                      <div>
                        <label htmlFor="pf-gender" className={labelCls}>
                          Gender
                        </label>
                        <select
                          id="pf-gender"
                          value={draft.gender}
                          onChange={(e) => setDraft({ ...draft, gender: e.target.value })}
                          className={inputCls}
                        >
                          <option value="">Select gender (optional)</option>
                          {GENDER_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="pf-father" className={labelCls}>
                          Father&apos;s Name
                        </label>
                        <input
                          id="pf-father"
                          type="text"
                          maxLength={120}
                          value={draft.fatherName}
                          onChange={(e) => setDraft({ ...draft, fatherName: e.target.value })}
                          className={inputCls}
                          placeholder="Optional"
                        />
                      </div>

                      <div>
                        <label htmlFor="pf-phone" className={labelCls}>
                          Phone Number
                        </label>
                        <input
                          id="pf-phone"
                          type="tel"
                          maxLength={20}
                          value={draft.phone}
                          onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                          className={`${inputCls} font-mono`}
                          placeholder="+91 98XXXXXXXX"
                        />
                      </div>

                      <div>
                        <label htmlFor="pf-personal-email" className={labelCls}>
                          Personal Email
                        </label>
                        <input
                          id="pf-personal-email"
                          type="email"
                          maxLength={160}
                          value={draft.personalEmail}
                          onChange={(e) => setDraft({ ...draft, personalEmail: e.target.value })}
                          className={`${inputCls} font-mono`}
                          placeholder="name@example.com"
                        />
                      </div>

                      <div>
                        <label htmlFor="pf-blood" className={labelCls}>
                          Blood Group
                        </label>
                        <select
                          id="pf-blood"
                          value={draft.bloodGroup}
                          onChange={(e) => setDraft({ ...draft, bloodGroup: e.target.value })}
                          className={inputCls}
                        >
                          <option value="">Select blood group (optional)</option>
                          {BLOOD_GROUP_OPTIONS.map((bg) => (
                            <option key={bg} value={bg}>
                              {bg}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor="pf-emergency" className={labelCls}>
                          Emergency Contact
                        </label>
                        <input
                          id="pf-emergency"
                          type="text"
                          maxLength={120}
                          value={draft.emergencyContact}
                          onChange={(e) => setDraft({ ...draft, emergencyContact: e.target.value })}
                          className={inputCls}
                          placeholder="e.g. Spouse / Family — +91 98XXXXXXXX"
                        />
                      </div>

                      <div className="sm:col-span-2 lg:col-span-3">
                        <label htmlFor="pf-address" className={labelCls}>
                          Residential Address
                        </label>
                        <textarea
                          id="pf-address"
                          rows={2}
                          maxLength={400}
                          value={draft.address}
                          onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                          className={inputCls}
                          placeholder="Street, area, Mysuru, Karnataka, PIN"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2.5 pt-4 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={handleCancelEdit}
                        disabled={saveLoading}
                        className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={saveLoading}
                        className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {saveLoading ? 'Saving Changes...' : 'Save Changes'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                    <InfoRow icon={<User className="w-3.5 h-3.5" />} label="Full Name" value={profile?.fullName || user.fullName} />
                    <InfoRow
                      icon={<Calendar className="w-3.5 h-3.5" />}
                      label="Date of Birth"
                      value={profile?.dob ? formatReadableDate(profile.dob) : null}
                    />
                    <InfoRow icon={<UserCircle className="w-3.5 h-3.5" />} label="Gender" value={profile?.gender} />
                    <InfoRow icon={<User className="w-3.5 h-3.5" />} label="Father's Name" value={profile?.fatherName} />
                    <InfoRow icon={<Phone className="w-3.5 h-3.5" />} label="Phone Number" value={profile?.phone} mono />
                    <InfoRow icon={<Mail className="w-3.5 h-3.5" />} label="Personal Email" value={profile?.personalEmail} mono />
                    <InfoRow icon={<Droplets className="w-3.5 h-3.5" />} label="Blood Group" value={profile?.bloodGroup} />
                    <div className="sm:col-span-2">
                      <InfoRow
                        icon={<PhoneCall className="w-3.5 h-3.5" />}
                        label="Emergency Contact"
                        value={profile?.emergencyContact}
                      />
                    </div>
                    <div className="sm:col-span-2 lg:col-span-3">
                      <InfoRow icon={<MapPin className="w-3.5 h-3.5" />} label="Residential Address" value={profile?.address} />
                    </div>
                  </dl>
                )}
              </div>
            </form>
          ) : canRequestProfileChange ? (
            <div className="space-y-6">
              <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                  <User className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                  Verified Personal Record
                </h2>
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  <InfoRow icon={<User className="w-3.5 h-3.5" />} label="Full Name" value={user.fullName} readOnly />
                  <InfoRow icon={<Calendar className="w-3.5 h-3.5" />} label="Date of Birth" value={user.dob} mono readOnly />
                  <InfoRow icon={<UserCircle className="w-3.5 h-3.5" />} label="Father's Name" value={user.fatherName} readOnly />
                  <InfoRow icon={<Phone className="w-3.5 h-3.5" />} label="Verified Contact Phone" value={user.phone} mono readOnly />
                </dl>
              </div>

              <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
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
            </div>
          ) : (
            <form
              onSubmit={handleStaffProfileUpdate}
              className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-w-2xl"
            >
              <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100 dark:border-slate-800">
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
                <label className={labelCls}>Phone Number</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98XXXXXXXX"
                  className={`${inputCls} font-mono`}
                />
              </div>

              {isStaff && (
                <div>
                  <label className={labelCls}>Institutional Designation</label>
                  <input
                    type="text"
                    value={designation}
                    onChange={(e) => setDesignation(e.target.value)}
                    placeholder="e.g. Professor, HOD, Dean of Academics"
                    className={inputCls}
                  />
                </div>
              )}

              {staffError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {staffError}
                </div>
              )}
              {staffSuccess && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {staffSuccess}
                </div>
              )}

              <button
                type="submit"
                disabled={staffSaving}
                className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
              >
                {staffSaving ? 'Saving...' : 'Save Contact Details'}
              </button>
            </form>
          )}
        </div>
      )}

      {/* TAB 3: PROFESSIONAL */}
      {activeTab === 'PROFESSIONAL' && (
        <div className="space-y-6 transition-opacity duration-200 motion-reduce:transition-none">
          {/* Read-only Institutional Assignment */}
          <div className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <Lock className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Official Institutional Credentials
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Managed by VVCE administration. These fields cannot be modified from this page.
                  </p>
                </div>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              <InfoRow
                icon={<GraduationCap className="w-3.5 h-3.5" />}
                label={isStudentOrCr ? 'PRN / USN' : 'Employee ID'}
                value={loginIdentifierDisplay}
                mono
                readOnly
              />
              <InfoRow
                icon={<Mail className="w-3.5 h-3.5" />}
                label="College Email"
                value={user.email}
                mono
                readOnly
              />
              <InfoRow
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
                label="Account Role"
                value={ROLE_LABELS[user.role] || user.role}
                readOnly
              />
              <InfoRow
                icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                label="Account Status"
                value={accountStatusLabel}
                readOnly
              />
              <InfoRow
                icon={<Building2 className="w-3.5 h-3.5" />}
                label="Department"
                value={myDept ? `${myDept.code} — ${myDept.name}` : 'All Departments / Central Administration'}
                readOnly
              />
              <InfoRow
                icon={<Calendar className="w-3.5 h-3.5" />}
                label="Academic Year"
                value={user.academicYear || '2026-27'}
                mono
                readOnly
              />
            </dl>
          </div>

          {/* Principal Editable Academic & Leadership Details */}
          {isPrincipal && (
            <form
              onSubmit={handleSavePrincipalProfile}
              className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <Briefcase className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Academic &amp; Leadership Profile
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Qualifications, academic background, and short biography.
                    </p>
                  </div>
                </div>
                {!isEditing && (
                  <button
                    type="button"
                    onClick={() => handleStartEdit('PROFESSIONAL')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer self-start sm:self-center transition-colors motion-reduce:transition-none"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Edit Details
                  </button>
                )}
              </div>

              {isEditing ? (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="pf-designation" className={labelCls}>
                        Designation
                      </label>
                      <input
                        id="pf-designation"
                        type="text"
                        maxLength={80}
                        value={draft.designation}
                        onChange={(e) => setDraft({ ...draft, designation: e.target.value })}
                        className={inputCls}
                        placeholder="e.g. Principal & Professor"
                      />
                    </div>

                    <div>
                      <label htmlFor="pf-qualification" className={labelCls}>
                        Qualification
                      </label>
                      <input
                        id="pf-qualification"
                        type="text"
                        maxLength={160}
                        value={draft.qualification}
                        onChange={(e) => setDraft({ ...draft, qualification: e.target.value })}
                        className={inputCls}
                        placeholder="e.g. Ph.D., M.Tech, B.E."
                      />
                    </div>

                    <div>
                      <label htmlFor="pf-specialization" className={labelCls}>
                        Specialisation
                      </label>
                      <input
                        id="pf-specialization"
                        type="text"
                        maxLength={160}
                        value={draft.specialization}
                        onChange={(e) => setDraft({ ...draft, specialization: e.target.value })}
                        className={inputCls}
                        placeholder="e.g. Structural Engineering / AI"
                      />
                    </div>

                    <div>
                      <label htmlFor="pf-experience" className={labelCls}>
                        Years of Experience
                      </label>
                      <input
                        id="pf-experience"
                        type="number"
                        min={0}
                        max={70}
                        step="0.5"
                        value={draft.experienceYears}
                        onChange={(e) => setDraft({ ...draft, experienceYears: e.target.value })}
                        className={`${inputCls} tabular-nums`}
                        placeholder="e.g. 24"
                      />
                    </div>

                    <div>
                      <label htmlFor="pf-joining" className={labelCls}>
                        Joining Date
                      </label>
                      <input
                        id="pf-joining"
                        type="date"
                        value={draft.joiningDate}
                        onChange={(e) => setDraft({ ...draft, joiningDate: e.target.value })}
                        className={inputCls}
                      />
                    </div>

                    <div className="sm:col-span-2 lg:col-span-3">
                      <div className="flex items-center justify-between mb-1.5">
                        <label htmlFor="pf-bio" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Short Bio
                        </label>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {draft.bio.length} / 500
                        </span>
                      </div>
                      <textarea
                        id="pf-bio"
                        rows={4}
                        maxLength={500}
                        value={draft.bio}
                        onChange={(e) => setDraft({ ...draft, bio: e.target.value })}
                        className={inputCls}
                        placeholder="Brief summary of academic leadership, research interests, and institutional focus..."
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-4 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={handleCancelEdit}
                      disabled={saveLoading}
                      className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saveLoading}
                      className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {saveLoading ? 'Saving Changes...' : 'Save Changes'}
                    </button>
                  </div>
                </div>
              ) : (
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  <InfoRow icon={<Briefcase className="w-3.5 h-3.5" />} label="Designation" value={displayDesignation} />
                  <InfoRow icon={<GraduationCap className="w-3.5 h-3.5" />} label="Qualification" value={profile?.qualification} />
                  <InfoRow icon={<Award className="w-3.5 h-3.5" />} label="Specialisation" value={profile?.specialization} />
                  <InfoRow
                    icon={<Clock className="w-3.5 h-3.5" />}
                    label="Years of Experience"
                    value={
                      profile?.experienceYears !== null && profile?.experienceYears !== undefined
                        ? `${profile.experienceYears} years`
                        : null
                    }
                  />
                  <InfoRow
                    icon={<Calendar className="w-3.5 h-3.5" />}
                    label="Joining Date"
                    value={profile?.joiningDate ? formatReadableDate(profile.joiningDate) : null}
                  />
                  <div className="sm:col-span-2 lg:col-span-3">
                    <InfoRow icon={<FileText className="w-3.5 h-3.5" />} label="Short Bio" value={profile?.bio} />
                  </div>
                </dl>
              )}
            </form>
          )}
        </div>
      )}

      {/* TAB 4: SECURITY */}
      {activeTab === 'SECURITY' && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 transition-opacity duration-200 motion-reduce:transition-none">
          <div className="lg:col-span-3 space-y-6 self-start">
            {/* Set Password with Google Re-Verification Card */}
            {(user.passwordNotSet || user.uid) && (
              <form
                onSubmit={handleSetPasswordViaGoogle}
                className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4"
              >
                <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <ShieldCheck className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      {user.passwordNotSet ? 'Set a Password (Google Re-Verification)' : 'Reset Password via Google'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {user.passwordNotSet
                        ? 'Your account currently signs in with Google. Re-verify with Google to set a password for credential login too.'
                        : 'Re-verify your linked Google account to set a new login password.'}
                    </p>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      New Strong Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const pwd = generateStrongPassword(12);
                        setGoogleNewPassword(pwd);
                        setGoogleConfirmPassword(pwd);
                        setShowGooglePass(true);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      Generate strong password
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showGooglePass ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={googleNewPassword}
                      onChange={(e) => setGoogleNewPassword(e.target.value)}
                      placeholder="Min 8 chars with A-Z, a-z, 0-9, symbol"
                      autoComplete="new-password"
                      className={`${inputCls} pr-10 font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowGooglePass((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 cursor-pointer"
                      aria-label={showGooglePass ? 'Hide password' : 'Show password'}
                    >
                      {showGooglePass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
                    {[
                      ['8+ characters', googlePasswordStrength.checks.length],
                      ['Uppercase (A-Z)', googlePasswordStrength.checks.upper],
                      ['Lowercase (a-z)', googlePasswordStrength.checks.lower],
                      ['Number (0-9)', googlePasswordStrength.checks.number],
                      ['Symbol (@#$!)', googlePasswordStrength.checks.symbol],
                    ].map(([label, ok]) => (
                      <span
                        key={String(label)}
                        className={ok ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-400 dark:text-slate-500'}
                      >
                        {ok ? '✓' : '○'} {label}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <label className={labelCls}>Confirm New Password</label>
                  <input
                    type={showGooglePass ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={googleConfirmPassword}
                    onChange={(e) => setGoogleConfirmPassword(e.target.value)}
                    placeholder="Re-enter your new password"
                    autoComplete="new-password"
                    className={`${inputCls} font-mono`}
                  />
                </div>

                {googlePassError && (
                  <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {googlePassError}
                  </div>
                )}
                {googlePassSuccess && (
                  <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    {googlePassSuccess}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={googlePassSaving || !googlePasswordStrength.valid || !isGoogleAuthConfigured}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {googlePassSaving ? 'Re-verifying with Google...' : 'Re-verify with Google & Set Password'}
                </button>
              </form>
            )}

            {/* Change Password Card (shown when account already has a password) */}
            {!user.passwordNotSet && (
              <form
                onSubmit={handleChangePassword}
                className="bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4"
              >
                <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <KeyRound className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">Change Password</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Update your login password anytime. Passwords are stored using cryptographic hashing.
                    </p>
                  </div>
                </div>

                <div>
                  <label className={labelCls}>Current Password</label>
                  <div className="relative">
                    <input
                      type={showCurrent ? 'text' : 'password'}
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Enter your current password"
                      autoComplete="current-password"
                      className={`${inputCls} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrent((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 cursor-pointer"
                      aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                    >
                      {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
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
                      className={`${inputCls} pr-16 font-mono`}
                    />
                    <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                      {newPassword && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(newPassword);
                            setCopiedNewPass(true);
                          }}
                          className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 cursor-pointer"
                          title="Copy password"
                        >
                          {copiedNewPass ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowNew((v) => !v)}
                        className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 cursor-pointer"
                        aria-label={showNew ? 'Hide new password' : 'Show new password'}
                      >
                        {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
                    {[
                      ['8+ characters', passwordStrength.checks.length],
                      ['Uppercase (A-Z)', passwordStrength.checks.upper],
                      ['Lowercase (a-z)', passwordStrength.checks.lower],
                      ['Number (0-9)', passwordStrength.checks.number],
                      ['Symbol (@#$!)', passwordStrength.checks.symbol],
                    ].map(([label, ok]) => (
                      <span
                        key={String(label)}
                        className={ok ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-400 dark:text-slate-500'}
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
                  <label className={labelCls}>Confirm New Password</label>
                  <input
                    type={showNew ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your new password"
                    autoComplete="new-password"
                    className={`${inputCls} font-mono`}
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
                  className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {passSaving ? 'Updating Password...' : 'Update Password'}
                </button>
              </form>
            )}
          </div>

          {/* Security & Privacy Status Card */}
          <div className="lg:col-span-2 bg-white dark:bg-[#111C2E] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5 self-start">
            <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100 dark:border-slate-800">
              <ShieldCheck className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Account Protection
              </h2>
            </div>

            <dl className="space-y-4">
              <InfoRow
                icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                label="Account Status"
                value={accountStatusLabel}
                readOnly
              />
              <InfoRow
                icon={<Mail className="w-3.5 h-3.5" />}
                label="Primary Sign-In Email"
                value={user.email}
                mono
                readOnly
              />
              <InfoRow
                icon={<Clock className="w-3.5 h-3.5" />}
                label="Last Sign-In"
                value={
                  user.lastLoginAt
                    ? new Date(user.lastLoginAt).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : 'Current session'
                }
                mono
                readOnly
              />
            </dl>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 leading-relaxed space-y-2">
              <p className="flex items-start gap-2">
                <Lock className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  College email, Employee ID, role, and account status are locked at the server and cannot be altered through profile updates.
                </span>
              </p>
              {isPrincipal && (
                <p className="flex items-start gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    Personal details and profile photos are returned exclusively to your signed-in session and are never shared with other users or Campus AI.
                  </span>
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
