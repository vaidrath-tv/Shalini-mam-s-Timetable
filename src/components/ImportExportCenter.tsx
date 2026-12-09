import React, { useEffect, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile, { type SheetData } from 'write-excel-file/browser';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface ImportExportCenterProps {
  onRefresh: () => void;
}

type ModuleType = 'FACULTY' | 'STUDENTS' | 'NON_FACULTY' | 'SUBJECTS' | 'ROOMS' | 'SYLLABUS_ALLOTMENT';

const MODULE_LABELS: Record<ModuleType, string> = {
  FACULTY: 'Faculty',
  STUDENTS: 'Students',
  NON_FACULTY: 'Non-Faculty Staff',
  SUBJECTS: 'Subjects',
  ROOMS: 'Rooms',
  SYLLABUS_ALLOTMENT: 'Syllabus Allotment',
};

const BLOCKED_COLUMNS = ['salary', 'ctc', 'bank', 'ifsc', 'account_no', 'pan', 'aadhaar', 'aadhar', 'pf_number'];

const SAMPLE_TEMPLATES: Record<ModuleType, Record<string, string | number>[]> = {
  FACULTY: [
    {
      Name: 'Dr. Ramesh Kulkarni',
      'Employee ID': 'VVCE-CSE-101',
      DOB: '1982-05-14',
      "Father's Name": 'Suresh Kulkarni',
      Department: 'CSE',
      Phone: '+91 9845001101',
      'Official Email': 'ramesh.kulkarni@vvce.ac.in',
      Designation: 'Professor',
      'Max Weekly Hours': 14,
    },
  ],
  STUDENTS: [
    {
      Name: 'Niharika Gowda',
      'PRN/USN': '26VVCECSEAIML0215',
      DOB: '2005-04-18',
      "Father's Name": 'Mahesh Gowda',
      Department: 'CSE-AIML',
      Semester: 3,
      Section: 'A',
      Phone: '+91 9845002215',
      'Official Email': '',
    },
  ],
  NON_FACULTY: [
    {
      Name: 'Prakash Naik',
      'Employee ID': 'VVCE-NF-102',
      DOB: '1988-09-21',
      "Father's Name": 'Shankar Naik',
      Department: 'CSE-AIML',
      Phone: '+91 9845003302',
      'Official Email': '',
      Designation: 'Lab Instructor',
    },
  ],
  SUBJECTS: [
    {
      code: '22AI36',
      name: 'Probability & Statistics for AI',
      department: 'CSE-AIML',
      semester: 3,
      credits: 3,
      weeklyTheoryHours: 3,
      weeklyLabHours: 0,
      requiredRoomType: 'CLASSROOM',
    },
  ],
  ROOMS: [
    {
      roomNumber: 'AI-305',
      building: 'CS & AI Block',
      floor: '3rd Floor',
      roomType: 'CLASSROOM',
      capacity: 65,
    },
  ],
  SYLLABUS_ALLOTMENT: [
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
      'Module Title': 'Probability Distributions & Bayesian Inference',
      'Hours Allotted': 10,
      'Class Type': 'Lecture',
    },
  ],
};

const SYLLABUS_CONFIG_SAMPLE = [
  {
    'Subject Code': '24AIML31',
    'Total Hours': 20,
    'Hours per week': 4,
    'Section(s)': 'A, B',
    'Lab batches': 'B1, B2',
    'Exam Windows': 'CIE-1:2026-09-14..2026-09-19; SEE:2026-12-07..2026-12-19',
  },
];

function parseCsvText(text: string): Record<string, unknown>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h, i) => h || `column_${i + 1}`);
  return rows.slice(1).map((r) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? '';
    });
    return obj;
  });
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

interface ImportHistoryItem {
  id: number;
  moduleType: string;
  fileName: string;
  totalRows: number;
  importedRows: number;
  skippedRows: number;
  warnings: string[];
  errors: string[];
  status: string;
  createdAt: string;
  oneTimeCredentials?: Array<{ name: string; loginId: string; role: string; temporaryPassword: string }>;
}

