import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile, { type SheetData } from 'write-excel-file/browser';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  Layers,
  Lock,
  Pencil,
  Printer,
  Redo2,
  RefreshCw,
  Save,
  ShieldAlert,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Users,
} from 'lucide-react';
import type {
  AuthUser,
  ExamAutofillPreviewResponse,
  ExamBlockSummaryItem,
  ExamScheduleItem,
  ExamSeatAllocationRoom,
  ExamSeatSlipItem,
  ReferenceData,
  SubjectAllotmentItem,
  TimetableEntry,
  TimingSlot,
} from '../types';
import { apiFetch } from '../lib/api';
import {
  exportNoticeBoardChartPdf,
  exportRoomWiseSeatingListsPdf,
  exportSeatSlipsPdf,
  exportSeatingPlanAndSlipsExcel,
  exportSeatingPlanPdf,
} from '../lib/examExport';
import { AnimatedModal, AnimatedTabs, PressableButton, useToast } from './MotionPrimitives';
import { AITimetableAssistant } from './AITimetableAssistant';
import { ExamRoomAllocationPanel } from './ExamRoomAllocationPanel';
import { ExamDeliveryLogPanel } from './ExamDeliveryLogPanel';
import { TimetableDownloadModal } from './TimetableDownloadModal';

interface TimetableBuilderModuleProps {
  user: AuthUser;
  reference: ReferenceData;
  entries: TimetableEntry[];
  onRefresh: () => void;
}

type BuilderMainTab = 'WIZARD' | 'AI_ASSISTANT' | 'EDITOR' | 'EXAMS' | 'SYLLABUS';
type EditorLevel = 'SECTION' | 'FACULTY' | 'ROOM' | 'TIMINGS';
type ExamSubTab = 'CIE' | 'SEE' | 'EVENT' | 'LIST' | 'DELIVERY';

const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const COLOR_BY_TYPE: Record<string, string> = {
  LECTURE: 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 border-l-[3px] border-l-[#0F294A] dark:border-l-amber-500',
  LAB: 'bg-sky-50/90 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800 border-l-[3px] border-l-sky-600',
  TUTORIAL: 'bg-indigo-50/80 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 border-l-[3px] border-l-indigo-600',
  CIE: 'bg-rose-50/90 dark:bg-rose-950/45 border-rose-200 dark:border-rose-800 border-l-[3px] border-l-rose-600',
  CCE: 'bg-pink-50/90 dark:bg-pink-950/45 border-pink-200 dark:border-pink-800 border-l-[3px] border-l-pink-600',
  CLASS_TEST: 'bg-orange-50/90 dark:bg-orange-950/45 border-orange-200 dark:border-orange-800 border-l-[3px] border-l-orange-600',
  SEE: 'bg-purple-50/90 dark:bg-purple-950/45 border-purple-200 dark:border-purple-800 border-l-[3px] border-l-purple-600',
  EVENT: 'bg-amber-50/90 dark:bg-amber-950/45 border-amber-300 dark:border-amber-700 border-l-[3px] border-l-amber-600',
  EXAM: 'bg-rose-50/90 dark:bg-rose-950/45 border-rose-200 dark:border-rose-800 border-l-[3px] border-l-rose-600',
};

interface UndoAction {
  entryId: number;
  label: string;
  before: {
    dayOfWeek: string;
    slotIndex: number;
    roomId: number | null;
    facultyId: number | null;
    subjectId: number | null;
    title: string;
    isLocked: boolean;
  };
  after: {
    dayOfWeek: string;
    slotIndex: number;
    roomId: number | null;
    facultyId: number | null;
    subjectId: number | null;
    title: string;
    isLocked: boolean;
  };
}

function parseCsvSimple(text: string): Record<string, unknown>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const splitRow = (line: string) => {
    const out: string[] = [];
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
        out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitRow(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitRow(line);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      obj[h] = cells[i] ?? '';
    });
    return obj;
  });
}

