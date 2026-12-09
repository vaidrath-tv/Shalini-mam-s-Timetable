import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  DoorOpen,
  Edit3,
  Mail,
  MapPin,
  Phone,
  Search,
  Sparkles,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  DepartmentDetailsPayload,
  DepartmentFacultyCardItem,
  ReferenceData,
} from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedTabs, useToast } from './MotionPrimitives';

interface DepartmentDetailsViewProps {
  departmentId: number;
  user: AuthUser;
  reference: ReferenceData;
  onBack: () => void;
  onSelectFaculty: (facultyId: number) => void;
  onRefreshWorkspace: () => void;
}

type DeptTab = 'OVERVIEW' | 'FACULTY' | 'SUBJECTS' | 'SECTIONS' | 'EVENTS' | 'CONTACT';

const OFFICIAL_BLOCKS = [
  { name: 'A-Block', summary: 'MBA & Administration Wing' },
  { name: 'B-Block', summary: 'Civil Engineering & M.Tech Civil' },
  { name: 'C-Block', summary: 'ECE, EEE & M.Tech ECE' },
  { name: 'D-Block', summary: 'Mechanical Engineering' },
  { name: 'M-Block', summary: 'CSE, CSE (AI & ML) & M.Tech CSE' },
];

function parseCsvRows(text: string): Record<string, unknown>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const splitLine = (line: string) => {
    const cells: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = !inQ;
      } else if (ch === ',' && !inQ) {
        cells.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  };
  const headers = splitLine(lines[0]);
  return lines.slice(1).map((line) => {
    const vals = splitLine(line);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      obj[h] = vals[i] ?? '';
    });
    return obj;
  });
}

