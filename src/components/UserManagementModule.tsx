import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Copy,
  DoorOpen,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile, { type SheetData } from 'write-excel-file/browser';
import type {
  AccountStatus,
  AuthUser,
  AutoRoomAllocationResult,
  ManagedUser,
  ReferenceData,
  UserRole,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  checkStrongPassword,
  DEAN_EMAIL,
  generateStrongPassword,
  isAllowedCollegeEmail,
  PRINCIPAL_EMAIL,
} from '../lib/passwordPolicy';
import { AnimatedModal, useToast } from './MotionPrimitives';
import {
  BulkAssignSectionCsvModal,
  BulkAssignSectionModal,
  RecalculateYearsModal,
  StudentAcademicOverrideModal,
} from './StudentAcademicToolsModal';
import { formatAcademicReviewStatusLabel, formatYearOfStudyLabel } from '../lib/studentYear';

interface UserManagementModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  autoOpenCreate?: boolean;
  onCreateHandled?: () => void;
  onRefreshWorkspace?: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Admin (Super Admin)',
  COLLEGE_ADMIN: 'College Admin',
  DEAN: 'Dean',
  DEPT_ADMIN: 'Department Admin',
  HOD: 'HOD',
  FACULTY: 'Faculty',
  NON_FACULTY: 'Non-Faculty Staff',
  CR: 'Class Representative (CR)',
  STUDENT: 'Student',
};

function formatRoleLabel(role: string): string {
  if (role === 'UNASSIGNED') return 'Unassigned (Needs Review)';
  return ROLE_LABELS[role as UserRole] || role;
}

const ACCOUNT_STATUS_META: Record<AccountStatus, { label: string; dot: string; text: string }> = {
  ACTIVE: { label: 'Active', dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
  PENDING_APPROVAL: { label: 'Pending Approval', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
  DISABLED: { label: 'Disabled', dot: 'bg-rose-500', text: 'text-rose-600 dark:text-rose-400' },
  TRANSFERRED_OUT: { label: 'Transferred Out', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
  PASSED_OUT: { label: 'Passed Out', dot: 'bg-slate-400', text: 'text-slate-600 dark:text-slate-400' },
  SUSPENDED: { label: 'Suspended', dot: 'bg-rose-600', text: 'text-rose-700 dark:text-rose-400' },
};

const ADMIN_ROLE_SET = new Set<UserRole>(['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD']);

const CREATABLE_ROLES: Array<{ value: UserRole; label: string; topAdminOnly?: boolean; superAdminOnly?: boolean }> = [
  { value: 'STUDENT', label: 'Student' },
  { value: 'CR', label: 'Class Representative (CR)' },
  { value: 'FACULTY', label: 'Faculty' },
  { value: 'NON_FACULTY', label: 'Non-Faculty Staff (Lab / Office)' },
  { value: 'HOD', label: 'Head of Department (HOD)', topAdminOnly: true, superAdminOnly: true },
  { value: 'DEPT_ADMIN', label: 'Department Admin', topAdminOnly: true, superAdminOnly: true },
  { value: 'DEAN', label: 'Dean', topAdminOnly: true, superAdminOnly: true },
  { value: 'COLLEGE_ADMIN', label: 'College Admin', topAdminOnly: true, superAdminOnly: true },
  { value: 'SUPER_ADMIN', label: 'Admin (Super Admin)', topAdminOnly: true, superAdminOnly: true },
];

const RESTRICTED_IMPORT_KEYWORDS = ['aadhaar', 'aadhar', 'salary', 'bank', 'account_no', 'ifsc', 'pan', 'payroll', 'ctc', 'pf'];

interface OneTimeCredential {
  name: string;
  loginId: string;
  role: string;
  department?: string | null;
  temporaryPassword: string;
}

interface RowValidationError {
  row: number;
  identifier: string;
  name: string;
  field: string;
  reason: string;
}

interface ImportMatchedPreviewItem {
  row: number;
  email: string;
  loginId: string;
  fullName: string;
  action: 'UPDATE_PENDING' | 'UPDATE_EXISTING';
  accountStatus: string | null;
  fillEmptyFields: string[];
  overwriteFields: Array<{ field: string; existingValue: string; incomingValue: string }>;
}

interface ServerValidationResult {
  totalRows: number;
  validCount: number;
  createCount?: number;
  updatePendingCount?: number;
  updateExistingCount?: number;
  overwriteCount?: number;
  invalidCount: number;
  duplicateCount: number;
  missingFieldsCount: number;
  aadhaarSkipped: boolean;
  blockedColumns: string[];
  privacyNote: string | null;
  rowErrors: RowValidationError[];
  matchedPreview?: ImportMatchedPreviewItem[];
}

interface DuplicateGroupReport {
  key: string;
  count: number;
  users: Array<{
    id: number;
    fullName: string;
    email: string;
    prn: string | null;
    employeeId: string | null;
    role: string;
    accountStatus: string;
    active: boolean;
    googleLinked: boolean;
  }>;
}

interface DuplicateReportResponse {
  emails: DuplicateGroupReport[];
  prns: DuplicateGroupReport[];
  employeeIds: DuplicateGroupReport[];
  totalDuplicateGroups: number;
}

interface ImportSummary {
  jobId: number;
  totalRows: number;
  importedCount: number;
  linkedPendingCount?: number;
  updatedExistingCount?: number;
  skippedOverwriteCount?: number;
  failedCount: number;
  duplicateCount: number;
  invalidCount: number;
  missingFieldsCount: number;
  aadhaarSkipped?: boolean;
  privacyNote?: string | null;
  warnings: string[];
  errors: string[];
  rowErrors?: RowValidationError[];
  oneTimeCredentials?: OneTimeCredential[];
}

function parseCsvText(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = parseLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseLine(lines[i]);
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (vals[idx] || '').trim();
    });
    if (Object.values(obj).some((v) => v.length > 0)) {
      rows.push(obj);
    }
  }
  return { headers, rows };
}

function autoMapHeader(headers: string[], candidates: string[]): string {
  const lower = headers.map((h) => ({ raw: h, norm: h.toLowerCase().replace(/[^a-z0-9]/g, '') }));
  for (const cand of candidates) {
    const exact = lower.find((h) => h.norm === cand);
    if (exact) return exact.raw;
  }
  for (const cand of candidates) {
    const partial = lower.find((h) => h.norm.includes(cand));
    if (partial) return partial.raw;
  }
  return '';
}

