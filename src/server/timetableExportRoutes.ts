import fs from 'node:fs';
import path from 'node:path';
import { Router, type Response } from 'express';
import { desc, eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { db } from '../db/index.ts';
import {
  academicYears,
  auditLogs,
  campusSettings,
  departments,
  facultyAssignments,
  facultyProfiles,
  rooms,
  sections,
  subjects,
  timetableEntries,
  timetableVersions,
  timingConfigs,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  type AuthRequest,
} from './auth.ts';
import { getFacultyTaughtSectionIds } from './timetableScope.ts';

const router = Router();

const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_LABELS: Record<string, string> = {
  MON: 'Monday',
  TUE: 'Tuesday',
  WED: 'Wednesday',
  THU: 'Thursday',
  FRI: 'Friday',
  SAT: 'Saturday',
};

interface NormalizedExportRow {
  day: string;
  startTime: string;
  endTime: string;
  slotIndex: number;
  durationSlots: number;
  departmentId: number;
  departmentCode: string;
  departmentName: string;
  semester: number;
  sectionId: number;
  sectionName: string;
  academicYear: string;
  subjectCode: string;
  subjectName: string;
  facultyId: number | null;
  facultyName: string;
  roomId: number | null;
  roomNumber: string;
  classType: string;
  labBatch: string | null;
  specificDate: string | null;
}

function sanitizeFileSegment(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 48);
}

