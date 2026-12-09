import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileDown,
  FileSpreadsheet,
  FileText,
  Loader2,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  ReferenceData,
  TimetableExportFormat,
  TimetableExportScope,
} from '../types';
import { apiFetch, getSessionToken } from '../lib/api';
import { useToast } from './MotionPrimitives';

interface TimetableDownloadModalProps {
  open: boolean;
  onClose: () => void;
  user: AuthUser;
  reference: ReferenceData;
  defaultScope?: TimetableExportScope;
  defaultDepartmentId?: number | null;
  defaultSectionId?: number | null;
  defaultFacultyId?: number | null;
  defaultRoomId?: number | null;
}

interface ExportVersionOption {
  id: number;
  versionNumber: number;
  label: string;
  status: string;
  departmentId: number | null;
  semester: number | null;
  sectionId: number | null;
  createdAt: string;
}

export const TimetableDownloadModal: React.FC<TimetableDownloadModalProps> = ({
  open,
  onClose,
  user,
  reference,
  defaultScope,
  defaultDepartmentId,
  defaultSectionId,
  defaultFacultyId,
  defaultRoomId,
}) => {
  const toast = useToast();
  const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(user.role);
  const isHod = user.role === 'HOD' || user.role === 'DEPT_ADMIN';
  const isAdmin = isTopAdmin || isHod;
  const isFaculty = user.role === 'FACULTY';
  const isStudentOrCr = user.role === 'STUDENT' || user.role === 'CR';

  const myFaculty = useMemo(
    () =>
      reference.faculty.find(
        (f) =>
          (f.userId && f.userId === user.id) ||
          f.email.toLowerCase() === user.email.toLowerCase()
      ),
    [reference.faculty, user.id, user.email]
  );

  const scopeOptions = useMemo<Array<{ value: TimetableExportScope; label: string; hint: string }>>(() => {
    if (isStudentOrCr) {
      return [
        { value: 'MY_SECTION', label: 'My Section Timetable', hint: 'Official published schedule for your section' },
        { value: 'MY_CLASS', label: 'My Class Timetable', hint: 'Class lectures, tutorials, and practical labs' },
        { value: 'MY_PERSONAL', label: 'My Personal Weekly Timetable', hint: 'Clean weekly view for your enrolled batch' },
      ];
    }
    if (isFaculty) {
      return [
        { value: 'MY_TEACHING', label: 'My Teaching Timetable', hint: 'All classes and labs assigned to you' },
        { value: 'SECTION', label: 'My Taught Section Timetable', hint: 'Published schedule for a section you teach' },
      ];
    }
    if (isHod) {
      return [
        { value: 'DEPARTMENT', label: 'Department Timetable', hint: 'All semesters & sections in your department' },
        { value: 'SECTION', label: 'Section-Wise Timetable', hint: 'Single section within your department' },
        { value: 'SEMESTER', label: 'Semester-Wise Timetable', hint: 'All sections of a selected semester' },
        { value: 'FACULTY', label: 'Faculty-Wise Timetable', hint: 'Teaching schedule for a selected faculty member' },
        { value: 'SUBJECT', label: 'Subject-Wise Timetable', hint: 'All slots for a selected subject' },
        { value: 'ROOM', label: 'Room-Wise Timetable', hint: 'Room / lab occupancy schedule' },
      ];
    }
    // Admin / Dean
    return [
      { value: 'SECTION', label: 'Section-Wise Timetable', hint: 'Official schedule for a specific section' },
      { value: 'DEPARTMENT', label: 'Department-Wise Timetable', hint: 'All sections in a department' },
      { value: 'SEMESTER', label: 'Semester-Wise Timetable', hint: 'All sections in a semester' },
      { value: 'FACULTY', label: 'Faculty-Wise Timetable', hint: 'Teaching schedule for a faculty member' },
      { value: 'SUBJECT', label: 'Subject-Wise Timetable', hint: 'All slots for a specific subject' },
      { value: 'ROOM', label: 'Room-Wise Timetable', hint: 'Classroom or laboratory schedule' },
      { value: 'COLLEGE', label: 'Complete College Timetable', hint: 'Full institutional VVCE schedule across departments' },
    ];
  }, [isStudentOrCr, isFaculty, isHod]);

  const initialScope: TimetableExportScope = useMemo(() => {
    if (defaultScope && scopeOptions.some((o) => o.value === defaultScope)) {
      return defaultScope;
    }
    return scopeOptions[0]?.value || 'MY_SECTION';
  }, [defaultScope, scopeOptions]);

  const [format, setFormat] = useState<TimetableExportFormat>('pdf');
  const [scope, setScope] = useState<TimetableExportScope>(initialScope);
  const [versionMode, setVersionMode] = useState<'PUBLISHED' | 'DRAFT'>('PUBLISHED');
  const [versionId, setVersionId] = useState<string>('');
  const [versions, setVersions] = useState<ExportVersionOption[]>([]);

  const [departmentId, setDepartmentId] = useState<string>(
    defaultDepartmentId
      ? String(defaultDepartmentId)
      : user.departmentId
      ? String(user.departmentId)
      : String(reference.departments[0]?.id || '')
  );
  const [academicYear, setAcademicYear] = useState<string>(
    reference.academicYears.find((y) => y.isCurrent)?.label || reference.academicYears[0]?.label || '2026-27'
  );
  const [semester, setSemester] = useState<string>(user.semester ? String(user.semester) : '');
  const [sectionId, setSectionId] = useState<string>(
    defaultSectionId
      ? String(defaultSectionId)
      : user.sectionId
      ? String(user.sectionId)
      : String(reference.sections[0]?.id || '')
  );
  const [facultyId, setFacultyId] = useState<string>(
    defaultFacultyId
      ? String(defaultFacultyId)
      : myFaculty?.id
      ? String(myFaculty.id)
      : String(reference.faculty[0]?.id || '')
  );
  const [subjectId, setSubjectId] = useState<string>(String(reference.subjects[0]?.id || ''));
  const [roomId, setRoomId] = useState<string>(
    defaultRoomId ? String(defaultRoomId) : String(reference.rooms[0]?.id || '')
  );
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFileName, setLastFileName] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setLastFileName(null);
    setScope(initialScope);
    if (defaultSectionId) setSectionId(String(defaultSectionId));
    if (defaultFacultyId) setFacultyId(String(defaultFacultyId));
    if (defaultRoomId) setRoomId(String(defaultRoomId));
    if (defaultDepartmentId) setDepartmentId(String(defaultDepartmentId));
    if (isHod && user.departmentId) setDepartmentId(String(user.departmentId));

    if (isAdmin) {
      apiFetch<ExportVersionOption[]>('/api/timetable/export/versions')
        .then(setVersions)
        .catch(() => setVersions([]));
    }
  }, [open, initialScope, defaultSectionId, defaultFacultyId, defaultRoomId, defaultDepartmentId, isAdmin, isHod, user.departmentId]);

  const allowedDepartments = useMemo(() => {
    if (isHod && user.departmentId) {
      return reference.departments.filter((d) => d.id === user.departmentId);
    }
    return reference.departments;
  }, [reference.departments, isHod, user.departmentId]);

  const filteredSections = useMemo(() => {
    return reference.sections.filter((s) => {
      if (isHod && user.departmentId && s.departmentId !== user.departmentId) return false;
      if (departmentId && s.departmentId !== Number(departmentId) && scope !== 'SECTION') return false;
      if (semester && s.semester !== Number(semester)) return false;
      return true;
    });
  }, [reference.sections, isHod, user.departmentId, departmentId, semester, scope]);

  const filteredFaculty = useMemo(() => {
    if (isHod && user.departmentId) {
      return reference.faculty.filter((f) => f.departmentId === user.departmentId);
    }
    return reference.faculty;
  }, [reference.faculty, isHod, user.departmentId]);

  const filteredSubjects = useMemo(() => {
    return reference.subjects.filter((s) => {
      if (isHod && user.departmentId && s.departmentId !== user.departmentId) return false;
      if (departmentId && s.departmentId !== Number(departmentId)) return false;
      if (semester && s.semester !== Number(semester)) return false;
      return true;
    });
  }, [reference.subjects, isHod, user.departmentId, departmentId, semester]);

  const handleDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    setDownloading(true);
    setError(null);
    setLastFileName(null);

    try {
      const payload: Record<string, unknown> = {
        format,
        scope,
        academicYear,
        versionMode: isAdmin ? versionMode : 'PUBLISHED',
      };
      if (isAdmin && versionMode === 'DRAFT' && versionId) {
        payload.versionId = Number(versionId);
      }

      if (scope === 'DEPARTMENT') {
        if (departmentId) payload.departmentId = Number(departmentId);
        if (semester) payload.semester = Number(semester);
      } else if (scope === 'SEMESTER') {
        if (departmentId) payload.departmentId = Number(departmentId);
        if (semester) payload.semester = Number(semester);
      } else if (scope === 'SECTION') {
        if (sectionId) payload.sectionId = Number(sectionId);
      } else if (scope === 'FACULTY') {
        if (facultyId) payload.facultyId = Number(facultyId);
      } else if (scope === 'SUBJECT') {
        if (subjectId) payload.subjectId = Number(subjectId);
      } else if (scope === 'ROOM') {
        if (roomId) payload.roomId = Number(roomId);
      }

      if (dateFrom) payload.dateFrom = dateFrom;
      if (dateTo) payload.dateTo = dateTo;

      const token = getSessionToken();
      const res = await fetch('/api/timetable/export', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let msg = `Export failed (HTTP ${res.status}).`;
        try {
          const data = await res.json();
          if (data?.error) msg = data.error;
        } catch {
          // keep fallback
        }
        throw new Error(msg);
      }

      const blob = await res.blob();
      const headerName = res.headers.get('X-Export-Filename');
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="?([^";]+)"?/i);
      const fileName =
        headerName ||
        (match && match[1]) ||
        `VVCE_Timetable.${format}`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);

      setLastFileName(fileName);
      toast.success('Timetable downloaded', fileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate timetable export.');
    } finally {
      setDownloading(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
      <form
        onSubmit={handleDownload}
        className="bg-white dark:bg-[#111C2E] rounded-xl border border-slate-200 dark:border-slate-800 max-w-xl w-full max-h-[92vh] overflow-y-auto shadow-2xl my-6"
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Download className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
              Download Official Timetable
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Generate print-ready PDF, structured multi-sheet Excel (.xlsx), or clean CSV directly from live VVCE schedules.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {lastFileName && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-3 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Downloaded <strong className="font-mono">{lastFileName}</strong>
              </span>
            </div>
          )}

          {/* 1. Export Format */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              1. Export Format
            </label>
            <div className="grid grid-cols-3 gap-2.5">
              {(
                [
                  {
                    id: 'pdf' as const,
                    label: 'PDF (.pdf)',
                    desc: 'Print-ready landscape',
                    icon: FileText,
                  },
                  {
                    id: 'xlsx' as const,
                    label: 'Excel (.xlsx)',
                    desc: 'Formatted workbook',
                    icon: FileSpreadsheet,
                  },
                  {
                    id: 'csv' as const,
                    label: 'CSV (.csv)',
                    desc: 'Clean 11-column data',
                    icon: FileDown,
                  },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = format === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFormat(opt.id)}
                    className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0F294A] dark:border-amber-500 bg-[#0F294A]/5 dark:bg-amber-500/10'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 ${
                        active ? 'text-[#0F294A] dark:text-amber-400' : 'text-slate-400'
                      }`}
                    />
                    <div className="mt-2 text-xs font-bold text-slate-900 dark:text-white">{opt.label}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Export Scope */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              2. Export Scope
            </label>
            {isStudentOrCr && (() => {
              const ownSec = reference.sections.find((s) => s.id === user.sectionId) || reference.sections[0];
              const ownDept = reference.departments.find((d) => d.id === (ownSec?.departmentId ?? user.departmentId));
              const labelParts = [
                ownDept?.code || ownSec?.departmentCode || 'VVCE',
                ownSec?.semester || user.semester ? `Sem ${ownSec?.semester ?? user.semester}` : null,
                ownSec?.name ? `Sec ${ownSec.name}` : null,
                user.labBatch ? `Batch ${user.labBatch}` : null,
              ].filter(Boolean);
              return (
                <div className="rounded-lg border border-[#0F294A]/20 dark:border-amber-500/30 bg-[#0F294A]/5 dark:bg-amber-500/10 px-3 py-2 text-xs font-semibold text-[#0F294A] dark:text-amber-300">
                  Scoped to your class: {labelParts.join(' · ')}
                </div>
              );
            })()}
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as TimetableExportScope)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white font-medium"
            >
              {scopeOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label} — {o.hint}
                </option>
              ))}
            </select>
          </div>

          {/* 3. Admin Version Mode (Published vs Draft) */}
          {isAdmin && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Timetable Status
                </label>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 p-1 bg-slate-50 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => setVersionMode('PUBLISHED')}
                    className={`py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                      versionMode === 'PUBLISHED'
                        ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Published
                  </button>
                  <button
                    type="button"
                    onClick={() => setVersionMode('DRAFT')}
                    className={`py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                      versionMode === 'DRAFT'
                        ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Draft / Version
                  </button>
                </div>
              </div>

              {versionMode === 'DRAFT' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Saved Snapshot (Optional)
                  </label>
                  <select
                    value={versionId}
                    onChange={(e) => setVersionId(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option value="">Latest Working Draft</option>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        v{v.versionNumber} · {v.label} ({v.status})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* 4. Contextual Scope Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Academic Year
              </label>
              <select
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                {reference.academicYears.length > 0 ? (
                  reference.academicYears.map((y) => (
                    <option key={y.id} value={y.label}>
                      {y.label} {y.isCurrent ? '(Current)' : ''}
                    </option>
                  ))
                ) : (
                  <option value="2026-27">2026-27</option>
                )}
              </select>
            </div>

            {(scope === 'DEPARTMENT' || scope === 'SEMESTER' || scope === 'SUBJECT') && isAdmin && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Department
                </label>
                <select
                  value={departmentId}
                  disabled={isHod}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-70"
                >
                  {!isHod && <option value="">All Departments</option>}
                  {allowedDepartments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.code} — {d.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {(scope === 'DEPARTMENT' || scope === 'SEMESTER') && isAdmin && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Semester {scope === 'SEMESTER' ? '*' : '(Optional)'}
                </label>
                <select
                  required={scope === 'SEMESTER'}
                  value={semester}
                  onChange={(e) => setSemester(e.target.value)}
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
            )}

            {scope === 'SECTION' && (isAdmin || isFaculty) && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {isFaculty ? 'Section You Teach *' : 'Section *'}
                </label>
                <select
                  required
                  value={sectionId}
                  onChange={(e) => setSectionId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {(isFaculty ? reference.sections : filteredSections).map((s) => {
                    const d = reference.departments.find((x) => x.id === s.departmentId);
                    return (
                      <option key={s.id} value={s.id}>
                        {d?.code} · Sem {s.semester} - Sec {s.name}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            {scope === 'FACULTY' && isAdmin && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Faculty Member *
                </label>
                <select
                  required
                  value={facultyId}
                  onChange={(e) => setFacultyId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {filteredFaculty.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.fullName} ({f.facultyCode})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scope === 'SUBJECT' && isAdmin && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Subject *
                </label>
                <select
                  required
                  value={subjectId}
                  onChange={(e) => setSubjectId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {filteredSubjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scope === 'ROOM' && isAdmin && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Classroom / Lab *
                </label>
                <select
                  required
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {reference.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.roomNumber} · {r.building} ({r.roomType.replace(/_/g, ' ')})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Optional Date Range (for dated special classes / exam overlays) */}
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                From Date (Optional)
              </label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                To Date (Optional)
              </label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
          </div>

          {/* Action Footer */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={downloading}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {downloading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Generating {format.toUpperCase()}...
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  Download {format.toUpperCase()}
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