export const UserManagementModule: React.FC<UserManagementModuleProps> = ({
  user,
  reference,
  autoOpenCreate,
  onCreateHandled,
  onRefreshWorkspace,
}) => {
  const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(user.role);
  const isSuperAdmin = user.role === 'SUPER_ADMIN';

  const toast = useToast();
  const [usersList, setUsersList] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [semFilter, setSemFilter] = useState<string>('ALL');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | AccountStatus>('ALL');
  const [sortBy, setSortBy] = useState<'name' | 'role' | 'status'>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const pageSize = 15;
  const [selectedUserIds, setSelectedUserIds] = useState<Set<number>>(new Set());
  const [bulkUserConfirm, setBulkUserConfirm] = useState<'ACTIVATE' | 'DEACTIVATE' | 'DELETE' | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showRecalcYearsModal, setShowRecalcYearsModal] = useState(false);
  const [overrideTarget, setOverrideTarget] = useState<ManagedUser | null>(null);
  const [showBulkSectionModal, setShowBulkSectionModal] = useState(false);
  const [showBulkSectionCsvModal, setShowBulkSectionCsvModal] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // One-time created credential modal (after single account create or password reset)
  const [createdCredModal, setCreatedCredModal] = useState<OneTimeCredential | null>(null);
  const [roomAllocModal, setRoomAllocModal] = useState<{
    facultyId: number | null;
    facultyName: string;
    departmentName: string;
    result: AutoRoomAllocationResult;
  } | null>(null);
  const [assigningFallbackRoomId, setAssigningFallbackRoomId] = useState<number | null>(null);
  const [fallbackRoomErr, setFallbackRoomErr] = useState<string | null>(null);

  // Soft-disable / Access Status Modal (requires reason + effective date)
  const [accessTarget, setAccessTarget] = useState<ManagedUser | null>(null);
  const [accessStatus, setAccessStatus] = useState<AccountStatus>('DISABLED');
  const [accessReason, setAccessReason] = useState('');
  const [accessDate, setAccessDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [accessSaving, setAccessSaving] = useState(false);
  const [accessErr, setAccessErr] = useState<string | null>(null);

  // Bulk Disable by PRN/Employee ID Modal
  const [showBulkDisableModal, setShowBulkDisableModal] = useState(false);
  const [bulkPrnText, setBulkPrnText] = useState('');
  const [bulkDisableStatus, setBulkDisableStatus] = useState<Exclude<AccountStatus, 'ACTIVE'>>('PASSED_OUT');
  const [bulkDisableReason, setBulkDisableReason] = useState('');
  const [bulkDisableDate, setBulkDisableDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [bulkDisableSaving, setBulkDisableSaving] = useState(false);
  const [bulkDisableResult, setBulkDisableResult] = useState<{
    disabledCount: number;
    notFound: string[];
    skippedSelf: string[];
  } | null>(null);

  // Create / Edit Account Modal
  const [modalMode, setModalMode] = useState<'CREATE' | 'EDIT' | null>(null);
  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null);
  const [showPass, setShowPass] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [accForm, setAccForm] = useState({
    role: 'STUDENT' as UserRole,
    fullName: '',
    email: '',
    prn: '',
    employeeId: '',
    dob: '',
    fatherName: '',
    password: '',
    departmentId: String(user.departmentId || reference.departments[0]?.id || ''),
    semester: '3',
    sectionId: '',
    academicYear: '2026-27',
    labBatch: 'B1',
    phone: '',
    facultyCode: '',
    designation: '',
    maxWeeklyHours: '16',
    active: true,
  });

  // Reset Password Modal
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null);
  const [resetPass, setResetPass] = useState('');
  const [resetForceOnly, setResetForceOnly] = useState(false);
  const [resetSaving, setResetSaving] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Permanent Remove Account Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Bulk Onboarding Wizard (Students, Faculty, Non-Faculty)
  const [showImportWizard, setShowImportWizard] = useState(false);
  const [importStep, setImportStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [importAccountType, setImportAccountType] = useState<'STUDENT' | 'FACULTY' | 'NON_FACULTY'>('STUDENT');
  const [importFileName, setImportFileName] = useState('');
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Record<string, string>[]>([]);
  const [colMap, setColMap] = useState<Record<string, string>>({});
  const [importValidOnly, setImportValidOnly] = useState(true);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [approvePendingOnImport, setApprovePendingOnImport] = useState(false);
  const [serverValidation, setServerValidation] = useState<ServerValidationResult | null>(null);
  const [validatingServer, setValidatingServer] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);

  // Pending Google Sign-In Approvals & Duplicate Identifier Report
  const [approveTarget, setApproveTarget] = useState<ManagedUser | null>(null);
  const [approveForm, setApproveForm] = useState({
    fullName: '',
    role: '' as UserRole | '',
    prn: '',
    employeeId: '',
    departmentId: String(user.departmentId || reference.departments[0]?.id || ''),
    semester: '1',
    sectionId: '',
    labBatch: 'B1',
    academicYear: '2026-27',
    issuePassword: false,
  });
  const [approveSaving, setApproveSaving] = useState(false);
  const [approveErr, setApproveErr] = useState<string | null>(null);
  const [showDuplicatesModal, setShowDuplicatesModal] = useState(false);
  const [duplicatesLoading, setDuplicatesLoading] = useState(false);
  const [duplicatesReport, setDuplicatesReport] = useState<DuplicateReportResponse | null>(null);
  const [duplicatesErr, setDuplicatesErr] = useState<string | null>(null);

  const loadUsers = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<ManagedUser[]>('/api/users');
      setUsersList(data || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load campus accounts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  useEffect(() => {
    if (autoOpenCreate) {
      openCreateModal();
      onCreateHandled?.();
    }
  }, [autoOpenCreate]);

  const deptMap = useMemo(() => new Map(reference.departments.map((d) => [d.id, d])), [reference.departments]);
  const sectionMap = useMemo(() => new Map(reference.sections.map((s) => [s.id, s])), [reference.sections]);

  const availableRoles = useMemo(
    () =>
      CREATABLE_ROLES.filter((r) => {
        if (r.superAdminOnly && !isSuperAdmin) return false;
        if (r.topAdminOnly && !isTopAdmin) return false;
        return true;
      }),
    [isSuperAdmin, isTopAdmin]
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = usersList.filter((u) => {
      const effectiveStatus: AccountStatus = u.accountStatus || (u.active ? 'ACTIVE' : 'DISABLED');
      if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
      if (deptFilter !== 'ALL' && String(u.departmentId || '') !== deptFilter) return false;
      if (semFilter !== 'ALL' && String(u.semester || '') !== semFilter) return false;
      if (sectionFilter !== 'ALL' && String(u.sectionId || '') !== sectionFilter) return false;
      if (statusFilter !== 'ALL' && effectiveStatus !== statusFilter) return false;
      if (q) {
        const hay = `${u.fullName} ${u.email} ${u.prn || ''} ${u.employeeId || ''} ${u.facultyCode || ''} ${u.fatherName || ''} ${u.designation || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      const mul = sortDir === 'asc' ? 1 : -1;
      if (sortBy === 'role') return a.role.localeCompare(b.role) * mul;
      if (sortBy === 'status') return (Number(b.active) - Number(a.active)) * mul;
      return a.fullName.localeCompare(b.fullName) * mul;
    });
  }, [usersList, search, roleFilter, deptFilter, semFilter, sectionFilter, statusFilter, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const paginatedUsers = useMemo(() => {
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [filteredUsers, page, totalPages]);

  const executeBulkUserAction = async () => {
    if (!bulkUserConfirm || selectedUserIds.size === 0) return;
    setBulkBusy(true);
    try {
      const ids = Array.from(selectedUserIds).filter((id) => id !== user.id);
      await apiFetch('/api/admin/bulk/users', {
        method: 'POST',
        body: JSON.stringify({ ids, action: bulkUserConfirm }),
      });
      toast.success(`Bulk ${bulkUserConfirm.toLowerCase()} completed for ${ids.length} account(s).`);
      setSelectedUserIds(new Set());
      setBulkUserConfirm(null);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bulk user operation failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const stats = useMemo(() => {
    const students = usersList.filter((u) => u.role === 'STUDENT' || u.role === 'CR').length;
    const crs = usersList.filter((u) => u.role === 'CR').length;
    const faculty = usersList.filter((u) => ['FACULTY', 'HOD', 'DEAN'].includes(u.role)).length;
    const nonFaculty = usersList.filter((u) => u.role === 'NON_FACULTY').length;
    const active = usersList.filter((u) => u.active && (u.accountStatus || 'ACTIVE') === 'ACTIVE').length;
    return { total: usersList.length, students, crs, faculty, nonFaculty, active, inactive: usersList.length - active };
  }, [usersList]);

  const matchingSections = useMemo(
    () =>
      reference.sections.filter(
        (s) =>
          (!accForm.departmentId || s.departmentId === Number(accForm.departmentId)) &&
          (!accForm.semester || s.semester === Number(accForm.semester))
      ),
    [reference.sections, accForm.departmentId, accForm.semester]
  );

  const openCreateModal = () => {
    setEditingUser(null);
    setModalError(null);
    setShowPass(false);
    setAccForm({
      role: 'STUDENT',
      fullName: '',
      email: '',
      prn: '',
      employeeId: '',
      dob: '',
      fatherName: '',
      password: '',
      departmentId: String(user.departmentId || reference.departments[0]?.id || ''),
      semester: '3',
      sectionId: '',
      academicYear: '2026-27',
      labBatch: 'B1',
      phone: '',
      facultyCode: '',
      designation: '',
      maxWeeklyHours: '16',
      active: true,
    });
    setModalMode('CREATE');
  };

  const openEditModal = (target: ManagedUser) => {
    setEditingUser(target);
    setModalError(null);
    setAccForm({
      role: target.role,
      fullName: target.fullName,
      email: target.email,
      prn: target.prn || '',
      employeeId: target.employeeId || target.facultyCode || '',
      dob: target.dob || '',
      fatherName: target.fatherName || '',
      password: '',
      departmentId: target.departmentId ? String(target.departmentId) : '',
      semester: target.semester ? String(target.semester) : '3',
      sectionId: target.sectionId ? String(target.sectionId) : '',
      academicYear: target.academicYear || '2026-27',
      labBatch: target.labBatch || 'B1',
      phone: target.phone || '',
      facultyCode: target.facultyCode || target.employeeId || '',
      designation: target.designation || '',
      maxWeeklyHours: target.maxWeeklyHours ? String(target.maxWeeklyHours) : '16',
      active: target.active,
    });
    setModalMode('EDIT');
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const isStudentRole = accForm.role === 'STUDENT' || accForm.role === 'CR';
    const isAdminRole = ADMIN_ROLE_SET.has(accForm.role);

    if (accForm.email.trim() && !isAllowedCollegeEmail(accForm.email.trim())) {
      setModalError('Only official @vvce.ac.in email addresses are accepted.');
      return;
    }
    if (isAdminRole && !accForm.email.trim()) {
      setModalError('Administrator roles require an official @vvce.ac.in email address.');
      return;
    }
    if (modalMode === 'CREATE' && isAdminRole && accForm.password.trim()) {
      const check = checkStrongPassword(accForm.password.trim());
      if (!check.valid) {
        setModalError(check.error || 'Initial password must meet strong password rules.');
        return;
      }
    }

    setSavingAccount(true);
    try {
      const empCode = (accForm.employeeId || accForm.facultyCode).trim().toUpperCase();
      const payload = {
        role: accForm.role,
        fullName: accForm.fullName.trim(),
        email: accForm.email.trim().toLowerCase() || undefined,
        prn: isStudentRole ? accForm.prn.trim().replace(/\s+/g, '').toUpperCase() || null : null,
        employeeId: !isStudentRole ? empCode || null : null,
        dob: accForm.dob.trim() || null,
        fatherName: accForm.fatherName.trim() || null,
        departmentId: accForm.departmentId ? Number(accForm.departmentId) : null,
        semester: isStudentRole && accForm.semester ? Number(accForm.semester) : null,
        sectionId: isStudentRole && accForm.sectionId ? Number(accForm.sectionId) : null,
        academicYear: accForm.academicYear.trim() || '2026-27',
        labBatch: isStudentRole ? accForm.labBatch.trim() || null : null,
        phone: accForm.phone.trim() || null,
        facultyCode: !isStudentRole ? empCode || null : null,
        designation: !isStudentRole ? accForm.designation.trim() || null : null,
        maxWeeklyHours: !isStudentRole && accForm.role !== 'NON_FACULTY' ? Number(accForm.maxWeeklyHours) || 16 : null,
        active: accForm.active,
        ...(modalMode === 'CREATE' && accForm.password.trim() ? { password: accForm.password.trim() } : {}),
      };

      if (modalMode === 'CREATE') {
        const created = await apiFetch<
          ManagedUser & {
            temporaryPassword?: string;
            usedDefaultPassword?: boolean;
            deliveryStatus?: 'EMAILED' | 'SHOW_ONCE' | 'DEFAULT_POLICY';
            tempPasswordExpiresAt?: string | null;
            roomAllocation?: AutoRoomAllocationResult | null;
          }
        >('/api/users', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (created.temporaryPassword) {
          setCreatedCredModal({
            name: created.fullName,
            loginId: isStudentRole
              ? created.prn || created.email
              : created.employeeId || created.facultyCode || created.email,
            role: ROLE_LABELS[created.role] || created.role,
            department: created.departmentId ? deptMap.get(created.departmentId)?.code || 'VVCE' : 'Central',
            temporaryPassword: created.temporaryPassword,
          });
        }
        const deliveryNote =
          created.deliveryStatus === 'DEFAULT_POLICY'
            ? 'Provisioned with the institutional default password (does not expire; users can change it anytime from My Profile > Security).'
            : created.deliveryStatus === 'EMAILED'
            ? 'A 72-hour one-time password was emailed to their college address.'
            : created.temporaryPassword
            ? 'SMTP is not configured — share the one-time 72-hour password shown in the popup securely.'
            : 'Mandatory first-login password change is active.';
        if (created.roomAllocation) {
          const deptObj = created.departmentId ? deptMap.get(created.departmentId) : null;
          setFallbackRoomErr(null);
          setRoomAllocModal({
            facultyId: created.facultyId ?? null,
            facultyName: created.fullName,
            departmentName: deptObj ? `${deptObj.code} — ${deptObj.name}` : 'General',
            result: created.roomAllocation,
          });
          setNotice(
            `${
              created.roomAllocation.confirmationMessage ||
              created.roomAllocation.alertMessage ||
              `Account created for ${payload.fullName}.`
            }\n${deliveryNote}`
          );
        } else {
          setNotice(
            `Account created for ${payload.fullName} (${ROLE_LABELS[payload.role]}). ${deliveryNote}`
          );
        }
      } else if (editingUser) {
        await apiFetch<ManagedUser>(`/api/users/${editingUser.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice(`Updated account record for ${payload.fullName}.`);
      }

      setModalMode(null);
      setEditingUser(null);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save user account.');
    } finally {
      setSavingAccount(false);
    }
  };

  const openAccessControlModal = (target: ManagedUser) => {
    setAccessTarget(target);
    const currentStatus: AccountStatus = target.accountStatus || (target.active ? 'ACTIVE' : 'DISABLED');
    setAccessStatus(currentStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE');
    setAccessReason(target.disabledReason || '');
    setAccessDate(target.disabledEffectiveDate || new Date().toISOString().slice(0, 10));
    setAccessErr(null);
  };

  const handleSaveAccessStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessTarget) return;
    setAccessErr(null);
    if (accessStatus !== 'ACTIVE' && accessReason.trim().length < 3) {
      setAccessErr('Please enter a reason before disabling or suspending login access.');
      return;
    }
    setAccessSaving(true);
    try {
      await apiFetch(`/api/users/${accessTarget.id}/access-status`, {
        method: 'PATCH',
        body: JSON.stringify({
          accountStatus: accessStatus,
          reason: accessReason.trim() || undefined,
          effectiveDate: accessDate || undefined,
        }),
      });
      setNotice(
        accessStatus === 'ACTIVE'
          ? `Reactivated login access for ${accessTarget.fullName}.`
          : `Updated ${accessTarget.fullName} to ${ACCOUNT_STATUS_META[accessStatus].label}. Active sessions were immediately revoked and academic history preserved.`
      );
      setAccessTarget(null);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      setAccessErr(err instanceof Error ? err.message : 'Unable to update login status.');
    } finally {
      setAccessSaving(false);
    }
  };

  const handleBulkDisablePrnFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const tokens: string[] = [];
      if (file.name.toLowerCase().endsWith('.xlsx')) {
        const sheetRows = await readSheet(file);
        for (const row of sheetRows) {
          for (const cell of row) {
            const val = String(cell ?? '').trim();
            if (val && !/^(prn|usn|employee|id|identifier|name)$/i.test(val)) {
              tokens.push(val);
              break;
            }
          }
        }
      } else {
        const text = await file.text();
        text
          .split(/[\r\n,;]+/)
          .map((s) => s.trim())
          .filter((s) => s && !/^(prn|usn|employee|id|identifier)$/i.test(s))
          .forEach((s) => tokens.push(s));
      }
      setBulkPrnText((prev) => (prev.trim() ? `${prev.trim()}\n${tokens.join('\n')}` : tokens.join('\n')));
    } catch {
      toast.error('File parse failed', 'Could not read PRN/ID list from the uploaded file.');
    }
  };

  const handleCommitBulkDisablePrn = async (e: React.FormEvent) => {
    e.preventDefault();
    const identifiers = bulkPrnText
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (identifiers.length === 0) {
      toast.error('Missing IDs', 'Enter or upload at least one PRN / USN or Employee ID.');
      return;
    }
    if (bulkDisableReason.trim().length < 3) {
      toast.error('Reason required', 'Enter a reason for bulk soft-disabling these accounts.');
      return;
    }
    setBulkDisableSaving(true);
    try {
      const res = await apiFetch<{ disabledCount: number; notFound: string[]; skippedSelf: string[] }>(
        '/api/users/bulk-disable-prn',
        {
          method: 'POST',
          body: JSON.stringify({
            identifiers,
            accountStatus: bulkDisableStatus,
            reason: bulkDisableReason.trim(),
            effectiveDate: bulkDisableDate,
          }),
        }
      );
      setBulkDisableResult(res);
      setNotice(`Bulk access update completed: ${res.disabledCount} account(s) set to ${ACCOUNT_STATUS_META[bulkDisableStatus].label}.`);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error('Bulk disable failed', err instanceof Error ? err.message : 'Unable to process bulk disable.');
    } finally {
      setBulkDisableSaving(false);
    }
  };

  const handleToggleCR = async (target: ManagedUser) => {
    setError(null);
    setNotice(null);
    const nextRole: UserRole = target.role === 'CR' ? 'STUDENT' : 'CR';
    try {
      await apiFetch(`/api/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setUsersList((prev) => prev.map((u) => (u.id === target.id ? { ...u, role: nextRole } : u)));
      setNotice(
        nextRole === 'CR'
          ? `Assigned Class Representative (CR) privileges to ${target.fullName}.`
          : `Reverted ${target.fullName} to standard Student role.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update CR privileges.');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    const trimmedCustom = resetPass.trim();
    if (!resetForceOnly && trimmedCustom) {
      const check = checkStrongPassword(trimmedCustom);
      if (!check.valid) {
        setResetError(check.error || 'Temporary password must meet strong password requirements.');
        return;
      }
    }
    setResetSaving(true);
    try {
      const res = await apiFetch<{
        updated: boolean;
        mustResetPassword: boolean;
        usedDefaultPassword?: boolean;
        deliveryStatus?: 'EMAILED' | 'SHOW_ONCE' | 'DEFAULT_POLICY';
        tempPasswordExpiresAt?: string | null;
        temporaryPassword?: string;
      }>(`/api/users/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify(
          resetForceOnly
            ? { forceResetOnly: true }
            : trimmedCustom
            ? { newPassword: trimmedCustom, forceResetOnly: false }
            : { forceResetOnly: false }
        ),
      });
      if (res.temporaryPassword) {
        setCreatedCredModal({
          name: resetTarget.fullName,
          loginId: resetTarget.prn || resetTarget.employeeId || resetTarget.facultyCode || resetTarget.email,
          role: ROLE_LABELS[resetTarget.role] || resetTarget.role,
          department: resetTarget.departmentId ? deptMap.get(resetTarget.departmentId)?.code || 'VVCE' : 'Central',
          temporaryPassword: res.temporaryPassword,
        });
      }
      setNotice(
        resetForceOnly
          ? `Flagged ${resetTarget.fullName} for mandatory password reset on next sign-in.`
          : res.deliveryStatus === 'DEFAULT_POLICY'
          ? `Reset ${resetTarget.fullName} to the institutional default password (does not expire; optional change anytime from My Profile > Security).`
          : res.deliveryStatus === 'EMAILED'
          ? `A 72-hour one-time password was emailed to ${resetTarget.email}. Mandatory change on next sign-in is enabled.`
          : `Issued a 72-hour one-time password for ${resetTarget.fullName}. Mandatory change on next sign-in is enabled.`
      );
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === resetTarget.id
            ? {
                ...u,
                mustResetPassword: resetForceOnly ? true : Boolean(res.mustResetPassword),
                usingDefaultPassword: Boolean(res.usedDefaultPassword),
                passwordNotSet: false,
                tempPasswordExpiresAt: resetForceOnly
                  ? u.tempPasswordExpiresAt
                  : res.usedDefaultPassword
                  ? null
                  : res.tempPasswordExpiresAt ?? u.tempPasswordExpiresAt,
              }
            : u
        )
      );
      setResetTarget(null);
      setResetPass('');
      setResetForceOnly(false);
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setResetSaving(false);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (!deleteTarget) return;
    setDeletingAccount(true);
    try {
      await apiFetch(`/api/users/${deleteTarget.id}`, { method: 'DELETE' });
      toast.success(`Removed account ${deleteTarget.fullName}.`);
      setDeleteTarget(null);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to remove account.');
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Name',
      'Role',
      'PRN',
      'Faculty ID',
      'Institutional Email',
      'Department',
      'Semester',
      'Section',
      'Lab Batch',
      'Academic Year',
      'Designation',
      'Weekly Workload (Hrs)',
      'Phone',
      'Status',
    ];
    const escape = (v: unknown) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [
      header.join(','),
      ...filteredUsers.map((u) => {
        const dept = u.departmentId ? deptMap.get(u.departmentId)?.code || '' : 'Central';
        const sec = u.sectionId ? sectionMap.get(u.sectionId)?.name || '' : '';
        return [
          u.fullName,
          u.role,
          u.prn || '',
          u.facultyCode || '',
          u.email,
          dept,
          u.semester || '',
          sec,
          u.labBatch || '',
          u.academicYear || '',
          u.designation || '',
          u.maxWeeklyHours ? `${u.assignedHours ?? 0}/${u.maxWeeklyHours}` : '',
          u.phone || '',
          u.active ? 'ACTIVE' : 'INACTIVE',
        ]
          .map(escape)
          .join(',');
      }),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vvce-smartcampus-accounts-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // =========================================================================
  // BULK ONBOARDING WORKFLOW HELPERS (STUDENTS, FACULTY, NON-FACULTY)
  // =========================================================================
  const downloadImportTemplate = async (type: 'STUDENT' | 'FACULTY' | 'NON_FACULTY', format: 'xlsx' | 'csv' = 'xlsx') => {
    const sampleRows =
      type === 'STUDENT'
        ? [
            {
              Name: 'Anirudh Rao',
              'PRN/USN': '26VVCECSEAIML0210',
              DOB: '2005-06-15',
              "Father's Name": 'Prakash Rao',
              Department: 'CSE-AIML',
              Semester: 3,
              Section: 'A',
              Phone: '+91 9845001122',
              'Official Email': '',
            },
            {
              Name: 'Divya Kulkarni',
              'PRN/USN': '26VVCECS0211',
              DOB: '2005-09-22',
              "Father's Name": 'Raghavendra Kulkarni',
              Department: 'CSE',
              Semester: 3,
              Section: 'A',
              Phone: '+91 9845001123',
              'Official Email': '26vvcecs0211@vvce.ac.in',
            },
          ]
        : type === 'FACULTY'
        ? [
            {
              Name: 'Dr. Kavitha Nair',
              'Employee ID': 'VVCE-AIML-110',
              DOB: '1984-03-11',
              "Father's Name": 'Narayanan Nair',
              Department: 'CSE-AIML',
              Phone: '+91 9845002211',
              'Official Email': 'kavitha.nair@vvce.ac.in',
              Designation: 'Associate Professor',
            },
          ]
        : [
            {
              Name: 'Suresh Gowda',
              'Employee ID': 'VVCE-NF-105',
              DOB: '1990-08-19',
              "Father's Name": 'Kempe Gowda',
              Department: 'CSE-AIML',
              Phone: '+91 9845003315',
              'Official Email': '',
              Designation: 'Lab Assistant',
            },
          ];

    const headers = Object.keys(sampleRows[0]);
    if (format === 'csv') {
      const esc = (v: unknown) => {
        const s = String(v ?? '');
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csv = [
        headers.join(','),
        ...sampleRows.map((r) => headers.map((h) => esc((r as Record<string, unknown>)[h])).join(',')),
      ].join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vvce-${type.toLowerCase()}-onboarding-template.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const sheetData: SheetData = [
      headers.map((h) => ({ value: h, fontWeight: 'bold' as const })),
      ...sampleRows.map((r) =>
        headers.map((h) => {
          const v = (r as Record<string, unknown>)[h];
          return typeof v === 'number' ? { type: Number, value: v } : { type: String, value: String(v ?? '') };
        })
      ),
    ];
    await writeXlsxFile([{ data: sheetData, sheet: `${type}_Template` }]).toFile(
      `vvce-${type.toLowerCase()}-onboarding-template.xlsx`
    );
  };

  const downloadCredentialsSheet = async (creds: OneTimeCredential[]) => {
    if (!creds.length) return;
    const sheetData: SheetData = [
      [
        { value: 'Name', fontWeight: 'bold' as const },
        { value: 'Login ID (PRN / Employee ID)', fontWeight: 'bold' as const },
        { value: 'Role', fontWeight: 'bold' as const },
        { value: 'Department', fontWeight: 'bold' as const },
        { value: 'One-Time Temporary Password', fontWeight: 'bold' as const },
        { value: 'Security Note', fontWeight: 'bold' as const },
      ],
      ...creds.map((c) => [
        { type: String, value: c.name },
        { type: String, value: c.loginId },
        { type: String, value: c.role },
        { type: String, value: c.department || 'VVCE' },
        { type: String, value: c.temporaryPassword },
        { type: String, value: 'Change required immediately at first login' },
      ]),
    ];
    await writeXlsxFile([{ data: sheetData, sheet: 'OneTimeCredentials' }]).toFile(
      `vvce-onetime-credentials-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  };

  const downloadErrorReport = async (rowErrors: RowValidationError[]) => {
    if (!rowErrors.length) return;
    const sheetData: SheetData = [
      [
        { value: 'Row Number', fontWeight: 'bold' as const },
        { value: 'Identifier', fontWeight: 'bold' as const },
        { value: 'Name', fontWeight: 'bold' as const },
        { value: 'Field', fontWeight: 'bold' as const },
        { value: 'Validation Error', fontWeight: 'bold' as const },
      ],
      ...rowErrors.map((e) => [
        { type: Number, value: e.row },
        { type: String, value: e.identifier || '—' },
        { type: String, value: e.name || '—' },
        { type: String, value: e.field },
        { type: String, value: e.reason },
      ]),
    ];
    await writeXlsxFile([{ data: sheetData, sheet: 'ValidationErrors' }]).toFile(
      `vvce-onboarding-error-report-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  };

  const handleImportFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportErr(null);
    setImportSummary(null);
    setServerValidation(null);
    setImportFileName(file.name);

    try {
      let headers: string[] = [];
      let rows: Record<string, string>[] = [];

      if (file.name.toLowerCase().endsWith('.xlsx')) {
        const sheetRows = await readSheet(file);
        if (sheetRows.length < 2) {
          setImportErr('Excel sheet must include a header row and at least one data row.');
          return;
        }
        headers = sheetRows[0].map((cell) => String(cell ?? '').trim()).filter(Boolean);
        rows = sheetRows
          .slice(1)
          .map((r) => {
            const obj: Record<string, string> = {};
            headers.forEach((h, idx) => {
              const rawCell = r[idx];
              if (rawCell instanceof Date && !Number.isNaN(rawCell.getTime())) {
                obj[h] = rawCell.toISOString().slice(0, 10);
              } else {
                obj[h] = String(rawCell ?? '').trim();
              }
            });
            return obj;
          })
          .filter((obj) => Object.values(obj).some((v) => v.length > 0));
      } else {
        const text = await file.text();
        const parsed = parseCsvText(text);
        headers = parsed.headers;
        rows = parsed.rows;
      }

      if (headers.length === 0 || rows.length === 0) {
        setImportErr('No valid rows found in the uploaded file.');
        return;
      }

      setRawHeaders(headers);
      setRawRows(rows);
      setColMap({
        fullName: autoMapHeader(headers, ['fullname', 'studentname', 'facultyname', 'staffname', 'name']),
        prn: autoMapHeader(headers, ['prn', 'prnusn', 'usn', 'rollno', 'studentid']),
        employeeId: autoMapHeader(headers, ['employeeid', 'empid', 'facultycode', 'facultyid', 'staffid', 'collegeid']),
        dob: autoMapHeader(headers, ['dob', 'dateofbirth', 'birthdate']),
        fatherName: autoMapHeader(headers, ['fathersname', 'fathername', 'guardianname']),
        email: autoMapHeader(headers, ['officialemail', 'institutionalemail', 'collegemail', 'email', 'mail']),
        department: autoMapHeader(headers, ['department', 'dept', 'departmentcode', 'branch']),
        semester: autoMapHeader(headers, ['semester', 'sem']),
        section: autoMapHeader(headers, ['section', 'sec']),
        academicYear: autoMapHeader(headers, ['academicyear', 'year', 'batchyear']),
        labBatch: autoMapHeader(headers, ['labbatch', 'batch']),
        designation: autoMapHeader(headers, ['designation', 'title', 'position']),
        phone: autoMapHeader(headers, ['phone', 'phonenumber', 'mobile', 'contact']),
      });
      setImportStep(2);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Unable to parse the uploaded file. Use CSV or XLSX.');
    }
  };

  // Mapped rows & restricted-column privacy check (strip Aadhaar/bank/salary client-side before upload too)
  const importValidation = useMemo(() => {
    const blockedCols = rawHeaders.filter((h) =>
      RESTRICTED_IMPORT_KEYWORDS.some((kw) => h.toLowerCase().includes(kw))
    );
    const aadhaarDetected = blockedCols.some((h) => /aadhaa?r/i.test(h));

    const mappedRows: Array<Record<string, string>> = rawRows.map((raw) => {
      const getVal = (key: string) => (colMap[key] ? String(raw[colMap[key]] || '').trim() : '');
      return {
        fullName: getVal('fullName'),
        prn: getVal('prn').replace(/\s+/g, '').toUpperCase(),
        employeeId: getVal('employeeId').replace(/\s+/g, '').toUpperCase(),
        facultyCode: getVal('employeeId').replace(/\s+/g, '').toUpperCase(),
        dob: getVal('dob'),
        fatherName: getVal('fatherName'),
        email: getVal('email').toLowerCase(),
        department: getVal('department'),
        semester: getVal('semester'),
        section: getVal('section'),
        academicYear: getVal('academicYear') || '2026-27',
        labBatch: getVal('labBatch') || 'B1',
        designation: getVal('designation'),
        phone: getVal('phone'),
      };
    });

    return {
      totalRows: rawRows.length,
      mappedRows,
      blockedCols,
      aadhaarDetected,
    };
  }, [rawRows, rawHeaders, colMap]);

  const handleRunServerValidation = async () => {
    setValidatingServer(true);
    setImportErr(null);
    try {
      const res = await apiFetch<ServerValidationResult>('/api/users/validate-import', {
        method: 'POST',
        body: JSON.stringify({
          accountType: importAccountType,
          headers: rawHeaders,
          rows: importValidation.mappedRows,
        }),
      });
      setServerValidation(res);
      setImportStep(3);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Server validation failed.');
    } finally {
      setValidatingServer(false);
    }
  };

  const handleCommitImport = async () => {
    setImporting(true);
    setImportErr(null);
    setImportStep(4);
    try {
      const summary = await apiFetch<ImportSummary>('/api/users/import', {
        method: 'POST',
        body: JSON.stringify({
          accountType: importAccountType,
          fileName: importFileName || `${importAccountType.toLowerCase()}-import.xlsx`,
          headers: rawHeaders,
          importValidOnly,
          confirmOverwrite,
          approvePending: approvePendingOnImport,
          rows: importValidation.mappedRows,
        }),
      });
      setImportSummary(summary);
      setImportStep(5);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Account import failed.');
      setImportStep(3);
    } finally {
      setImporting(false);
    }
  };

  const resetImportWizard = () => {
    setShowImportWizard(false);
    setImportStep(1);
    setImportFileName('');
    setRawHeaders([]);
    setRawRows([]);
    setColMap({});
    setConfirmOverwrite(false);
    setApprovePendingOnImport(false);
    setServerValidation(null);
    setImportSummary(null);
    setImportErr(null);
  };

  const pendingAccounts = useMemo(
    () => usersList.filter((u) => (u.accountStatus || (u.active ? 'ACTIVE' : 'DISABLED')) === 'PENDING_APPROVAL'),
    [usersList]
  );

  const openApproveModal = (u: ManagedUser) => {
    const needsReview =
      Boolean(u.pendingOnboarding?.needsAdminReview) || (u.role as string) === 'UNASSIGNED';
    const deptCode = (
      u.pendingOnboarding?.departmentCode ||
      u.pendingOnboarding?.suggestedBranch ||
      ''
    ).toUpperCase();
    const matchedDept = deptCode
      ? reference.departments.find((d) => d.code.toUpperCase() === deptCode)
      : undefined;
    const derivedYear =
      u.pendingOnboarding?.joiningYear ||
      u.joiningYear ||
      (u.pendingOnboarding?.suggestedBatch ? Number(u.pendingOnboarding.suggestedBatch) : null);

    setApproveTarget(u);
    setApproveErr(null);
    setApproveForm({
      fullName: u.fullName || '',
      role: needsReview ? '' : ((u.role as UserRole) || 'STUDENT'),
      prn: u.prn || u.pendingOnboarding?.prn || '',
      employeeId: u.employeeId || '',
      departmentId: needsReview
        ? u.departmentId
          ? String(u.departmentId)
          : ''
        : String(
            u.departmentId || matchedDept?.id || user.departmentId || reference.departments[0]?.id || ''
          ),
      semester: String(u.semester || 1),
      sectionId: u.sectionId ? String(u.sectionId) : '',
      labBatch: u.labBatch || 'B1',
      academicYear:
        u.academicYear ||
        (derivedYear ? `${derivedYear}-${String(derivedYear + 1).slice(-2)}` : '2026-27'),
      issuePassword: false,
    });
  };

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget) return;
    if (!approveForm.role) {
      setApproveErr('Please select a verified role before approving this account.');
      return;
    }
    const selectedRole = approveForm.role as UserRole;
    setApproveSaving(true);
    setApproveErr(null);
    try {
      const isStudent = selectedRole === 'STUDENT' || selectedRole === 'CR';
      const res = await apiFetch<{
        approved: boolean;
        deliveryStatus?: string;
        temporaryPassword?: string;
      }>(`/api/users/${approveTarget.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          fullName: approveForm.fullName.trim(),
          role: selectedRole,
          prn: isStudent ? approveForm.prn.trim() : null,
          employeeId: !isStudent ? approveForm.employeeId.trim().toUpperCase() : null,
          departmentId: approveForm.departmentId ? Number(approveForm.departmentId) : null,
          semester: isStudent ? Number(approveForm.semester) || 1 : null,
          sectionId: isStudent && approveForm.sectionId ? Number(approveForm.sectionId) : null,
          labBatch: isStudent ? approveForm.labBatch.trim() || 'B1' : null,
          academicYear: approveForm.academicYear.trim() || '2026-27',
          issuePassword: approveForm.issuePassword,
        }),
      });
      if (res.temporaryPassword) {
        setCreatedCredModal({
          name: approveForm.fullName.trim() || approveTarget.fullName,
          loginId: (isStudent ? approveForm.prn : approveForm.employeeId) || approveTarget.email,
          role: formatRoleLabel(selectedRole),
          department: approveForm.departmentId ? deptMap.get(Number(approveForm.departmentId))?.code || 'VVCE' : 'Central',
          temporaryPassword: res.temporaryPassword,
        });
      }
      setNotice(
        `Approved ${approveTarget.email} as ${formatRoleLabel(selectedRole)}.` +
          (res.deliveryStatus === 'DEFAULT_POLICY'
            ? ' Provisioned with the institutional default password policy (expires in 72 hours).'
            : '')
      );
      setApproveTarget(null);
      await loadUsers();
      onRefreshWorkspace?.();
    } catch (err) {
      setApproveErr(err instanceof Error ? err.message : 'Unable to approve pending account.');
    } finally {
      setApproveSaving(false);
    }
  };

  const handleRejectPending = async (u: ManagedUser) => {
    try {
      await apiFetch(`/api/users/${u.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Rejected during pending Google account review.' }),
      });
      toast.success(`Rejected pending account ${u.email}.`);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reject pending account.');
    }
  };

  const handleVerifyFaculty = async (u: ManagedUser) => {
    try {
      await apiFetch(`/api/users/${u.id}/verify-faculty`, {
        method: 'POST',
      });
      toast.success(`Verified ${u.fullName} for full Faculty access.`);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify faculty account.');
    }
  };

  const handleOpenDuplicatesModal = async () => {
    setShowDuplicatesModal(true);
    setDuplicatesLoading(true);
    setDuplicatesErr(null);
    try {
      const report = await apiFetch<DuplicateReportResponse>('/api/users/duplicates');
      setDuplicatesReport(report);
    } catch (err) {
      setDuplicatesErr(err instanceof Error ? err.message : 'Unable to check duplicate identifiers.');
    } finally {
      setDuplicatesLoading(false);
    }
  };

  const isStudentForm = accForm.role === 'STUDENT' || accForm.role === 'CR';
  const isNonFacultyForm = accForm.role === 'NON_FACULTY';
  const isAdminForm = ADMIN_ROLE_SET.has(accForm.role);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Institutional Directory &amp; Access Control
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            User &amp; Account Management
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Onboard Students, Faculty, and Non-Faculty staff via Excel/CSV or manual entry, manage login status, and control institutional access.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            Create Account
          </button>
          <button
            type="button"
            onClick={() => {
              resetImportWizard();
              setShowImportWizard(true);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
            Bulk Onboard (Excel / CSV)
          </button>
          <button
            type="button"
            onClick={() => {
              setBulkPrnText('');
              setBulkDisableReason('');
              setBulkDisableResult(null);
              setBulkDisableDate(new Date().toISOString().slice(0, 10));
              setShowBulkDisableModal(true);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-[#111C2E] hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-700 dark:text-rose-400 text-xs font-semibold transition-colors cursor-pointer"
          >
            <Ban className="w-3.5 h-3.5" />
            Bulk Disable by PRN/ID
          </button>
          <button
            type="button"
            onClick={handleOpenDuplicatesModal}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-[#111C2E] hover:bg-amber-50 dark:hover:bg-amber-950/30 text-amber-800 dark:text-amber-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            Check Duplicates
          </button>
          <button
            type="button"
            onClick={() => setShowRecalcYearsModal(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-sky-200 dark:border-sky-800/70 bg-white dark:bg-[#111C2E] hover:bg-sky-50 dark:hover:bg-sky-950/30 text-sky-800 dark:text-sky-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Recalculate Years
          </button>
          <button
            type="button"
            onClick={() => setShowBulkSectionCsvModal(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Assign Sections CSV
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Pending Google Sign-In Approvals Banner */}
      {pendingAccounts.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-amber-900 dark:text-amber-200">
            <p className="font-bold">
              {pendingAccounts.length} Pending Google Sign-In Account{pendingAccounts.length === 1 ? '' : 's'} Awaiting Approval
            </p>
            <p className="mt-0.5 text-amber-800 dark:text-amber-300">
              Review email-verified student details (PRN, joining year, branch) and any accounts flagged for manual role and identifier review before activating access.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setStatusFilter('PENDING_APPROVAL');
              setPage(1);
            }}
            className="self-start sm:self-auto px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer shrink-0"
          >
            View Pending ({pendingAccounts.length})
          </button>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Total Provisioned Accounts</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">{stats.total}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{stats.active} active · {stats.inactive} disabled/archived</p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Students &amp; CRs</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">{stats.students}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{stats.crs} active Class Representatives</p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Faculty &amp; Non-Faculty Staff</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">{stats.faculty + stats.nonFaculty}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{stats.faculty} faculty · {stats.nonFaculty} non-faculty staff</p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Filtered View</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">{filteredUsers.length}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Matching search &amp; filters</p>
        </div>
      </div>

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

      {/* Search & Filter Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by name, PRN, Employee ID, Father's name, email, or designation..."
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0F294A]/30"
          />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
          <select
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          >
            <option value="ALL">All Types / Roles</option>
            {(Object.keys(ROLE_LABELS) as UserRole[]).map((r) => (
              <option key={r} value={r}>{ROLE_LABELS[r]}</option>
            ))}
          </select>
          <select
            value={deptFilter}
            onChange={(e) => {
              setDeptFilter(e.target.value);
              setSectionFilter('ALL');
              setPage(1);
            }}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          >
            <option value="ALL">All Departments</option>
            {reference.departments.map((d) => (
              <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
            ))}
          </select>
          <select
            value={semFilter}
            onChange={(e) => {
              setSemFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          >
            <option value="ALL">All Semesters</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
              <option key={s} value={s}>Semester {s}</option>
            ))}
          </select>
          <select
            value={sectionFilter}
            onChange={(e) => {
              setSectionFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          >
            <option value="ALL">All Sections</option>
            {reference.sections
              .filter((s) => deptFilter === 'ALL' || String(s.departmentId) === deptFilter)
              .map((s) => {
                const d = deptMap.get(s.departmentId);
                return (
                  <option key={s.id} value={s.id}>
                    {d?.code || ''} Sem {s.semester}-{s.name}
                  </option>
                );
              })}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'ALL' | AccountStatus);
              setPage(1);
            }}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          >
            <option value="ALL">All Login Statuses</option>
            {(Object.keys(ACCOUNT_STATUS_META) as AccountStatus[]).map((st) => (
              <option key={st} value={st}>{ACCOUNT_STATUS_META[st].label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Bulk Action Bar when rows selected */}
      {selectedUserIds.size > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="font-semibold text-amber-900 dark:text-amber-300">
            {selectedUserIds.size} account(s) selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowBulkSectionModal(true)}
              className="px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-sky-600 text-white font-semibold cursor-pointer"
            >
              Assign Section
            </button>
            <button
              type="button"
              onClick={() => setBulkUserConfirm('ACTIVATE')}
              className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-semibold cursor-pointer"
            >
              Bulk Activate
            </button>
            <button
              type="button"
              onClick={() => setBulkUserConfirm('DEACTIVATE')}
              className="px-3 py-1.5 rounded-lg bg-amber-700 text-white font-semibold cursor-pointer"
            >
              Bulk Deactivate
            </button>
            {isTopAdmin && (
              <button
                type="button"
                onClick={() => setBulkUserConfirm('DELETE')}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer"
              >
                Bulk Delete
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedUserIds(new Set())}
              className="px-2.5 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 font-semibold cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* High-Density User Accounts Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-x-auto">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">Loading campus accounts...</div>
        ) : filteredUsers.length === 0 ? (
          <div className="p-12 text-center">
            <Users className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-900 dark:text-white">No accounts match your filter</p>
            <p className="text-xs text-slate-500 mt-1">Adjust search terms or create a new campus account.</p>
          </div>
        ) : (
          <>
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                <th className="py-3 px-4 w-8">
                  <input
                    type="checkbox"
                    checked={
                      paginatedUsers.some(
                        (u) =>
                          u.id !== user.id &&
                          u.email.toLowerCase() !== PRINCIPAL_EMAIL &&
                          u.email.toLowerCase() !== DEAN_EMAIL &&
                          (!ADMIN_ROLE_SET.has(u.role) || isSuperAdmin)
                      ) &&
                      paginatedUsers
                        .filter(
                          (u) =>
                            u.id !== user.id &&
                            u.email.toLowerCase() !== PRINCIPAL_EMAIL &&
                            u.email.toLowerCase() !== DEAN_EMAIL &&
                            (!ADMIN_ROLE_SET.has(u.role) || isSuperAdmin)
                        )
                        .every((u) => selectedUserIds.has(u.id))
                    }
                    onChange={(e) => {
                      const next = new Set(selectedUserIds);
                      for (const u of paginatedUsers) {
                        if (
                          u.id === user.id ||
                          u.email.toLowerCase() === PRINCIPAL_EMAIL ||
                          u.email.toLowerCase() === DEAN_EMAIL ||
                          (ADMIN_ROLE_SET.has(u.role) && !isSuperAdmin)
                        ) {
                          continue;
                        }
                        if (e.target.checked) next.add(u.id);
                        else next.delete(u.id);
                      }
                      setSelectedUserIds(next);
                    }}
                  />
                </th>
                <th
                  onClick={() => {
                    setSortBy('name');
                    setSortDir((d) => (sortBy === 'name' && d === 'asc' ? 'desc' : 'asc'));
                  }}
                  className="py-3 px-4 cursor-pointer hover:text-slate-900 dark:hover:text-white"
                >
                  Account Holder {sortBy === 'name' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </th>
                <th className="py-3 px-4">Identifier &amp; Contact</th>
                <th className="py-3 px-4">Academic / Teaching Scope</th>
                  <th
                    onClick={() => {
                      setSortBy('status');
                      setSortDir((d) => (sortBy === 'status' && d === 'asc' ? 'desc' : 'asc'));
                    }}
                    className="py-3 px-4 cursor-pointer hover:text-slate-900 dark:hover:text-white"
                  >
                    Role &amp; Login Status {sortBy === 'status' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                  </th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {paginatedUsers.map((u) => {
                const dept = u.departmentId ? deptMap.get(u.departmentId) : null;
                const sec = u.sectionId ? sectionMap.get(u.sectionId) : null;
                const isStudentOrCr = u.role === 'STUDENT' || u.role === 'CR';
                const isPrincipalRow = u.email.toLowerCase() === PRINCIPAL_EMAIL;
                const isDeanRow = u.email.toLowerCase() === DEAN_EMAIL;
                const isPermanentRow = isPrincipalRow || isDeanRow;
                const isAdminRow = ADMIN_ROLE_SET.has(u.role);
                const canManageRow = !isPermanentRow && (!isAdminRow || isSuperAdmin);
                const effectiveStatus: AccountStatus = u.accountStatus || (u.active ? 'ACTIVE' : 'DISABLED');
                const statusMeta = ACCOUNT_STATUS_META[effectiveStatus] || ACCOUNT_STATUS_META.ACTIVE;
                const loginIdentifier = u.prn || u.employeeId || u.facultyCode;
                return (
                  <tr key={u.id} className={effectiveStatus !== 'ACTIVE' ? 'opacity-70 bg-slate-50/50 dark:bg-slate-950/30' : ''}>
                    <td className="py-3.5 px-4">
                      {u.id !== user.id && canManageRow && (
                        <input
                          type="checkbox"
                          checked={selectedUserIds.has(u.id)}
                          onChange={() =>
                            setSelectedUserIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(u.id)) next.delete(u.id);
                              else next.add(u.id);
                              return next;
                            })
                          }
                        />
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900 dark:text-white">{u.fullName}</span>
                        {isPermanentRow && (
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                            {isPrincipalRow ? 'Permanent Super Admin' : 'Permanent Dean'}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {u.designation || (isStudentOrCr ? `Academic Year ${u.academicYear || '2026-27'}` : u.role === 'NON_FACULTY' ? 'VVCE Non-Faculty Staff' : 'VVCE Staff')}
                      </div>
                      {(u.dob || u.fatherName) && (
                        <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                          {u.dob ? `DOB: ${u.dob}` : ''}
                          {u.dob && u.fatherName ? ' · ' : ''}
                          {u.fatherName ? `S/D/o ${u.fatherName}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      <div className="font-mono font-semibold text-slate-900 dark:text-white">
                        {u.prn ? `PRN: ${u.prn}` : loginIdentifier ? `ID: ${loginIdentifier}` : u.email}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400 font-mono text-[11px] mt-0.5">
                        {u.email}
                        {u.phone ? ` · ${u.phone}` : ''}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300">
                      <div>
                        <span className="font-medium text-slate-900 dark:text-white">{dept ? dept.code : 'Central'}</span>
                        {isStudentOrCr && sec
                          ? ` · Sem ${sec.semester}-${sec.name}${u.labBatch ? ` · Batch ${u.labBatch}` : ''}`
                          : isStudentOrCr && u.semester
                          ? ` · Sem ${u.semester} · No Section`
                          : u.maxWeeklyHours && u.role !== 'NON_FACULTY'
                          ? ` · Workload ${u.assignedHours ?? 0}/${u.maxWeeklyHours} hrs`
                          : ''}
                      </div>
                      {isStudentOrCr && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span>
                            {u.joiningYear ? `Join ${u.joiningYear}` : 'Join —'}
                            {u.yearOfStudy ? ` · ${formatYearOfStudyLabel(u.yearOfStudy)}` : ''}
                          </span>
                          {u.academicReviewStatus && u.academicReviewStatus !== 'VALID' && (
                            <span
                              className={`font-semibold ${
                                u.academicReviewStatus === 'OVERRIDDEN'
                                  ? 'text-purple-700 dark:text-purple-300'
                                  : u.academicReviewStatus === 'COMPLETION_REVIEW'
                                  ? 'text-amber-700 dark:text-amber-300'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              · {formatAcademicReviewStatusLabel(u.academicReviewStatus)}
                            </span>
                          )}
                        </div>
                      )}
                      {!isStudentOrCr && u.assignedSubjects && u.assignedSubjects.length > 0 && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate max-w-[240px]">
                          {u.assignedSubjects.slice(0, 2).join(', ')}
                          {u.assignedSubjects.length > 2 ? ` +${u.assignedSubjects.length - 2}` : ''}
                        </div>
                      )}
                      {['FACULTY', 'HOD', 'DEAN'].includes(u.role) && (
                        <div className="text-[11px] mt-1 flex items-center gap-1">
                          <DoorOpen className="w-3 h-3 text-[#0F294A] dark:text-amber-400 shrink-0" />
                          {u.assignedRoom ? (
                            <span className="font-medium text-[#0F294A] dark:text-amber-400">
                              Room {u.assignedRoom.roomNumber} ({u.assignedRoom.building}, {u.assignedRoom.floor})
                            </span>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">No room assigned</span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      <div className="font-semibold text-[#0F294A] dark:text-amber-400">
                        {formatRoleLabel(u.role)}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span className={`inline-block w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} />
                        <span className={`font-medium ${statusMeta.text}`}>{statusMeta.label}</span>
                        {u.googleLinked && (
                          <span className="text-[10px] font-semibold text-sky-700 dark:text-sky-400">· Google linked</span>
                        )}
                        {u.role === 'FACULTY' && u.isBasicFaculty && (
                          <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">· Basic access (Unverified)</span>
                        )}
                        {u.needsBranchAssignment && !u.departmentId && (
                          <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">· Branch unassigned</span>
                        )}
                        {effectiveStatus === 'PENDING_APPROVAL' ? (
                          <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">· Awaiting admin approval</span>
                        ) : u.passwordNotSet ? (
                          <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">· Needs one-time password</span>
                        ) : u.mustResetPassword &&
                          u.tempPasswordExpiresAt &&
                          new Date(u.tempPasswordExpiresAt).getTime() < Date.now() ? (
                          <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">· OTP expired</span>
                        ) : u.mustResetPassword ? (
                          <span className="text-[11px] text-amber-700 dark:text-amber-400">· Reset pending</span>
                        ) : u.usingDefaultPassword ? (
                          <span className="text-[11px] text-sky-700 dark:text-sky-400">· Default password</span>
                        ) : null}
                      </div>
                      {effectiveStatus === 'PENDING_APPROVAL' &&
                        (u.pendingOnboarding?.needsAdminReview || (u.role as string) === 'UNASSIGNED') && (
                          <div className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                            Needs admin review — {u.pendingOnboarding?.reviewReason || 'no role or PRN assigned automatically'}
                          </div>
                        )}
                      {effectiveStatus === 'PENDING_APPROVAL' &&
                        !u.pendingOnboarding?.needsAdminReview &&
                        (u.role as string) !== 'UNASSIGNED' &&
                        u.pendingOnboarding?.isStudentPattern && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5">
                            Email-verified PRN: {u.prn || u.pendingOnboarding.prn || '—'} · Joining {u.pendingOnboarding.joiningYear || u.joiningYear || u.pendingOnboarding.suggestedBatch || '—'} · {u.pendingOnboarding.departmentCode || u.pendingOnboarding.suggestedBranch || '—'}
                          </div>
                        )}
                      {effectiveStatus !== 'ACTIVE' && effectiveStatus !== 'PENDING_APPROVAL' && u.disabledReason && (
                        <div className="text-[11px] text-rose-600 dark:text-rose-400 mt-0.5 truncate max-w-[220px]" title={u.disabledReason}>
                          {u.disabledReason}
                          {u.disabledEffectiveDate ? ` (${u.disabledEffectiveDate})` : ''}
                        </div>
                      )}
                      <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                        Last login: {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : 'Never'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-end gap-1.5 flex-wrap">
                        {isPermanentRow ? (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 italic">
                            Protected account
                          </span>
                        ) : !canManageRow ? (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 italic">
                            Super Admin only
                          </span>
                        ) : (
                          <>
                            {effectiveStatus === 'PENDING_APPROVAL' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openApproveModal(u)}
                                  className="px-2.5 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRejectPending(u)}
                                  className="px-2.5 py-1.5 rounded-md border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-[11px] font-medium cursor-pointer"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {effectiveStatus !== 'PENDING_APPROVAL' && u.role === 'FACULTY' && u.isBasicFaculty && (
                              <button
                                type="button"
                                onClick={() => handleVerifyFaculty(u)}
                                title="Verify this faculty account for full faculty access"
                                className="px-2.5 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Verify Faculty
                              </button>
                            )}
                            {effectiveStatus !== 'PENDING_APPROVAL' && isStudentOrCr && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setOverrideTarget(u)}
                                  title="Override year, semester, branch, or section (lateral entry / transfer / year-back / branch change)"
                                  className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  Year/Override
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleCR(u)}
                                  title={u.role === 'CR' ? 'Remove CR privileges' : 'Assign CR privileges'}
                                  className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  {u.role === 'CR' ? 'Remove CR' : 'Assign CR'}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              title="Edit account"
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget(u);
                                setResetPass('');
                                setResetForceOnly(false);
                                setResetError(null);
                              }}
                              title="Reset password or force reset"
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>
                            {u.id !== user.id && (
                              <button
                                type="button"
                                onClick={() => openAccessControlModal(u)}
                                title={effectiveStatus === 'ACTIVE' ? 'Disable / Change Login Status' : 'Reactivate / Update Login Status'}
                                className={`p-1.5 rounded-md border cursor-pointer ${
                                  effectiveStatus === 'ACTIVE'
                                    ? 'border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                                    : 'border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                                }`}
                              >
                                {effectiveStatus === 'ACTIVE' ? <UserMinus className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                              </button>
                            )}
                            {u.id !== user.id && (isSuperAdmin || (!isAdminRow && isTopAdmin)) && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(u)}
                                title="Remove account permanently"
                                className="p-1.5 rounded-md border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing {Math.min(filteredUsers.length, (Math.min(page, totalPages) - 1) * pageSize + 1)}–
              {Math.min(filteredUsers.length, Math.min(page, totalPages) * pageSize)} of {filteredUsers.length} accounts
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
              >
                Prev
              </button>
              <span className="font-mono px-2">
                {Math.min(page, totalPages)} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
          </>
        )}
      </div>

      {/* Bulk User Action Confirmation Modal */}
      <AnimatedModal
        open={Boolean(bulkUserConfirm)}
        onClose={() => setBulkUserConfirm(null)}
        title={`Confirm Bulk ${bulkUserConfirm || ''}`}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-xs">
          <p className="text-slate-600 dark:text-slate-300">
            Are you sure you want to <strong>{bulkUserConfirm?.toLowerCase()}</strong>{' '}
            <strong>{selectedUserIds.size}</strong> selected campus account(s)? Your own active session account is automatically protected.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setBulkUserConfirm(null)}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={executeBulkUserAction}
              className={`px-4 py-2 rounded-lg text-white font-semibold cursor-pointer ${
                bulkUserConfirm === 'DELETE' ? 'bg-rose-600' : 'bg-[#0F294A] dark:bg-amber-600'
              }`}
            >
              {bulkBusy ? 'Applying...' : `Confirm ${bulkUserConfirm}`}
            </button>
          </div>
        </div>
      </AnimatedModal>

      {/* CREATE / EDIT ACCOUNT MODAL */}
      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {modalMode === 'CREATE' ? 'Create Campus Account' : `Edit Account — ${editingUser?.fullName}`}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure institutional role, academic/faculty mapping, and account status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAccount} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Account Role *
                  </label>
                  <select
                    value={accForm.role}
                    onChange={(e) => setAccForm({ ...accForm, role: e.target.value as UserRole })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  >
                    {availableRoles.map((r) => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Full Name *
                  </label>
                  <input
                    required
                    type="text"
                    value={accForm.fullName}
                    onChange={(e) => setAccForm({ ...accForm, fullName: e.target.value })}
                    placeholder="Enter full institutional name"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Official Email (@vvce.ac.in) {isAdminForm ? '*' : '(Optional — auto-sets from ID)'}
                  </label>
                  <input
                    required={isAdminForm}
                    type="email"
                    value={accForm.email}
                    onChange={(e) => setAccForm({ ...accForm, email: e.target.value })}
                    placeholder={isAdminForm ? 'name@vvce.ac.in' : 'Leave blank for <id>@vvce.ac.in'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                {modalMode === 'CREATE' && isAdminForm && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Initial Password (Blank = auto-generate)
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setAccForm({ ...accForm, password: generateStrongPassword(12) });
                          setShowPass(true);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        Generate
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        minLength={8}
                        type={showPass ? 'text' : 'password'}
                        value={accForm.password}
                        onChange={(e) => setAccForm({ ...accForm, password: e.target.value })}
                        placeholder="Auto-generated strong password"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3 pr-9 py-2 text-sm font-mono text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                      >
                        {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Date of Birth (Optional, YYYY-MM-DD)
                  </label>
                  <input
                    type="date"
                    value={accForm.dob}
                    onChange={(e) => setAccForm({ ...accForm, dob: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                  />
                  {modalMode === 'CREATE' && !isAdminForm && (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      A random one-time password (valid 72 hours) is generated automatically and emailed to the user&apos;s @vvce.ac.in address. If SMTP is unavailable, it is shown once after saving.
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Father&apos;s Name
                  </label>
                  <input
                    type="text"
                    value={accForm.fatherName}
                    onChange={(e) => setAccForm({ ...accForm, fatherName: e.target.value })}
                    placeholder="Enter Father's / Guardian's full name"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                {isStudentForm ? (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        PRN / USN Number *
                      </label>
                      <input
                        required
                        type="text"
                        value={accForm.prn}
                        onChange={(e) => setAccForm({ ...accForm, prn: e.target.value })}
                        placeholder="e.g., 26VVCECSEAIML0201"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Department
                      </label>
                      <select
                        value={accForm.departmentId}
                        disabled={!isTopAdmin && Boolean(user.departmentId)}
                        onChange={(e) => setAccForm({ ...accForm, departmentId: e.target.value, sectionId: '' })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white disabled:opacity-65"
                      >
                        <option value="">Select department</option>
                        {reference.departments.map((d) => (
                          <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Semester
                      </label>
                      <select
                        value={accForm.semester}
                        onChange={(e) => setAccForm({ ...accForm, semester: e.target.value, sectionId: '' })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
                          <option key={sem} value={sem}>Semester {sem}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Section
                      </label>
                      <select
                        value={accForm.sectionId}
                        onChange={(e) => setAccForm({ ...accForm, sectionId: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                      >
                        <option value="">Select section</option>
                        {matchingSections.map((s) => (
                          <option key={s.id} value={s.id}>Sem {s.semester} · Section {s.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Academic Year
                      </label>
                      <input
                        type="text"
                        value={accForm.academicYear}
                        onChange={(e) => setAccForm({ ...accForm, academicYear: e.target.value })}
                        placeholder="2026-27"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Lab Batch
                      </label>
                      <select
                        value={accForm.labBatch}
                        onChange={(e) => setAccForm({ ...accForm, labBatch: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                      >
                        <option value="B1">Batch B1</option>
                        <option value="B2">Batch B2</option>
                        <option value="B3">Batch B3</option>
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Employee / College ID *
                      </label>
                      <input
                        required={accForm.role === 'FACULTY' || accForm.role === 'NON_FACULTY'}
                        type="text"
                        value={accForm.employeeId || accForm.facultyCode}
                        onChange={(e) =>
                          setAccForm({ ...accForm, employeeId: e.target.value, facultyCode: e.target.value })
                        }
                        placeholder={isNonFacultyForm ? 'e.g., VVCE-NF-105' : 'e.g., VVCE-AIML-012'}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Department
                      </label>
                      <select
                        value={accForm.departmentId}
                        disabled={!isTopAdmin && Boolean(user.departmentId)}
                        onChange={(e) => setAccForm({ ...accForm, departmentId: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white disabled:opacity-65"
                      >
                        <option value="">All / Central Administration</option>
                        {reference.departments.map((d) => (
                          <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Designation
                      </label>
                      <input
                        type="text"
                        value={accForm.designation}
                        onChange={(e) => setAccForm({ ...accForm, designation: e.target.value })}
                        placeholder={isNonFacultyForm ? 'e.g., Lab Assistant, Office Clerk' : 'e.g., Associate Professor, HOD, Dean'}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                    {!isNonFacultyForm && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Max Weekly Teaching Load (Hrs)
                        </label>
                        <input
                          type="number"
                          min={4}
                          max={30}
                          value={accForm.maxWeeklyHours}
                          onChange={(e) => setAccForm({ ...accForm, maxWeeklyHours: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                    )}
                  </>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Phone Number (Optional)
                  </label>
                  <input
                    type="tel"
                    value={accForm.phone}
                    onChange={(e) => setAccForm({ ...accForm, phone: e.target.value })}
                    placeholder="+91 98XXXXXXXX"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Account Status
                  </label>
                  <select
                    value={accForm.active ? 'ACTIVE' : 'INACTIVE'}
                    onChange={(e) => setAccForm({ ...accForm, active: e.target.value === 'ACTIVE' })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Disabled</option>
                  </select>
                </div>
              </div>

              {modalError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {modalError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAccount}
                  className="px-5 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer disabled:opacity-60"
                >
                  {savingAccount ? 'Saving...' : modalMode === 'CREATE' ? 'Create Account' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SECURE PASSWORD RESET MODAL */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Reset Account Password</h3>
              </div>
              <button type="button" onClick={() => setResetTarget(null)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Account: <strong className="text-slate-900 dark:text-white">{resetTarget.fullName}</strong> ({resetTarget.email})
            </p>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={resetForceOnly}
                onChange={(e) => setResetForceOnly(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>Force password reset on next sign-in without overwriting current password</span>
            </label>

            {!resetForceOnly && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    New Strong Temporary Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setResetPass(generateStrongPassword(12))}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    Generate strong password
                  </button>
                </div>
                <input
                  type="text"
                  minLength={8}
                  value={resetPass}
                  onChange={(e) => setResetPass(e.target.value)}
                  placeholder="Leave blank to auto-generate a random 72h OTP"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-white"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Existing sessions will be revoked, the one-time password expires in 72 hours, and the user must set a personal password immediately after login.
                </p>
              </div>
            )}

            {resetError && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {resetError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="px-4 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetSaving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer disabled:opacity-60"
              >
                {resetSaving ? 'Updating...' : resetForceOnly ? 'Enforce Password Reset' : 'Reset Password'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* PERMANENT REMOVE ACCOUNT MODAL */}
      <AnimatedModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Remove Account Permanently"
        maxWidthClass="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Permanently remove <strong className="text-slate-900 dark:text-white">{deleteTarget.fullName}</strong>{' '}
              (<span className="font-mono">{deleteTarget.email}</span>, {ROLE_LABELS[deleteTarget.role] || deleteTarget.role})?
              This action is logged in the audit trail and cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingAccount}
                onClick={handleConfirmDeleteAccount}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer disabled:opacity-60"
              >
                {deletingAccount ? 'Removing...' : 'Remove Account'}
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* ONE-TIME CREATED CREDENTIAL MODAL */}
      <AnimatedModal
        open={Boolean(createdCredModal)}
        onClose={() => setCreatedCredModal(null)}
        title="One-Time Initial Credentials"
        maxWidthClass="max-w-md"
      >
        {createdCredModal && (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-amber-900 dark:text-amber-200">
              Share this one-time password securely with <strong>{createdCredModal.name}</strong>. It is shown only once, expires in 72 hours, and must be changed immediately at first sign-in.
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 space-y-2 font-mono">
              <div className="flex justify-between">
                <span className="text-slate-500">Login ID:</span>
                <span className="font-bold text-slate-900 dark:text-white">{createdCredModal.loginId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Role:</span>
                <span className="text-slate-900 dark:text-white">{createdCredModal.role}</span>
              </div>
              <div className="flex justify-between items-center pt-1 border-t border-slate-200 dark:border-slate-800">
                <span className="text-slate-500">Temp Password:</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400 text-sm">{createdCredModal.temporaryPassword}</span>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(
                    `VVCE SmartCampus Login\nID: ${createdCredModal.loginId}\nTemp Password: ${createdCredModal.temporaryPassword}`
                  );
                  toast.success('Copied credentials to clipboard.');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
              <button
                type="button"
                onClick={() => downloadCredentialsSheet([createdCredModal])}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 font-semibold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download Sheet (.xlsx)
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* SOFT-DISABLE / LOGIN ACCESS STATUS MODAL */}
      <AnimatedModal
        open={Boolean(accessTarget)}
        onClose={() => setAccessTarget(null)}
        title="Manage Login Access Status"
        maxWidthClass="max-w-md"
      >
        {accessTarget && (
          <form onSubmit={handleSaveAccessStatus} className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-400">
              Account: <strong className="text-slate-900 dark:text-white">{accessTarget.fullName}</strong>{' '}
              <span className="font-mono">({accessTarget.prn || accessTarget.employeeId || accessTarget.email})</span>
            </p>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Login Status</label>
              <select
                value={accessStatus}
                onChange={(e) => setAccessStatus(e.target.value as AccountStatus)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                {(Object.keys(ACCOUNT_STATUS_META) as AccountStatus[]).map((st) => (
                  <option key={st} value={st}>{ACCOUNT_STATUS_META[st].label}</option>
                ))}
              </select>
            </div>

            {accessStatus !== 'ACTIVE' && (
              <>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Reason for Disabling Access *
                  </label>
                  <textarea
                    required
                    rows={2}
                    value={accessReason}
                    onChange={(e) => setAccessReason(e.target.value)}
                    placeholder="e.g., Graduated Batch 2026, Transferred to another college, Administrative suspension..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Effective Date *
                  </label>
                  <input
                    required
                    type="date"
                    value={accessDate}
                    onChange={(e) => setAccessDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 p-2.5 text-[11px] text-amber-900 dark:text-amber-200">
                  Soft-disable only: existing active login sessions are revoked immediately and the user is excluded from new timetables, mentoring assignments, and notifications, while all past academic records remain safely archived.
                </div>
              </>
            )}

            {accessErr && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-rose-700 dark:text-rose-300">
                {accessErr}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAccessTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={accessSaving}
                className={`px-4 py-2 rounded-lg font-semibold text-white cursor-pointer disabled:opacity-50 ${
                  accessStatus === 'ACTIVE' ? 'bg-emerald-700' : 'bg-rose-600'
                }`}
              >
                {accessSaving ? 'Updating...' : accessStatus === 'ACTIVE' ? 'Reactivate Access' : 'Confirm Soft-Disable'}
              </button>
            </div>
          </form>
        )}
      </AnimatedModal>

      {/* BULK DISABLE BY PRN / EMPLOYEE ID LIST MODAL */}
      <AnimatedModal
        open={showBulkDisableModal}
        onClose={() => setShowBulkDisableModal(false)}
        title="Bulk Disable Accounts by PRN / Employee ID"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCommitBulkDisablePrn} className="space-y-4 text-xs">
          <p className="text-slate-600 dark:text-slate-400">
            Paste a list of PRNs / USNs or Employee IDs (one per line or comma-separated), or upload a CSV / XLSX sheet. All matched accounts are soft-disabled immediately while preserving academic history.
          </p>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="font-semibold text-slate-700 dark:text-slate-300">PRN / Employee ID List *</label>
              <label className="text-[#0F294A] dark:text-amber-400 font-semibold hover:underline cursor-pointer">
                Upload CSV / XLSX
                <input
                  type="file"
                  accept=".csv,.xlsx,.txt"
                  onChange={handleBulkDisablePrnFile}
                  className="hidden"
                />
              </label>
            </div>
            <textarea
              rows={4}
              value={bulkPrnText}
              onChange={(e) => setBulkPrnText(e.target.value)}
              placeholder={'26VVCECSEAIML0198\n26VVCECS0211\nVVCE-NF-01'}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono text-xs text-slate-900 dark:text-white"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Target Status</label>
              <select
                value={bulkDisableStatus}
                onChange={(e) => setBulkDisableStatus(e.target.value as Exclude<AccountStatus, 'ACTIVE'>)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="PASSED_OUT">Passed Out</option>
                <option value="TRANSFERRED_OUT">Transferred Out</option>
                <option value="DISABLED">Disabled</option>
                <option value="SUSPENDED">Suspended</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Effective Date</label>
              <input
                type="date"
                value={bulkDisableDate}
                onChange={(e) => setBulkDisableDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Reason *</label>
            <input
              required
              type="text"
              value={bulkDisableReason}
              onChange={(e) => setBulkDisableReason(e.target.value)}
              placeholder="e.g., 2022–2026 Graduating Batch Passed Out"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>

          {bulkDisableResult && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-1">
              <div className="font-semibold text-emerald-800 dark:text-emerald-300">
                Disabled {bulkDisableResult.disabledCount} account(s).
              </div>
              {bulkDisableResult.notFound.length > 0 && (
                <div className="text-amber-700 dark:text-amber-400">
                  Not found ({bulkDisableResult.notFound.length}): {bulkDisableResult.notFound.slice(0, 10).join(', ')}
                </div>
              )}
              {bulkDisableResult.skippedSelf.length > 0 && (
                <div className="text-slate-500">Protected own account: {bulkDisableResult.skippedSelf.join(', ')}</div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowBulkDisableModal(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={bulkDisableSaving}
              className="px-4 py-2 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {bulkDisableSaving ? 'Processing...' : 'Disable Listed Accounts'}
            </button>
          </div>
        </form>
      </AnimatedModal>

      {/* BULK ONBOARDING WIZARD (STUDENTS, FACULTY, NON-FACULTY) */}
      {showImportWizard && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl my-8 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Bulk User Onboarding (Excel / CSV)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Upload · Map Columns · Row-Level Server Validation · @vvce.ac.in Email Enforcement · Random 72-Hour One-Time Password
                </p>
              </div>
              <button type="button" onClick={resetImportWizard} className="p-1.5 text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Progress indicator */}
            <div className="grid grid-cols-5 gap-2 text-[11px]">
              {[
                { s: 1, label: '1. Upload' },
                { s: 2, label: '2. Preview & Map' },
                { s: 3, label: '3. Validate' },
                { s: 4, label: '4. Import' },
                { s: 5, label: '5. Credentials' },
              ].map((item) => (
                <div
                  key={item.s}
                  className={`px-2.5 py-1.5 rounded-md font-semibold text-center ${
                    importStep === item.s
                      ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                      : importStep > item.s
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                  }`}
                >
                  {item.label}
                </div>
              ))}
            </div>

            {importErr && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
                {importErr}
              </div>
            )}

            {/* STEP 1: UPLOAD FILE */}
            {importStep === 1 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        id: 'STUDENT' as const,
                        title: 'Students',
                        cols: 'Name, PRN/USN, DOB, Father\'s Name, Dept, Sem, Section, Phone, Official Email (opt)',
                      },
                      {
                        id: 'FACULTY' as const,
                        title: 'Faculty',
                        cols: 'Name, Employee ID, DOB, Father\'s Name, Dept, Phone, Official Email (opt), Designation',
                      },
                      {
                        id: 'NON_FACULTY' as const,
                        title: 'Non-Faculty Staff',
                        cols: 'Name, Employee ID, DOB, Father\'s Name, Dept, Phone, Official Email (opt), Designation',
                      },
                    ]
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setImportAccountType(t.id)}
                      className={`p-3.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        importAccountType === t.id
                          ? 'border-[#0F294A] dark:border-amber-500 bg-slate-50 dark:bg-slate-800/70'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">{t.title}</div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">{t.cols}</p>
                    </button>
                  ))}
                </div>

                <label className="block rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 p-8 text-center hover:border-[#0F294A] dark:hover:border-amber-500 transition-colors cursor-pointer">
                  <Upload className="w-7 h-7 text-slate-400 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Choose Excel (.xlsx) or CSV (.csv) File
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Each imported account receives a unique random one-time password (expires in 72 hours, forced change at first login) emailed to its @vvce.ac.in address. Blank Official Email auto-sets to &lt;id&gt;@vvce.ac.in; non-@vvce.ac.in domains are rejected.
                  </p>
                  <input
                    type="file"
                    accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    onChange={handleImportFileUpload}
                    className="hidden"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    Aadhaar, bank, and salary columns are automatically skipped for privacy.
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => downloadImportTemplate(importAccountType, 'xlsx')}
                      className="font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      Download .XLSX Template
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadImportTemplate(importAccountType, 'csv')}
                      className="font-semibold text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                    >
                      Download .CSV Template
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 2: PREVIEW RECORDS & MAP COLUMNS */}
            {importStep === 2 && (
              <div className="space-y-4">
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  Loaded <strong className="text-slate-900 dark:text-white">{rawRows.length} rows</strong> from{' '}
                  <span className="font-mono">{importFileName}</span>. Verify column mappings before server validation.
                </div>

                {importValidation.blockedCols.length > 0 && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
                    <span>
                      {importValidation.aadhaarDetected
                        ? 'Privacy Protection: Aadhaar column detected and automatically ignored — full Aadhaar numbers are never collected or stored. '
                        : ''}
                      Skipped restricted column(s): <strong>{importValidation.blockedCols.join(', ')}</strong>.
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {(importAccountType === 'STUDENT'
                    ? [
                        ['fullName', 'Name *'],
                        ['prn', 'PRN / USN *'],
                        ['dob', 'DOB (Optional, profile record)'],
                        ['fatherName', "Father's Name"],
                        ['department', 'Department *'],
                        ['semester', 'Semester (1-8) *'],
                        ['section', 'Section *'],
                        ['phone', 'Phone'],
                        ['email', 'Official Email (@vvce.ac.in, optional)'],
                      ]
                    : [
                        ['fullName', 'Name *'],
                        ['employeeId', 'Employee ID *'],
                        ['dob', 'DOB (Optional, profile record)'],
                        ['fatherName', "Father's Name"],
                        ['department', 'Department *'],
                        ['phone', 'Phone'],
                        ['email', 'Official Email (@vvce.ac.in, optional)'],
                        ['designation', 'Designation'],
                      ]
                  ).map(([field, label]) => (
                    <div key={field}>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        {label}
                      </label>
                      <select
                        value={colMap[field] || ''}
                        onChange={(e) => setColMap({ ...colMap, [field]: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                      >
                        <option value="">-- Not mapped --</option>
                        {rawHeaders
                          .filter((h) => !RESTRICTED_IMPORT_KEYWORDS.some((kw) => h.toLowerCase().includes(kw)))
                          .map((h) => (
                            <option key={h} value={h}>{h}</option>
                          ))}
                      </select>
                    </div>
                  ))}
                </div>

                {/* Preview Table (first 5 rows) */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-2 px-3">Row</th>
                        <th className="py-2 px-3">Name</th>
                        <th className="py-2 px-3">{importAccountType === 'STUDENT' ? 'PRN/USN' : 'Employee ID'}</th>
                        <th className="py-2 px-3">DOB</th>
                        <th className="py-2 px-3">Father&apos;s Name</th>
                        <th className="py-2 px-3">Dept</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {importValidation.mappedRows.slice(0, 5).map((r, i) => (
                        <tr key={i}>
                          <td className="py-2 px-3 font-mono text-slate-400">{i + 1}</td>
                          <td className="py-2 px-3 font-medium text-slate-900 dark:text-white">{r.fullName || '—'}</td>
                          <td className="py-2 px-3 font-mono">{importAccountType === 'STUDENT' ? r.prn || '—' : r.employeeId || '—'}</td>
                          <td className="py-2 px-3 font-mono">{r.dob || '—'}</td>
                          <td className="py-2 px-3">{r.fatherName || '—'}</td>
                          <td className="py-2 px-3">{r.department || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setImportStep(1)}
                    className="px-4 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={validatingServer}
                    onClick={handleRunServerValidation}
                    className="px-5 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer disabled:opacity-50"
                  >
                    {validatingServer ? 'Validating Rows...' : 'Validate Rows & Check Duplicates'}
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: ROW-LEVEL SERVER VALIDATION & ERROR REPORT */}
            {importStep === 3 && serverValidation && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                    <div className="text-slate-500">Total Rows</div>
                    <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">{serverValidation.totalRows}</div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/30 p-3">
                    <div className="text-emerald-700 dark:text-emerald-400">Valid Rows</div>
                    <div className="text-lg font-bold font-mono text-emerald-800 dark:text-emerald-300">{serverValidation.validCount}</div>
                  </div>
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/30 p-3">
                    <div className="text-amber-700 dark:text-amber-400">Duplicates</div>
                    <div className="text-lg font-bold font-mono text-amber-800 dark:text-amber-300">{serverValidation.duplicateCount}</div>
                  </div>
                  <div className="rounded-lg border border-rose-200 dark:border-rose-900/50 bg-rose-50/60 dark:bg-rose-950/30 p-3">
                    <div className="text-rose-700 dark:text-rose-400">Invalid / Missing</div>
                    <div className="text-lg font-bold font-mono text-rose-800 dark:text-rose-300">
                      {serverValidation.invalidCount + serverValidation.missingFieldsCount}
                    </div>
                  </div>
                </div>

                {serverValidation.privacyNote && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{serverValidation.privacyNote}</span>
                  </div>
                )}

                {serverValidation.rowErrors.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-rose-700 dark:text-rose-400">
                        Row Validation Issues ({serverValidation.rowErrors.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => downloadErrorReport(serverValidation.rowErrors)}
                        className="inline-flex items-center gap-1 font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download Error Report (.xlsx)
                      </button>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {serverValidation.rowErrors.slice(0, 30).map((issue, idx) => (
                        <div key={idx} className="px-3.5 py-2 flex items-center justify-between gap-2">
                          <span className="text-slate-700 dark:text-slate-300">
                            <strong className="font-mono">Row {issue.row}</strong> ({issue.identifier || issue.name || '—'}): {issue.reason}
                          </span>
                          <span className="font-mono text-[10px] font-semibold text-rose-600 dark:text-rose-400 shrink-0 uppercase">
                            {issue.field}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2">
                    <span className="text-slate-500">New accounts:</span>{' '}
                    <strong className="font-mono text-slate-900 dark:text-white">{serverValidation.createCount ?? serverValidation.validCount}</strong>
                  </div>
                  <div className="rounded-lg border border-sky-200 dark:border-sky-900/50 px-3 py-2">
                    <span className="text-sky-700 dark:text-sky-400">Pending matches:</span>{' '}
                    <strong className="font-mono text-sky-800 dark:text-sky-300">{serverValidation.updatePendingCount ?? 0}</strong>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2">
                    <span className="text-slate-500">Existing matches:</span>{' '}
                    <strong className="font-mono text-slate-900 dark:text-white">{serverValidation.updateExistingCount ?? 0}</strong>
                  </div>
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/50 px-3 py-2">
                    <span className="text-amber-700 dark:text-amber-400">Overwrite diffs:</span>{' '}
                    <strong className="font-mono text-amber-800 dark:text-amber-300">{serverValidation.overwriteCount ?? 0}</strong>
                  </div>
                </div>

                {serverValidation.matchedPreview && serverValidation.matchedPreview.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Email-Matched Accounts ({serverValidation.matchedPreview.length})
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {serverValidation.matchedPreview.map((m, idx) => (
                        <div key={idx} className="px-3.5 py-2 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-900 dark:text-white">
                              Row {m.row}: <span className="font-mono">{m.email}</span> ({m.loginId})
                            </span>
                            <span className="text-[10px] font-semibold uppercase text-sky-700 dark:text-sky-400">
                              {m.action === 'UPDATE_PENDING' ? 'Link PRN to pending' : 'Update existing'}
                            </span>
                          </div>
                          {m.fillEmptyFields.length > 0 && (
                            <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                              Will fill empty: {m.fillEmptyFields.join(', ')}
                            </div>
                          )}
                          {m.overwriteFields.length > 0 && (
                            <div className="text-[11px] text-amber-700 dark:text-amber-400">
                              Would overwrite:{' '}
                              {m.overwriteFields.map((d) => `${d.field} ("${d.existingValue}" → "${d.incomingValue}")`).join(', ')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importValidOnly}
                      onChange={(e) => setImportValidOnly(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>
                      <strong>Import valid rows only</strong> (skip rows with conflicting IDs, missing fields, or invalid email/semester/section)
                    </span>
                  </label>
                  {(serverValidation.overwriteCount ?? 0) > 0 && (
                    <label className="flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmOverwrite}
                        onChange={(e) => setConfirmOverwrite(e.target.checked)}
                        className="rounded border-amber-400"
                      />
                      <span>
                        <strong>Confirm overwrite:</strong> allow replacing existing non-empty fields on matched accounts (leave unchecked to preserve existing data)
                      </span>
                    </label>
                  )}
                  {(serverValidation.updatePendingCount ?? 0) > 0 && (
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={approvePendingOnImport}
                        onChange={(e) => setApprovePendingOnImport(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      <span>
                        Also activate matched pending Google accounts after attaching their official PRN/ID
                      </span>
                    </label>
                  )}
                </div>

                <div className="flex justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setImportStep(2)}
                    className="px-4 py-2 rounded-lg text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
                  >
                    Back to Mapping
                  </button>
                  <button
                    type="button"
                    disabled={
                      importing ||
                      serverValidation.validCount === 0 ||
                      (!importValidOnly && serverValidation.rowErrors.length > 0)
                    }
                    onClick={handleCommitImport}
                    className="px-5 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer disabled:opacity-50"
                  >
                    Confirm &amp; Import {serverValidation.validCount} Valid Record(s)
                  </button>
                </div>
              </div>
            )}

            {/* STEP 4: IMPORTING */}
            {importStep === 4 && (
              <div className="py-10 text-center text-sm text-slate-600 dark:text-slate-300">
                Generating unique 72-hour one-time passwords and provisioning campus accounts...
              </div>
            )}

            {/* STEP 5: IMPORT SUMMARY & ONE-TIME CREDENTIALS DOWNLOAD */}
            {importStep === 5 && importSummary && (
              <div className="space-y-4">
                <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-5 h-5" />
                  <h3 className="text-sm font-bold">Onboarding Import Completed</h3>
                </div>

                {importSummary.privacyNote && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 p-2.5 text-xs text-amber-900 dark:text-amber-200">
                    {importSummary.privacyNote}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                    <div className="text-slate-500">Total Rows</div>
                    <div className="text-xl font-bold font-mono text-slate-900 dark:text-white">{importSummary.totalRows}</div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/30 p-3">
                    <div className="text-emerald-700 dark:text-emerald-400">Imported Successfully</div>
                    <div className="text-xl font-bold font-mono text-emerald-800 dark:text-emerald-300">{importSummary.importedCount}</div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                    <div className="text-slate-500">Skipped / Failed</div>
                    <div className="text-xl font-bold font-mono text-slate-900 dark:text-white">{importSummary.failedCount}</div>
                  </div>
                </div>

                {importSummary.oneTimeCredentials && importSummary.oneTimeCredentials.length > 0 && (
                  <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-emerald-900 dark:text-emerald-300">
                          One-Time Credentials Ready ({importSummary.oneTimeCredentials.length} users)
                        </p>
                        <p className="text-[11px] text-emerald-800 dark:text-emerald-400">
                          Download this sheet now — plaintext temporary passwords are not stored and cannot be retrieved after closing.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => downloadCredentialsSheet(importSummary.oneTimeCredentials || [])}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download Credentials Sheet (.xlsx)
                      </button>
                    </div>
                  </div>
                )}

                {importSummary.rowErrors && importSummary.rowErrors.length > 0 && (
                  <div className="flex items-center justify-between rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs">
                    <span className="text-rose-800 dark:text-rose-300">
                      {importSummary.rowErrors.length} row(s) had validation issues and were skipped.
                    </span>
                    <button
                      type="button"
                      onClick={() => downloadErrorReport(importSummary.rowErrors || [])}
                      className="inline-flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-300 underline cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Error Report
                    </button>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={resetImportWizard}
                    className="px-5 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Faculty Automatic Room Allocation Confirmation / Fallback Selection Modal */}
      <AnimatedModal
        open={Boolean(roomAllocModal)}
        onClose={() => setRoomAllocModal(null)}
        title={
          roomAllocModal?.result.allocated
            ? 'Faculty Room Automatically Assigned'
            : roomAllocModal?.result.otherAvailableRooms && roomAllocModal.result.otherAvailableRooms.length > 0
            ? 'No Departmental Room Vacant — Select Another Room'
            : 'Faculty Account Created Without Room'
        }
        subtitle={roomAllocModal ? `${roomAllocModal.facultyName} · ${roomAllocModal.departmentName}` : ''}
        maxWidthClass="max-w-lg"
      >
        {roomAllocModal && (
          <div className="space-y-4 text-xs">
            <div
              className={`rounded-lg border p-3.5 whitespace-pre-line leading-relaxed ${
                roomAllocModal.result.allocated
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                  : 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
              }`}
            >
              {roomAllocModal.result.confirmationMessage ||
                roomAllocModal.result.alertMessage ||
                (roomAllocModal.result.allocated
                  ? `Faculty account created successfully.\n\nFaculty: ${roomAllocModal.facultyName}\nDepartment: ${roomAllocModal.departmentName}\nAssigned Room: ${roomAllocModal.result.room?.roomNumber || ''}\nAllocation Type: Automatic`
                  : 'Faculty account created without an automatically assigned room.')}
            </div>

            {fallbackRoomErr && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-rose-700 dark:text-rose-300">
                {fallbackRoomErr}
              </div>
            )}

            {!roomAllocModal.result.allocated &&
              roomAllocModal.facultyId &&
              roomAllocModal.result.otherAvailableRooms &&
              roomAllocModal.result.otherAvailableRooms.length > 0 && (
                <div className="space-y-2">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    Available Vacant Faculty Rooms in Other Departments / Blocks:
                  </p>
                  <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800">
                    {roomAllocModal.result.otherAvailableRooms.map((r) => (
                      <div key={r.id} className="p-3 flex items-center justify-between gap-3">
                        <div>
                          <div className="font-mono font-bold text-slate-900 dark:text-white">
                            Room {r.roomNumber} · {r.building}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {r.floor} · {r.departmentCode || 'General'} · {r.roomType.replace(/_/g, ' ')} · Cap {r.capacity}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={assigningFallbackRoomId !== null}
                          onClick={async () => {
                            if (!roomAllocModal.facultyId) return;
                            setAssigningFallbackRoomId(r.id);
                            setFallbackRoomErr(null);
                            try {
                              await apiFetch('/api/faculty-rooms/allocate', {
                                method: 'POST',
                                body: JSON.stringify({
                                  facultyId: roomAllocModal.facultyId,
                                  roomId: r.id,
                                  reason: 'Admin selected alternate available room during faculty onboarding',
                                }),
                              });
                              toast.success(`Assigned Room ${r.roomNumber} to ${roomAllocModal.facultyName}.`);
                              setNotice(
                                `Faculty account created successfully.\n\nFaculty: ${roomAllocModal.facultyName}\nDepartment: ${roomAllocModal.departmentName}\nAssigned Room: ${r.roomNumber} (${r.building}, ${r.floor})\nAllocation Type: Manual`
                              );
                              setRoomAllocModal(null);
                              await loadUsers();
                              onRefreshWorkspace?.();
                            } catch (err) {
                              setFallbackRoomErr(
                                err instanceof Error ? err.message : 'Unable to assign selected room.'
                              );
                            } finally {
                              setAssigningFallbackRoomId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-60 shrink-0"
                        >
                          {assigningFallbackRoomId === r.id ? 'Assigning...' : 'Assign Room'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setRoomAllocModal(null)}
                className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer"
              >
                {roomAllocModal.result.allocated ? 'Done' : 'Close'}
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Approve Pending Google Sign-In Account Modal */}
      <AnimatedModal
        open={Boolean(approveTarget)}
        onClose={() => setApproveTarget(null)}
        title="Approve Pending Account"
        subtitle={approveTarget ? `${approveTarget.email} · Verify details before activation` : ''}
        maxWidthClass="max-w-lg"
      >
        {approveTarget && (
          <form onSubmit={handleApproveSubmit} className="space-y-3.5 text-xs">
            {(approveTarget.pendingOnboarding?.needsAdminReview || (approveTarget.role as string) === 'UNASSIGNED') ? (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-rose-900 dark:text-rose-200">
                <p className="font-semibold">Admin review required — no role or PRN was assigned automatically.</p>
                <p className="mt-1 text-[11px]">
                  {approveTarget.pendingOnboarding?.reviewReason || 'This email did not match a verified VVCE student branch format. Select the correct role and identifiers below.'}
                </p>
              </div>
            ) : approveTarget.pendingOnboarding?.isStudentPattern ? (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-amber-900 dark:text-amber-200">
                <p className="font-semibold">Derived from verified Google student email (review before approving):</p>
                <p className="mt-1 font-mono text-[11px]">
                  PRN: {approveTarget.prn || approveTarget.pendingOnboarding.prn || '—'} · Joining Year: {approveTarget.pendingOnboarding.joiningYear || approveTarget.joiningYear || approveTarget.pendingOnboarding.suggestedBatch || '—'} · Branch: {approveTarget.pendingOnboarding.departmentCode || approveTarget.pendingOnboarding.suggestedBranch || '—'}
                </p>
              </div>
            ) : null}

            {approveErr && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-rose-700 dark:text-rose-300">
                {approveErr}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={approveForm.fullName}
                  onChange={(e) => setApproveForm({ ...approveForm, fullName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Verified Role *</label>
                <select
                  required
                  value={approveForm.role}
                  onChange={(e) => setApproveForm({ ...approveForm, role: e.target.value as UserRole | '' })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">Select verified role...</option>
                  {availableRoles.map((r) => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {approveForm.role === 'STUDENT' || approveForm.role === 'CR'
                    ? 'Official PRN / USN *'
                    : approveForm.role === ''
                    ? 'PRN / Employee ID *'
                    : 'Employee ID *'}
                </label>
                <input
                  type="text"
                  required
                  placeholder={
                    approveForm.role === 'STUDENT' || approveForm.role === 'CR'
                      ? 'e.g. 26vvcecseaiml0198'
                      : approveForm.role === ''
                      ? 'Select a role first'
                      : 'e.g. EMP1024'
                  }
                  value={approveForm.role === 'STUDENT' || approveForm.role === 'CR' ? approveForm.prn : approveForm.employeeId}
                  onChange={(e) =>
                    setApproveForm(
                      approveForm.role === 'STUDENT' || approveForm.role === 'CR'
                        ? { ...approveForm, prn: e.target.value }
                        : { ...approveForm, employeeId: e.target.value }
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Department</label>
                <select
                  value={approveForm.departmentId}
                  onChange={(e) => setApproveForm({ ...approveForm, departmentId: e.target.value, sectionId: '' })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">Select department</option>
                  {reference.departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
                  ))}
                </select>
              </div>
              {(approveForm.role === 'STUDENT' || approveForm.role === 'CR') && (
                <>
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Semester</label>
                    <select
                      value={approveForm.semester}
                      onChange={(e) => setApproveForm({ ...approveForm, semester: e.target.value, sectionId: '' })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                        <option key={s} value={s}>Semester {s}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Section</label>
                    <select
                      value={approveForm.sectionId}
                      onChange={(e) => setApproveForm({ ...approveForm, sectionId: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      <option value="">Unassigned</option>
                      {reference.sections
                        .filter(
                          (s) =>
                            String(s.departmentId) === approveForm.departmentId &&
                            String(s.semester) === approveForm.semester
                        )
                        .map((s) => (
                          <option key={s.id} value={s.id}>Section {s.name}</option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Academic Year</label>
                    <input
                      type="text"
                      value={approveForm.academicYear}
                      onChange={(e) => setApproveForm({ ...approveForm, academicYear: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>
                </>
              )}
            </div>

            <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={approveForm.issuePassword}
                onChange={(e) => setApproveForm({ ...approveForm, issuePassword: e.target.checked })}
                className="rounded border-slate-300"
              />
              <span>Also set an initial password for PRN/ID login (forces password change at first sign-in, 72h expiry)</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setApproveTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={approveSaving}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-60"
              >
                {approveSaving ? 'Approving...' : 'Approve & Activate'}
              </button>
            </div>
          </form>
        )}
      </AnimatedModal>

      {/* Read-Only Duplicate Identifier Report Modal */}
      <AnimatedModal
        open={showDuplicatesModal}
        onClose={() => setShowDuplicatesModal(false)}
        title="Duplicate Identifier Report"
        subtitle="Read-only check across college emails, PRNs, and Employee IDs — no accounts are merged or deleted automatically."
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4 text-xs">
          {duplicatesLoading ? (
            <div className="py-8 text-center text-slate-500">Scanning accounts for duplicate identifiers...</div>
          ) : duplicatesErr ? (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-rose-700 dark:text-rose-300">
              {duplicatesErr}
            </div>
          ) : duplicatesReport && duplicatesReport.totalDuplicateGroups === 0 ? (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>All college emails (case-insensitive), PRNs, and Employee IDs are unique.</span>
            </div>
          ) : duplicatesReport ? (
            <div className="space-y-4 max-h-[60vh] overflow-y-auto">
              {[
                { label: 'Duplicate Emails (case-insensitive)', groups: duplicatesReport.emails },
                { label: 'Duplicate PRNs / USNs', groups: duplicatesReport.prns },
                { label: 'Duplicate Employee IDs', groups: duplicatesReport.employeeIds },
              ].map(
                (section) =>
                  section.groups.length > 0 && (
                    <div key={section.label} className="space-y-2">
                      <h4 className="font-bold text-rose-700 dark:text-rose-400">
                        {section.label} ({section.groups.length})
                      </h4>
                      {section.groups.map((g) => (
                        <div
                          key={g.key}
                          className="rounded-lg border border-rose-200 dark:border-rose-900/50 p-3 space-y-1.5"
                        >
                          <div className="font-mono font-bold text-slate-900 dark:text-white">
                            {g.key} ({g.count} records)
                          </div>
                          {g.users.map((du) => (
                            <div
                              key={du.id}
                              className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 pl-2 border-l-2 border-rose-300 dark:border-rose-700"
                            >
                              <span>
                                #{du.id} · <strong>{du.fullName}</strong> · {du.role} · {du.email}
                                {du.prn ? ` · PRN: ${du.prn}` : ''}
                                {du.employeeId ? ` · ID: ${du.employeeId}` : ''}
                              </span>
                              <span className="font-mono text-[10px]">
                                {du.accountStatus}{du.googleLinked ? ' · Google linked' : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )
              )}
            </div>
          ) : null}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => setShowDuplicatesModal(false)}
              className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </AnimatedModal>

      <RecalculateYearsModal
        open={showRecalcYearsModal}
        onClose={() => setShowRecalcYearsModal(false)}
        onApplied={() => {
          loadUsers();
          onRefreshWorkspace?.();
        }}
      />

      <StudentAcademicOverrideModal
        student={overrideTarget}
        reference={reference}
        onClose={() => setOverrideTarget(null)}
        onSaved={() => {
          loadUsers();
          onRefreshWorkspace?.();
        }}
      />

      <BulkAssignSectionModal
        open={showBulkSectionModal}
        studentIds={Array.from(selectedUserIds)}
        reference={reference}
        onClose={() => setShowBulkSectionModal(false)}
        onApplied={() => {
          setSelectedUserIds(new Set());
          loadUsers();
          onRefreshWorkspace?.();
        }}
      />

      <BulkAssignSectionCsvModal
        open={showBulkSectionCsvModal}
        onClose={() => setShowBulkSectionCsvModal(false)}
        onApplied={() => {
          loadUsers();
          onRefreshWorkspace?.();
        }}
      />
    </div>
  );
};