export const DepartmentDetailsView: React.FC<DepartmentDetailsViewProps> = ({
  departmentId,
  user,
  reference,
  onBack,
  onSelectFaculty,
  onRefreshWorkspace,
}) => {
  const toast = useToast();
  const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(user.role);
  const canEditDept =
    isTopAdmin || ((user.role === 'HOD' || user.role === 'DEPT_ADMIN') && user.departmentId === departmentId);

  const [data, setData] = useState<DepartmentDetailsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DeptTab>('OVERVIEW');

  // Faculty search & filters
  const [facSearch, setFacSearch] = useState('');
  const [desigFilter, setDesigFilter] = useState('ALL');
  const [subjectFilter, setSubjectFilter] = useState('ALL');
  const [semesterFilter, setSemesterFilter] = useState('ALL');

  // Edit Department Modal
  const [showEditModal, setShowEditModal] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm] = useState({
    name: '',
    hodName: '',
    building: '',
    officeRoom: '',
    contactEmail: '',
    contactPhone: '',
    description: '',
  });

  // Faculty CSV/Excel Import Modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [importRows, setImportRows] = useState<Record<string, unknown>[]>([]);
  const [importHeaders, setImportHeaders] = useState<string[]>([]);
  const [importFileName, setImportFileName] = useState('');
  const [importMapping, setImportMapping] = useState<Record<string, string>>({});
  const [importPreview, setImportPreview] = useState<{
    totalRows: number;
    validCount: number;
    duplicateCount: number;
    errorCount: number;
    preview: Array<Record<string, unknown>>;
    duplicates: Array<{ rowIndex: number; facultyCode: string; email: string; existingName: string }>;
    errors: Array<{ rowIndex: number; message: string }>;
  } | null>(null);
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [importBusy, setImportBusy] = useState(false);

  const loadDetails = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<DepartmentDetailsPayload>(`/api/departments/${departmentId}/details`);
      setData(res);
      setEditForm({
        name: res.department.name || '',
        hodName: res.department.hodName || '',
        building: res.department.building || '',
        officeRoom: res.department.officeRoom || '',
        contactEmail: res.department.contactEmail || '',
        contactPhone: res.department.contactPhone || '',
        description: res.department.description || '',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load department details.');
    } finally {
      setLoading(false);
    }
  }, [departmentId]);

  useEffect(() => {
    void loadDetails();
  }, [loadDetails]);

  const designations = useMemo(() => {
    if (!data) return [];
    return Array.from(new Set(data.faculty.map((f) => f.designation).filter(Boolean))).sort();
  }, [data]);

  const semesters = useMemo(() => {
    if (!data) return [];
    const s = new Set<number>();
    data.faculty.forEach((f) => f.semestersAssigned.forEach((sem) => s.add(sem)));
    data.subjects.forEach((sub) => s.add(sub.semester));
    return Array.from(s).sort((a, b) => a - b);
  }, [data]);

  const filteredFaculty = useMemo<DepartmentFacultyCardItem[]>(() => {
    if (!data) return [];
    const q = facSearch.trim().toLowerCase();
    return data.faculty.filter((f) => {
      if (desigFilter !== 'ALL' && f.designation !== desigFilter) return false;
      if (subjectFilter !== 'ALL') {
        const subId = Number(subjectFilter);
        if (!f.subjectsTeaching.some((s) => s.subjectId === subId)) return false;
      }
      if (semesterFilter !== 'ALL') {
        const sem = Number(semesterFilter);
        if (!f.semestersAssigned.includes(sem)) return false;
      }
      if (q) {
        const subjText = f.subjectsTeaching.map((s) => `${s.code} ${s.name}`).join(' ');
        const hay = `${f.fullName} ${f.employeeId || ''} ${f.facultyCode} ${f.designation} ${f.departmentCode} ${f.departmentName} ${subjText} ${f.specialization || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, facSearch, desigFilter, subjectFilter, semesterFilter]);

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    setEditSaving(true);
    try {
      await apiFetch(`/api/departments/${departmentId}/info`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      toast.success('Department information and campus block updated.');
      setShowEditModal(false);
      await loadDetails();
      onRefreshWorkspace();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save department updates.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportFileName(file.name);
    setImportPreview(null);
    try {
      let parsed: Record<string, unknown>[] = [];
      if (file.name.toLowerCase().endsWith('.csv')) {
        parsed = parseCsvRows(await file.text());
      } else {
        const sheet = await readSheet(file);
        if (sheet.length >= 2) {
          const hdrs = sheet[0].map((c) => String(c ?? '').trim());
          parsed = sheet.slice(1).map((row) => {
            const obj: Record<string, unknown> = {};
            hdrs.forEach((h, i) => {
              obj[h] = row[i] ?? '';
            });
            return obj;
          });
        }
      }
      if (parsed.length === 0) {
        toast.error('No rows found in the uploaded file.');
        return;
      }
      const headers = Object.keys(parsed[0]);
      setImportHeaders(headers);
      setImportRows(parsed);
      // Auto-guess field mapping
      const pick = (cands: string[]) =>
        headers.find((h) => cands.some((c) => h.toLowerCase().includes(c))) || '';
      const autoMap: Record<string, string> = {
        fullName: pick(['full name', 'faculty name', 'name']),
        email: pick(['email']),
        facultyCode: pick(['employee', 'faculty id', 'code', 'emp']),
        department: pick(['dept', 'department']),
        designation: pick(['designation', 'role']),
        qualification: pick(['qualif', 'education']),
        dateOfJoining: pick(['join', 'doj']),
        experienceYears: pick(['experience', 'exp']),
        specialization: pick(['special', 'research']),
      };
      setImportMapping(autoMap);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to parse spreadsheet.');
    }
  };

  const runImportPreview = async () => {
    if (importRows.length === 0) return;
    setImportBusy(true);
    try {
      const res = await apiFetch<NonNullable<typeof importPreview>>('/api/faculty/import-preview', {
        method: 'POST',
        body: JSON.stringify({
          rows: importRows,
          mapping: importMapping,
          defaultDepartmentId: departmentId,
        }),
      });
      setImportPreview(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Validation preview failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const commitImport = async () => {
    setImportBusy(true);
    try {
      const res = await apiFetch<{ inserted: number; updated: number; skipped: number; errorCount: number }>(
        '/api/faculty/import-commit',
        {
          method: 'POST',
          body: JSON.stringify({
            rows: importRows,
            mapping: importMapping,
            defaultDepartmentId: departmentId,
            overwriteExisting,
          }),
        }
      );
      toast.success(
        `Faculty import complete: ${res.inserted} added, ${res.updated} updated, ${res.skipped} skipped.`
      );
      setShowImportModal(false);
      setImportRows([]);
      setImportPreview(null);
      await loadDetails();
      onRefreshWorkspace();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Faculty import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0F294A] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Departments
        </button>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          Loading department directory and faculty records...
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0F294A] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Departments
        </button>
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-6 text-sm text-rose-700 dark:text-rose-300">
          {error || 'Department details unavailable.'}
        </div>
      </div>
    );
  }

  const { department, stats } = data;

  return (
    <div className="space-y-6">
      {/* Breadcrumb & Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            All Departments
          </button>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="w-11 h-11 rounded-xl bg-[#0F294A] dark:bg-amber-600 text-white flex items-center justify-center shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-mono font-semibold text-amber-700 dark:text-amber-400">
                {department.code} · {department.building || 'Campus Block TBA'}
                {department.officeRoom ? ` · ${department.officeRoom}` : ''}
              </div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                {department.name}
              </h1>
            </div>
          </div>
        </div>

        {canEditDept && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Import Faculty (CSV/Excel)
            </button>
            <button
              type="button"
              onClick={() => setShowEditModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit Department Info
            </button>
          </div>
        )}
      </div>

      {/* 6 Navigation Tabs */}
      <AnimatedTabs
        layoutId="vvce-dept-details-tabs"
        variant="underline"
        active={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'OVERVIEW', label: 'Overview' },
          { id: 'FACULTY', label: `Faculty (${stats.facultyCount})` },
          { id: 'SUBJECTS', label: `Subjects (${stats.subjectCount})` },
          { id: 'SECTIONS', label: `Sections (${stats.sectionCount})` },
          { id: 'EVENTS', label: `Department Events (${stats.eventCount})` },
          { id: 'CONTACT', label: 'Contact & Location' },
        ]}
      />

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'OVERVIEW' && (
        <div className="space-y-5">
          {/* Metric Row */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[
              { label: 'Faculty Members', value: stats.facultyCount, sub: 'Verified profiles' },
              {
                label: 'Enrolled Students',
                value: stats.studentCount > 0 ? stats.studentCount : 'Not Available',
                sub: 'Active accounts in DB',
              },
              { label: 'Subjects', value: stats.subjectCount, sub: 'Across semesters' },
              { label: 'Sections', value: stats.sectionCount, sub: 'Active academic sections' },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4"
              >
                <div className="text-xs text-slate-500 dark:text-slate-400">{stat.label}</div>
                <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  {stat.value}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">{stat.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Department Profile</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {department.description?.trim()
                  ? department.description
                  : `Official academic department of ${department.name} (${department.code}) at Vidyavardhaka College of Engineering, Mysuru.`}
              </p>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div>
                  <dt className="text-slate-500">Head of Department (HOD)</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {department.hodName || 'Not Available'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Official Building / Block</dt>
                  <dd className="mt-0.5 font-semibold text-[#0F294A] dark:text-amber-400">
                    {department.building || 'Not Available'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Department Office Room</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {department.officeRoom || 'Not Available'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Public Contact</dt>
                  <dd className="mt-0.5 font-medium text-slate-700 dark:text-slate-300">
                    {department.contactEmail || department.contactPhone
                      ? [department.contactEmail, department.contactPhone].filter(Boolean).join(' · ')
                      : 'Not Available'}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Quick Access</h2>
              </div>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('FACULTY')}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    Browse Faculty Directory
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">{stats.facultyCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('SUBJECTS')}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    View Department Subjects
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">{stats.subjectCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('EVENTS')}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    Department Events
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">{stats.eventCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('CONTACT')}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
                    Campus Block Locator
                  </span>
                  <span className="text-slate-500">{department.building}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FACULTY DIRECTORY */}
      {activeTab === 'FACULTY' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={facSearch}
                onChange={(e) => setFacSearch(e.target.value)}
                placeholder="Search by name, Employee ID, designation, or subject..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <select
              value={desigFilter}
              onChange={(e) => setDesigFilter(e.target.value)}
              aria-label="Filter by designation"
              className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="ALL">All Designations</option>
              {designations.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              aria-label="Filter by subject"
              className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="ALL">All Subjects</option>
              {data.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} — {s.name}
                </option>
              ))}
            </select>
            <select
              value={semesterFilter}
              onChange={(e) => setSemesterFilter(e.target.value)}
              aria-label="Filter by semester"
              className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              <option value="ALL">All Semesters</option>
              {semesters.map((sem) => (
                <option key={sem} value={sem}>
                  Semester {sem}
                </option>
              ))}
            </select>
          </div>

          {filteredFaculty.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
              No faculty members match your current search or filter criteria.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredFaculty.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onSelectFaculty(f.id)}
                  className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-[#0F294A] dark:hover:border-amber-500 p-5 space-y-3.5 transition-colors cursor-pointer"
                >
                  <div className="flex items-start gap-3">
                    {f.photoUrl ? (
                      <img
                        src={f.photoUrl}
                        alt={f.fullName}
                        className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-400 font-bold text-base flex items-center justify-center shrink-0">
                        {f.fullName.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {f.fullName}
                      </div>
                      <div className="text-xs font-medium text-[#0F294A] dark:text-amber-400">
                        {f.designation}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        ID: {f.employeeId || f.facultyCode} · {f.departmentCode}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-3">
                    {f.qualification && (
                      <div>
                        <span className="text-slate-400">Qualification:</span> {f.qualification}
                      </div>
                    )}
                    {f.specialization && (
                      <div className="truncate" title={f.specialization}>
                        <span className="text-slate-400">Specialization:</span> {f.specialization}
                      </div>
                    )}
                    {f.dateOfJoining && (
                      <div>
                        <span className="text-slate-400">Joined VVCE:</span>{' '}
                        <span className="font-mono tabular-nums">{f.dateOfJoining}</span>
                        {f.experienceYears !== null ? ` · ${f.experienceYears} yrs exp` : ''}
                      </div>
                    )}
                    <div>
                      <span className="text-slate-400">Faculty Room:</span>{' '}
                      <span className="font-mono font-semibold text-slate-900 dark:text-white">
                        {f.assignedRoom
                          ? `${f.assignedRoom.roomNumber} (${f.assignedRoom.building}, ${f.assignedRoom.floor})`
                          : 'Not Assigned'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400">Subjects Teaching:</span>{' '}
                      {f.subjectsTeaching.length > 0
                        ? f.subjectsTeaching.map((s) => `${s.code} (${s.name})`).join(', ')
                        : 'Not Available'}
                    </div>
                    {f.sectionsAssigned.length > 0 && (
                      <div>
                        <span className="text-slate-400">Sections:</span> {f.sectionsAssigned.join(', ')}
                      </div>
                    )}
                    {f.consultationHours.length > 0 && (
                      <div>
                        <span className="text-slate-400">Consultation:</span>{' '}
                        {f.consultationHours[0].day} {f.consultationHours[0].startTime}–
                        {f.consultationHours[0].endTime}
                      </div>
                    )}
                    {f.email && (
                      <div className="truncate text-slate-500">
                        <Mail className="w-3 h-3 inline mr-1" />
                        {f.email}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400">
                    <span>View Detailed Profile</span>
                    <span className="font-mono text-slate-400">
                      {f.classesHandledCount} weekly slots →
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SUBJECTS */}
      {activeTab === 'SUBJECTS' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          {data.subjects.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No subjects registered for {department.code} yet.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                  <th className="py-3 px-4">Code &amp; Subject</th>
                  <th className="py-3 px-4">Semester</th>
                  <th className="py-3 px-4">Credits</th>
                  <th className="py-3 px-4">L / T / P Hours</th>
                  <th className="py-3 px-4">Room Requirement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {data.subjects.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4">
                      <div className="font-mono font-semibold text-[#0F294A] dark:text-amber-400">{s.code}</div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">{s.name}</div>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      Sem {s.semester}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {s.credits}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {s.weeklyTheoryHours}L / {s.weeklyTutorialHours}T / {s.weeklyLabHours}P
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                      {s.requiredRoomType.replace(/_/g, ' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* TAB 4: SECTIONS */}
      {activeTab === 'SECTIONS' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {data.sections.length === 0 ? (
            <div className="col-span-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
              No active sections configured for {department.code}.
            </div>
          ) : (
            data.sections.map((sec) => (
              <div
                key={sec.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                    Timing Group {sec.timingGroup}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">{sec.academicYear}</span>
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-white">
                  Semester {sec.semester} — Section {sec.name}
                </div>
                <div className="text-xs text-slate-500 font-mono tabular-nums">
                  {sec.studentCount} Students · Lab Batches: {(sec.labBatches || ['B1', 'B2']).join(', ')}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 5: DEPARTMENT EVENTS */}
      {activeTab === 'EVENTS' && (
        <div className="space-y-3">
          {data.events.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
              No events currently organized by {department.name}.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.events.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                      {ev.category.replace(/_/g, ' ')}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500">{ev.status}</span>
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">{ev.title}</h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{ev.description}</p>
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs text-slate-600 dark:text-slate-300">
                    <div className="flex items-center gap-1.5 font-mono tabular-nums">
                      <Calendar className="w-3.5 h-3.5 text-slate-400" />
                      {ev.eventDate} · {ev.startTime}–{ev.endTime}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      <span>
                        Venue: <strong>{ev.venue}</strong>
                        {ev.venueBlock ? ` · ${ev.venueBlock}` : ''}
                        {ev.venueRoomNumber ? ` (${ev.venueRoomNumber})` : ''}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Organizing Department: {department.code} — {department.name}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: CONTACT & LOCATION + CAMPUS BLOCK LOCATOR */}
      {activeTab === 'CONTACT' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Department Office &amp; Contact Directory
            </h2>
            <dl className="space-y-3 text-xs">
              <div className="flex items-start gap-3">
                <Building2 className="w-4 h-4 text-[#0F294A] dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <dt className="text-slate-500">Campus Building / Block</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                    {department.building || 'Not Available'}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <DoorOpen className="w-4 h-4 text-[#0F294A] dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <dt className="text-slate-500">Department Office Room</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                    {department.officeRoom || 'Not Available'}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Users className="w-4 h-4 text-[#0F294A] dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <dt className="text-slate-500">Head of Department</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                    {department.hodName || 'Not Available'}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Mail className="w-4 h-4 text-[#0F294A] dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <dt className="text-slate-500">Official Department Email</dt>
                  <dd className="font-medium text-slate-900 dark:text-white mt-0.5">
                    {department.contactEmail || 'Not Available'}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Phone className="w-4 h-4 text-[#0F294A] dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <dt className="text-slate-500">Department Contact Number</dt>
                  <dd className="font-medium text-slate-900 dark:text-white mt-0.5">
                    {department.contactPhone || 'Not Available'}
                  </dd>
                </div>
              </div>
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                VVCE Campus Block Directory Locator
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Official campus block reference highlighting {department.code}&apos;s verified block.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {OFFICIAL_BLOCKS.map((blk) => {
                const isHighlighted =
                  (department.building || '').trim().toLowerCase() === blk.name.toLowerCase();
                return (
                  <div
                    key={blk.name}
                    className={`rounded-lg border p-3 transition-colors ${
                      isHighlighted
                        ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-xs font-bold font-mono ${
                          isHighlighted
                            ? 'text-[#0F294A] dark:text-amber-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {blk.name}
                      </span>
                      {isHighlighted && (
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                          Located Here
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">{blk.summary}</div>
                  </div>
                );
              })}
            </div>
            {!OFFICIAL_BLOCKS.some(
              (b) => b.name.toLowerCase() === (department.building || '').trim().toLowerCase()
            ) && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/25 p-3 text-xs text-amber-900 dark:text-amber-200">
                Current block mapping: <strong>{department.building || 'Not Assigned'}</strong>. Administrators can update this to an official VVCE block using &quot;Edit Department Info&quot;.
              </div>
            )}
          </div>
        </div>
      )}

      {/* EDIT DEPARTMENT INFO MODAL */}
      {showEditModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveDepartment}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Edit Department — {department.code}
              </h3>
              <button type="button" onClick={() => setShowEditModal(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Full Department Name</label>
                <input
                  required
                  type="text"
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Official Building / Block
                  </label>
                  <input
                    list="vvce-official-blocks"
                    value={editForm.building}
                    onChange={(e) => setEditForm({ ...editForm, building: e.target.value })}
                    placeholder="e.g., M-Block"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                  <datalist id="vvce-official-blocks">
                    <option value="A-Block" />
                    <option value="B-Block" />
                    <option value="C-Block" />
                    <option value="D-Block" />
                    <option value="M-Block" />
                  </datalist>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Department Office Room
                  </label>
                  <input
                    type="text"
                    value={editForm.officeRoom}
                    onChange={(e) => setEditForm({ ...editForm, officeRoom: e.target.value })}
                    placeholder="e.g., M-101 Office"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Head of Department (HOD)
                </label>
                <input
                  type="text"
                  value={editForm.hodName}
                  onChange={(e) => setEditForm({ ...editForm, hodName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Public Contact Email
                  </label>
                  <input
                    type="email"
                    value={editForm.contactEmail}
                    onChange={(e) => setEditForm({ ...editForm, contactEmail: e.target.value })}
                    placeholder="hod.dept@vvce.ac.in"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Public Office Phone
                  </label>
                  <input
                    type="text"
                    value={editForm.contactPhone}
                    onChange={(e) => setEditForm({ ...editForm, contactPhone: e.target.value })}
                    placeholder="0821-4276200"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Department Overview Description
                </label>
                <textarea
                  rows={3}
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0F294A] dark:bg-amber-600 text-white cursor-pointer disabled:opacity-60"
              >
                {editSaving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* FACULTY CSV / EXCEL IMPORT MODAL */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Import Faculty Directory (CSV / Excel)
                </h3>
                <p className="text-xs text-slate-500">
                  Upload .csv or .xlsx faculty records, map columns, review duplicates &amp; errors before importing.
                </p>
              </div>
              <button type="button" onClick={() => setShowImportModal(false)} className="text-slate-400 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-4 text-center">
              <input
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={handleFilePicked}
                className="text-xs text-slate-600 dark:text-slate-300"
              />
              {importFileName && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium mt-2">
                  Loaded: {importFileName} ({importRows.length} rows detected)
                </p>
              )}
            </div>

            {importHeaders.length > 0 && (
              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Field Mapping
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  {[
                    ['fullName', 'Full Name *'],
                    ['email', 'Institutional Email *'],
                    ['facultyCode', 'Employee ID'],
                    ['department', 'Department Code'],
                    ['designation', 'Designation'],
                    ['qualification', 'Qualification'],
                    ['dateOfJoining', 'Date of Joining'],
                    ['experienceYears', 'Experience (Years)'],
                    ['specialization', 'Specialization'],
                  ].map(([fieldKey, label]) => (
                    <div key={fieldKey}>
                      <label className="block text-[11px] text-slate-500 mb-1">{label}</label>
                      <select
                        value={importMapping[fieldKey] || ''}
                        onChange={(e) =>
                          setImportMapping((prev) => ({ ...prev, [fieldKey]: e.target.value }))
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                      >
                        <option value="">(Auto / Default)</option>
                        {importHeaders.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={importBusy}
                  onClick={runImportPreview}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {importBusy ? 'Validating...' : 'Validate & Preview Import'}
                </button>
              </div>
            )}

            {importPreview && (
              <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-3 text-xs">
                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300">
                    Valid: <strong>{importPreview.validCount}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300">
                    Duplicates: <strong>{importPreview.duplicateCount}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300">
                    Errors: <strong>{importPreview.errorCount}</strong>
                  </div>
                </div>

                {importPreview.errors.length > 0 && (
                  <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/25 p-3 space-y-1 max-h-32 overflow-y-auto">
                    <div className="font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" /> Validation Errors
                    </div>
                    {importPreview.errors.map((err, i) => (
                      <div key={i} className="text-[11px] text-rose-700 dark:text-rose-300">
                        Row {err.rowIndex}: {err.message}
                      </div>
                    ))}
                  </div>
                )}

                {importPreview.duplicates.length > 0 && (
                  <label className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20 p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={overwriteExisting}
                      onChange={(e) => setOverwriteExisting(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span className="text-amber-900 dark:text-amber-200">
                      Confirm overwriting <strong>{importPreview.duplicateCount}</strong> existing faculty record(s). Leave unchecked to skip duplicates safely.
                    </span>
                  </label>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowImportModal(false)}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={importBusy || importPreview.validCount === 0}
                    onClick={commitImport}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {importBusy ? 'Importing...' : 'Commit Faculty Import'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