function todayPlus(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const TimetableBuilderModule: React.FC<TimetableBuilderModuleProps> = ({
  user,
  reference,
  entries,
  onRefresh,
}) => {
  const toast = useToast();
  const isDeptScoped = user.role === 'HOD' || user.role === 'DEPT_ADMIN';
  const isTopAdmin = user.role === 'SUPER_ADMIN' || user.role === 'COLLEGE_ADMIN' || user.role === 'DEAN';

  const scopedDepartments = useMemo(() => {
    if (isDeptScoped && user.departmentId) {
      return reference.departments.filter((d) => d.id === user.departmentId);
    }
    return reference.departments;
  }, [reference.departments, isDeptScoped, user.departmentId]);

  const defaultDeptId = useMemo(() => {
    if (isDeptScoped && user.departmentId) return user.departmentId;
    const aiml = scopedDepartments.find((d) => d.code === 'CSE-AIML');
    return aiml?.id || scopedDepartments[0]?.id || 0;
  }, [isDeptScoped, user.departmentId, scopedDepartments]);

  const [mainTab, setMainTab] = useState<BuilderMainTab>('WIZARD');
  const [showDownloadModal, setShowDownloadModal] = useState(false);

  // Shared syllabus & exam data
  const [loadingData, setLoadingData] = useState(true);
  const [allotments, setAllotments] = useState<SubjectAllotmentItem[]>([]);
  const [completionReport, setCompletionReport] = useState<
    Array<{
      departmentId: number;
      departmentCode: string;
      departmentName: string;
      semester: number;
      subjectCount: number;
      moduleCount: number;
      completedModules: number;
      totalPlannedHours: number;
      totalCompletedHours: number;
      completionPct: number;
    }>
  >([]);
  const [exams, setExams] = useState<ExamScheduleItem[]>([]);

  const loadBuilderData = useCallback(async () => {
    setLoadingData(true);
    try {
      const [allotRes, examRes] = await Promise.all([
        apiFetch<{ allotments: SubjectAllotmentItem[]; completionReport: typeof completionReport }>('/api/syllabus/allotments'),
        apiFetch<{ exams: ExamScheduleItem[] }>('/api/builder/exams'),
      ]);
      setAllotments(allotRes.allotments || []);
      setCompletionReport(allotRes.completionReport || []);
      setExams(examRes.exams || []);
    } catch {
      // keep existing state
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    loadBuilderData();
  }, [loadBuilderData]);

  // ============================================================================
  // TAB 1: STEP WIZARD (Upload Allotment -> Validate -> Generate -> Preview -> Publish)
  // ============================================================================
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [uploadFileName, setUploadFileName] = useState('');
  const [uploadedRows, setUploadedRows] = useState<Record<string, unknown>[]>([]);
  const [uploadedConfigRows, setUploadedConfigRows] = useState<Record<string, unknown>[]>([]);
  const [validationResult, setValidationResult] = useState<{
    valid: boolean;
    totalRows: number;
    validRowCount: number;
    errors: Array<{ row: number; field: string; message: string }>;
    warnings: Array<{ row: number; field: string; message: string }>;
    subjectsSummary: Array<{
      subjectCode: string;
      subjectName: string;
      departmentCode: string;
      semester: number;
      facultyName: string;
      moduleCount: number;
      moduleHoursSum: number;
      totalHours: number;
      weeklyHours: number;
      hoursMatch: boolean;
    }>;
  } | null>(null);
  const [validating, setValidating] = useState(false);
  const [importing, setImporting] = useState(false);

  // Generation parameters
  const [genDeptId, setGenDeptId] = useState<string>(String(defaultDeptId));
  const [genSemester, setGenSemester] = useState<number>(3);
  const [genSeed, setGenSeed] = useState<number>(1);
  const [preserveLocked, setPreserveLocked] = useState<boolean>(true);
  const [generating, setGenerating] = useState(false);
  const [previewData, setPreviewData] = useState<{
    seed: number;
    summary: {
      sectionsCount: number;
      avgQualityScore: number;
      totalRequiredHours: number;
      totalScheduledHours: number;
      totalUnplaced: number;
      totalClashes: number;
      calendarBlocksCount: number;
    };
    calendarBlocks: Array<{ id: number; title: string; blockType: string; startDate: string; endDate: string }>;
    sections: Array<{
      sectionId: number;
      sectionLabel: string;
      departmentCode: string;
      semester: number;
      timingGroup: string;
      studentCount: number;
      qualityScore: number;
      requiredHours: number;
      scheduledHours: number;
      unplacedCount: number;
      conflictCount: number;
      entries: Array<TimetableEntry & { subjectCode: string | null; facultyName: string; roomNumber: string }>;
      unscheduled: Array<{ subjectCode: string; subjectName: string; kind: string; remainingHours: number; reason: string }>;
    }>;
  } | null>(null);
  const [activePreviewSecId, setActivePreviewSecId] = useState<number>(0);
  const [publishSummaryNote, setPublishSummaryNote] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publishedBanner, setPublishedBanner] = useState<string | null>(null);

  const downloadSyllabusTemplate = async (format: 'xlsx' | 'csv') => {
    const sampleModules = [
      {
        Department: 'CSE-AIML',
        Semester: 3,
        'Subject Code': '24AIML31',
        'Subject Name': 'Mathematics for AI & Machine Learning',
        Faculty: 'kavitha.rao@vvce.ac.in',
        'Module No': 1,
        'Module Title': 'Linear Algebra & Eigenvalues',
        'Hours Allotted': 10,
        'Class Type': 'Lecture',
      },
      {
        Department: 'CSE-AIML',
        Semester: 3,
        'Subject Code': '24AIML31',
        'Subject Name': 'Mathematics for AI & Machine Learning',
        Faculty: 'kavitha.rao@vvce.ac.in',
        'Module No': 2,
        'Module Title': 'Probability & Bayesian Inference',
        'Hours Allotted': 10,
        'Class Type': 'Lecture',
      },
      {
        Department: 'CSE-AIML',
        Semester: 3,
        'Subject Code': '24AIML32',
        'Subject Name': 'Data Structures & Algorithms',
        Faculty: 'mahesh.kulkarni@vvce.ac.in',
        'Module No': 1,
        'Module Title': 'Trees, Graphs & Shortest Paths',
        'Hours Allotted': 12,
        'Class Type': 'Lecture',
      },
      {
        Department: 'CSE-AIML',
        Semester: 3,
        'Subject Code': '24AIML32',
        'Subject Name': 'Data Structures & Algorithms',
        Faculty: 'mahesh.kulkarni@vvce.ac.in',
        'Module No': 2,
        'Module Title': 'DSA Practical Lab Implementations',
        'Hours Allotted': 8,
        'Class Type': 'Lab',
      },
    ];

    const sampleConfig = [
      {
        'Subject Code': '24AIML31',
        'Total Hours': 20,
        'Hours per week': 4,
        'Section(s)': 'A, B',
        'Lab batches': 'B1, B2',
        'Exam Windows': 'CIE-1:2026-09-14..2026-09-19; SEE:2026-12-07..2026-12-19',
      },
      {
        'Subject Code': '24AIML32',
        'Total Hours': 20,
        'Hours per week': 5,
        'Section(s)': 'A, B',
        'Lab batches': 'B1, B2',
        'Exam Windows': 'CIE-1:2026-09-14..2026-09-19',
      },
    ];

    const headers1 = Object.keys(sampleModules[0]);
    if (format === 'csv') {
      const esc = (v: unknown) => {
        const s = String(v ?? '');
        return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        headers1.map(esc).join(','),
        ...sampleModules.map((r) => headers1.map((h) => esc((r as Record<string, unknown>)[h])).join(',')),
      ];
      const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'vvce_syllabus_allotment_template.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return;
    }

    const sheet1: SheetData = [
      headers1.map((h) => ({ value: h, fontWeight: 'bold' as const })),
      ...sampleModules.map((r) =>
        headers1.map((h) => {
          const v = (r as Record<string, unknown>)[h];
          return typeof v === 'number' ? { type: Number, value: v } : { type: String, value: String(v ?? '') };
        })
      ),
    ];

    const headers2 = Object.keys(sampleConfig[0]);
    const sheet2: SheetData = [
      headers2.map((h) => ({ value: h, fontWeight: 'bold' as const })),
      ...sampleConfig.map((r) =>
        headers2.map((h) => {
          const v = (r as Record<string, unknown>)[h];
          return typeof v === 'number' ? { type: Number, value: v } : { type: String, value: String(v ?? '') };
        })
      ),
    ];

    await writeXlsxFile([
      { data: sheet1, sheet: 'Modules' },
      { data: sheet2, sheet: 'SubjectConfig' },
    ]).toFile('vvce_syllabus_allotment_template.xlsx');
    toast.success('Downloaded multi-sheet Syllabus Allotment Excel template.');
  };

  const handleUploadAllotmentFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadFileName(file.name);
    setValidating(true);
    try {
      let modRows: Record<string, unknown>[] = [];
      let cfgRows: Record<string, unknown>[] = [];

      if (file.name.toLowerCase().endsWith('.csv')) {
        modRows = parseCsvSimple(await file.text());
      } else {
        const m1 = await readSheet(file, 1);
        if (m1.length >= 2) {
          const h1 = m1[0].map((c, i) => String(c ?? '').trim() || `col_${i + 1}`);
          modRows = m1.slice(1).map((r) => {
            const o: Record<string, unknown> = {};
            h1.forEach((h, i) => (o[h] = r[i] ?? ''));
            return o;
          });
        }
        try {
          const m2 = await readSheet(file, 2);
          if (m2.length >= 2) {
            const h2 = m2[0].map((c, i) => String(c ?? '').trim() || `col_${i + 1}`);
            cfgRows = m2.slice(1).map((r) => {
              const o: Record<string, unknown> = {};
              h2.forEach((h, i) => (o[h] = r[i] ?? ''));
              return o;
            });
          }
        } catch {
          // Single-sheet workbook — optional sheet 2 not present
        }
      }

      setUploadedRows(modRows);
      setUploadedConfigRows(cfgRows);

      const res = await apiFetch<typeof validationResult>('/api/syllabus/validate', {
        method: 'POST',
        body: JSON.stringify({ rows: modRows, configRows: cfgRows }),
      });
      setValidationResult(res);
      setWizardStep(2);
      if (res?.valid) {
        toast.success(`Validated ${res.validRowCount} syllabus module row(s) with 0 errors.`);
      } else {
        toast.info(`Validation found ${res?.errors.length || 0} error(s) and ${res?.warnings.length || 0} warning(s).`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to parse uploaded spreadsheet.');
    } finally {
      setValidating(false);
    }
  };

  const commitUploadedAllotment = async () => {
    if (!uploadedRows.length) return;
    setImporting(true);
    try {
      const res = await apiFetch<{ importedRows: number; subjectCount: number }>('/api/syllabus/import', {
        method: 'POST',
        body: JSON.stringify({
          rows: uploadedRows,
          configRows: uploadedConfigRows,
          fileName: uploadFileName,
        }),
      });
      toast.success(`Saved ${res.importedRows} modules across ${res.subjectCount} subject(s) to database.`);
      await loadBuilderData();
      setWizardStep(3);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  const runSemesterGeneration = async (mode: 'PREVIEW' | 'DRAFT' | 'PUBLISH', nextSeed?: number) => {
    const seedToUse = nextSeed !== undefined ? nextSeed : genSeed;
    if (mode === 'PREVIEW') setGenerating(true);
    else setPublishing(true);
    setPublishedBanner(null);

    try {
      const isAll = genDeptId === 'ALL' && isTopAdmin;
      const res = await apiFetch<any>('/api/builder/generate-semester', {
        method: 'POST',
        body: JSON.stringify({
          departmentId: isAll ? undefined : Number(genDeptId),
          allDepartments: isAll,
          semester: genSemester,
          seed: seedToUse,
          mode,
          preserveLocked,
          customSummary: publishSummaryNote.trim() || undefined,
        }),
      });

      setPreviewData(res);
      setGenSeed(seedToUse);
      if (res.sections?.[0]) {
        setActivePreviewSecId(res.sections[0].sectionId);
      }

      if (mode === 'PREVIEW') {
        setWizardStep(4);
        toast.success(`Generated preview across ${res.summary.sectionsCount} section(s) (Seed #${seedToUse}).`);
      } else if (mode === 'DRAFT') {
        setWizardStep(5);
        setPublishedBanner(`Saved Draft Version (${res.version?.label || 'Draft'}) without overwriting live classes.`);
        toast.success('Timetable saved as Draft version.');
      } else {
        setWizardStep(5);
        setPublishedBanner(
          `Published ${res.version?.label || 'New Timetable'} across ${res.summary.sectionsCount} section(s). Students, CRs, and faculty have been notified.`
        );
        toast.success('Timetable published and notifications dispatched.');
        onRefresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate timetable.');
    } finally {
      setGenerating(false);
      setPublishing(false);
    }
  };

  const exportPreviewToExcel = async () => {
    if (!previewData?.sections.length) return;
    const sheets = previewData.sections.map((sec) => {
      const data: SheetData = [
        [
          { value: 'Day', fontWeight: 'bold' as const },
          { value: 'Time', fontWeight: 'bold' as const },
          { value: 'Subject Code', fontWeight: 'bold' as const },
          { value: 'Title', fontWeight: 'bold' as const },
          { value: 'Type', fontWeight: 'bold' as const },
          { value: 'Batch', fontWeight: 'bold' as const },
          { value: 'Faculty', fontWeight: 'bold' as const },
          { value: 'Room', fontWeight: 'bold' as const },
        ],
        ...sec.entries.map((e) => [
          { type: String, value: e.dayOfWeek },
          { type: String, value: `${e.startTime}-${e.endTime}` },
          { type: String, value: e.subjectCode || '' },
          { type: String, value: e.title },
          { type: String, value: e.entryType },
          { type: String, value: e.labBatch || 'ALL' },
          { type: String, value: e.facultyName || 'TBA' },
          { type: String, value: e.roomNumber || 'TBA' },
        ]),
      ];
      return { data, sheet: sec.sectionLabel.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 28) };
    });
    await writeXlsxFile(sheets).toFile(`vvce_sem${genSemester}_timetable_seed${genSeed}.xlsx`);
    toast.success('Exported semester timetable workbook (.xlsx).');
  };

  // ============================================================================
  // TAB 2: 5-LEVEL CUSTOM EDITOR (Section / Faculty / Room / Timings + Undo/Redo)
  // ============================================================================
  const [editorLevel, setEditorLevel] = useState<EditorLevel>('SECTION');
  const scopedSections = useMemo(
    () => (isDeptScoped && user.departmentId ? reference.sections.filter((s) => s.departmentId === user.departmentId) : reference.sections),
    [reference.sections, isDeptScoped, user.departmentId]
  );
  const scopedFaculty = useMemo(
    () => (isDeptScoped && user.departmentId ? reference.faculty.filter((f) => f.departmentId === user.departmentId) : reference.faculty),
    [reference.faculty, isDeptScoped, user.departmentId]
  );
  const scopedRooms = useMemo(
    () => (isDeptScoped && user.departmentId ? reference.rooms.filter((r) => !r.departmentId || r.departmentId === user.departmentId) : reference.rooms),
    [reference.rooms, isDeptScoped, user.departmentId]
  );

  const [editSecId, setEditSecId] = useState<number>(scopedSections[0]?.id || 0);
  const [editFacId, setEditFacId] = useState<number>(scopedFaculty[0]?.id || 0);
  const [editRoomId, setEditRoomId] = useState<number>(scopedRooms[0]?.id || 0);
  const [dragEntryId, setDragEntryId] = useState<number | null>(null);

  const [editingEntry, setEditingEntry] = useState<TimetableEntry | null>(null);
  const [slotForm, setSlotForm] = useState({
    dayOfWeek: 'MON',
    slotIndex: 0,
    roomId: 0,
    facultyId: 0,
    subjectId: 0,
    title: '',
    isLocked: false,
    scope: 'SECTION' as 'SECTION' | 'SEMESTER' | 'ALL_DEPARTMENTS',
  });
  const [clashPreview, setClashPreview] = useState<{
    checked: boolean;
    affectedCount: number;
    conflicts: Array<{ severity: string; code: string; message: string }>;
    hardConflicts?: Array<{ severity: string; code: string; message: string }>;
    workloadViolations?: Array<{ severity: string; code: string; message: string }>;
    hasBlockingErrors?: boolean;
    requiresOverride?: boolean;
  } | null>(null);
  const [slotOverrideReason, setSlotOverrideReason] = useState('');
  const [savingSlot, setSavingSlot] = useState(false);

  const [undoStack, setUndoStack] = useState<UndoAction[]>([]);
  const [redoStack, setRedoStack] = useState<UndoAction[]>([]);

  // Timing Re-flow state
  const [reflowGroup, setReflowGroup] = useState<'A' | 'B'>('B');
  const [reflowForm, setReflowForm] = useState({
    startTime: '08:00',
    periodDurationMinutes: 60,
    periodsCount: 7,
    morningBreakAfterPeriod: 3,
    morningBreakMinutes: 30,
    lunchAfterPeriod: 5,
    lunchMinutes: 60,
    workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    saturdayEnabled: false,
    saturdayEndTime: '13:30',
  });
  const [reflowImpact, setReflowImpact] = useState<any>(null);
  const [reflowBusy, setReflowBusy] = useState(false);

  useEffect(() => {
    const cfg = reference.timings.find((t) => t.groupName === reflowGroup);
    if (cfg) {
      const teachable = (cfg.slots || []).filter((s) => !s.isBreak);
      setReflowForm({
        startTime: cfg.startTime || '08:00',
        periodDurationMinutes: cfg.periodDurationMinutes || 60,
        periodsCount: teachable.length || 6,
        morningBreakAfterPeriod: reflowGroup === 'A' ? 2 : 3,
        morningBreakMinutes: 30,
        lunchAfterPeriod: reflowGroup === 'A' ? 4 : 5,
        lunchMinutes: 60,
        workingDays: cfg.workingDays || ['MON', 'TUE', 'WED', 'THU', 'FRI'],
        saturdayEnabled: Boolean(cfg.saturdayEnabled),
        saturdayEndTime: cfg.saturdayEndTime || '13:30',
      });
      setReflowImpact(null);
    }
  }, [reflowGroup, reference.timings]);

  const editorFilteredEntries = useMemo(() => {
    if (editorLevel === 'SECTION') return entries.filter((e) => e.sectionId === editSecId && !e.isCancelled);
    if (editorLevel === 'FACULTY') return entries.filter((e) => e.facultyId === editFacId && !e.isCancelled);
    if (editorLevel === 'ROOM') return entries.filter((e) => e.roomId === editRoomId && !e.isCancelled);
    return [];
  }, [entries, editorLevel, editSecId, editFacId, editRoomId]);

  const activeEditorTiming = useMemo(() => {
    if (editorLevel === 'SECTION') {
      const sec = reference.sections.find((s) => s.id === editSecId);
      return reference.timings.find((t) => t.groupName === (sec?.timingGroup || 'B')) || reference.timings[0];
    }
    return reference.timings.find((t) => t.groupName === 'B') || reference.timings[0];
  }, [editorLevel, editSecId, reference.sections, reference.timings]);

  const openEditSlotModal = (entry: TimetableEntry, overrideDay?: string, overrideSlotIdx?: number) => {
    setEditingEntry(entry);
    setSlotForm({
      dayOfWeek: overrideDay || entry.dayOfWeek,
      slotIndex: overrideSlotIdx !== undefined ? overrideSlotIdx : entry.slotIndex,
      roomId: entry.roomId || 0,
      facultyId: entry.facultyId || 0,
      subjectId: entry.subjectId || 0,
      title: entry.title,
      isLocked: entry.isLocked,
      scope: 'SECTION',
    });
    setClashPreview(null);
    setSlotOverrideReason('');
  };

  const runSlotClashCheck = async (customForm = slotForm, entry = editingEntry) => {
    if (!entry) return;
    try {
      const res = await apiFetch<{
        affectedCount: number;
        conflicts: Array<{ severity: string; code: string; message: string }>;
        hardConflicts?: Array<{ severity: string; code: string; message: string }>;
        workloadViolations?: Array<{ severity: string; code: string; message: string }>;
        hasBlockingErrors?: boolean;
        requiresOverride?: boolean;
      }>(
        '/api/builder/edit-slot',
        {
          method: 'POST',
          body: JSON.stringify({
            entryId: entry.id,
            dayOfWeek: customForm.dayOfWeek,
            slotIndex: customForm.slotIndex,
            roomId: customForm.roomId || null,
            facultyId: customForm.facultyId || null,
            subjectId: customForm.subjectId || null,
            title: customForm.title,
            isLocked: customForm.isLocked,
            scope: customForm.scope,
            dryRun: true,
          }),
        }
      );
      setClashPreview({
        checked: true,
        affectedCount: res.affectedCount,
        conflicts: res.conflicts || [],
        hardConflicts: res.hardConflicts || [],
        workloadViolations: res.workloadViolations || [],
        hasBlockingErrors: Boolean(res.hasBlockingErrors),
        requiresOverride: Boolean(res.requiresOverride),
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Clash check failed.');
    }
  };

  const commitSlotEdit = async () => {
    if (!editingEntry) return;
    if (clashPreview?.hasBlockingErrors) {
      toast.error('Cannot save: resolve hard time or room conflicts first.');
      return;
    }
    if (clashPreview?.requiresOverride && slotOverrideReason.trim().length < 5) {
      toast.error('Enter an admin override reason (at least 5 characters) before saving.');
      return;
    }
    setSavingSlot(true);
    try {
      await apiFetch('/api/builder/edit-slot', {
        method: 'POST',
        body: JSON.stringify({
          entryId: editingEntry.id,
          dayOfWeek: slotForm.dayOfWeek,
          slotIndex: slotForm.slotIndex,
          roomId: slotForm.roomId || null,
          facultyId: slotForm.facultyId || null,
          subjectId: slotForm.subjectId || null,
          title: slotForm.title,
          isLocked: slotForm.isLocked,
          scope: slotForm.scope,
          overrideReason: slotOverrideReason.trim() || undefined,
          dryRun: false,
        }),
      });

      setUndoStack((prev) => [
        ...prev.slice(-19),
        {
          entryId: editingEntry.id,
          label: editingEntry.title,
          before: {
            dayOfWeek: editingEntry.dayOfWeek,
            slotIndex: editingEntry.slotIndex,
            roomId: editingEntry.roomId,
            facultyId: editingEntry.facultyId,
            subjectId: editingEntry.subjectId,
            title: editingEntry.title,
            isLocked: editingEntry.isLocked,
          },
          after: {
            dayOfWeek: slotForm.dayOfWeek,
            slotIndex: slotForm.slotIndex,
            roomId: slotForm.roomId || null,
            facultyId: slotForm.facultyId || null,
            subjectId: slotForm.subjectId || null,
            title: slotForm.title,
            isLocked: slotForm.isLocked,
          },
        },
      ]);
      setRedoStack([]);
      toast.success(`Saved slot change (${slotForm.scope.replace('_', ' ')} scope).`);
      setEditingEntry(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save slot edit.');
    } finally {
      setSavingSlot(false);
    }
  };

  const handleUndo = async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    try {
      await apiFetch('/api/builder/edit-slot', {
        method: 'POST',
        body: JSON.stringify({ entryId: last.entryId, ...last.before, scope: 'SECTION', dryRun: false }),
      });
      setUndoStack((prev) => prev.slice(0, -1));
      setRedoStack((prev) => [...prev, last]);
      toast.info(`Undid change to "${last.label}".`);
      onRefresh();
    } catch {
      toast.error('Undo failed.');
    }
  };

  const handleRedo = async () => {
    const next = redoStack[redoStack.length - 1];
    if (!next) return;
    try {
      await apiFetch('/api/builder/edit-slot', {
        method: 'POST',
        body: JSON.stringify({ entryId: next.entryId, ...next.after, scope: 'SECTION', dryRun: false }),
      });
      setRedoStack((prev) => prev.slice(0, -1));
      setUndoStack((prev) => [...prev, next]);
      toast.info(`Redid change to "${next.label}".`);
      onRefresh();
    } catch {
      toast.error('Redo failed.');
    }
  };

  const handleQuickToggleLock = async (entry: TimetableEntry) => {
    try {
      await apiFetch('/api/builder/edit-slot', {
        method: 'POST',
        body: JSON.stringify({ entryId: entry.id, isLocked: !entry.isLocked, scope: 'SECTION', dryRun: false }),
      });
      toast.success(entry.isLocked ? `Unlocked "${entry.title}".` : `Locked "${entry.title}" (protected from regeneration).`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to toggle lock.');
    }
  };

  const runTimingReflow = async (dryRun: boolean) => {
    setReflowBusy(true);
    try {
      const res = await apiFetch<{ impact: any; applied?: boolean }>('/api/builder/reflow-timings', {
        method: 'POST',
        body: JSON.stringify({ groupName: reflowGroup, ...reflowForm, dryRun }),
      });
      setReflowImpact(res.impact);
      if (!dryRun) {
        toast.success(`Re-flowed ${res.impact.entriesReflowed} slots for Group ${reflowGroup}.`);
        onRefresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Timing re-flow failed.');
    } finally {
      setReflowBusy(false);
    }
  };

  // ============================================================================
  // TAB 3: EXAMS & EVENTS SCHEDULER (CIE/CCE, SEE + Hall Seating, Events)
  // ============================================================================
  const [examSubTab, setExamSubTab] = useState<ExamSubTab>('CIE');

  // CIE form
  const [cieForm, setCieForm] = useState({
    departmentId: defaultDeptId,
    semester: 3,
    examType: 'CIE',
    testLabel: 'CIE-1',
    startDate: todayPlus(7),
    endDate: todayPlus(21),
    session: 'MORNING',
    startTime: '09:00',
    durationMinutes: 90,
    gapDays: 1,
    subjectIds: [] as number[],
    blockPriority: [] as string[],
    roomSeatOverrides: {} as Record<string, number>,
    avoidSameSubjectAdjacent: false,
    instructions: '',
  });
  const [ciePreview, setCiePreview] = useState<any>(null);
  const [cieAutofillPreview, setCieAutofillPreview] = useState<ExamAutofillPreviewResponse | null>(null);
  const [cieAutofillBusy, setCieAutofillBusy] = useState(false);
  const [cieBusy, setCieBusy] = useState(false);

  // SEE form
  const [seeForm, setSeeForm] = useState({
    departmentId: defaultDeptId,
    semester: 3,
    testLabel: 'SEE Odd 2026-27',
    startDate: todayPlus(30),
    session: 'MORNING',
    gapDays: 1,
    seatsPerHallCap: 36,
    subjectIds: [] as number[],
    blockPriority: [] as string[],
    roomSeatOverrides: {} as Record<string, number>,
    avoidSameSubjectAdjacent: false,
    instructions: '',
  });
  const [seePreview, setSeePreview] = useState<any>(null);
  const [seeAutofillPreview, setSeeAutofillPreview] = useState<ExamAutofillPreviewResponse | null>(null);
  const [seeAutofillBusy, setSeeAutofillBusy] = useState(false);
  const [seeBusy, setSeeBusy] = useState(false);

  // Seating Plan + Seat Slips modal
  const [seatingModalExam, setSeatingModalExam] = useState<ExamScheduleItem | null>(null);
  const [seatingDetail, setSeatingDetail] = useState<{
    blockSummary: ExamBlockSummaryItem[];
    seatAllocations: ExamSeatAllocationRoom[];
    seatSlips: ExamSeatSlipItem[];
  } | null>(null);
  const [loadingSeatingDetail, setLoadingSeatingDetail] = useState(false);
  const [seatingActionBusy, setSeatingActionBusy] = useState(false);
  const [swapFromRoomId, setSwapFromRoomId] = useState<number | null>(null);
  const [swapToRoomId, setSwapToRoomId] = useState<number>(0);
  const [swapOverrideReason, setSwapOverrideReason] = useState('');
  const [selectedSlipIds, setSelectedSlipIds] = useState<number[]>([]);
  const [moveTargetRoomId, setMoveTargetRoomId] = useState<number>(0);
  const [moveOverrideReason, setMoveOverrideReason] = useState('');

  // Edit Exam modal (PATCH /api/builder/exams/:id with What Changed notifications)
  const [editingExam, setEditingExam] = useState<ExamScheduleItem | null>(null);
  const [editExamForm, setEditExamForm] = useState({
    title: '',
    examDate: '',
    session: 'MORNING',
    startTime: '09:00',
    endTime: '10:30',
    roomId: 0,
    invigilatorFacultyId: 0,
    instructions: '',
    status: 'PUBLISHED',
  });
  const [savingExamEdit, setSavingExamEdit] = useState(false);

  // Event blocker form
  const [eventForm, setEventForm] = useState({
    title: 'VVCE Innovation & AI Symposium',
    description: 'Department technical keynote and project showcase.',
    category: 'COLLEGE_EVENT',
    eventDate: todayPlus(5),
    startTime: '10:30',
    endTime: '12:30',
    departmentId: defaultDeptId,
    roomId: reference.rooms.find((r) => r.roomType === 'SEMINAR_HALL')?.id || reference.rooms[0]?.id || 0,
    sectionIds: [] as number[],
    autoReschedule: true,
  });
  const [eventImpact, setEventImpact] = useState<any>(null);
  const [eventBusy, setEventBusy] = useState(false);

  const cieSubjects = useMemo(
    () => reference.subjects.filter((s) => s.departmentId === cieForm.departmentId && s.semester === cieForm.semester),
    [reference.subjects, cieForm.departmentId, cieForm.semester]
  );

  const seeSubjects = useMemo(
    () => reference.subjects.filter((s) => s.departmentId === seeForm.departmentId && s.semester === seeForm.semester),
    [reference.subjects, seeForm.departmentId, seeForm.semester]
  );

  const openSeatingModal = async (exam: ExamScheduleItem) => {
    setSeatingModalExam(exam);
    setSeatingDetail(null);
    setSelectedSlipIds([]);
    setSwapFromRoomId(null);
    setSwapToRoomId(0);
    setSwapOverrideReason('');
    setMoveOverrideReason('');
    setLoadingSeatingDetail(true);
    try {
      const res = await apiFetch<{
        blockSummary: ExamBlockSummaryItem[];
        seatAllocations: ExamSeatAllocationRoom[];
        seatSlips: ExamSeatSlipItem[];
      }>(`/api/builder/exams/${exam.id}/seating`);
      setSeatingDetail(res);
      setMoveTargetRoomId(res.seatAllocations[0]?.roomId || 0);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load detailed seating plan.');
      setSeatingDetail({
        blockSummary: exam.blockSummary || [],
        seatAllocations: exam.seatAllocations || [],
        seatSlips: [],
      });
    } finally {
      setLoadingSeatingDetail(false);
    }
  };

  const toggleExamRoomLock = async (roomId: number, currentlyLocked: boolean) => {
    if (!seatingModalExam) return;
    setSeatingActionBusy(true);
    try {
      await apiFetch(`/api/exams/${seatingModalExam.id}/lock-room`, {
        method: 'POST',
        body: JSON.stringify({ roomId, locked: !currentlyLocked }),
      });
      toast.success(!currentlyLocked ? 'Room locked — auto-reallocation will preserve it.' : 'Room unlocked.');
      await openSeatingModal(seatingModalExam);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to toggle room lock.');
    } finally {
      setSeatingActionBusy(false);
    }
  };

  const handleSwapExamRoom = async () => {
    if (!seatingModalExam || !swapFromRoomId || !swapToRoomId) return;
    setSeatingActionBusy(true);
    try {
      await apiFetch(`/api/exams/${seatingModalExam.id}/swap-room`, {
        method: 'POST',
        body: JSON.stringify({
          fromRoomId: swapFromRoomId,
          toRoomId: swapToRoomId,
          overrideReason: swapOverrideReason.trim() || undefined,
        }),
      });
      toast.success('Exam room swapped and notifications queued.');
      setSwapFromRoomId(null);
      setSwapToRoomId(0);
      setSwapOverrideReason('');
      await openSeatingModal(seatingModalExam);
      await loadBuilderData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Room swap blocked — enter an override reason (min 5 chars) to force.');
    } finally {
      setSeatingActionBusy(false);
    }
  };

  const handleMoveSelectedStudents = async () => {
    if (!seatingModalExam || !moveTargetRoomId || selectedSlipIds.length === 0) return;
    setSeatingActionBusy(true);
    try {
      await apiFetch(`/api/exams/${seatingModalExam.id}/move-students`, {
        method: 'POST',
        body: JSON.stringify({
          targetRoomId: moveTargetRoomId,
          seatSlipIds: selectedSlipIds,
          overrideReason: moveOverrideReason.trim() || undefined,
        }),
      });
      toast.success(`Moved ${selectedSlipIds.length} student(s) and recalculated seat numbers.`);
      setSelectedSlipIds([]);
      setMoveOverrideReason('');
      await openSeatingModal(seatingModalExam);
      await loadBuilderData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Move blocked — enter an override reason (min 5 chars) to exceed room limit.');
    } finally {
      setSeatingActionBusy(false);
    }
  };

  const handleReallocatePreservingLocks = async () => {
    if (!seatingModalExam) return;
    setSeatingActionBusy(true);
    try {
      await apiFetch(`/api/exams/${seatingModalExam.id}/reallocate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success('Re-allocated unlocked rooms cleanly while preserving locked rooms.');
      await openSeatingModal(seatingModalExam);
      await loadBuilderData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Re-allocation failed.');
    } finally {
      setSeatingActionBusy(false);
    }
  };

  const handleAutoAssignInvigilators = async () => {
    if (!seatingModalExam) return;
    setSeatingActionBusy(true);
    try {
      await apiFetch(`/api/exams/${seatingModalExam.id}/auto-assign-invigilators`, {
        method: 'POST',
        body: JSON.stringify({ preserveLocked: true }),
      });
      toast.success('Balanced clash-free invigilators assigned (excluding faculty on leave).');
      await openSeatingModal(seatingModalExam);
      await loadBuilderData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to auto-assign invigilators.');
    } finally {
      setSeatingActionBusy(false);
    }
  };

  const openEditExamModal = (exam: ExamScheduleItem) => {
    setEditingExam(exam);
    setEditExamForm({
      title: exam.title,
      examDate: exam.examDate,
      session: exam.session || 'MORNING',
      startTime: exam.startTime,
      endTime: exam.endTime,
      roomId: exam.roomId || 0,
      invigilatorFacultyId: exam.invigilatorFacultyId || 0,
      instructions: exam.instructions || '',
      status: exam.status || 'PUBLISHED',
    });
  };

  const saveExamEdit = async () => {
    if (!editingExam) return;
    setSavingExamEdit(true);
    try {
      const res = await apiFetch<{ updated: boolean; whatChanged: string[]; deliverySummary?: { inAppSent: number } }>(
        `/api/builder/exams/${editingExam.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...editExamForm,
            roomId: editExamForm.roomId || null,
            invigilatorFacultyId: editExamForm.invigilatorFacultyId || null,
          }),
        }
      );
      const notifyInfo =
        res.deliverySummary && res.deliverySummary.inAppSent > 0
          ? ` Notified ${res.deliverySummary.inAppSent} recipient(s).`
          : '';
      toast.success(
        res.whatChanged?.length
          ? `Updated exam (${res.whatChanged.length} change(s)).${notifyInfo}`
          : 'Saved exam details.'
      );
      setEditingExam(null);
      await loadBuilderData();
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update exam.');
    } finally {
      setSavingExamEdit(false);
    }
  };

  const runAutofillPreview = async (
    mode: 'CIE' | 'SEE',
    extraOpts?: {
      minSeatsPerRoom?: number;
      maxSeatsPerRoom?: number;
      invigilatorsPerRoom?: number;
      includeLabs?: boolean;
    }
  ) => {
    if (mode === 'CIE') setCieAutofillBusy(true);
    else setSeeAutofillBusy(true);
    try {
      const payload =
        mode === 'CIE'
          ? {
              departmentId: cieForm.departmentId,
              semester: cieForm.semester,
              examType: cieForm.examType,
              examDate: cieForm.startDate,
              startTime: cieForm.startTime,
              durationMinutes: cieForm.durationMinutes,
              subjectId: cieForm.subjectIds[0] || cieSubjects[0]?.id || null,
              blockPriority: cieForm.blockPriority,
              roomSeatOverrides: cieForm.roomSeatOverrides,
              avoidSameSubjectAdjacent: cieForm.avoidSameSubjectAdjacent,
              ...extraOpts,
            }
          : {
              departmentId: seeForm.departmentId,
              semester: seeForm.semester,
              examType: 'SEE',
              examDate: seeForm.startDate,
              startTime: seeForm.session === 'AFTERNOON' ? '14:00' : '09:30',
              endTime: seeForm.session === 'AFTERNOON' ? '17:00' : '12:30',
              subjectId: seeForm.subjectIds[0] || seeSubjects[0]?.id || null,
              blockPriority: seeForm.blockPriority,
              roomSeatOverrides: seeForm.roomSeatOverrides,
              seatsPerHallCap: seeForm.seatsPerHallCap,
              avoidSameSubjectAdjacent: seeForm.avoidSameSubjectAdjacent,
              ...extraOpts,
            };

      const res = await apiFetch<ExamAutofillPreviewResponse>('/api/builder/exams/autofill-preview', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (mode === 'CIE') setCieAutofillPreview(res);
      else setSeeAutofillPreview(res);

      if (res.warning) {
        toast.error(res.warning);
      } else {
        toast.success(`Auto-filled ${res.totalAllocated} student seat(s) across ${res.seatAllocations.length} room(s).`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Auto-fill seating preview failed.');
    } finally {
      if (mode === 'CIE') setCieAutofillBusy(false);
      else setSeeAutofillBusy(false);
    }
  };

  const runCieAction = async (dryRun: boolean) => {
    setCieBusy(true);
    try {
      const res = await apiFetch<any>('/api/builder/exams/generate-cie', {
        method: 'POST',
        body: JSON.stringify({ ...cieForm, dryRun }),
      });
      setCiePreview(res);
      if (!dryRun) {
        const sentCount = res.deliverySummary?.inAppSent ?? 0;
        toast.success(
          `Published ${res.count} ${cieForm.examType} exam slot(s) with seating plans & notified ${sentCount} recipient(s).`
        );
        await loadBuilderData();
        onRefresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'CIE generation failed.');
    } finally {
      setCieBusy(false);
    }
  };

  const runSeeAction = async (dryRun: boolean) => {
    setSeeBusy(true);
    try {
      const res = await apiFetch<any>('/api/builder/exams/generate-see', {
        method: 'POST',
        body: JSON.stringify({ ...seeForm, dryRun }),
      });
      setSeePreview(res);
      if (!dryRun) {
        const sentCount = res.deliverySummary?.inAppSent ?? 0;
        toast.success(
          `Published SEE Date Sheet (${res.count} papers) with seating plans, seat slips & notified ${sentCount} recipient(s).`
        );
        await loadBuilderData();
        onRefresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'SEE Date Sheet generation failed.');
    } finally {
      setSeeBusy(false);
    }
  };

  const exportSeeDateSheetExcel = async (rows: any[], label: string) => {
    const dateSheetData: SheetData = [
      [
        { value: 'Date', fontWeight: 'bold' as const },
        { value: 'Day', fontWeight: 'bold' as const },
        { value: 'Session', fontWeight: 'bold' as const },
        { value: 'Time', fontWeight: 'bold' as const },
        { value: 'Subject Code', fontWeight: 'bold' as const },
        { value: 'Subject Name', fontWeight: 'bold' as const },
        { value: 'Exam Halls', fontWeight: 'bold' as const },
      ],
      ...rows.map((r) => [
        { type: String, value: r.examDate },
        { type: String, value: r.dayOfWeek || '' },
        { type: String, value: r.session },
        { type: String, value: `${r.startTime}-${r.endTime}` },
        { type: String, value: r.subjectCode || '' },
        { type: String, value: r.subjectName || r.title },
        { type: String, value: (r.seatAllocations || []).map((s: any) => s.roomNumber).join(', ') },
      ]),
    ];

    const seatingRows: SheetData = [
      [
        { value: 'Exam Date', fontWeight: 'bold' as const },
        { value: 'Subject', fontWeight: 'bold' as const },
        { value: 'Hall / Room', fontWeight: 'bold' as const },
        { value: 'Building', fontWeight: 'bold' as const },
        { value: 'Allocated Seats', fontWeight: 'bold' as const },
        { value: 'Hall Capacity', fontWeight: 'bold' as const },
        { value: 'Sections Seated', fontWeight: 'bold' as const },
        { value: 'Invigilator', fontWeight: 'bold' as const },
      ],
      ...rows.flatMap((r) =>
        (r.seatAllocations || []).map((sa: any) => [
          { type: String, value: r.examDate },
          { type: String, value: `${r.subjectCode || ''} ${r.subjectName || r.title}`.trim() },
          { type: String, value: sa.roomNumber },
          { type: String, value: sa.building },
          { type: Number, value: Number(sa.allocatedSeats) },
          { type: Number, value: Number(sa.capacity) },
          { type: String, value: (sa.sections || []).join(', ') },
          { type: String, value: sa.invigilatorName },
        ])
      ),
    ];

    await writeXlsxFile([
      { data: dateSheetData, sheet: 'SEE Date Sheet' },
      { data: seatingRows, sheet: 'Hall-Wise Seating' },
    ]).toFile(`vvce_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_datesheet.xlsx`);
    toast.success('Exported SEE Date Sheet & Hall-Wise Seating workbook.');
  };

  const runEventAction = async (dryRun: boolean) => {
    setEventBusy(true);
    try {
      const res = await apiFetch<any>('/api/builder/events/schedule', {
        method: 'POST',
        body: JSON.stringify({ ...eventForm, dryRun }),
      });
      setEventImpact(res);
      if (!dryRun) {
        toast.success(`Scheduled "${eventForm.title}" on timetable (${res.affectedCount} affected class(es)).`);
        await loadBuilderData();
        onRefresh();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Event scheduling failed.');
    } finally {
      setEventBusy(false);
    }
  };

  const deleteExamSchedule = async (id: number) => {
    try {
      await apiFetch(`/api/builder/exams/${id}`, { method: 'DELETE' });
      toast.success('Removed exam/event schedule from timetable.');
      await loadBuilderData();
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete schedule.');
    }
  };

  // ============================================================================
  // TAB 4: SYLLABUS COMPLETION MARKING
  // ============================================================================
  const toggleModuleComplete = async (modId: number, currentlyDone: boolean) => {
    try {
      await apiFetch(`/api/syllabus/modules/${modId}/progress`, {
        method: 'PATCH',
        body: JSON.stringify({ completed: !currentlyDone }),
      });
      toast.success(!currentlyDone ? 'Marked module as completed.' : 'Reset module completion.');
      await loadBuilderData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update progress.');
    }
  };

  const activePreviewSection = previewData?.sections.find((s) => s.sectionId === activePreviewSecId) || previewData?.sections[0] || null;
  const activePreviewTiming =
    reference.timings.find((t) => t.groupName === (activePreviewSection?.timingGroup || 'B')) || reference.timings[0];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            VVCE Academic Planning Suite
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Timetable Builder & Syllabus Allotment Planner
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Upload syllabus allotments, auto-assign conflict-free timetables across every section of a semester, customize at 5 levels, and schedule CIE/SEE exams & events.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDownloadModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Download Timetable
          </button>
          <AnimatedTabs
            layoutId="vvce-builder-main-tabs"
            active={mainTab}
            onChange={setMainTab}
            tabs={[
              { id: 'WIZARD', label: 'Builder Wizard' },
              { id: 'AI_ASSISTANT', label: 'AI Assistant' },
              { id: 'EDITOR', label: '5-Level Editor' },
              { id: 'EXAMS', label: 'Exams & Events' },
              { id: 'SYLLABUS', label: 'Syllabus Progress' },
            ]}
          />
        </div>
      </div>

      {/* =====================================================================
          TAB: AI TIMETABLE ASSISTANT (ADMIN-ONLY CHAT + DETERMINISTIC SCHEDULER)
      ===================================================================== */}
      {mainTab === 'AI_ASSISTANT' && (
        <AITimetableAssistant
          user={user}
          reference={reference}
          onRefresh={() => {
            loadBuilderData();
            onRefresh();
          }}
          onSwitchToManual={(targetTab) => setMainTab(targetTab)}
        />
      )}

      {/* =====================================================================
          TAB 1: BUILDER WIZARD
      ===================================================================== */}
      {mainTab === 'WIZARD' && (
        <div className="space-y-5">
          {/* 5-Step Progress Indicator */}
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                { step: 1, title: '1. Upload Allotment' },
                { step: 2, title: '2. Validate' },
                { step: 3, title: '3. Generate' },
                { step: 4, title: '4. Preview & Edit' },
                { step: 5, title: '5. Publish' },
              ].map((s) => {
                const active = wizardStep === s.step;
                const done = wizardStep > s.step;
                return (
                  <button
                    key={s.step}
                    type="button"
                    onClick={() => {
                      if (s.step <= 3 || previewData) setWizardStep(s.step as 1 | 2 | 3 | 4 | 5);
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold text-left border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-600 dark:border-amber-600'
                        : done
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {s.title}
                  </button>
                );
              })}
            </div>
          </div>

          {/* STEP 1: UPLOAD ALLOTMENT */}
          {wizardStep === 1 && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Step 1 — Upload Syllabus Allotment (Excel / CSV)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sheet 1: Department, Semester, Subject Code, Subject Name, Faculty, Module No, Module Title, Hours Allotted, Class Type. Optional Sheet 2: Total Hours, Hours per week, Section(s), Lab batches, Exam Windows.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => downloadSyllabusTemplate('xlsx')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Excel Template
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadSyllabusTemplate('csv')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    CSV Template
                  </button>
                </div>
              </div>

              <label className="block border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center cursor-pointer hover:border-[#0F294A] dark:hover:border-amber-500 transition-colors">
                <Upload className="w-7 h-7 text-slate-400 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {validating ? 'Validating syllabus allotment rows...' : 'Drop Syllabus Allotment .xlsx or .csv here'}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Checks unknown subjects/faculty, missing hours, module-hour sum mismatches, and duplicate module numbers.
                </p>
                <input type="file" accept=".xlsx,.csv" onChange={handleUploadAllotmentFile} className="hidden" />
              </label>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  Already have saved syllabus allotments in VVCE SmartCampus?{' '}
                  <strong className="text-slate-900 dark:text-white">{allotments.length} subject allotment(s)</strong> are ready in the database (including CSE-AIML Sem 3).
                </div>
                <PressableButton
                  type="button"
                  onClick={() => setWizardStep(3)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Use Saved DB Allotment & Skip to Generate
                </PressableButton>
              </div>
            </div>
          )}

          {/* STEP 2: VALIDATE UPLOAD */}
          {wizardStep === 2 && validationResult && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Step 2 — Validation Preview ({uploadFileName})
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {validationResult.validRowCount} of {validationResult.totalRows} module rows valid ·{' '}
                    {validationResult.errors.length} error(s) · {validationResult.warnings.length} warning(s)
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setWizardStep(1)}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    Re-upload File
                  </button>
                  <PressableButton
                    type="button"
                    disabled={importing || validationResult.validRowCount === 0}
                    onClick={commitUploadedAllotment}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {importing ? 'Saving...' : `Save ${validationResult.validRowCount} Valid Rows & Continue`}
                  </PressableButton>
                </div>
              </div>

              {validationResult.errors.length > 0 && (
                <div className="p-4 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/35 space-y-1.5">
                  <div className="text-xs font-bold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4" />
                    Validation Errors ({validationResult.errors.length})
                  </div>
                  <ul className="text-xs text-rose-700 dark:text-rose-300 list-disc pl-5 space-y-0.5">
                    {validationResult.errors.slice(0, 12).map((er, i) => (
                      <li key={i}>
                        Row {er.row} [{er.field}]: {er.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {validationResult.warnings.length > 0 && (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 space-y-1.5">
                  <div className="text-xs font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    Warnings ({validationResult.warnings.length})
                  </div>
                  <ul className="text-xs text-amber-800 dark:text-amber-300 list-disc pl-5 space-y-0.5">
                    {validationResult.warnings.slice(0, 10).map((w, i) => (
                      <li key={i}>
                        {w.row > 0 ? `Row ${w.row} ` : ''}[{w.field}]: {w.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {validationResult.subjectsSummary.length > 0 && (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="p-3 font-semibold text-slate-600 dark:text-slate-300">Subject</th>
                        <th className="p-3 font-semibold text-slate-600 dark:text-slate-300">Dept / Sem</th>
                        <th className="p-3 font-semibold text-slate-600 dark:text-slate-300">Faculty</th>
                        <th className="p-3 font-semibold text-slate-600 dark:text-slate-300">Modules</th>
                        <th className="p-3 font-semibold text-slate-600 dark:text-slate-300">Module Sum / Total</th>
                        <th className="p-3 font-semibold text-slate-600 dark:text-slate-300">Weekly Hrs</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {validationResult.subjectsSummary.map((s) => (
                        <tr key={s.subjectCode}>
                          <td className="p-3 font-semibold text-slate-900 dark:text-white">
                            {s.subjectCode} · {s.subjectName}
                          </td>
                          <td className="p-3 text-slate-600 dark:text-slate-400">
                            {s.departmentCode} · Sem {s.semester}
                          </td>
                          <td className="p-3 text-slate-700 dark:text-slate-300">{s.facultyName}</td>
                          <td className="p-3 font-mono">{s.moduleCount}</td>
                          <td className="p-3 font-mono">
                            <span className={s.hoursMatch ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-amber-700 dark:text-amber-400 font-semibold'}>
                              {s.moduleHoursSum} / {s.totalHours} hrs
                            </span>
                          </td>
                          <td className="p-3 font-mono">{s.weeklyHours} hrs/wk</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* STEP 3: CONFIGURE & GENERATE SEMESTER TIMETABLE */}
          {wizardStep === 3 && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Step 3 — Auto-Assign Timetable to All Sections of Semester
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Converts allotted lecture, continuous 2–3 period lab blocks, and tutorial hours across every active section (A, B, C...) & lab batch (B1/B2), honoring faculty caps, room capacities, Group A/B timings, breaks, and Academic Calendar holidays.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Department {isDeptScoped ? '(Scoped to your dept)' : ''}
                  </label>
                  <select
                    value={genDeptId}
                    disabled={isDeptScoped}
                    onChange={(e) => setGenDeptId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  >
                    {isTopAdmin && <option value="ALL">All Active Departments</option>}
                    {scopedDepartments.map((d) => (
                      <option key={d.id} value={String(d.id)}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Semester
                  </label>
                  <select
                    value={genSemester}
                    onChange={(e) => setGenSemester(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                      <option key={s} value={s}>
                        Semester {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-end">
                  <label className="flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 w-full cursor-pointer">
                    <input
                      type="checkbox"
                      checked={preserveLocked}
                      onChange={(e) => setPreserveLocked(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Preserve Locked Slots during regeneration
                    </span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-xs text-slate-500">
                  Target sections:{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {reference.sections
                      .filter(
                        (s) =>
                          s.active &&
                          s.semester === genSemester &&
                          (genDeptId === 'ALL' ? true : s.departmentId === Number(genDeptId))
                      )
                      .map((s) => {
                        const d = reference.departments.find((x) => x.id === s.departmentId);
                        return `${d?.code || ''} Sem ${s.semester}-${s.name}`;
                      })
                      .join(', ') || 'None for this filter'}
                  </strong>
                </div>

                <PressableButton
                  type="button"
                  disabled={generating}
                  onClick={() => runSemesterGeneration('PREVIEW', genSeed)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  {generating ? 'Generating Multi-Section Timetable...' : 'Generate Timetable from Allotment'}
                </PressableButton>
              </div>
            </div>
          )}

          {/* STEP 4 & 5: PREVIEW, REGENERATE WITH DIFFERENT SEED, DRAFT OR PUBLISH */}
          {(wizardStep === 4 || wizardStep === 5) && previewData && (
            <div className="space-y-5">
              {publishedBanner && (
                <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 flex items-center gap-3 text-sm text-emerald-900 dark:text-emerald-200">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span>{publishedBanner}</span>
                </div>
              )}

              {/* Metrics Strip */}
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Sections Covered</div>
                  <div className="text-2xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                    {previewData.summary.sectionsCount}
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Placed / Required</div>
                  <div className="text-2xl font-bold font-mono text-emerald-700 dark:text-emerald-400 mt-1">
                    {previewData.summary.totalScheduledHours}/{previewData.summary.totalRequiredHours}h
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Unplaced Items</div>
                  <div className={`text-2xl font-bold font-mono mt-1 ${previewData.summary.totalUnplaced > 0 ? 'text-amber-600' : 'text-slate-900 dark:text-white'}`}>
                    {previewData.summary.totalUnplaced}
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Hard Clashes</div>
                  <div className={`text-2xl font-bold font-mono mt-1 ${previewData.summary.totalClashes > 0 ? 'text-rose-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {previewData.summary.totalClashes}
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">Quality · Seed</div>
                  <div className="text-2xl font-bold font-mono text-[#0F294A] dark:text-amber-400 mt-1">
                    {previewData.summary.avgQualityScore}% <span className="text-xs text-slate-500">#{previewData.seed}</span>
                  </div>
                </div>
              </div>

              {/* Action Bar */}
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  {previewData.sections.map((sec) => (
                    <button
                      key={sec.sectionId}
                      type="button"
                      onClick={() => setActivePreviewSecId(sec.sectionId)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        activePreviewSection?.sectionId === sec.sectionId
                          ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {sec.sectionLabel} ({sec.scheduledHours}/{sec.requiredHours}h)
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => runSemesterGeneration('PREVIEW', genSeed + 1)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
                    Regenerate (Seed #{genSeed + 1})
                  </button>
                  <button
                    type="button"
                    onClick={exportPreviewToExcel}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Excel
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    PDF / Print
                  </button>
                  <button
                    type="button"
                    disabled={publishing}
                    onClick={() => runSemesterGeneration('DRAFT', genSeed)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-xs font-semibold text-amber-800 dark:text-amber-300 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save as Draft
                  </button>
                  <PressableButton
                    type="button"
                    disabled={publishing}
                    onClick={() => runSemesterGeneration('PUBLISH', genSeed)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {publishing ? 'Publishing...' : 'Publish to All Sections'}
                  </PressableButton>
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewData(null);
                      setWizardStep(3);
                    }}
                    className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>

              {/* Optional Release Summary Note */}
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  Version Change Summary:
                </label>
                <input
                  type="text"
                  value={publishSummaryNote}
                  onChange={(e) => setPublishSummaryNote(e.target.value)}
                  placeholder="Optional note saved in Timetable Versions & Audit Log..."
                  className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                />
              </div>

              {/* Section-Wise Weekly Grid Preview */}
              {activePreviewSection && activePreviewTiming && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {activePreviewSection.sectionLabel} · Timing Group {activePreviewSection.timingGroup} ({activePreviewSection.studentCount} students)
                    </div>
                    <div className="text-xs text-slate-500">
                      Quality Score: <strong className="font-mono text-slate-900 dark:text-white">{activePreviewSection.qualityScore}/100</strong>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse min-w-[780px]">
                      <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs">
                        <tr>
                          <th className="p-3 font-semibold text-slate-600 dark:text-slate-300 w-28">Time</th>
                          {DAYS.map((d) => (
                            <th key={d} className="p-3 font-semibold text-slate-600 dark:text-slate-300">
                              {d}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                        {activePreviewTiming.slots.map((slot) => {
                          if (slot.isBreak) {
                            return (
                              <tr key={slot.index} className="bg-amber-50/50 dark:bg-amber-950/20">
                                <td className="p-2.5 font-mono text-[11px] text-amber-800 dark:text-amber-300 font-semibold">
                                  {slot.startTime}–{slot.endTime}
                                </td>
                                <td colSpan={DAYS.length} className="p-2.5 text-center font-semibold text-amber-800 dark:text-amber-300 uppercase tracking-wider text-[11px]">
                                  {slot.label}
                                </td>
                              </tr>
                            );
                          }
                          return (
                            <tr key={slot.index}>
                              <td className="p-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-400 align-top">
                                <div className="font-semibold text-slate-900 dark:text-white">{slot.label}</div>
                                <div>
                                  {slot.startTime}–{slot.endTime}
                                </div>
                              </td>
                              {DAYS.map((day) => {
                                const cellEntries = activePreviewSection.entries.filter(
                                  (e) =>
                                    e.dayOfWeek === day &&
                                    slot.index >= e.slotIndex &&
                                    slot.index < e.slotIndex + (e.durationSlots || 1)
                                );
                                return (
                                  <td key={day} className="p-1.5 align-top border-l border-slate-100 dark:border-slate-800/80">
                                    {cellEntries.length === 0 ? (
                                      <div className="h-14 rounded-lg border border-dashed border-slate-200 dark:border-slate-800/80 flex items-center justify-center text-[10px] text-slate-400">
                                        Free
                                      </div>
                                    ) : (
                                      <div className="space-y-1">
                                        {cellEntries.map((ce, idx) => (
                                          <div
                                            key={idx}
                                            className={`p-2 rounded-lg border text-[11px] ${COLOR_BY_TYPE[ce.entryType] || COLOR_BY_TYPE.LECTURE}`}
                                          >
                                            <div className="font-semibold text-slate-900 dark:text-white leading-tight truncate">
                                              {ce.subjectCode ? `${ce.subjectCode} · ` : ''}
                                              {ce.title}
                                            </div>
                                            <div className="text-[10px] text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                                              {ce.facultyName} · {ce.roomNumber}
                                              {ce.labBatch ? ` · ${ce.labBatch}` : ''}
                                            </div>
                                          </div>
                                        ))}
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
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 2: 5-LEVEL CUSTOM EDITOR (Section / Faculty / Room / Timings + Scope + Undo/Redo)
      ===================================================================== */}
      {mainTab === 'EDITOR' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'SECTION', label: '1. Student / Section View' },
                  { id: 'FACULTY', label: '2. Faculty View' },
                  { id: 'ROOM', label: '3. Class / Room View' },
                  ...(isTopAdmin ? [{ id: 'TIMINGS', label: '4. Class Time Settings' }] : []),
                ] as Array<{ id: EditorLevel; label: string }>
              ).map((lvl) => (
                <button
                  key={lvl.id}
                  type="button"
                  onClick={() => setEditorLevel(lvl.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    editorLevel === lvl.id
                      ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {lvl.label}
                </button>
              ))}
            </div>

            {editorLevel !== 'TIMINGS' && (
              <div className="flex items-center gap-2 flex-wrap">
                {editorLevel === 'SECTION' && (
                  <select
                    value={editSecId}
                    onChange={(e) => setEditSecId(Number(e.target.value))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                  >
                    {scopedSections.map((s) => {
                      const d = reference.departments.find((x) => x.id === s.departmentId);
                      return (
                        <option key={s.id} value={s.id}>
                          {d?.code} Sem {s.semester}-{s.name} (Group {s.timingGroup})
                        </option>
                      );
                    })}
                  </select>
                )}
                {editorLevel === 'FACULTY' && (
                  <select
                    value={editFacId}
                    onChange={(e) => setEditFacId(Number(e.target.value))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                  >
                    {scopedFaculty.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.fullName} ({f.facultyCode})
                      </option>
                    ))}
                  </select>
                )}
                {editorLevel === 'ROOM' && (
                  <select
                    value={editRoomId}
                    onChange={(e) => setEditRoomId(Number(e.target.value))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white"
                  >
                    {scopedRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.roomNumber} — {r.building} ({r.roomType.replace('_', ' ')})
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                  title="Undo last slot edit"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  Undo
                </button>
                <button
                  type="button"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                  title="Redo slot edit"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  Redo
                </button>
              </div>
            )}
          </div>

          {editorLevel !== 'TIMINGS' && activeEditorTiming && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
                <span>
                  Drag any class card onto another slot or click a card to edit room, faculty, subject, Lock Slot, and Apply-to-Scope (Section / Semester / All Departments).
                </span>
                <span className="font-mono">{editorFilteredEntries.length} slot(s)</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[780px]">
                  <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs">
                    <tr>
                      <th className="p-3 font-semibold text-slate-600 dark:text-slate-300 w-28">Period</th>
                      {DAYS.map((d) => (
                        <th key={d} className="p-3 font-semibold text-slate-600 dark:text-slate-300">
                          {d}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {activeEditorTiming.slots.map((slot) => {
                      if (slot.isBreak) {
                        return (
                          <tr key={slot.index} className="bg-amber-50/50 dark:bg-amber-950/20">
                            <td className="p-2.5 font-mono text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                              {slot.startTime}–{slot.endTime}
                            </td>
                            <td colSpan={DAYS.length} className="p-2.5 text-center font-semibold text-[11px] uppercase tracking-wider text-amber-800 dark:text-amber-300">
                              {slot.label}
                            </td>
                          </tr>
                        );
                      }

                      return (
                        <tr key={slot.index}>
                          <td className="p-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-400 align-top">
                            <div className="font-semibold text-slate-900 dark:text-white">{slot.label}</div>
                            <div>
                              {slot.startTime}–{slot.endTime}
                            </div>
                          </td>
                          {DAYS.map((day) => {
                            const cellEntries = editorFilteredEntries.filter(
                              (e) =>
                                e.dayOfWeek === day &&
                                slot.index >= e.slotIndex &&
                                slot.index < e.slotIndex + (e.durationSlots || 1)
                            );
                            return (
                              <td
                                key={day}
                                onDragOver={(ev) => ev.preventDefault()}
                                onDrop={() => {
                                  if (!dragEntryId) return;
                                  const dragged = entries.find((x) => x.id === dragEntryId);
                                  setDragEntryId(null);
                                  if (dragged) openEditSlotModal(dragged, day, slot.index);
                                }}
                                className="p-1.5 align-top border-l border-slate-100 dark:border-slate-800/80 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                              >
                                {cellEntries.length === 0 ? (
                                  <div className="h-14 rounded-lg border border-dashed border-slate-200 dark:border-slate-800 flex items-center justify-center text-[10px] text-slate-400">
                                    Drop here
                                  </div>
                                ) : (
                                  <div className="space-y-1">
                                    {cellEntries.map((ce) => (
                                      <div
                                        key={ce.id}
                                        draggable
                                        onDragStart={() => setDragEntryId(ce.id)}
                                        onClick={() => openEditSlotModal(ce)}
                                        className={`p-2 rounded-lg border text-[11px] cursor-pointer transition-transform hover:-translate-y-0.5 ${
                                          COLOR_BY_TYPE[ce.entryType] || COLOR_BY_TYPE.LECTURE
                                        }`}
                                      >
                                        <div className="flex items-start justify-between gap-1">
                                          <div className="font-semibold text-slate-900 dark:text-white leading-tight truncate">
                                            {ce.title}
                                          </div>
                                          <button
                                            type="button"
                                            onClick={(ev) => {
                                              ev.stopPropagation();
                                              handleQuickToggleLock(ce);
                                            }}
                                            title={ce.isLocked ? 'Unlock slot' : 'Lock slot'}
                                            className="p-0.5 text-slate-500 hover:text-[#0F294A] dark:hover:text-amber-400 shrink-0 cursor-pointer"
                                          >
                                            {ce.isLocked ? <Lock className="w-3 h-3 text-amber-600" /> : <Unlock className="w-3 h-3" />}
                                          </button>
                                        </div>
                                        <div className="text-[10px] text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                                          {ce.facultyName} · {ce.roomNumber}
                                          {ce.specificDate ? ` · ${ce.specificDate}` : ''}
                                        </div>
                                      </div>
                                    ))}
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

          {/* LEVEL 4: CLASS TIME SETTINGS & RE-FLOW */}
          {editorLevel === 'TIMINGS' && isTopAdmin && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Class Time Settings & Automatic Timetable Re-Flow
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Adjust Group A or Group B period timings, breaks, lunch, period count, and working days. Preview the exact impact before re-flowing live timetables.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {(['A', 'B'] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setReflowGroup(g)}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        reflowGroup === g
                          ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      Timing Group {g}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Start Time</label>
                  <input
                    type="time"
                    value={reflowForm.startTime}
                    onChange={(e) => setReflowForm({ ...reflowForm, startTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Period Duration (min)</label>
                  <input
                    type="number"
                    min={30}
                    max={90}
                    value={reflowForm.periodDurationMinutes}
                    onChange={(e) => setReflowForm({ ...reflowForm, periodDurationMinutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Periods / Day</label>
                  <input
                    type="number"
                    min={4}
                    max={9}
                    value={reflowForm.periodsCount}
                    onChange={(e) => setReflowForm({ ...reflowForm, periodsCount: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Saturday End Time</label>
                  <input
                    type="time"
                    value={reflowForm.saturdayEndTime}
                    onChange={(e) => setReflowForm({ ...reflowForm, saturdayEndTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Morning Break After Period #</label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={reflowForm.morningBreakAfterPeriod}
                    onChange={(e) => setReflowForm({ ...reflowForm, morningBreakAfterPeriod: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Morning Break (min)</label>
                  <input
                    type="number"
                    min={10}
                    max={60}
                    value={reflowForm.morningBreakMinutes}
                    onChange={(e) => setReflowForm({ ...reflowForm, morningBreakMinutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Lunch After Period #</label>
                  <input
                    type="number"
                    min={2}
                    max={7}
                    value={reflowForm.lunchAfterPeriod}
                    onChange={(e) => setReflowForm({ ...reflowForm, lunchAfterPeriod: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Lunch Duration (min)</label>
                  <input
                    type="number"
                    min={30}
                    max={90}
                    value={reflowForm.lunchMinutes}
                    onChange={(e) => setReflowForm({ ...reflowForm, lunchMinutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Working Days (Mon–Fri):</span>
                  {(['MON', 'TUE', 'WED', 'THU', 'FRI'] as const).map((d) => {
                    const checked = reflowForm.workingDays.includes(d);
                    return (
                      <label key={d} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...reflowForm.workingDays, d]
                              : reflowForm.workingDays.filter((x) => x !== d);
                            setReflowForm({ ...reflowForm, workingDays: next, saturdayEnabled: next.includes('SAT') });
                          }}
                        />
                        {d}
                      </label>
                    );
                  })}
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reflowForm.saturdayEnabled && reflowForm.workingDays.includes('SAT')}
                    onChange={(e) => {
                      const withoutSat = reflowForm.workingDays.filter((x) => x !== 'SAT');
                      const next = e.target.checked ? [...withoutSat, 'SAT'] : withoutSat;
                      setReflowForm({ ...reflowForm, workingDays: next, saturdayEnabled: e.target.checked });
                    }}
                  />
                  <span>
                    <strong>Advanced (Off by default):</strong> Include regular Saturday classes
                  </span>
                </label>
              </div>

              <div className="flex items-center gap-3">
                <PressableButton
                  type="button"
                  disabled={reflowBusy}
                  onClick={() => runTimingReflow(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] text-white dark:bg-amber-600 text-xs font-semibold cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  Analyze Impact Before Re-Flow
                </PressableButton>
              </div>

              {reflowImpact && (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-3">
                  <div className="text-xs font-bold text-amber-900 dark:text-amber-300">
                    Impact Analysis — Group {reflowImpact.groupName} ({reflowImpact.startTime} to {reflowImpact.endTime})
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      Sections Affected: <strong className="font-mono">{reflowImpact.sectionsAffected}</strong>
                    </div>
                    <div>
                      Students Affected: <strong className="font-mono">{reflowImpact.studentsAffected}</strong>
                    </div>
                    <div>
                      Slots Re-flowed: <strong className="font-mono text-emerald-700 dark:text-emerald-400">{reflowImpact.entriesReflowed}</strong>
                    </div>
                    <div>
                      Displaced Slots: <strong className="font-mono text-rose-600">{reflowImpact.displacedEntries}</strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <PressableButton
                      type="button"
                      disabled={reflowBusy}
                      onClick={() => runTimingReflow(false)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Confirm & Apply Timing Re-Flow
                    </PressableButton>
                    <button
                      type="button"
                      onClick={() => setReflowImpact(null)}
                      className="px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 3: EXAMS & EVENTS SCHEDULER
      ===================================================================== */}
      {mainTab === 'EXAMS' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'CIE', label: 'CIE / CCE & Class Tests' },
                  { id: 'SEE', label: 'SEE Date Sheet & Seating' },
                  { id: 'EVENT', label: 'Event Timetable Blocker' },
                  { id: 'LIST', label: `Published Schedules (${exams.length})` },
                  { id: 'DELIVERY', label: 'Notification Delivery Log' },
                ] as Array<{ id: ExamSubTab; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setExamSubTab(t.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                    examSubTab === t.id
                      ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* SUB-TAB 1: CIE / CCE & CLASS TESTS */}
          {examSubTab === 'CIE' && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  CIE / CCE & Class Test Auto-Scheduler
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Automatically generates clash-free exam slots for ALL sections of a semester while skipping Sundays and Academic Calendar holidays.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Department</label>
                  <select
                    value={cieForm.departmentId}
                    disabled={isDeptScoped}
                    onChange={(e) => setCieForm({ ...cieForm, departmentId: Number(e.target.value), subjectIds: [] })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    {scopedDepartments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Semester</label>
                  <select
                    value={cieForm.semester}
                    onChange={(e) => setCieForm({ ...cieForm, semester: Number(e.target.value), subjectIds: [] })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                      <option key={s} value={s}>
                        Semester {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Assessment Type</label>
                  <select
                    value={cieForm.examType}
                    onChange={(e) => setCieForm({ ...cieForm, examType: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    <option value="CIE">CIE (Internal Assessment)</option>
                    <option value="CCE">CCE (Continuous Evaluation)</option>
                    <option value="CLASS_TEST">Class Test</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Test Label</label>
                  <input
                    type="text"
                    value={cieForm.testLabel}
                    onChange={(e) => setCieForm({ ...cieForm, testLabel: e.target.value })}
                    placeholder="CIE-1 / CIE-2 / CIE-3"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Start Date</label>
                  <input
                    type="date"
                    value={cieForm.startDate}
                    onChange={(e) => setCieForm({ ...cieForm, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Start Time</label>
                  <input
                    type="time"
                    value={cieForm.startTime}
                    onChange={(e) => setCieForm({ ...cieForm, startTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Duration (mins)</label>
                  <input
                    type="number"
                    min={30}
                    max={180}
                    value={cieForm.durationMinutes}
                    onChange={(e) => setCieForm({ ...cieForm, durationMinutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Gap Days Between Papers</label>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={cieForm.gapDays}
                    onChange={(e) => setCieForm({ ...cieForm, gapDays: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  Subjects ({cieForm.subjectIds.length === 0 ? `All ${cieSubjects.length} subjects` : `${cieForm.subjectIds.length} selected`}):
                </div>
                <div className="flex flex-wrap gap-2">
                  {cieSubjects.map((s) => {
                    const checked = cieForm.subjectIds.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                          checked
                            ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-600 dark:border-amber-600'
                            : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...cieForm.subjectIds, s.id]
                              : cieForm.subjectIds.filter((id) => id !== s.id);
                            setCieForm({ ...cieForm, subjectIds: next });
                          }}
                          className="hidden"
                        />
                        <span className="font-mono">{s.code}</span>
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <ExamRoomAllocationPanel
                rooms={reference.rooms}
                departments={scopedDepartments}
                departmentId={cieForm.departmentId}
                canEditPolicy={!isDeptScoped}
                examType={cieForm.examType}
                testLabel={cieForm.testLabel}
                examDate={cieForm.startDate}
                session={cieForm.session}
                startTime={cieForm.startTime}
                endTime={`${String(Math.floor((Number(cieForm.startTime.split(':')[0] || 9) * 60 + Number(cieForm.startTime.split(':')[1] || 0) + cieForm.durationMinutes) / 60)).padStart(2, '0')}:${String((Number(cieForm.startTime.split(':')[0] || 9) * 60 + Number(cieForm.startTime.split(':')[1] || 0) + cieForm.durationMinutes) % 60).padStart(2, '0')}`}
                blockPriority={cieForm.blockPriority}
                onChangeBlockPriority={(next) => setCieForm({ ...cieForm, blockPriority: next })}
                roomSeatOverrides={cieForm.roomSeatOverrides}
                onChangeRoomSeatOverrides={(next) => setCieForm({ ...cieForm, roomSeatOverrides: next })}
                avoidSameSubjectAdjacent={cieForm.avoidSameSubjectAdjacent}
                onChangeAvoidSameSubjectAdjacent={(next) => setCieForm({ ...cieForm, avoidSameSubjectAdjacent: next })}
                instructions={cieForm.instructions}
                onChangeInstructions={(next) => setCieForm({ ...cieForm, instructions: next })}
                autofillPreview={cieAutofillPreview}
                autofillBusy={cieAutofillBusy}
                onRunAutofill={(opts) => runAutofillPreview('CIE', opts)}
              />

              <div className="flex items-center gap-2 flex-wrap">
                <PressableButton
                  type="button"
                  disabled={cieBusy}
                  onClick={() => runCieAction(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-white cursor-pointer"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  Preview Clash-Free Schedule
                </PressableButton>
                <PressableButton
                  type="button"
                  disabled={cieBusy}
                  onClick={() => runCieAction(false)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <CalendarCheck className="w-3.5 h-3.5" />
                  {cieBusy ? 'Publishing...' : 'Publish to Timetables & Notify'}
                </PressableButton>
              </div>

              {ciePreview?.schedule && (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="p-3 font-semibold">Date & Day</th>
                        <th className="p-3 font-semibold">Time</th>
                        <th className="p-3 font-semibold">Subject</th>
                        <th className="p-3 font-semibold">Section Rooms & Invigilators</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {ciePreview.schedule.map((row: any, i: number) => (
                        <tr key={i}>
                          <td className="p-3 font-mono font-semibold">
                            {row.examDate} ({row.dayOfWeek})
                          </td>
                          <td className="p-3 font-mono">
                            {row.startTime}–{row.endTime}
                          </td>
                          <td className="p-3 font-semibold text-slate-900 dark:text-white">
                            {row.subjectCode} · {row.subjectName}
                          </td>
                          <td className="p-3 text-slate-600 dark:text-slate-300">
                            {(row.roomsAssigned || []).map((r: any, k: number) => (
                              <span key={k} className="inline-block mr-2">
                                Sec {r.sectionName}: <strong>{r.roomNumber}</strong> ({r.invigilatorName})
                              </span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 2: SEE DATE SHEET & HALL-WISE SEATING */}
          {examSubTab === 'SEE' && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  SEE Date Sheet Generator & Hall-Wise Seating Allocator
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Schedules one subject per slot (Morning 09:30–12:30 / Afternoon 14:00–17:00) with study gap days, capacity-based exam hall allocation, and clash-free invigilator duty assignment.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Department</label>
                  <select
                    value={seeForm.departmentId}
                    disabled={isDeptScoped}
                    onChange={(e) => setSeeForm({ ...seeForm, departmentId: Number(e.target.value), subjectIds: [] })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    {scopedDepartments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Semester</label>
                  <select
                    value={seeForm.semester}
                    onChange={(e) => setSeeForm({ ...seeForm, semester: Number(e.target.value), subjectIds: [] })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                      <option key={s} value={s}>
                        Semester {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">SEE Series Label</label>
                  <input
                    type="text"
                    value={seeForm.testLabel}
                    onChange={(e) => setSeeForm({ ...seeForm, testLabel: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Start Date</label>
                  <input
                    type="date"
                    value={seeForm.startDate}
                    onChange={(e) => setSeeForm({ ...seeForm, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Exam Session</label>
                  <select
                    value={seeForm.session}
                    onChange={(e) => setSeeForm({ ...seeForm, session: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    <option value="MORNING">Morning (09:30 – 12:30)</option>
                    <option value="AFTERNOON">Afternoon (14:00 – 17:00)</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Gap Days</label>
                    <input
                      type="number"
                      min={0}
                      max={6}
                      value={seeForm.gapDays}
                      onChange={(e) => setSeeForm({ ...seeForm, gapDays: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Seats / Hall</label>
                    <input
                      type="number"
                      min={18}
                      max={80}
                      value={seeForm.seatsPerHallCap}
                      onChange={(e) => setSeeForm({ ...seeForm, seatsPerHallCap: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    />
                  </div>
                </div>
              </div>

              <ExamRoomAllocationPanel
                rooms={reference.rooms}
                departments={scopedDepartments}
                departmentId={seeForm.departmentId}
                canEditPolicy={!isDeptScoped}
                examType="SEE"
                testLabel={seeForm.testLabel}
                examDate={seeForm.startDate}
                session={seeForm.session}
                startTime={seeForm.session === 'AFTERNOON' ? '14:00' : '09:30'}
                endTime={seeForm.session === 'AFTERNOON' ? '17:00' : '12:30'}
                blockPriority={seeForm.blockPriority}
                onChangeBlockPriority={(next) => setSeeForm({ ...seeForm, blockPriority: next })}
                roomSeatOverrides={seeForm.roomSeatOverrides}
                onChangeRoomSeatOverrides={(next) => setSeeForm({ ...seeForm, roomSeatOverrides: next })}
                avoidSameSubjectAdjacent={seeForm.avoidSameSubjectAdjacent}
                onChangeAvoidSameSubjectAdjacent={(next) => setSeeForm({ ...seeForm, avoidSameSubjectAdjacent: next })}
                instructions={seeForm.instructions}
                onChangeInstructions={(next) => setSeeForm({ ...seeForm, instructions: next })}
                autofillPreview={seeAutofillPreview}
                autofillBusy={seeAutofillBusy}
                onRunAutofill={(opts) => runAutofillPreview('SEE', opts)}
              />

              <div className="flex items-center gap-2 flex-wrap">
                <PressableButton
                  type="button"
                  disabled={seeBusy}
                  onClick={() => runSeeAction(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold cursor-pointer"
                >
                  <GraduationCap className="w-3.5 h-3.5" />
                  Generate SEE Preview ({seeSubjects.length} papers)
                </PressableButton>
                <PressableButton
                  type="button"
                  disabled={seeBusy}
                  onClick={() => runSeeAction(false)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {seeBusy ? 'Publishing SEE...' : 'Publish SEE Date Sheet'}
                </PressableButton>
                {seePreview?.dateSheet && (
                  <>
                    <button
                      type="button"
                      onClick={() => exportSeeDateSheetExcel(seePreview.dateSheet, seeForm.testLabel)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      Export Date Sheet & Hall Seating (.xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print / PDF
                    </button>
                  </>
                )}
              </div>

              {seePreview?.dateSheet && (
                <div className="space-y-3">
                  {seePreview.dateSheet.map((paper: any, idx: number) => (
                    <div key={idx} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <span className="font-mono text-xs font-bold text-purple-700 dark:text-purple-400">
                            {paper.examDate} ({paper.dayOfWeek}) · {paper.session} ({paper.startTime}–{paper.endTime})
                          </span>
                          <div className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                            {paper.subjectCode} — {paper.subjectName}
                          </div>
                        </div>
                        <div className="text-xs font-mono text-slate-600 dark:text-slate-400">
                          {paper.totalStudents} candidates · {paper.seatAllocations.length} hall(s)
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                        {paper.seatAllocations.map((sa: any, sIdx: number) => (
                          <div key={sIdx} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              Hall {sa.roomNumber} · {sa.allocatedSeats}/{sa.capacity} seats
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{sa.sections.join(', ')}</div>
                            <div className="text-[11px] text-[#0F294A] dark:text-amber-400 font-medium mt-0.5">
                              Invigilator: {sa.invigilatorName}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 3: EVENT TIMETABLE BLOCKER */}
          {examSubTab === 'EVENT' && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Event Timetable Blocker & Auto-Rescheduling
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Block chosen periods, rooms, and sections for campus events on a specific date. Inspect all affected regular classes and auto-schedule makeup slots before confirming.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Event Title</label>
                  <input
                    type="text"
                    value={eventForm.title}
                    onChange={(e) => setEventForm({ ...eventForm, title: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Event Date</label>
                  <input
                    type="date"
                    value={eventForm.eventDate}
                    onChange={(e) => setEventForm({ ...eventForm, eventDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Start Time</label>
                  <input
                    type="time"
                    value={eventForm.startTime}
                    onChange={(e) => setEventForm({ ...eventForm, startTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">End Time</label>
                  <input
                    type="time"
                    value={eventForm.endTime}
                    onChange={(e) => setEventForm({ ...eventForm, endTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Venue / Room</label>
                  <select
                    value={eventForm.roomId}
                    onChange={(e) => setEventForm({ ...eventForm, roomId: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    {scopedRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.roomNumber} — {r.building} (Cap {r.capacity})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={eventForm.autoReschedule}
                  onChange={(e) => setEventForm({ ...eventForm, autoReschedule: e.target.checked })}
                />
                Automatically create makeup classes for displaced lectures on suggested free slots
              </label>

              <div className="flex items-center gap-2">
                <PressableButton
                  type="button"
                  disabled={eventBusy}
                  onClick={() => runEventAction(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  Check Affected Classes & Suggestions
                </PressableButton>
                <PressableButton
                  type="button"
                  disabled={eventBusy}
                  onClick={() => runEventAction(false)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Block Timetable & Publish Event
                </PressableButton>
              </div>

              {eventImpact && (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-3">
                  <div className="text-xs font-bold text-amber-900 dark:text-amber-300">
                    Affected Classes Warning ({eventImpact.affectedCount} class(es) on {eventImpact.eventDate} / {eventImpact.dayOfWeek})
                  </div>
                  {eventImpact.affectedClasses?.length === 0 ? (
                    <div className="text-xs text-emerald-700 dark:text-emerald-400">
                      Zero regular classes conflict with this event time window.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {eventImpact.affectedClasses.map((ac: any) => (
                        <div key={ac.entryId} className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-slate-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-white">{ac.sectionLabel}: {ac.title}</span>
                            <span className="text-slate-500 ml-2">({ac.originalSlot} · {ac.facultyName})</span>
                          </div>
                          <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                            {ac.suggestion
                              ? `Suggested Makeup: ${ac.suggestion.dayOfWeek} ${ac.suggestion.startTime}–${ac.suggestion.endTime} (${ac.suggestion.roomNumber})`
                              : 'Manual reschedule needed'}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 4: PUBLISHED EXAMS & EVENTS LIST */}
          {examSubTab === 'LIST' && (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Scheduled CIE, SEE & Timetable Event Overrides
                </h2>
                {exams.some((e) => e.examType === 'SEE') && (
                  <button
                    type="button"
                    onClick={() => exportSeeDateSheetExcel(exams.filter((e) => e.examType === 'SEE'), 'published_see')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Export All SEE Seating (.xlsx)
                  </button>
                )}
              </div>

              {exams.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  No CIE, SEE, or event timetable blocks published yet. Use the tabs above to generate your first schedule.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {exams.map((ex) => (
                    <div key={ex.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-[#0F294A] dark:text-amber-400">{ex.examType}</span>
                          <span className="font-semibold text-slate-900 dark:text-white">{ex.title}</span>
                        </div>
                        <div className="text-slate-500">
                          {ex.examDate} · {ex.startTime}–{ex.endTime} ({ex.session})
                          {ex.departmentCode ? ` · ${ex.departmentCode}` : ''}
                          {ex.semester ? ` Sem ${ex.semester}` : ''}
                          {ex.seatAllocations?.length ? ` · ${ex.seatAllocations.length} hall(s)` : ''}
                          {ex.blockSummary && ex.blockSummary.length > 0
                            ? ` · ${ex.blockSummary.map((b) => `${b.building}: ${b.roomRange}`).join(' | ')}`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {ex.seatAllocations && ex.seatAllocations.length > 0 && (
                          <button
                            type="button"
                            onClick={() => openSeatingModal(ex)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            Seating &amp; Seat Slips
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditExamModal(ex)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#0F294A] dark:text-amber-400 cursor-pointer"
                          title="Edit exam & notify affected semester"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteExamSchedule(ex.id)}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                          title="Delete schedule"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 5: NOTIFICATION DELIVERY LOG */}
          {examSubTab === 'DELIVERY' && <ExamDeliveryLogPanel />}
        </div>
      )}

      {/* =====================================================================
          TAB 4: SYLLABUS COMPLETION REPORT & MODULE TRACKER
      ===================================================================== */}
      {mainTab === 'SYLLABUS' && (
        <div className="space-y-5">
          {loadingData ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-28 rounded-xl bg-slate-200/70 dark:bg-slate-800/70 animate-pulse" />
              ))}
            </div>
          ) : (
            <>
              {/* Dept & Sem Completion Overview */}
              {completionReport.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {completionReport.map((rep) => (
                    <div
                      key={`${rep.departmentId}-${rep.semester}`}
                      className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-bold text-[#0F294A] dark:text-amber-400">
                            {rep.departmentCode} · Semester {rep.semester}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {rep.subjectCount} subjects · {rep.completedModules}/{rep.moduleCount} modules done
                          </div>
                        </div>
                        <div className="text-xl font-bold font-mono text-slate-900 dark:text-white">
                          {rep.completionPct}%
                        </div>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-[#0F294A] dark:bg-amber-500 transition-all duration-300"
                          style={{ width: `${rep.completionPct}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] font-mono text-slate-500">
                        <span>Completed: {rep.totalCompletedHours}h</span>
                        <span>Remaining: {Math.max(0, rep.totalPlannedHours - rep.totalCompletedHours)}h</span>
                        <span>Planned: {rep.totalPlannedHours}h</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Subject-Wise Module Progress Cards */}
              {allotments.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2">
                  <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">No Syllabus Allotments Loaded</div>
                  <p className="text-xs text-slate-500">
                    Upload an Excel/CSV allotment in the Builder Wizard or add modules manually under Departments & Subjects &gt; Module Plan.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {allotments.map((allot) => (
                    <div
                      key={allot.id}
                      className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                    >
                      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="text-sm font-bold text-slate-900 dark:text-white">
                            {allot.subjectCode} — {allot.subjectName}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {allot.departmentCode} Sem {allot.semester} · Faculty: {allot.facultyName || 'Auto-Allocate'} ·{' '}
                            {allot.weeklyHours} hrs/wk (L:{allot.weeklyLectureHours} P:{allot.weeklyLabHours} T:{allot.weeklyTutorialHours}) · Sections: {(allot.sectionsList || []).join(', ')}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="w-32">
                            <div className="flex justify-between text-[11px] font-mono mb-1">
                              <span className="text-slate-600 dark:text-slate-300">
                                {allot.completedHours || 0}/{allot.plannedModuleHours || allot.totalHours}h
                              </span>
                              <span className="font-bold text-[#0F294A] dark:text-amber-400">{allot.completionPct || 0}%</span>
                            </div>
                            <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-emerald-600 dark:bg-amber-500 transition-all duration-300"
                                style={{ width: `${allot.completionPct || 0}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {(allot.modules || []).map((mod) => {
                          const done = mod.hoursCompleted >= mod.hoursAllotted;
                          const pct = Math.min(100, Math.round((mod.hoursCompleted / Math.max(1, mod.hoursAllotted)) * 100));
                          return (
                            <div key={mod.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                              <div className="flex items-start gap-3">
                                <button
                                  type="button"
                                  onClick={() => toggleModuleComplete(mod.id, done)}
                                  className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
                                    done
                                      ? 'bg-emerald-600 border-emerald-600 text-white'
                                      : 'border-slate-300 dark:border-slate-600 hover:border-[#0F294A]'
                                  }`}
                                  title={done ? 'Mark incomplete' : 'Mark module completed'}
                                >
                                  {done && <CheckCircle2 className="w-3 h-3" />}
                                </button>
                                <div>
                                  <div className={`font-semibold ${done ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'}`}>
                                    Module {mod.moduleNo}: {mod.title}
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    {mod.classType} · Planned: {mod.hoursAllotted}h · Completed: {mod.hoursCompleted}h · Remaining: {Math.max(0, mod.hoursAllotted - mod.hoursCompleted)}h
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <div className="w-24 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                  <div className="h-full bg-[#0F294A] dark:bg-amber-500" style={{ width: `${pct}%` }} />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => toggleModuleComplete(mod.id, done)}
                                  className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  {done ? 'Reopen' : 'Mark Done'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* =====================================================================
          MODAL: 5-LEVEL SLOT EDITOR WITH APPLY-TO-SCOPE & CLASH CHECK
      ===================================================================== */}
      <AnimatedModal open={Boolean(editingEntry)} onClose={() => setEditingEntry(null)} maxWidthClass="max-w-lg">
        {editingEntry && (
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Timetable Slot</h3>
                <p className="text-xs text-slate-500">
                  {editingEntry.departmentCode} Sem {editingEntry.semester}-{editingEntry.sectionName} · {editingEntry.entryType}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSlotForm((f) => ({ ...f, isLocked: !f.isLocked }))}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  slotForm.isLocked
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {slotForm.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                {slotForm.isLocked ? 'Locked Slot' : 'Unlocked'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Day</label>
                <select
                  value={slotForm.dayOfWeek}
                  onChange={(e) => {
                    setSlotForm({ ...slotForm, dayOfWeek: e.target.value });
                    setClashPreview(null);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Period Slot</label>
                <select
                  value={slotForm.slotIndex}
                  onChange={(e) => {
                    setSlotForm({ ...slotForm, slotIndex: Number(e.target.value) });
                    setClashPreview(null);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {(activeEditorTiming?.slots || [])
                    .filter((s) => !s.isBreak)
                    .map((s) => (
                      <option key={s.index} value={s.index}>
                        {s.label} ({s.startTime}–{s.endTime})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Faculty</label>
                <select
                  value={slotForm.facultyId}
                  onChange={(e) => {
                    setSlotForm({ ...slotForm, facultyId: Number(e.target.value) });
                    setClashPreview(null);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value={0}>Unassigned / TBA</option>
                  {scopedFaculty.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Room / Lab</label>
                <select
                  value={slotForm.roomId}
                  onChange={(e) => {
                    setSlotForm({ ...slotForm, roomId: Number(e.target.value) });
                    setClashPreview(null);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value={0}>TBA</option>
                  {scopedRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.roomNumber} ({r.roomType.replace('_', ' ')}, Cap {r.capacity})
                    </option>
                  ))}
                </select>
              </div>

              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Apply-to-Scope (Level 5)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'SECTION', label: 'This Section Only' },
                      { id: 'SEMESTER', label: 'All Sections of Sem' },
                      ...(isTopAdmin ? [{ id: 'ALL_DEPARTMENTS', label: 'All Departments' }] : []),
                    ] as Array<{ id: 'SECTION' | 'SEMESTER' | 'ALL_DEPARTMENTS'; label: string }>
                  ).map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => {
                        setSlotForm({ ...slotForm, scope: sc.id });
                        setClashPreview(null);
                      }}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                        slotForm.scope === sc.id
                          ? 'bg-[#0F294A] text-white border-[#0F294A] dark:bg-amber-600 dark:border-amber-600'
                          : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {clashPreview && (
              <div className="space-y-2.5">
                <div
                  className={`p-3 rounded-lg border text-xs ${
                    clashPreview.conflicts.length === 0
                      ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                      : clashPreview.hasBlockingErrors
                      ? 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
                      : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  <div className="font-semibold">
                    Pre-Save Clash Check ({clashPreview.affectedCount} slot(s) in scope):{' '}
                    {clashPreview.conflicts.length === 0
                      ? 'Zero Clashes Found'
                      : clashPreview.hasBlockingErrors
                      ? `Blocked — ${clashPreview.hardConflicts?.length || clashPreview.conflicts.length} Hard Conflict(s) (Cannot Override)`
                      : `${clashPreview.workloadViolations?.length || clashPreview.conflicts.length} Faculty Limit Alert(s) (Override Reason Required)`}
                  </div>
                  {clashPreview.conflicts.length > 0 && (
                    <ul className="list-disc pl-4 mt-1 space-y-0.5">
                      {clashPreview.conflicts.slice(0, 5).map((c, idx) => (
                        <li key={idx}>{c.message}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {clashPreview.requiresOverride && !clashPreview.hasBlockingErrors && (
                  <div>
                    <label className="block text-xs font-medium text-amber-800 dark:text-amber-300 mb-1">
                      Admin Override Reason * (min 5 characters — logged in Audit Log)
                    </label>
                    <input
                      type="text"
                      value={slotOverrideReason}
                      onChange={(e) => setSlotOverrideReason(e.target.value)}
                      placeholder="Explain why this faculty limit override is authorized..."
                      className="w-full rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => runSlotClashCheck()}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Check Clashes
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingEntry(null)}
                  className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <PressableButton
                  type="button"
                  disabled={
                    savingSlot ||
                    Boolean(clashPreview?.hasBlockingErrors) ||
                    (Boolean(clashPreview?.requiresOverride) && slotOverrideReason.trim().length < 5)
                  }
                  onClick={commitSlotEdit}
                  className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingSlot
                    ? 'Saving...'
                    : clashPreview?.hasBlockingErrors
                    ? 'Blocked by Hard Clash'
                    : clashPreview?.requiresOverride
                    ? 'Confirm Override & Save'
                    : 'Save Changes'}
                </PressableButton>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* =====================================================================
          MODAL: HALL-WISE SEATING PLAN & STUDENT SEAT SLIPS VIEWER
      ===================================================================== */}
      <AnimatedModal
        open={Boolean(seatingModalExam)}
        onClose={() => {
          setSeatingModalExam(null);
          setSeatingDetail(null);
        }}
        maxWidthClass="max-w-4xl"
      >
        {seatingModalExam && (
          <div className="p-5 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Seating Plan, PRN Ranges &amp; Student Seat Slips
                </h3>
                <p className="text-xs text-slate-500">
                  {seatingModalExam.title} · {seatingModalExam.examDate} ({seatingModalExam.startTime}–
                  {seatingModalExam.endTime})
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() =>
                    exportSeatingPlanPdf(
                      seatingModalExam,
                      seatingDetail?.seatAllocations || seatingModalExam.seatAllocations || [],
                      seatingDetail?.blockSummary || seatingModalExam.blockSummary || []
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Plan PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportNoticeBoardChartPdf(
                      seatingModalExam,
                      seatingDetail?.seatAllocations || seatingModalExam.seatAllocations || [],
                      seatingDetail?.blockSummary || seatingModalExam.blockSummary || []
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Notice-Board PDF
                </button>
                <button
                  type="button"
                  disabled={!seatingDetail || seatingDetail.seatSlips.length === 0}
                  onClick={() =>
                    seatingDetail &&
                    exportRoomWiseSeatingListsPdf(
                      seatingModalExam,
                      seatingDetail.seatAllocations,
                      seatingDetail.seatSlips
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Users className="w-3.5 h-3.5" />
                  Room Lists PDF
                </button>
                <button
                  type="button"
                  disabled={!seatingDetail || seatingDetail.seatSlips.length === 0}
                  onClick={() =>
                    seatingDetail && exportSeatSlipsPdf(seatingModalExam, seatingDetail.seatSlips)
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Seat Slips PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportSeatingPlanAndSlipsExcel(
                      seatingModalExam,
                      seatingDetail?.seatAllocations || seatingModalExam.seatAllocations || [],
                      seatingDetail?.blockSummary || seatingModalExam.blockSummary || [],
                      seatingDetail?.seatSlips || []
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Excel
                </button>
              </div>
            </div>

            {/* Interactive Controls Bar: Reallocate (preserve locked) & Auto-Assign Invigilators */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2.5 text-xs">
              <button
                type="button"
                disabled={seatingActionBusy}
                onClick={handleReallocatePreservingLocks}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${seatingActionBusy ? 'animate-spin' : ''}`} />
                Re-Run Auto (Preserve Locked Rooms)
              </button>
              <button
                type="button"
                disabled={seatingActionBusy}
                onClick={handleAutoAssignInvigilators}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                Auto-Assign Balanced Invigilators
              </button>
            </div>

            {loadingSeatingDetail ? (
              <div className="py-10 text-center text-xs text-slate-500">Loading seating plan and student seat slips...</div>
            ) : (
              <>
                {(seatingDetail?.blockSummary || seatingModalExam.blockSummary || []).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {(seatingDetail?.blockSummary || seatingModalExam.blockSummary || []).map((b, idx) => (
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
                        <th className="p-2.5 font-semibold">Floor</th>
                        <th className="p-2.5 font-semibold">Room</th>
                        <th className="p-2.5 font-semibold">Seats Used</th>
                        <th className="p-2.5 font-semibold">PRN Range</th>
                        <th className="p-2.5 font-semibold">Invigilator(s)</th>
                        <th className="p-2.5 font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(seatingDetail?.seatAllocations || seatingModalExam.seatAllocations || []).map((sa, idx) => (
                        <tr key={idx}>
                          <td className="p-2.5 text-slate-600 dark:text-slate-300">
                            {sa.building}
                            {sa.outsidePreferredBlock && (
                              <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                                Overflow
                              </span>
                            )}
                          </td>
                          <td className="p-2.5 text-slate-500">{sa.floor || '—'}</td>
                          <td className="p-2.5 font-mono font-bold text-slate-900 dark:text-white">{sa.roomNumber}</td>
                          <td className="p-2.5 font-mono">
                            {sa.allocatedSeats}/{sa.capacity}
                          </td>
                          <td className="p-2.5 font-mono text-slate-700 dark:text-slate-300">
                            {sa.prnFrom && sa.prnTo ? `${sa.prnFrom} – ${sa.prnTo}` : '—'}
                          </td>
                          <td className="p-2.5 font-medium text-[#0F294A] dark:text-amber-400">{sa.invigilatorName}</td>
                          <td className="p-2.5">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={seatingActionBusy}
                                onClick={() => toggleExamRoomLock(sa.roomId, Boolean(sa.locked))}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold cursor-pointer ${
                                  sa.locked
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-700 dark:text-emerald-300'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                                title={sa.locked ? 'Unlock room' : 'Lock room so auto-reallocation does not touch it'}
                              >
                                {sa.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                                {sa.locked ? 'Locked' : 'Lock'}
                              </button>
                              {!sa.locked && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSwapFromRoomId(sa.roomId);
                                    setSwapToRoomId(0);
                                    setSwapOverrideReason('');
                                  }}
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  Swap
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Inline Swap Room Control */}
                {swapFromRoomId !== null && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 space-y-2 text-xs">
                    <div className="font-bold text-amber-900 dark:text-amber-300">
                      Swap Room #{swapFromRoomId} to Another Campus Room
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select
                        value={swapToRoomId}
                        onChange={(e) => setSwapToRoomId(Number(e.target.value))}
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value={0}>Select Target Room...</option>
                        {reference.rooms
                          .filter((r) => r.active && r.id !== swapFromRoomId)
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.building} · {r.roomNumber} ({r.floor || 'Floor —'}, Cap {r.capacity})
                            </option>
                          ))}
                      </select>
                      <input
                        type="text"
                        placeholder="Override reason (required only if busy/smaller)"
                        value={swapOverrideReason}
                        onChange={(e) => setSwapOverrideReason(e.target.value)}
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={seatingActionBusy || !swapToRoomId}
                          onClick={handleSwapExamRoom}
                          className="px-3 py-1.5 rounded bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer disabled:opacity-50"
                        >
                          Confirm Swap
                        </button>
                        <button
                          type="button"
                          onClick={() => setSwapFromRoomId(null)}
                          className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {seatingDetail && seatingDetail.seatSlips.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Student-Wise Seat Slips ({seatingDetail.seatSlips.length})
                      </div>
                      {selectedSlipIds.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-[#0F294A] dark:text-amber-400">
                            Move {selectedSlipIds.length} selected to:
                          </span>
                          <select
                            value={moveTargetRoomId}
                            onChange={(e) => setMoveTargetRoomId(Number(e.target.value))}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            {seatingDetail.seatAllocations.map((a) => (
                              <option key={a.roomId} value={a.roomId}>
                                {a.building} · {a.roomNumber} ({a.allocatedSeats}/{a.capacity})
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            placeholder="Override reason (if over cap)"
                            value={moveOverrideReason}
                            onChange={(e) => setMoveOverrideReason(e.target.value)}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 w-44"
                          />
                          <button
                            type="button"
                            disabled={seatingActionBusy || !moveTargetRoomId}
                            onClick={handleMoveSelectedStudents}
                            className="px-2.5 py-1 rounded bg-[#0F294A] dark:bg-amber-600 text-white font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Move Students
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="overflow-x-auto max-h-64 border border-slate-200 dark:border-slate-800 rounded-lg">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 sticky top-0">
                          <tr>
                            <th className="p-2 w-8">Sel</th>
                            <th className="p-2 font-semibold">PRN</th>
                            <th className="p-2 font-semibold">Student Name</th>
                            <th className="p-2 font-semibold">Section</th>
                            <th className="p-2 font-semibold">Block &amp; Floor</th>
                            <th className="p-2 font-semibold">Room</th>
                            <th className="p-2 font-semibold">Seat #</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {seatingDetail.seatSlips.map((s, idx) => {
                            const slipId = s.id || 0;
                            const isChecked = slipId > 0 && selectedSlipIds.includes(slipId);
                            return (
                              <tr key={idx}>
                                <td className="p-2">
                                  {slipId > 0 && (
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={() =>
                                        setSelectedSlipIds((prev) =>
                                          isChecked ? prev.filter((id) => id !== slipId) : [...prev, slipId]
                                        )
                                      }
                                    />
                                  )}
                                </td>
                                <td className="p-2 font-mono font-semibold text-slate-900 dark:text-white">{s.prn}</td>
                                <td className="p-2 text-slate-700 dark:text-slate-300">{s.studentName}</td>
                                <td className="p-2 text-slate-500">{s.sectionName}</td>
                                <td className="p-2 text-slate-600 dark:text-slate-400">
                                  {s.building}
                                  {s.floor ? ` · ${s.floor}` : ''}
                                </td>
                                <td className="p-2 font-mono font-semibold">{s.roomNumber}</td>
                                <td className="p-2 font-mono font-bold text-[#0F294A] dark:text-amber-400">{s.seatNumber}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setSeatingModalExam(null);
                  setSeatingDetail(null);
                }}
                className="px-4 py-2 rounded-lg bg-[#0F294A] text-white dark:bg-amber-600 text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* =====================================================================
          MODAL: EDIT EXAM SCHEDULE (WITH "WHAT CHANGED" NOTIFICATIONS)
      ===================================================================== */}
      <AnimatedModal open={Boolean(editingExam)} onClose={() => setEditingExam(null)} maxWidthClass="max-w-lg">
        {editingExam && (
          <div className="p-5 space-y-4">
            <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Exam Schedule</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Any changes to date, session, time, room, invigilator, or instructions automatically notify affected semester students and assigned invigilators with a &quot;What changed&quot; summary.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Exam Title</label>
                <input
                  type="text"
                  value={editExamForm.title}
                  onChange={(e) => setEditExamForm({ ...editExamForm, title: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Exam Date</label>
                <input
                  type="date"
                  value={editExamForm.examDate}
                  onChange={(e) => setEditExamForm({ ...editExamForm, examDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Session</label>
                <select
                  value={editExamForm.session}
                  onChange={(e) => setEditExamForm({ ...editExamForm, session: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="MORNING">MORNING</option>
                  <option value="AFTERNOON">AFTERNOON</option>
                  <option value="CUSTOM">CUSTOM</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Start Time</label>
                <input
                  type="time"
                  value={editExamForm.startTime}
                  onChange={(e) => setEditExamForm({ ...editExamForm, startTime: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">End Time</label>
                <input
                  type="time"
                  value={editExamForm.endTime}
                  onChange={(e) => setEditExamForm({ ...editExamForm, endTime: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Primary Room</label>
                <select
                  value={editExamForm.roomId}
                  onChange={(e) => setEditExamForm({ ...editExamForm, roomId: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value={0}>Unchanged / TBA</option>
                  {reference.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.building} · {r.roomNumber} (Cap {r.capacity})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Primary Invigilator</label>
                <select
                  value={editExamForm.invigilatorFacultyId}
                  onChange={(e) => setEditExamForm({ ...editExamForm, invigilatorFacultyId: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value={0}>Unchanged / TBA</option>
                  {reference.faculty.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Status</label>
                <select
                  value={editExamForm.status}
                  onChange={(e) => setEditExamForm({ ...editExamForm, status: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="PUBLISHED">PUBLISHED</option>
                  <option value="CANCELLED">CANCELLED</option>
                  <option value="DRAFT">DRAFT</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Exam Instructions</label>
                <textarea
                  rows={2}
                  value={editExamForm.instructions}
                  onChange={(e) => setEditExamForm({ ...editExamForm, instructions: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setEditingExam(null)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <PressableButton
                type="button"
                disabled={savingExamEdit}
                onClick={saveExamEdit}
                className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
              >
                {savingExamEdit ? 'Saving & Notifying...' : 'Save Changes & Notify'}
              </PressableButton>
            </div>
          </div>
        )}
      </AnimatedModal>

      <TimetableDownloadModal
        open={showDownloadModal}
        onClose={() => setShowDownloadModal(false)}
        user={user}
        reference={reference}
        defaultScope="DEPARTMENT"
        defaultDepartmentId={defaultDeptId || null}
      />
    </div>
  );
};