export const ImportExportCenter: React.FC<ImportExportCenterProps> = ({ onRefresh }) => {
  const [moduleType, setModuleType] = useState<ModuleType>('FACULTY');
  const [fileName, setFileName] = useState<string>('');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [configRows, setConfigRows] = useState<Record<string, unknown>[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [blockedFound, setBlockedFound] = useState<string[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<Set<number>>(new Set());
  const [syllabusValidation, setSyllabusValidation] = useState<{
    valid: boolean;
    validRowCount: number;
    errors: Array<{ row: number; field: string; message: string }>;
    warnings: Array<{ row: number; field: string; message: string }>;
  } | null>(null);
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState<ImportHistoryItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ImportHistoryItem[]>([]);

  const downloadCredentialsSheet = async (
    creds: Array<{ name: string; loginId: string; role: string; temporaryPassword: string }>
  ) => {
    const sheetData: SheetData = [
      [
        { value: 'Name', fontWeight: 'bold' as const },
        { value: 'Login ID (PRN / Employee ID)', fontWeight: 'bold' as const },
        { value: 'Role', fontWeight: 'bold' as const },
        { value: 'One-Time Temporary Password', fontWeight: 'bold' as const },
        { value: 'First-Login Policy', fontWeight: 'bold' as const },
      ],
      ...creds.map((c) => [
        { type: String, value: c.name },
        { type: String, value: c.loginId },
        { type: String, value: c.role },
        { type: String, value: c.temporaryPassword },
        { type: String, value: 'Must change password on first login' },
      ]),
    ];
    await writeXlsxFile([{ data: sheetData, sheet: 'OneTimeCredentials' }]).toFile(
      `vvce_onetime_credentials_${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  };

  const loadHistory = async () => {
    try {
      const h = await apiFetch<ImportHistoryItem[]>('/api/import/history');
      setHistory(h || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  const handleDownloadTemplate = async (format: 'xlsx' | 'csv') => {
    const sample = SAMPLE_TEMPLATES[moduleType];
    const headers = Object.keys(sample[0]);

    if (format === 'csv') {
      const lines = [
        headers.map(escapeCsvCell).join(','),
        ...sample.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(',')),
      ];
      const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vvce_${moduleType.toLowerCase()}_template.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return;
    }

    const sheetData: SheetData = [
      headers.map((h) => ({ value: h, fontWeight: 'bold' as const })),
      ...sample.map((r) =>
        headers.map((h) => {
          const v = r[h];
          return typeof v === 'number'
            ? { type: Number, value: v }
            : { type: String, value: String(v ?? '') };
        })
      ),
    ];

    if (moduleType === 'SYLLABUS_ALLOTMENT') {
      const cfgHeaders = Object.keys(SYLLABUS_CONFIG_SAMPLE[0]);
      const cfgSheet: SheetData = [
        cfgHeaders.map((h) => ({ value: h, fontWeight: 'bold' as const })),
        ...SYLLABUS_CONFIG_SAMPLE.map((r) =>
          cfgHeaders.map((h) => {
            const v = (r as Record<string, unknown>)[h];
            return typeof v === 'number'
              ? { type: Number, value: v }
              : { type: String, value: String(v ?? '') };
          })
        ),
      ];
      await writeXlsxFile([
        { data: sheetData, sheet: 'Modules' },
        { data: cfgSheet, sheet: 'SubjectConfig' },
      ]).toFile('vvce_syllabus_allotment_template.xlsx');
      return;
    }

    await writeXlsxFile([{ data: sheetData, sheet: moduleType }]).toFile(
      `vvce_${moduleType.toLowerCase()}_template.xlsx`
    );
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setResult(null);
    setFileName(file.name);

    try {
      let rawJson: Record<string, unknown>[] = [];
      let extraCfgRows: Record<string, unknown>[] = [];
      if (file.name.toLowerCase().endsWith('.csv')) {
        const text = await file.text();
        rawJson = parseCsvText(text);
      } else {
        const matrix = await readSheet(file, 1);
        if (matrix.length >= 2) {
          const headers = matrix[0].map((c, idx) => String(c ?? '').trim() || `column_${idx + 1}`);
          rawJson = matrix.slice(1).map((r) => {
            const obj: Record<string, unknown> = {};
            headers.forEach((h, idx) => {
              obj[h] = r[idx] ?? '';
            });
            return obj;
          });
        }
        if (moduleType === 'SYLLABUS_ALLOTMENT') {
          try {
            const cfgMatrix = await readSheet(file, 2);
            if (cfgMatrix.length >= 2) {
              const cfgHeaders = cfgMatrix[0].map((c, idx) => String(c ?? '').trim() || `col_${idx + 1}`);
              extraCfgRows = cfgMatrix.slice(1).map((r) => {
                const obj: Record<string, unknown> = {};
                cfgHeaders.forEach((h, idx) => {
                  obj[h] = r[idx] ?? '';
                });
                return obj;
              });
            }
          } catch {
            // Optional Sheet 2 not present
          }
        }
      }

      if (!rawJson.length) {
        setError('The uploaded file does not contain any data rows.');
        return;
      }

      const allKeys = Object.keys(rawJson[0]);
      const blocked = allKeys.filter((k) =>
        BLOCKED_COLUMNS.some((b) => k.toLowerCase().includes(b))
      );
      const safeKeys = allKeys.filter((k) => !blocked.includes(k));

      // Automatically strip restricted HR/financial/Aadhaar columns client-side as well as server-side
      const sanitizedRows = rawJson.map((r) => {
        const clean: Record<string, unknown> = {};
        for (const k of safeKeys) clean[k] = r[k];
        return clean;
      });

      setBlockedFound(blocked);
      setColumns(safeKeys);
      setRows(sanitizedRows);
      setConfigRows(extraCfgRows);
      setSelectedIdx(new Set(sanitizedRows.map((_, i) => i)));
      setSyllabusValidation(null);

      if (moduleType === 'SYLLABUS_ALLOTMENT') {
        try {
          const val = await apiFetch<{
            valid: boolean;
            validRowCount: number;
            errors: Array<{ row: number; field: string; message: string }>;
            warnings: Array<{ row: number; field: string; message: string }>;
          }>('/api/syllabus/validate', {
            method: 'POST',
            body: JSON.stringify({ rows: sanitizedRows, configRows: extraCfgRows }),
          });
          setSyllabusValidation(val);
        } catch (vErr) {
          setError(vErr instanceof Error ? vErr.message : 'Syllabus validation failed.');
        }
      }
    } catch {
      setError('Unable to read spreadsheet. Please upload a valid .xlsx or .csv file.');
    }
  };

  const toggleRow = (idx: number) => {
    setSelectedIdx((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleCommit = async () => {
    const chosen = rows.filter((_, i) => selectedIdx.has(i));
    if (!chosen.length) {
      setError('Select at least one row to import.');
      return;
    }
    setCommitting(true);
    setError(null);
    try {
      if (moduleType === 'SYLLABUS_ALLOTMENT') {
        const res = await apiFetch<{
          importedRows: number;
          subjectCount: number;
          errors: Array<{ row: number; field: string; message: string }>;
          warnings: Array<{ row: number; field: string; message: string }>;
        }>('/api/syllabus/import', {
          method: 'POST',
          body: JSON.stringify({
            fileName: fileName || 'syllabus_allotment.xlsx',
            rows: chosen,
            configRows,
          }),
        });
        setResult({
          id: Date.now(),
          moduleType: 'SYLLABUS_ALLOTMENT',
          fileName: fileName || 'syllabus_allotment.xlsx',
          totalRows: chosen.length,
          importedRows: res.importedRows,
          skippedRows: chosen.length - res.importedRows,
          warnings: (res.warnings || []).map((w) => w.message),
          errors: (res.errors || []).map((e) => `Row ${e.row} (${e.field}): ${e.message}`),
          status: 'COMPLETED',
          createdAt: new Date().toISOString(),
        });
      } else {
        const job = await apiFetch<ImportHistoryItem>('/api/import/commit', {
          method: 'POST',
          body: JSON.stringify({
            moduleType,
            fileName: fileName || `${moduleType.toLowerCase()}_upload.xlsx`,
            rows: chosen,
          }),
        });
        setResult(job);
      }
      setRows([]);
      setConfigRows([]);
      setColumns([]);
      setBlockedFound([]);
      setSyllabusValidation(null);
      await loadHistory();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Data import failed.');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
          Institutional Data Onboarding
        </p>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
          Data Import & Export Center
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Upload official VVCE Excel (.xlsx) or CSV spreadsheets for Faculty, Students (preserving exact PRNs), Subjects,
          or Rooms with automated privacy filtering.
        </p>
      </div>

      {/* Privacy Notice */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 p-4 flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <strong className="text-slate-900 dark:text-white">Privacy Guardrail Active:</strong> Restricted HR,
          financial, and government ID columns (salary, CTC, bank details, IFSC, PAN, PF number, Aadhaar) are
          automatically detected, flagged, and stripped before import.
        </p>
      </div>

      {/* Module Selector & Template Downloads */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(['FACULTY', 'STUDENTS', 'NON_FACULTY', 'SUBJECTS', 'ROOMS', 'SYLLABUS_ALLOTMENT'] as ModuleType[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setModuleType(m);
                  setRows([]);
                  setConfigRows([]);
                  setColumns([]);
                  setBlockedFound([]);
                  setSyllabusValidation(null);
                  setResult(null);
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  moduleType === m
                    ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {MODULE_LABELS[m]}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleDownloadTemplate('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              Excel Template
            </button>
            <button
              type="button"
              onClick={() => handleDownloadTemplate('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              CSV Template
            </button>
          </div>
        </div>

        <label className="block border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center cursor-pointer hover:border-[#0F294A] dark:hover:border-amber-500 transition-colors">
          <Upload className="w-7 h-7 text-slate-400 mx-auto mb-2" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Upload {moduleType} Spreadsheet (.xlsx or .csv)
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Rows are previewed with validation before committing to the VVCE SmartCampus database.
          </p>
          <input
            type="file"
            accept=".xlsx,.csv"
            onChange={handleFileUpload}
            className="hidden"
          />
        </label>

        {error && (
          <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-sm text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {blockedFound.length > 0 && (
          <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Skipped restricted privacy/HR columns (never collected or stored):{' '}
              <strong>{blockedFound.join(', ')}</strong>.
              {blockedFound.some((c) => c.toLowerCase().includes('aadhar') || c.toLowerCase().includes('aadhaar'))
                ? ' Aadhaar data was automatically ignored for student and staff privacy.'
                : ''}
            </span>
          </div>
        )}

        {syllabusValidation && (
          <div className="space-y-2">
            {syllabusValidation.errors.length > 0 && (
              <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-300">
                <div className="font-bold mb-1">
                  Syllabus Validation Errors ({syllabusValidation.errors.length})
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {syllabusValidation.errors.slice(0, 8).map((er, idx) => (
                    <li key={idx}>
                      Row {er.row} [{er.field}]: {er.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {syllabusValidation.warnings.length > 0 && (
              <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-300">
                <div className="font-bold mb-1">
                  Syllabus Warnings ({syllabusValidation.warnings.length})
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {syllabusValidation.warnings.slice(0, 8).map((w, idx) => (
                    <li key={idx}>
                      {w.row > 0 ? `Row ${w.row} ` : ''}[{w.field}]: {w.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {syllabusValidation.errors.length === 0 && (
              <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300 font-medium">
                Validated {syllabusValidation.validRowCount} syllabus module row(s) with zero blocking errors.
              </div>
            )}
          </div>
        )}

        {result && (
          <div className="p-4 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 space-y-2 text-sm text-emerald-900 dark:text-emerald-200">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" />
                Import Completed: {result.importedRows} of {result.totalRows} rows imported ({result.skippedRows} skipped)
              </div>
              {result.oneTimeCredentials && result.oneTimeCredentials.length > 0 && (
                <button
                  type="button"
                  onClick={() => void downloadCredentialsSheet(result.oneTimeCredentials!)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download One-Time Credentials ({result.oneTimeCredentials.length})
                </button>
              )}
            </div>
            {result.errors?.length > 0 && (
              <ul className="text-xs list-disc pl-5 text-rose-700 dark:text-rose-300 mt-2">
                {result.errors.slice(0, 5).map((er, i) => (
                  <li key={i}>{er}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Preview Table */}
        {rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                File: <span className="font-mono text-slate-900 dark:text-white">{fileName}</span> ·{' '}
                {selectedIdx.size} of {rows.length} rows selected
              </p>
              <button
                type="button"
                disabled={committing}
                onClick={handleCommit}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold disabled:opacity-60"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                {committing ? 'Importing...' : `Commit ${selectedIdx.size} Selected Rows`}
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg max-h-80">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 sticky top-0 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="p-2.5 w-8">
                      <input
                        type="checkbox"
                        checked={selectedIdx.size === rows.length}
                        onChange={(e) =>
                          setSelectedIdx(e.target.checked ? new Set(rows.map((_, i) => i)) : new Set())
                        }
                      />
                    </th>
                    {columns.map((c) => (
                      <th key={c} className="p-2.5 font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.slice(0, 50).map((r, i) => (
                    <tr key={i}>
                      <td className="p-2.5">
                        <input
                          type="checkbox"
                          checked={selectedIdx.has(i)}
                          onChange={() => toggleRow(i)}
                        />
                      </td>
                      {columns.map((c) => (
                        <td key={c} className="p-2.5 text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {String(r[c] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Import History */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent Import Jobs</h2>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {history.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">No spreadsheets imported yet.</div>
          ) : (
            history.map((h) => (
              <div key={h.id} className="px-5 py-3 flex items-center justify-between text-xs gap-4">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-white">{h.fileName}</span>
                  <span className="text-slate-500 ml-2">
                    {h.moduleType} · {new Date(h.createdAt).toLocaleString()}
                  </span>
                </div>
                <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {h.importedRows}/{h.totalRows} imported ·{' '}
                  <span className={h.status === 'COMPLETED' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600'}>
                    {h.status}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