function csvSafeCell(val: unknown): string {
  let str = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  // Formula-injection neutralization for spreadsheet apps
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function safeWorksheetName(raw: string, used: Set<string>): string {
  const cleaned = String(raw || 'Timetable')
    .replace(/[\\/*?:[\]]/g, '-')
    .trim()
    .slice(0, 28) || 'Timetable';
  let candidate = cleaned;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${cleaned.slice(0, 24)}_${n++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function loadVvceLogoBase64(): string | null {
  try {
    const candidates = [
      path.resolve(process.cwd(), 'public/assets/aistudio/image_8a9db344.png'),
      path.resolve(process.cwd(), 'dist/assets/aistudio/image_8a9db344.png'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const buf = fs.readFileSync(p);
        return `data:image/png;base64,${buf.toString('base64')}`;
      }
    }
  } catch {
    // ignore missing logo file
  }
  return null;
}

// List available Draft / Published versions for Admin/HOD selector
router.get('/timetable/export/versions', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (!ADMIN_ROLES.includes(actor.role)) {
      return res.json([]);
    }
    const rows = await db
      .select({
        id: timetableVersions.id,
        versionNumber: timetableVersions.versionNumber,
        label: timetableVersions.label,
        status: timetableVersions.status,
        departmentId: timetableVersions.departmentId,
        semester: timetableVersions.semester,
        sectionId: timetableVersions.sectionId,
        createdAt: timetableVersions.createdAt,
      })
      .from(timetableVersions)
      .orderBy(desc(timetableVersions.createdAt))
      .limit(40);

    const filtered =
      actor.role === 'HOD' || actor.role === 'DEPT_ADMIN'
        ? rows.filter((r) => !r.departmentId || r.departmentId === actor.departmentId)
        : rows;

    res.json(filtered);
  } catch (err) {
    console.error('Export versions list error:', err);
    res.status(500).json({ error: 'Unable to load timetable versions.' });
  }
});

// Main Timetable Export Endpoint (PDF, XLSX, CSV) with strict RBAC
router.post('/timetable/export', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (actor.role === 'NON_FACULTY') {
      return res.status(403).json({ error: 'You do not have permission to export academic timetables.' });
    }

    const b = req.body || {};
    const format = String(b.format || 'pdf').toLowerCase();
    if (!['pdf', 'xlsx', 'csv'].includes(format)) {
      return res.status(400).json({ error: 'Unsupported export format. Choose pdf, xlsx, or csv.' });
    }

    const rawScope = String(b.scope || '').toUpperCase();
    const versionMode = String(b.versionMode || 'PUBLISHED').toUpperCase(); // PUBLISHED | DRAFT
    const versionId = b.versionId ? Number(b.versionId) : null;
    const includeCancelled = Boolean(b.includeCancelled) && ADMIN_ROLES.includes(actor.role);

    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const isHod = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';
    const isAdmin = isTopAdmin || isHod;
    const isFaculty = actor.role === 'FACULTY';
    const isStudentOrCr = actor.role === 'STUDENT' || actor.role === 'CR';

    // Strict Draft export check
    if ((versionMode === 'DRAFT' || versionId) && !isAdmin) {
      return res.status(403).json({ error: 'Only authorized administrators can export draft timetable versions.' });
    }

    // Load reference tables from DB
    const [allDepts, allSections, allSubjects, allFaculty, allRooms, allTimings, allYears, brandRows] =
      await Promise.all([
        db.select().from(departments).orderBy(departments.code),
        db.select().from(sections).orderBy(sections.semester, sections.name),
        db.select().from(subjects).orderBy(subjects.code),
        db.select().from(facultyProfiles).orderBy(facultyProfiles.fullName),
        db.select().from(rooms).orderBy(rooms.roomNumber),
        db.select().from(timingConfigs),
        db.select().from(academicYears).orderBy(desc(academicYears.isCurrent)),
        db.select().from(campusSettings).where(eq(campusSettings.key, 'branding')).limit(1),
      ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));
    const subjMap = new Map(allSubjects.map((s) => [s.id, s]));
    const facMap = new Map(allFaculty.map((f) => [f.id, f]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));
    const currentAcadYear =
      (typeof b.academicYear === 'string' && b.academicYear.trim()) ||
      allYears.find((y) => y.isCurrent)?.label ||
      '2026-27';
    const branding = (brandRows[0]?.value as Record<string, string> | undefined) || {};
    const institutionName = branding.institutionName || 'Vidyavardhaka College of Engineering';
    const city = branding.city || 'Mysuru, Karnataka';

    // Determine effective scope & filters with strict RBAC
    let filterDeptId: number | null = b.departmentId ? Number(b.departmentId) : null;
    let filterSemester: number | null = b.semester ? Number(b.semester) : null;
    let filterSectionId: number | null = b.sectionId ? Number(b.sectionId) : null;
    let filterFacultyId: number | null = b.facultyId ? Number(b.facultyId) : null;
    let filterSubjectId: number | null = b.subjectId ? Number(b.subjectId) : null;
    let filterRoomId: number | null = b.roomId ? Number(b.roomId) : null;
    let scope = rawScope;

    if (isStudentOrCr) {
      const allowedStudentScopes = new Set(['MY_CLASS', 'MY_SECTION', 'MY_PERSONAL', 'SECTION', '']);
      if (!allowedStudentScopes.has(scope)) {
        return res.status(403).json({
          error: 'Students and CRs can only export their own class, section, or personal weekly timetable.',
        });
      }
      if (!actor.sectionId) {
        return res.status(403).json({
          error: 'Your account is not assigned to a class section yet.',
        });
      }
      if (filterSectionId && filterSectionId !== actor.sectionId) {
        return res.status(403).json({
          error: 'You cannot export another section’s timetable.',
        });
      }
      if (filterDeptId && actor.departmentId && filterDeptId !== actor.departmentId) {
        return res.status(403).json({
          error: 'You cannot export another department’s timetable.',
        });
      }
      scope = scope || 'MY_SECTION';
      filterSectionId = actor.sectionId;
      filterDeptId = actor.departmentId ?? null;
      filterSemester = actor.semester ?? null;
      filterFacultyId = null;
      filterSubjectId = null;
      filterRoomId = null;
    } else if (isFaculty) {
      const myFac = allFaculty.find(
        (f) => (f.userId && f.userId === actor.id) || f.email.toLowerCase() === actor.email.toLowerCase()
      );
      const allowedFacultyScopes = new Set(['MY_TEACHING', 'FACULTY', 'SECTION', '']);
      if (!allowedFacultyScopes.has(scope)) {
        return res.status(403).json({
          error: 'Faculty members can only export their own teaching timetable or sections they teach.',
        });
      }
      if (scope === 'SECTION') {
        const [allTt, allAssigns] = await Promise.all([
          db.select({ facultyId: timetableEntries.facultyId, sectionId: timetableEntries.sectionId, isCancelled: timetableEntries.isCancelled }).from(timetableEntries),
          db.select({ facultyId: facultyAssignments.facultyId, sectionId: facultyAssignments.sectionId }).from(facultyAssignments),
        ]);
        const taughtSet = getFacultyTaughtSectionIds({
          facultyId: myFac?.id ?? null,
          allEntries: allTt,
          allAssignments: allAssigns,
          allSections,
        });
        if (!filterSectionId || !taughtSet.has(filterSectionId)) {
          return res.status(403).json({ error: 'Faculty can only export section timetables for sections they teach.' });
        }
        filterFacultyId = null;
        filterDeptId = null;
      } else {
        scope = 'MY_TEACHING';
        if (filterFacultyId && myFac && filterFacultyId !== myFac.id) {
          return res.status(403).json({ error: 'Faculty can only export their own teaching timetable.' });
        }
        filterFacultyId = myFac?.id ?? -1;
        filterDeptId = null;
        filterSectionId = null;
      }
      filterRoomId = null;
    } else if (isHod) {
      if (scope === 'COLLEGE') {
        return res.status(403).json({ error: 'HOD / Department Admins can only export timetables within their own department.' });
      }
      if (filterDeptId && actor.departmentId && filterDeptId !== actor.departmentId) {
        return res.status(403).json({ error: 'Department Admins cannot export other departments.' });
      }
      filterDeptId = actor.departmentId ?? filterDeptId;
      scope = scope || 'DEPARTMENT';
    } else {
      scope = scope || 'COLLEGE';
    }

    // Fetch raw entries from either PUBLISHED live table or a DRAFT snapshot version
    let rawEntries: Array<{
      departmentId: number;
      semester: number;
      sectionId: number;
      labBatch?: string | null;
      dayOfWeek: string;
      slotIndex: number;
      startTime: string;
      endTime: string;
      durationSlots?: number;
      entryType: string;
      subjectId?: number | null;
      facultyId?: number | null;
      roomId?: number | null;
      title: string;
      isCancelled?: boolean;
      specificDate?: string | null;
    }> = [];

    let exportStatusLabel: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED';
    let versionLabel = 'Published Official Schedule';

    if (versionMode === 'DRAFT' || versionId) {
      let chosenVersion = null;
      if (versionId) {
        const [v] = await db.select().from(timetableVersions).where(eq(timetableVersions.id, versionId)).limit(1);
        chosenVersion = v || null;
      } else {
        const drafts = await db
          .select()
          .from(timetableVersions)
          .where(eq(timetableVersions.status, 'DRAFT'))
          .orderBy(desc(timetableVersions.createdAt))
          .limit(10);
        chosenVersion =
          drafts.find((d) => !filterDeptId || d.departmentId === filterDeptId) || drafts[0] || null;
      }

      if (chosenVersion && Array.isArray(chosenVersion.snapshot) && chosenVersion.snapshot.length > 0) {
        rawEntries = chosenVersion.snapshot as typeof rawEntries;
        exportStatusLabel = chosenVersion.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT';
        versionLabel = `${chosenVersion.label} (v${chosenVersion.versionNumber} · ${exportStatusLabel})`;
      } else {
        // If no draft snapshot exists yet, clearly fall back to live entries labeled DRAFT if requested
        rawEntries = await db.select().from(timetableEntries);
        exportStatusLabel = versionMode === 'DRAFT' ? 'DRAFT' : 'PUBLISHED';
        versionLabel = versionMode === 'DRAFT' ? 'Working Draft Snapshot' : 'Published Official Schedule';
      }
    } else {
      rawEntries = await db.select().from(timetableEntries);
    }

    // Apply filters
    const dateFrom = typeof b.dateFrom === 'string' && b.dateFrom.trim() ? b.dateFrom.trim() : null;
    const dateTo = typeof b.dateTo === 'string' && b.dateTo.trim() ? b.dateTo.trim() : null;

    let filtered = rawEntries.filter((e) => {
      if (!includeCancelled && e.isCancelled) return false;
      if (filterDeptId && e.departmentId !== filterDeptId) return false;
      if (filterSemester && e.semester !== filterSemester) return false;
      if (filterSectionId && e.sectionId !== filterSectionId) return false;
      if (filterFacultyId && e.facultyId !== filterFacultyId) return false;
      if (filterSubjectId && e.subjectId !== filterSubjectId) return false;
      if (filterRoomId && e.roomId !== filterRoomId) return false;
      if (isStudentOrCr && actor.labBatch && e.labBatch && e.labBatch !== actor.labBatch) {
        return false;
      }
      if (dateFrom && e.specificDate && e.specificDate < dateFrom) return false;
      if (dateTo && e.specificDate && e.specificDate > dateTo) return false;
      return true;
    });

    // Normalize rows
    const rows: NormalizedExportRow[] = filtered
      .map((e) => {
        const dept = deptMap.get(e.departmentId);
        const sec = secMap.get(e.sectionId);
        const subj = e.subjectId ? subjMap.get(e.subjectId) : null;
        const fac = e.facultyId ? facMap.get(e.facultyId) : null;
        const rm = e.roomId ? roomMap.get(e.roomId) : null;
        return {
          day: e.dayOfWeek,
          startTime: e.startTime,
          endTime: e.endTime,
          slotIndex: e.slotIndex ?? 0,
          durationSlots: e.durationSlots ?? 1,
          departmentId: e.departmentId,
          departmentCode: dept?.code || 'VVCE',
          departmentName: dept?.name || 'VVCE Department',
          semester: e.semester,
          sectionId: e.sectionId,
          sectionName: sec?.name || 'A',
          academicYear: sec?.academicYear || currentAcadYear,
          subjectCode: subj?.code || e.entryType,
          subjectName: subj?.name || e.title,
          facultyId: e.facultyId ?? null,
          facultyName: fac?.fullName || 'TBA',
          roomId: e.roomId ?? null,
          roomNumber: rm?.roomNumber || 'TBA',
          classType: e.labBatch ? `${e.entryType} (${e.labBatch})` : e.entryType,
          labBatch: e.labBatch ?? null,
          specificDate: e.specificDate ?? null,
        };
      })
      .sort(
        (a, bRow) =>
          a.departmentCode.localeCompare(bRow.departmentCode) ||
          a.semester - bRow.semester ||
          a.sectionName.localeCompare(bRow.sectionName) ||
          DAYS.indexOf(a.day) - DAYS.indexOf(bRow.day) ||
          a.startTime.localeCompare(bRow.startTime)
      );

    // Build human-readable title and smart filename
    const selDept = filterDeptId ? deptMap.get(filterDeptId) : null;
    const selSec = filterSectionId ? secMap.get(filterSectionId) : null;
    const selFac = filterFacultyId ? facMap.get(filterFacultyId) : null;
    const selSubj = filterSubjectId ? subjMap.get(filterSubjectId) : null;
    const selRoom = filterRoomId ? roomMap.get(filterRoomId) : null;

    let titleText = 'Complete College Timetable';
    let fileBase = 'VVCE_Complete_College_Timetable';
    let deptLabel = selDept ? `${selDept.code} — ${selDept.name}` : 'All Departments';
    let semSecLabel = 'All Semesters & Sections';

    if (selSec) {
      const d = deptMap.get(selSec.departmentId);
      const shortDept = d?.code === 'CSE-AIML' ? 'AIML' : d?.code || 'VVCE';
      titleText = `${d?.name || 'VVCE'} — Semester ${selSec.semester} Section ${selSec.name} Timetable`;
      fileBase = `VVCE_${sanitizeFileSegment(shortDept)}_Sem${selSec.semester}_Section${sanitizeFileSegment(selSec.name)}_Timetable`;
      deptLabel = d ? `${d.code} — ${d.name}` : deptLabel;
      semSecLabel = `Semester ${selSec.semester} · Section ${selSec.name}`;
    } else if (selFac) {
      titleText = `Faculty Teaching Timetable — ${selFac.fullName}`;
      fileBase = `VVCE_Faculty_${sanitizeFileSegment(selFac.fullName)}_Timetable`;
      const d = deptMap.get(selFac.departmentId);
      deptLabel = d ? `${d.code} — ${d.name}` : deptLabel;
      semSecLabel = `${selFac.designation} (${selFac.facultyCode})`;
    } else if (selRoom) {
      titleText = `Room Utilization Timetable — ${selRoom.roomNumber} (${selRoom.building})`;
      fileBase = `VVCE_Room_${sanitizeFileSegment(selRoom.roomNumber)}_Timetable`;
      semSecLabel = `${selRoom.building} · ${selRoom.floor} · Cap ${selRoom.capacity}`;
    } else if (selSubj) {
      titleText = `Subject Timetable — ${selSubj.code} ${selSubj.name}`;
      fileBase = `VVCE_Subject_${sanitizeFileSegment(selSubj.code)}_Timetable`;
      semSecLabel = `Semester ${selSubj.semester}`;
    } else if (selDept && filterSemester) {
      const shortDept = selDept.code === 'CSE-AIML' ? 'AIML' : selDept.code;
      titleText = `${selDept.name} — Semester ${filterSemester} Timetable`;
      fileBase = `VVCE_${sanitizeFileSegment(shortDept)}_Sem${filterSemester}_Timetable`;
      semSecLabel = `Semester ${filterSemester}`;
    } else if (selDept) {
      const shortDept = selDept.code === 'CSE-AIML' ? 'AIML' : selDept.code;
      titleText = `${selDept.name} — Department Timetable`;
      fileBase = `VVCE_${sanitizeFileSegment(shortDept)}_Department_Timetable`;
    } else if (filterSemester) {
      titleText = `Semester ${filterSemester} Timetable`;
      fileBase = `VVCE_Sem${filterSemester}_Timetable`;
      semSecLabel = `Semester ${filterSemester}`;
    }

    if (exportStatusLabel === 'DRAFT') {
      fileBase = `${fileBase}_DRAFT`;
    }
    const generatedOn = new Date().toISOString().slice(0, 10);
    const filename = `${fileBase}.${format}`;

    // Audit export event
    await db.insert(auditLogs).values({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'EXPORT_TIMETABLE',
      entityType: 'timetable',
      entityId: filterSectionId !== null ? String(filterSectionId) : filterDeptId !== null ? String(filterDeptId) : null,
      summary: `Exported ${format.toUpperCase()} timetable (${scope}, ${exportStatusLabel}, ${rows.length} rows) as ${filename}.`,
    });

    // =========================================================================
    // FORMAT 1: CSV (.csv)
    // =========================================================================
    if (format === 'csv') {
      const headers = [
        'Day',
        'Start Time',
        'End Time',
        'Department',
        'Semester',
        'Section',
        'Subject Code',
        'Subject Name',
        'Faculty Name',
        'Room Number',
        'Class Type',
      ];
      const csvLines = [
        headers.join(','),
        ...rows.map((r) =>
          [
            r.day,
            r.startTime,
            r.endTime,
            r.departmentCode,
            r.semester,
            r.sectionName,
            r.subjectCode,
            r.subjectName,
            r.facultyName,
            r.roomNumber,
            r.classType,
          ]
            .map(csvSafeCell)
            .join(',')
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Export-Filename', filename);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Filename');
      return res.send(csvLines.join('\n'));
    }

    // =========================================================================
    // FORMAT 2: EXCEL (.xlsx) via ExcelJS
    // =========================================================================
    if (format === 'xlsx') {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'VVCE SmartCampus';
      workbook.created = new Date();

      const usedNames = new Set<string>();
      const addFormattedSheet = (sheetTitle: string, subtitle: string, sheetRows: NormalizedExportRow[]) => {
        const ws = workbook.addWorksheet(safeWorksheetName(sheetTitle, usedNames), {
          views: [{ state: 'frozen', ySplit: 6 }],
          pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
        });

        ws.mergeCells('A1:K1');
        const c1 = ws.getCell('A1');
        c1.value = `${institutionName} — ${city}`;
        c1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
        c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F294A' } };
        c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        ws.getRow(1).height = 28;

        ws.mergeCells('A2:K2');
        const c2 = ws.getCell('A2');
        c2.value = `${titleText} (${exportStatusLabel})`;
        c2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F294A' } };
        c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        ws.getRow(2).height = 22;

        ws.mergeCells('A3:K3');
        const c3 = ws.getCell('A3');
        c3.value = `Department: ${deptLabel}  |  ${subtitle}  |  Academic Year: ${currentAcadYear}  |  Generated: ${generatedOn}`;
        c3.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };
        c3.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        ws.getRow(3).height = 18;

        ws.mergeCells('A4:K4');
        const c4 = ws.getCell('A4');
        c4.value = `Status: ${versionLabel}  |  Total Scheduled Entries: ${sheetRows.length}`;
        c4.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
        c4.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        ws.getRow(4).height = 16;

        ws.getRow(5).height = 6;

        const headerTitles = [
          'Day',
          'Start Time',
          'End Time',
          'Department',
          'Semester',
          'Section',
          'Subject Code',
          'Subject Name',
          'Faculty Name',
          'Room Number',
          'Class Type',
        ];
        const headerRow = ws.getRow(6);
        headerRow.values = headerTitles;
        headerRow.height = 24;
        headerRow.eachCell((cell) => {
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F294A' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FF0F294A' } },
            bottom: { style: 'medium', color: { argb: 'FFC88A1E' } },
            left: { style: 'thin', color: { argb: 'FF1E3A5F' } },
            right: { style: 'thin', color: { argb: 'FF1E3A5F' } },
          };
        });

        sheetRows.forEach((r, idx) => {
          const row = ws.addRow([
            DAY_LABELS[r.day] || r.day,
            r.startTime,
            r.endTime,
            r.departmentCode,
            r.semester,
            r.sectionName,
            r.subjectCode,
            r.subjectName,
            r.facultyName,
            r.roomNumber,
            r.classType,
          ]);
          row.height = 20;
          const isEven = idx % 2 === 1;
          row.eachCell((cell, colNum) => {
            cell.font = {
              name: 'Calibri',
              size: 9.5,
              bold: colNum === 1 || colNum === 7,
              color: { argb: 'FF0F172A' },
            };
            if (isEven) {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
            }
            cell.alignment = {
              vertical: 'middle',
              horizontal: [2, 3, 4, 5, 6, 7, 10].includes(colNum) ? 'center' : 'left',
              wrapText: true,
            };
            cell.border = {
              top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
              bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
              left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
              right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            };
          });
        });

        ws.autoFilter = {
          from: { row: 6, column: 1 },
          to: { row: Math.max(6, 6 + sheetRows.length), column: 11 },
        };

        const widths = [13, 12, 12, 13, 10, 10, 15, 34, 24, 14, 16];
        widths.forEach((w, i) => {
          ws.getColumn(i + 1).width = w;
        });
      };

      // Group into separate worksheets when exporting multiple sections/departments
      const sectionGroups = new Map<string, NormalizedExportRow[]>();
      for (const r of rows) {
        const key = `${r.departmentCode}_Sem${r.semester}_${r.sectionName}`;
        const list = sectionGroups.get(key) || [];
        list.push(r);
        sectionGroups.set(key, list);
      }

      if (sectionGroups.size > 1 && !selFac && !selRoom) {
        addFormattedSheet('Complete Summary', semSecLabel, rows);
        for (const [key, groupRows] of sectionGroups.entries()) {
          const first = groupRows[0];
          addFormattedSheet(
            key,
            `${first.departmentCode} · Sem ${first.semester} Sec ${first.sectionName}`,
            groupRows
          );
        }
      } else {
        addFormattedSheet(selSec ? `Sem${selSec.semester}_${selSec.name}` : 'Timetable', semSecLabel, rows);
      }

      const buf = Buffer.from(await workbook.xlsx.writeBuffer());
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Export-Filename', filename);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Filename');
      return res.send(buf);
    }

    // =========================================================================
    // FORMAT 3: PRINT-READY PDF (.pdf) via jsPDF + jspdf-autotable
    // =========================================================================
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const logoData = loadVvceLogoBase64();

    const drawHeader = (pageTitle: string, pageSubtitle: string) => {
      doc.setFillColor(15, 41, 74);
      doc.rect(0, 0, pageWidth, 66, 'F');
      doc.setFillColor(200, 138, 30);
      doc.rect(0, 66, pageWidth, 3, 'F');

      let textX = 32;
      if (logoData) {
        try {
          doc.addImage(logoData, 'PNG', 28, 12, 42, 42);
          textX = 80;
        } catch {
          // ignore logo rendering error
        }
      }

      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.text(institutionName.toUpperCase(), textX, 27);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.text(`${city} · Official Academic Timetable`, textX, 41);
      doc.setFontSize(8.5);
      doc.text(`Academic Year: ${currentAcadYear}   |   Generated: ${generatedOn}`, textX, 55);

      // Status Pill top-right
      const statusText = exportStatusLabel === 'DRAFT' ? 'DRAFT SCHEDULE' : 'PUBLISHED';
      const badgeColor: [number, number, number] =
        exportStatusLabel === 'DRAFT' ? [217, 119, 6] : [22, 163, 74];
      doc.setFillColor(...badgeColor);
      doc.roundedRect(pageWidth - 135, 18, 105, 22, 4, 4, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text(statusText, pageWidth - 82.5, 32, { align: 'center' });

      doc.setTextColor(15, 41, 74);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11.5);
      doc.text(pageTitle, 32, 88);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(71, 85, 105);
      doc.text(pageSubtitle, 32, 102);
    };

    // Group by section when rendering weekly grid pages
    const gridGroups = new Map<string, { label: string; subtitle: string; rows: NormalizedExportRow[] }>();
    if (selFac || selRoom || selSubj) {
      gridGroups.set('SINGLE', {
        label: titleText,
        subtitle: `Department: ${deptLabel}  ·  ${semSecLabel}`,
        rows,
      });
    } else {
      for (const r of rows) {
        const key = `${r.departmentId}::${r.semester}::${r.sectionId}`;
        if (!gridGroups.has(key)) {
          gridGroups.set(key, {
            label: `${r.departmentName} (${r.departmentCode}) — Semester ${r.semester} Section ${r.sectionName}`,
            subtitle: `Department: ${r.departmentCode}  ·  Semester ${r.semester}  ·  Section ${r.sectionName}  ·  Academic Year ${r.academicYear}`,
            rows: [],
          });
        }
        gridGroups.get(key)!.rows.push(r);
      }
    }

    if (gridGroups.size === 0) {
      drawHeader(titleText, `Department: ${deptLabel}  ·  ${semSecLabel}`);
      doc.setFontSize(10);
      doc.setTextColor(100, 116, 139);
      doc.text('No scheduled timetable entries match the selected filters.', 32, 135);
    } else {
      let pageIdx = 0;
      for (const grp of gridGroups.values()) {
        if (pageIdx > 0) doc.addPage('a4', 'landscape');
        pageIdx++;
        drawHeader(grp.label, grp.subtitle);

        // Build clean weekly grid rows sorted by unique time slot ranges
        const slotKeys = Array.from(
          new Set(grp.rows.map((r) => `${r.startTime}–${r.endTime}`))
        ).sort();

        if (slotKeys.length > 0 && slotKeys.length <= 12) {
          const tableBody = slotKeys.map((slotKey) => {
            const [sTime, eTime] = slotKey.split('–');
            const cells = [slotKey];
            for (const d of DAYS) {
              const matches = grp.rows.filter(
                (r) => r.day === d && r.startTime === sTime && r.endTime === eTime
              );
              if (matches.length === 0) {
                cells.push('—');
              } else {
                cells.push(
                  matches
                    .map(
                      (m) =>
                        `${m.subjectCode} · ${m.subjectName}\n${m.facultyName} | Room ${m.roomNumber}\n[${m.classType}]`
                    )
                    .join('\n---\n')
                );
              }
            }
            return cells;
          });

          autoTable(doc, {
            startY: 114,
            head: [['Time Slot', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']],
            body: tableBody,
            theme: 'grid',
            margin: { left: 28, right: 28, bottom: 38 },
            styles: {
              fontSize: 7.5,
              cellPadding: 4.5,
              overflow: 'linebreak',
              valign: 'top',
              textColor: [15, 23, 42],
              lineColor: [203, 213, 225],
              lineWidth: 0.5,
            },
            headStyles: {
              fillColor: [15, 41, 74],
              textColor: [255, 255, 255],
              fontStyle: 'bold',
              halign: 'center',
              fontSize: 8.5,
            },
            columnStyles: {
              0: { cellWidth: 68, fontStyle: 'bold', halign: 'center', fillColor: [248, 250, 252] },
            },
            alternateRowStyles: { fillColor: [252, 253, 255] },
          });
        } else {
          // Flat detailed tabular listing when slots are heterogeneous
          autoTable(doc, {
            startY: 114,
            head: [['Day', 'Time', 'Subject Code', 'Subject Name', 'Faculty', 'Room', 'Type']],
            body: grp.rows.map((r) => [
              r.day,
              `${r.startTime}–${r.endTime}`,
              r.subjectCode,
              r.subjectName,
              r.facultyName,
              r.roomNumber,
              r.classType,
            ]),
            theme: 'grid',
            margin: { left: 28, right: 28, bottom: 38 },
            styles: { fontSize: 8, cellPadding: 4.5, textColor: [15, 23, 42] },
            headStyles: { fillColor: [15, 41, 74], textColor: [255, 255, 255], fontStyle: 'bold' },
          });
        }
      }
    }

    // Add Page X of Y footer across all pages
    const totalPages = doc.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      doc.setDrawColor(226, 232, 240);
      doc.line(28, pageHeight - 28, pageWidth - 28, pageHeight - 28);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `VVCE SmartCampus · ${institutionName}, ${city} (${exportStatusLabel})`,
        28,
        pageHeight - 15
      );
      doc.text(`Page ${i} of ${totalPages}`, pageWidth - 28, pageHeight - 15, { align: 'right' });
    }

    const pdfBuffer = Buffer.from(doc.output('arraybuffer'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Export-Filename', filename);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Filename');
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('Timetable export error:', err);
    res.status(500).json({ error: 'Unable to generate timetable export right now.' });
  }
});

export default router;
