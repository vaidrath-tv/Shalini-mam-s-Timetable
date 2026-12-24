import fs from 'node:fs';
import path from 'node:path';
import { Router, type Response } from 'express';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  academicYears,
  auditLogs,
  buildingFloors,
  buildings,
  campusSettings,
  departmentBuildingAccess,
  departments,
  events,
  rooms,
  sections,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  consumeRateLimit,
  requireAuth,
  requireRoles,
  type AuthRequest,
} from './auth.ts';
import {
  ROOM_MANAGE_ROLES,
  canManageRoomsAndBlocks,
  isRoomAutoSchedulable,
  normalizeBuildingMatchKey,
  parseFloorLevelOrder,
} from '../lib/roomTypes.ts';
import {
  ensureBuildingFloorsExist,
  getBlockDeleteCheck,
  getEnrichedBuildingsAndUnassigned,
  getFloorDeleteCheck,
  isPgUniqueViolation,
} from './roomsService.ts';

const router = Router();

interface CalendarExportRow {
  source: 'BLOCK' | 'EVENT';
  id: number;
  title: string;
  category: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  scopeLabel: string;
  location: string;
  notes: string;
}

const VVCE_BLOCKS_SEED: Array<{
  code: string;
  name: string;
  floorsCount: number;
  description: string;
  departments: Array<{
    code: string;
    name: string;
    intake: number;
    establishedYear: number;
  }>;
}> = [
  {
    code: 'M-BLOCK',
    name: 'M-Block',
    floorsCount: 5,
    description: 'Computer Science & Engineering, CSE (AI & ML), and M.Tech CSE academic block.',
    departments: [
      { code: 'CSE', name: 'Computer Science & Engineering', intake: 720, establishedYear: 1997 },
      { code: 'CSE-AIML', name: 'Computer Science & Engineering (AI & ML)', intake: 180, establishedYear: 2020 },
      { code: 'MTECH-CSE', name: 'M.Tech in Computer Science & Engineering', intake: 18, establishedYear: 2014 },
    ],
  },
  {
    code: 'C-BLOCK',
    name: 'C-Block',
    floorsCount: 4,
    description: 'Electronics & Communication, Electrical & Electronics, and M.Tech ECE block.',
    departments: [
      { code: 'ECE', name: 'Electronics & Communication Engineering', intake: 300, establishedYear: 1997 },
      { code: 'EEE', name: 'Electrical & Electronics Engineering', intake: 60, establishedYear: 2004 },
      { code: 'MTECH-ECE', name: 'M.Tech in Electronics & Communication Engineering', intake: 18, establishedYear: 2025 },
    ],
  },
  {
    code: 'D-BLOCK',
    name: 'D-Block',
    floorsCount: 4,
    description: 'Mechanical Engineering academic and laboratories block.',
    departments: [
      { code: 'ME', name: 'Mechanical Engineering', intake: 120, establishedYear: 1997 },
    ],
  },
  {
    code: 'B-BLOCK',
    name: 'B-Block',
    floorsCount: 4,
    description: 'Civil Engineering and M.Tech Civil Engineering academic block.',
    departments: [
      { code: 'CV', name: 'Civil Engineering', intake: 60, establishedYear: 2013 },
      { code: 'MTECH-CV', name: 'M.Tech in Civil Engineering', intake: 18, establishedYear: 2025 },
    ],
  },
  {
    code: 'E-BLOCK',
    name: 'E-Block',
    floorsCount: 3,
    description: 'Master of Business Administration (MBA) Management Studies block.',
    departments: [
      { code: 'MBA', name: 'Master of Business Administration', intake: 180, establishedYear: 2008 },
    ],
  },
  {
    code: 'A-BLOCK',
    name: 'A-Block',
    floorsCount: 3,
    description: 'Master of Computer Applications (MCA) Postgraduate block.',
    departments: [
      { code: 'MCA', name: 'Master of Computer Applications', intake: 120, establishedYear: 2024 },
    ],
  },
];

function loadVvceLogoBase64(): string | null {
  try {
    const candidates = [
      path.resolve(process.cwd(), 'public/assets/vvce-logo.png'),
      path.resolve(process.cwd(), 'dist/assets/vvce-logo.png'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function escapeIcsText(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function isoToCompactDate(iso: string): string {
  return iso.replace(/-/g, '').slice(0, 8);
}

function addOneDayIso(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  return d.toISOString().slice(0, 10);
}

function formatMonthHeading(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(isoDate);
  if (!m) return 'Scheduled';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function formatBlockTypeLabel(raw: string): string {
  const map: Record<string, string> = {
    HOLIDAY: 'Holiday',
    EXAM_PERIOD: 'CCE / SEE Exam Window',
    INTERNAL_ASSESSMENT: 'CCE / Internal Assessment',
    SEMESTER_END_EXAM: 'SEE Exam Window',
    SEMESTER_BREAK: 'Semester Break',
    INSTITUTIONAL_EVENT: 'Institutional Event',
    COLLEGE_EVENT: 'Campus Event',
    TECHNICAL: 'Technical Event',
    WORKSHOP: 'Workshop',
    HACKATHON: 'Hackathon',
    SEMINAR: 'Seminar / Guest Lecture',
    SPORTS: 'Sports',
    CULTURAL: 'Cultural',
    EXAM: 'Examination',
  };
  return map[raw.toUpperCase()] || raw.replace(/_/g, ' ');
}

function isDateInAcademicYear(isoDate: string, academicYear: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(academicYear.trim());
  if (!m) return true;
  const startYear = Number(m[1]);
  const endYear = startYear + 1;
  // Standard Indian engineering academic year spans Jul startYear to Jul endYear
  const minDate = `${startYear}-06-01`;
  const maxDate = `${endYear}-07-31`;
  return isoDate >= minDate && isoDate <= maxDate;
}

// ============================================================================
// TASK B: ACADEMIC CALENDAR DOWNLOAD (PDF, ICS, XLSX)
// GET /api/calendar/export?format=pdf|ics|xlsx&academicYear=&semester=
// ============================================================================
router.get('/calendar/export', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;

    // Rate limit: 20 downloads per minute per authenticated user
    const rl = await consumeRateLimit(`cal_export:${actor.id}`, 20, 60 * 1000);
    if (!rl.allowed) {
      return res.status(429).json({
        error: `Too many calendar export requests. Please try again in ${rl.retrySec} seconds.`,
      });
    }

    const format = String(req.query.format || 'pdf').trim().toLowerCase();
    if (!['pdf', 'ics', 'xlsx'].includes(format)) {
      return res.status(400).json({ error: 'Invalid export format. Choose pdf, ics, or xlsx.' });
    }

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isStudentOrCr = actor.role === 'STUDENT' || actor.role === 'CR';
    const isFaculty = actor.role === 'FACULTY';

    const [allYears, allDepts, allBlocks, allEvents, brandingRow] = await Promise.all([
      db.select().from(academicYears),
      db.select().from(departments),
      db.select().from(academicCalendarBlocks).orderBy(asc(academicCalendarBlocks.startDate)),
      db.select().from(events).orderBy(asc(events.eventDate)),
      db.select().from(campusSettings).where(eq(campusSettings.key, 'branding')).limit(1),
    ]);

    const currentYear = allYears.find((y) => y.isCurrent)?.label || actor.academicYear || '2026-27';
    const academicYear = String(req.query.academicYear || currentYear).trim() || currentYear;
    const requestedSemester = req.query.semester ? Number(req.query.semester) : null;
    const requestedDeptId = req.query.departmentId ? Number(req.query.departmentId) : null;

    // Enforce scoping: students & faculty only get what applies to them (+ college-wide)
    const effectiveDeptId = isAdmin
      ? actor.role === 'HOD' || actor.role === 'DEPT_ADMIN'
        ? requestedDeptId || actor.departmentId || null
        : requestedDeptId
      : actor.departmentId || null;

    const effectiveSemester = isAdmin
      ? requestedSemester
      : isStudentOrCr
      ? actor.semester || requestedSemester || null
      : requestedSemester;

    const deptById = new Map(allDepts.map((d) => [d.id, d]));

    const rows: CalendarExportRow[] = [];

    for (const blk of allBlocks) {
      if (!blk.startDate) continue;
      if (req.query.academicYear && blk.academicYear && blk.academicYear !== academicYear && !isDateInAcademicYear(blk.startDate, academicYear)) {
        continue;
      }
      if (effectiveDeptId && blk.departmentId && blk.departmentId !== effectiveDeptId) continue;

      const deptLabel = blk.departmentId ? deptById.get(blk.departmentId)?.code || `Dept #${blk.departmentId}` : 'College-Wide';
      rows.push({
        source: 'BLOCK',
        id: blk.id,
        title: blk.title,
        category: formatBlockTypeLabel(blk.blockType),
        startDate: blk.startDate,
        endDate: blk.endDate || blk.startDate,
        scopeLabel: `${deptLabel} · ${blk.affectsAll ? 'All Semesters' : 'Scoped'}`,
        location: 'VVCE Mysuru',
        notes: blk.description || '',
      });
    }

    const excludedEventStatuses = new Set(['CANCELLED', 'REJECTED', 'PENDING_APPROVAL', 'ARCHIVED']);
    for (const ev of allEvents) {
      if (excludedEventStatuses.has(String(ev.status || '').toUpperCase())) continue;
      if (!ev.eventDate) continue;
      if (req.query.academicYear && !isDateInAcademicYear(ev.eventDate, academicYear)) continue;

      if (effectiveDeptId && ev.departmentId && ev.departmentId !== effectiveDeptId) continue;
      if (effectiveSemester && ev.semester && ev.semester !== effectiveSemester) continue;

      const deptLabel = ev.departmentId ? deptById.get(ev.departmentId)?.code || `Dept #${ev.departmentId}` : 'College-Wide';
      const semLabel = ev.semester ? `Sem ${ev.semester}` : 'All Semesters';
      rows.push({
        source: 'EVENT',
        id: ev.id,
        title: ev.title,
        category: formatBlockTypeLabel(ev.category || 'COLLEGE_EVENT'),
        startDate: ev.eventDate,
        endDate: ev.eventDate,
        scopeLabel: `${deptLabel} · ${semLabel}`,
        location: ev.venue || 'VVCE Campus',
        notes: [ev.startTime && ev.endTime ? `${ev.startTime}–${ev.endTime}` : '', ev.organizer || '', ev.description || '']
          .filter(Boolean)
          .join(' · ')
          .slice(0, 220),
      });
    }

    // If strict academicYear filter returned 0 rows, fall back to all scoped rows so calendar is never blank
    if (rows.length === 0 && req.query.academicYear) {
      for (const blk of allBlocks) {
        if (effectiveDeptId && blk.departmentId && blk.departmentId !== effectiveDeptId) continue;
        const deptLabel = blk.departmentId ? deptById.get(blk.departmentId)?.code || `Dept #${blk.departmentId}` : 'College-Wide';
        rows.push({
          source: 'BLOCK',
          id: blk.id,
          title: blk.title,
          category: formatBlockTypeLabel(blk.blockType),
          startDate: blk.startDate,
          endDate: blk.endDate || blk.startDate,
          scopeLabel: `${deptLabel} · ${blk.affectsAll ? 'All Semesters' : 'Scoped'}`,
          location: 'VVCE Mysuru',
          notes: blk.description || '',
        });
      }
      for (const ev of allEvents) {
        if (excludedEventStatuses.has(String(ev.status || '').toUpperCase())) continue;
        if (effectiveDeptId && ev.departmentId && ev.departmentId !== effectiveDeptId) continue;
        if (effectiveSemester && ev.semester && ev.semester !== effectiveSemester) continue;
        const deptLabel = ev.departmentId ? deptById.get(ev.departmentId)?.code || `Dept #${ev.departmentId}` : 'College-Wide';
        const semLabel = ev.semester ? `Sem ${ev.semester}` : 'All Semesters';
        rows.push({
          source: 'EVENT',
          id: ev.id,
          title: ev.title,
          category: formatBlockTypeLabel(ev.category || 'COLLEGE_EVENT'),
          startDate: ev.eventDate,
          endDate: ev.eventDate,
          scopeLabel: `${deptLabel} · ${semLabel}`,
          location: ev.venue || 'VVCE Campus',
          notes: [ev.startTime && ev.endTime ? `${ev.startTime}–${ev.endTime}` : '', ev.organizer || '']
            .filter(Boolean)
            .join(' · '),
        });
      }
    }

    rows.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title));

    const safeYear = academicYear.replace(/[^a-zA-Z0-9-]/g, '-');
    const branding = (brandingRow[0]?.value as { institutionName?: string; city?: string } | undefined) || {};
    const institutionName = branding.institutionName || 'Vidyavardhaka College of Engineering';
    const city = branding.city || 'Mysuru, Karnataka';
    const scopeSummary = [
      effectiveDeptId ? deptById.get(effectiveDeptId)?.code || `Dept #${effectiveDeptId}` : 'All Departments',
      effectiveSemester ? `Semester ${effectiveSemester}` : 'All Semesters',
    ].join(' · ');

    // --- ICS EXPORT (RFC 5545 All-Day Events) ---
    if (format === 'ics') {
      const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
      const lines: string[] = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//VVCE SmartCampus//Academic Calendar//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        `X-WR-CALNAME:VVCE Academic Calendar ${academicYear}`,
        'X-WR-TIMEZONE:Asia/Kolkata',
      ];

      for (const r of rows) {
        const dtStart = isoToCompactDate(r.startDate);
        const dtEnd = isoToCompactDate(addOneDayIso(r.endDate || r.startDate));
        lines.push('BEGIN:VEVENT');
        lines.push(`UID:vvce-cal-${r.source.toLowerCase()}-${r.id}@vvce.ac.in`);
        lines.push(`DTSTAMP:${dtStamp}`);
        lines.push(`DTSTART;VALUE=DATE:${dtStart}`);
        lines.push(`DTEND;VALUE=DATE:${dtEnd}`);
        lines.push(`SUMMARY:${escapeIcsText(r.title)}`);
        lines.push(`CATEGORIES:${escapeIcsText(r.category)}`);
        lines.push(`LOCATION:${escapeIcsText(r.location)}`);
        const desc = [r.scopeLabel, r.notes].filter(Boolean).join(' — ');
        if (desc) lines.push(`DESCRIPTION:${escapeIcsText(desc)}`);
        lines.push('STATUS:CONFIRMED');
        lines.push('TRANSP:TRANSPARENT');
        lines.push('END:VEVENT');
      }

      lines.push('END:VCALENDAR');
      const icsBody = `${lines.join('\r\n')}\r\n`;
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="VVCE-Academic-Calendar-${safeYear}.ics"`);
      return res.send(icsBody);
    }

    // --- EXCEL (XLSX) EXPORT ---
    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'VVCE SmartCampus';
      wb.created = new Date();

      const ws = wb.addWorksheet(`Calendar ${safeYear}`.slice(0, 31));
      ws.mergeCells('A1:G1');
      ws.getCell('A1').value = `${institutionName}, ${city}`;
      ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF0F294A' } };
      ws.mergeCells('A2:G2');
      ws.getCell('A2').value = `Academic Calendar ${academicYear} · Scope: ${scopeSummary} · Exported ${new Date().toLocaleDateString('en-IN')}`;
      ws.getCell('A2').font = { size: 10, color: { argb: 'FF475569' } };
      ws.addRow([]);

      const headerRow = ws.addRow(['Month', 'Start Date', 'End Date', 'Category / Type', 'Event / Academic Block', 'Scope', 'Venue & Notes']);
      headerRow.eachCell((cell) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F294A' } };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      });

      for (const r of rows) {
        ws.addRow([
          formatMonthHeading(r.startDate),
          r.startDate,
          r.endDate,
          r.category,
          r.title,
          r.scopeLabel,
          [r.location, r.notes].filter(Boolean).join(' · '),
        ]);
      }

      ws.columns = [
        { width: 18 },
        { width: 14 },
        { width: 14 },
        { width: 24 },
        { width: 34 },
        { width: 24 },
        { width: 42 },
      ];

      const buf = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="VVCE-Academic-Calendar-${safeYear}.xlsx"`);
      return res.send(Buffer.from(buf));
    }

    // --- PDF EXPORT (Print-ready Month-Wise Academic Calendar) ---
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const logoBase64 = loadVvceLogoBase64();

    // Header banner
    doc.setFillColor(15, 41, 74);
    doc.rect(0, 0, pageW, 78, 'F');
    if (logoBase64) {
      try {
        doc.addImage(logoBase64, 'PNG', 36, 14, 48, 48);
      } catch {
        // ignore logo errors
      }
    }
    const textX = logoBase64 ? 96 : 36;
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(institutionName, textX, 32);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(226, 232, 240);
    doc.text(`${city} · Official Academic Calendar (${academicYear})`, textX, 49);
    doc.setFontSize(8.5);
    doc.setTextColor(253, 224, 71);
    doc.text(`Scope: ${scopeSummary}   |   Generated: ${new Date().toLocaleDateString('en-IN')}`, textX, 64);

    // Group rows month-wise
    const monthGroups = new Map<string, CalendarExportRow[]>();
    for (const r of rows) {
      const mKey = formatMonthHeading(r.startDate);
      if (!monthGroups.has(mKey)) monthGroups.set(mKey, []);
      monthGroups.get(mKey)!.push(r);
    }

    let cursorY = 98;
    if (monthGroups.size === 0) {
      doc.setTextColor(71, 85, 105);
      doc.setFontSize(10);
      doc.text('No academic calendar blocks or approved events found for the selected scope.', 36, cursorY);
    } else {
      for (const [monthLabel, items] of monthGroups.entries()) {
        if (cursorY > 710) {
          doc.addPage();
          cursorY = 48;
        }
        doc.setTextColor(15, 41, 74);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.text(monthLabel, 36, cursorY);
        cursorY += 8;

        autoTable(doc, {
          startY: cursorY,
          margin: { left: 36, right: 36 },
          head: [['Dates', 'Type', 'Event / Academic Milestone', 'Scope & Details']],
          body: items.map((it) => [
            it.startDate === it.endDate ? it.startDate : `${it.startDate} to ${it.endDate}`,
            it.category,
            it.title,
            [it.scopeLabel, it.location !== 'VVCE Mysuru' ? it.location : '', it.notes].filter(Boolean).join(' · '),
          ]),
          styles: { fontSize: 8.5, cellPadding: 5, textColor: [30, 41, 59] },
          headStyles: { fillColor: [15, 41, 74], textColor: [255, 255, 255], fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [248, 250, 252] },
          columnStyles: {
            0: { cellWidth: 105 },
            1: { cellWidth: 105 },
            2: { cellWidth: 145 },
          },
        });
        cursorY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || cursorY + 40) + 18;
      }
    }

    const pdfBuf = Buffer.from(doc.output('arraybuffer'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="VVCE-Academic-Calendar-${safeYear}.pdf"`);
    return res.send(pdfBuf);
  } catch (err) {
    console.error('Calendar export error:', err);
    return res.status(500).json({ error: 'Unable to export academic calendar.' });
  }
});

// ============================================================================
// TASK C: BUILDINGS, FLOORS, DEPARTMENT-BUILDING ACCESS & LOAD VVCE BLOCKS
// ============================================================================
router.get('/buildings', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const data = await getEnrichedBuildingsAndUnassigned();
    res.json({
      buildings: data.buildings,
      access: data.access,
      unassignedGroups: data.unassignedGroups,
      unassignedRoomCount: data.unassignedRoomCount,
      canManage: canManageRoomsAndBlocks(req.authUser?.role),
    });
  } catch (err) {
    console.error('List buildings error:', err);
    res.status(500).json({ error: 'Unable to load campus buildings.' });
  }
});

router.get('/buildings/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const buildingId = Number(req.params.id);
    if (!Number.isInteger(buildingId) || buildingId <= 0) {
      return res.status(400).json({ error: 'Invalid block ID.' });
    }
    const data = await getEnrichedBuildingsAndUnassigned();
    const bld = data.buildings.find((b) => b.id === buildingId);
    if (!bld) {
      return res.status(404).json({ error: 'Academic block not found.' });
    }
    const bName = normalizeBuildingMatchKey(bld.name);
    const bCode = normalizeBuildingMatchKey(bld.code);
    const blockRooms = data.allRooms.filter((r) => {
      if (r.buildingId === bld.id) return true;
      if (r.buildingId == null) {
        const rb = normalizeBuildingMatchKey(r.building);
        return rb === bName || rb === bCode;
      }
      return false;
    });

    const floorsSorted = [...(bld.floorsList || [])].sort(
      (a, b) => a.levelOrder - b.levelOrder || a.id - b.id
    );
    const roomsByFloorId = new Map<number, typeof blockRooms>();
    const ungroupedRooms: typeof blockRooms = [];
    for (const r of blockRooms) {
      const matchedFloor =
        (r.floorId != null ? floorsSorted.find((f) => f.id === r.floorId) : null) ||
        floorsSorted.find((f) => f.name.trim().toLowerCase() === r.floor.trim().toLowerCase()) ||
        null;
      if (matchedFloor) {
        const list = roomsByFloorId.get(matchedFloor.id) || [];
        list.push(r);
        roomsByFloorId.set(matchedFloor.id, list);
      } else {
        ungroupedRooms.push(r);
      }
    }

    const floorsWithRooms = floorsSorted.map((f) => ({
      ...f,
      rooms: (roomsByFloorId.get(f.id) || []).sort((a, b) =>
        a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true })
      ),
    }));

    const deleteCheck = await getBlockDeleteCheck(buildingId);

    res.json({
      building: bld,
      floors: floorsWithRooms,
      ungroupedRooms,
      totalRooms: blockRooms.length,
      canManage: canManageRoomsAndBlocks(req.authUser?.role),
      deleteCheck: {
        blocked: deleteCheck.blockers.blocked,
        summary: deleteCheck.blockers.summary,
        items: deleteCheck.blockers.items,
        counts: deleteCheck.counts,
      },
    });
  } catch (err) {
    console.error('Get building detail error:', err);
    res.status(500).json({ error: 'Unable to load block details.' });
  }
});

router.post('/buildings', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { code, name, floors, floorsCount, description, homeDepartmentIds } = req.body || {};
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) {
      return res.status(400).json({ error: 'Block code and name are required.' });
    }
    const parsedFloors = Math.max(1, Math.min(20, Math.floor(Number(floors ?? floorsCount ?? 4) || 4)));

    const [created] = await db
      .insert(buildings)
      .values({
        code: cleanCode,
        name: cleanName,
        floors: parsedFloors,
        description: String(description || '').trim(),
        active: true,
      })
      .returning();

    const createdFloors = await ensureBuildingFloorsExist(created.id, parsedFloors);

    if (Array.isArray(homeDepartmentIds)) {
      const validDeptIds = Array.from(
        new Set(homeDepartmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))
      );
      for (const deptId of validDeptIds) {
        await db.insert(departmentBuildingAccess).values({
          departmentId: deptId,
          buildingId: created.id,
          accessType: 'HOME',
          priority: 1,
        });
        await db.update(departments).set({ building: created.name }).where(eq(departments.id, deptId));
      }
    }

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'CREATE_BUILDING',
      entityType: 'building',
      entityId: String(created.id),
      summary: `Created campus block ${created.name} (${created.code}) with ${createdFloors.length} floor(s).`,
    });
    res.status(201).json({ ...created, floorsList: createdFloors });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'A block with this code already exists.' });
    }
    console.error('Create building error:', err);
    res.status(400).json({ error: 'Unable to create block. Ensure code is unique.' });
  }
});

router.patch('/buildings/:id', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const buildingId = Number(req.params.id);
    if (!Number.isInteger(buildingId) || buildingId <= 0) {
      return res.status(400).json({ error: 'Invalid block ID.' });
    }
    const [existing] = await db.select().from(buildings).where(eq(buildings.id, buildingId)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Academic block not found.' });
    }

    const { name, code, description, floors, floorsCount, homeDepartmentIds } = req.body || {};
    const patch: Partial<typeof buildings.$inferInsert> = {};

    if (name !== undefined) {
      const cleanName = String(name || '').trim();
      if (!cleanName) return res.status(400).json({ error: 'Block name cannot be empty.' });
      patch.name = cleanName;
    }
    if (code !== undefined) {
      const cleanCode = String(code || '').trim().toUpperCase();
      if (!cleanCode) return res.status(400).json({ error: 'Block code cannot be empty.' });
      patch.code = cleanCode;
    }
    if (description !== undefined) {
      patch.description = String(description || '').trim();
    }
    const rawFloors = floors ?? floorsCount;
    let nextFloorCount = existing.floors;
    if (rawFloors !== undefined) {
      nextFloorCount = Math.max(1, Math.min(20, Math.floor(Number(rawFloors) || 1)));
      patch.floors = nextFloorCount;
    }

    let updated = existing;
    if (Object.keys(patch).length > 0) {
      [updated] = await db
        .update(buildings)
        .set(patch)
        .where(eq(buildings.id, buildingId))
        .returning();
    }

    // Keep text building name in sync on rooms linked to this block if renamed
    if (updated.name !== existing.name) {
      await db
        .update(rooms)
        .set({ building: updated.name })
        .where(eq(rooms.buildingId, buildingId));
    }

    // Ensure any newly requested floor levels exist without deleting existing custom floors
    await ensureBuildingFloorsExist(buildingId, nextFloorCount);

    // Sync HOME department mappings if explicitly provided
    if (Array.isArray(homeDepartmentIds)) {
      const desiredIds = new Set(
        homeDepartmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      );
      const currentHomeRows = await db
        .select()
        .from(departmentBuildingAccess)
        .where(
          and(
            eq(departmentBuildingAccess.buildingId, buildingId),
            eq(departmentBuildingAccess.accessType, 'HOME')
          )
        );
      for (const row of currentHomeRows) {
        if (!desiredIds.has(row.departmentId)) {
          await db.delete(departmentBuildingAccess).where(eq(departmentBuildingAccess.id, row.id));
        }
      }
      const existingAllForBuilding = await db
        .select()
        .from(departmentBuildingAccess)
        .where(eq(departmentBuildingAccess.buildingId, buildingId));
      const existingByDept = new Map(existingAllForBuilding.map((r) => [r.departmentId, r]));

      for (const deptId of desiredIds) {
        const cur = existingByDept.get(deptId);
        if (cur) {
          if (cur.accessType !== 'HOME') {
            await db
              .update(departmentBuildingAccess)
              .set({ accessType: 'HOME', priority: 1 })
              .where(eq(departmentBuildingAccess.id, cur.id));
          }
        } else {
          await db.insert(departmentBuildingAccess).values({
            departmentId: deptId,
            buildingId,
            accessType: 'HOME',
            priority: 1,
          });
        }
        await db.update(departments).set({ building: updated.name }).where(eq(departments.id, deptId));
      }
    }

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'UPDATE_BUILDING',
      entityType: 'building',
      entityId: String(buildingId),
      beforeState: existing as unknown as Record<string, unknown>,
      afterState: updated as unknown as Record<string, unknown>,
      summary: `Updated campus block ${updated.name} (${updated.code}).`,
    });

    const data = await getEnrichedBuildingsAndUnassigned();
    const enriched = data.buildings.find((b) => b.id === buildingId) || updated;
    res.json(enriched);
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'Another block already uses this code.' });
    }
    console.error('Update building error:', err);
    res.status(500).json({ error: 'Unable to update block.' });
  }
});

router.delete('/buildings/:id', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const buildingId = Number(req.params.id);
    if (!Number.isInteger(buildingId) || buildingId <= 0) {
      return res.status(400).json({ error: 'Invalid block ID.' });
    }
    const check = await getBlockDeleteCheck(buildingId);
    if (!check.building) {
      return res.status(404).json({ error: 'Academic block not found.' });
    }
    if (check.blockers.blocked) {
      return res.status(409).json({
        error: `Cannot delete block "${check.building.name}" because it is in use by ${check.blockers.summary}. Remove or reassign those items first.`,
        blockers: check.blockers.items,
        counts: check.counts,
      });
    }

    await db.delete(buildings).where(eq(buildings.id, buildingId));

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'DELETE_BUILDING',
      entityType: 'building',
      entityId: String(buildingId),
      beforeState: check.building as unknown as Record<string, unknown>,
      summary: `Deleted empty campus block ${check.building.name} (${check.building.code}).`,
    });

    res.json({ deleted: true, id: buildingId, name: check.building.name });
  } catch (err) {
    console.error('Delete building error:', err);
    res.status(500).json({ error: 'Unable to delete block.' });
  }
});

// Floor CRUD
router.post('/buildings/:id/floors', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const buildingId = Number(req.params.id);
    if (!Number.isInteger(buildingId) || buildingId <= 0) {
      return res.status(400).json({ error: 'Invalid block ID.' });
    }
    const [bld] = await db.select().from(buildings).where(eq(buildings.id, buildingId)).limit(1);
    if (!bld) return res.status(404).json({ error: 'Academic block not found.' });

    const cleanName = String(req.body?.name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'Floor name is required (e.g., Ground Floor, 4th Floor).' });
    }
    const levelOrder =
      req.body?.levelOrder !== undefined && req.body?.levelOrder !== '' && Number.isFinite(Number(req.body.levelOrder))
        ? Math.floor(Number(req.body.levelOrder))
        : parseFloorLevelOrder(cleanName);

    const [dup] = await db
      .select({ id: buildingFloors.id })
      .from(buildingFloors)
      .where(
        and(
          eq(buildingFloors.buildingId, buildingId),
          sql`LOWER(TRIM(${buildingFloors.name})) = LOWER(TRIM(${cleanName}))`
        )
      )
      .limit(1);
    if (dup) {
      return res.status(409).json({ error: `Floor "${cleanName}" already exists in ${bld.name}.` });
    }

    const [created] = await db
      .insert(buildingFloors)
      .values({
        buildingId,
        name: cleanName,
        levelOrder,
        active: true,
      })
      .returning();

    const allFloors = await db
      .select({ id: buildingFloors.id })
      .from(buildingFloors)
      .where(eq(buildingFloors.buildingId, buildingId));
    if (allFloors.length > bld.floors) {
      await db.update(buildings).set({ floors: allFloors.length }).where(eq(buildings.id, buildingId));
    }

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'CREATE_BUILDING_FLOOR',
      entityType: 'building_floor',
      entityId: String(created.id),
      summary: `Added floor "${created.name}" to block ${bld.name}.`,
    });

    res.status(201).json(created);
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'A floor with this name already exists in this block.' });
    }
    console.error('Create floor error:', err);
    res.status(500).json({ error: 'Unable to add floor.' });
  }
});

router.patch('/buildings/:id/floors/:floorId', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const buildingId = Number(req.params.id);
    const floorId = Number(req.params.floorId);
    if (!Number.isInteger(buildingId) || buildingId <= 0 || !Number.isInteger(floorId) || floorId <= 0) {
      return res.status(400).json({ error: 'Invalid block or floor ID.' });
    }
    const [existing] = await db
      .select()
      .from(buildingFloors)
      .where(and(eq(buildingFloors.id, floorId), eq(buildingFloors.buildingId, buildingId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Floor not found in this block.' });

    const cleanName = req.body?.name !== undefined ? String(req.body.name || '').trim() : existing.name;
    if (!cleanName) return res.status(400).json({ error: 'Floor name cannot be empty.' });

    if (cleanName.toLowerCase() !== existing.name.trim().toLowerCase()) {
      const [dup] = await db
        .select({ id: buildingFloors.id })
        .from(buildingFloors)
        .where(
          and(
            eq(buildingFloors.buildingId, buildingId),
            sql`LOWER(TRIM(${buildingFloors.name})) = LOWER(TRIM(${cleanName}))`
          )
        )
        .limit(1);
      if (dup) {
        return res.status(409).json({ error: `Another floor named "${cleanName}" already exists in this block.` });
      }
    }

    const levelOrder =
      req.body?.levelOrder !== undefined && req.body?.levelOrder !== '' && Number.isFinite(Number(req.body.levelOrder))
        ? Math.floor(Number(req.body.levelOrder))
        : existing.levelOrder;

    const [updated] = await db
      .update(buildingFloors)
      .set({ name: cleanName, levelOrder })
      .where(eq(buildingFloors.id, floorId))
      .returning();

    // Sync room floor text for rooms linked to this floor
    if (updated.name !== existing.name) {
      await db
        .update(rooms)
        .set({ floor: updated.name })
        .where(eq(rooms.floorId, floorId));
    }

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'UPDATE_BUILDING_FLOOR',
      entityType: 'building_floor',
      entityId: String(floorId),
      beforeState: existing as unknown as Record<string, unknown>,
      afterState: updated as unknown as Record<string, unknown>,
      summary: `Renamed floor "${existing.name}" to "${updated.name}" (block #${buildingId}).`,
    });

    res.json(updated);
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'A floor with this name already exists in this block.' });
    }
    console.error('Update floor error:', err);
    res.status(500).json({ error: 'Unable to update floor.' });
  }
});

router.delete('/buildings/:id/floors/:floorId', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const buildingId = Number(req.params.id);
    const floorId = Number(req.params.floorId);
    if (!Number.isInteger(buildingId) || buildingId <= 0 || !Number.isInteger(floorId) || floorId <= 0) {
      return res.status(400).json({ error: 'Invalid block or floor ID.' });
    }
    const check = await getFloorDeleteCheck(buildingId, floorId);
    if (!check.floor) return res.status(404).json({ error: 'Floor not found in this block.' });
    if (check.blockers.blocked) {
      return res.status(409).json({
        error: `Cannot remove floor "${check.floor.name}" because it is in use by ${check.blockers.summary}. Move or delete those spaces first.`,
        blockers: check.blockers.items,
        counts: check.counts,
      });
    }

    await db.delete(buildingFloors).where(eq(buildingFloors.id, floorId));

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'DELETE_BUILDING_FLOOR',
      entityType: 'building_floor',
      entityId: String(floorId),
      beforeState: check.floor as unknown as Record<string, unknown>,
      summary: `Removed empty floor "${check.floor.name}" from block #${buildingId}.`,
    });

    res.json({ deleted: true, id: floorId, name: check.floor.name });
  } catch (err) {
    console.error('Delete floor error:', err);
    res.status(500).json({ error: 'Unable to remove floor.' });
  }
});

router.post('/buildings/access', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const departmentId = Number(req.body?.departmentId);
    const buildingId = Number(req.body?.buildingId);
    const accessType = String(req.body?.accessType || 'HOME').toUpperCase();
    const priority = Math.max(1, Number(req.body?.priority || 1));
    if (!departmentId || !buildingId || !['HOME', 'ALLOWED', 'SHARED'].includes(accessType)) {
      return res.status(400).json({ error: 'Valid departmentId, buildingId, and accessType (HOME|ALLOWED|SHARED) required.' });
    }
    const existing = await db
      .select()
      .from(departmentBuildingAccess)
      .where(and(eq(departmentBuildingAccess.departmentId, departmentId), eq(departmentBuildingAccess.buildingId, buildingId)))
      .limit(1);
    let saved;
    if (existing[0]) {
      [saved] = await db
        .update(departmentBuildingAccess)
        .set({ accessType, priority })
        .where(eq(departmentBuildingAccess.id, existing[0].id))
        .returning();
    } else {
      [saved] = await db
        .insert(departmentBuildingAccess)
        .values({ departmentId, buildingId, accessType, priority })
        .returning();
    }
    if (accessType === 'HOME') {
      const [bRow] = await db.select().from(buildings).where(eq(buildings.id, buildingId)).limit(1);
      if (bRow) {
        await db.update(departments).set({ building: bRow.name }).where(eq(departments.id, departmentId));
      }
    }
    res.json(saved);
  } catch (err) {
    console.error('Set building access error:', err);
    res.status(500).json({ error: 'Unable to update department building access.' });
  }
});

router.post(
  '/buildings/load-vvce-blocks',
  requireAuth,
  requireRoles(...ROOM_MANAGE_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const existingBuildings = await db.select().from(buildings);
      const buildingByCode = new Map(existingBuildings.map((b) => [b.code.toUpperCase(), b]));
      const existingDepts = await db.select().from(departments);
      const deptByCode = new Map(existingDepts.map((d) => [d.code.toUpperCase(), d]));
      const existingAccess = await db.select().from(departmentBuildingAccess);
      const accessKeySet = new Map(existingAccess.map((a) => [`${a.departmentId}:${a.buildingId}`, a]));

      let buildingsUpserted = 0;
      let departmentsUpdated = 0;
      let accessLinksUpserted = 0;

      for (const blk of VVCE_BLOCKS_SEED) {
        let bRow = buildingByCode.get(blk.code.toUpperCase());
        if (!bRow) {
          [bRow] = await db
            .insert(buildings)
            .values({
              code: blk.code,
              name: blk.name,
              floors: blk.floorsCount,
              description: blk.description,
              active: true,
            })
            .returning();
          buildingByCode.set(bRow.code.toUpperCase(), bRow);
        } else {
          [bRow] = await db
            .update(buildings)
            .set({
              name: blk.name,
              floors: Math.max(bRow.floors, blk.floorsCount),
              description: bRow.description || blk.description,
              active: true,
            })
            .where(eq(buildings.id, bRow.id))
            .returning();
        }
        await ensureBuildingFloorsExist(bRow.id, bRow.floors);
        buildingsUpserted += 1;

        for (const dep of blk.departments) {
          let dRow = deptByCode.get(dep.code.toUpperCase());
          if (!dRow) {
            [dRow] = await db
              .insert(departments)
              .values({
                code: dep.code,
                name: dep.name,
                hodName: '',
                building: blk.name,
                intake: dep.intake,
                establishedYear: dep.establishedYear,
                active: true,
                isDemo: false,
              })
              .returning();
            deptByCode.set(dRow.code.toUpperCase(), dRow);
          } else {
            [dRow] = await db
              .update(departments)
              .set({
                building: blk.name,
                intake: dep.intake,
                establishedYear: dep.establishedYear,
              })
              .where(eq(departments.id, dRow.id))
              .returning();
          }
          departmentsUpdated += 1;

          const key = `${dRow.id}:${bRow.id}`;
          const existingLink = accessKeySet.get(key);
          if (!existingLink) {
            const [createdLink] = await db
              .insert(departmentBuildingAccess)
              .values({
                departmentId: dRow.id,
                buildingId: bRow.id,
                accessType: 'HOME',
                priority: 1,
              })
              .returning();
            accessKeySet.set(key, createdLink);
          } else if (existingLink.accessType !== 'HOME' || existingLink.priority !== 1) {
            await db
              .update(departmentBuildingAccess)
              .set({ accessType: 'HOME', priority: 1 })
              .where(eq(departmentBuildingAccess.id, existingLink.id));
          }
          accessLinksUpserted += 1;
        }
      }

      await db.insert(auditLogs).values({
        actorId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        actorRole: req.authUser!.role,
        action: 'LOAD_VVCE_BLOCKS',
        entityType: 'building',
        entityId: 'vvce-blocks',
        summary: `Loaded VVCE blocks (${buildingsUpserted} blocks, ${departmentsUpdated} department profiles updated, ${accessLinksUpserted} HOME links upserted; existing custom blocks and unassigned rooms preserved).`,
      });

      res.json({
        ok: true,
        buildingsUpserted,
        departmentsUpdated,
        accessLinksUpserted,
        message: `Loaded ${buildingsUpserted} VVCE blocks (M/C/D/B/E/A-Block) and mapped ${departmentsUpdated} departments. Existing blocks and legacy rooms were preserved untouched.`,
      });
    } catch (err) {
      console.error('Load VVCE blocks error:', err);
      res.status(500).json({ error: 'Unable to load VVCE blocks.' });
    }
  }
);

// ============================================================================
// WORKSTREAM 3.6: SECTION HOME CLASSROOM ASSIGNMENT
// ============================================================================
router.patch(
  '/sections/:id/home-room',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const sectionId = Number(req.params.id);
      const rawRoomId = req.body?.homeRoomId;
      const homeRoomId = rawRoomId === null || rawRoomId === '' || rawRoomId === undefined ? null : Number(rawRoomId);

      const [sec] = await db.select().from(sections).where(eq(sections.id, sectionId)).limit(1);
      if (!sec) return res.status(404).json({ error: 'Section not found.' });

      if ((actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') && actor.departmentId && sec.departmentId !== actor.departmentId) {
        return res.status(403).json({ error: 'Department admins and HODs can only assign home classrooms for their own department.' });
      }

      let roomLabel = 'Unassigned';
      if (homeRoomId !== null) {
        const [roomRow] = await db.select().from(rooms).where(eq(rooms.id, homeRoomId)).limit(1);
        if (!roomRow || !roomRow.active) {
          return res.status(404).json({ error: 'Selected room not found or inactive.' });
        }
        roomLabel = `${roomRow.roomNumber} (${roomRow.building})`;
      }

      const [updated] = await db
        .update(sections)
        .set({ homeRoomId })
        .where(eq(sections.id, sectionId))
        .returning();

      await db.insert(auditLogs).values({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'ASSIGN_SECTION_HOME_ROOM',
        entityType: 'section',
        entityId: String(sectionId),
        summary: `Assigned home classroom ${roomLabel} to Section ${sec.name} (Sem ${sec.semester}).`,
      });

      res.json(updated);
    } catch (err) {
      console.error('Assign section home room error:', err);
      res.status(500).json({ error: 'Unable to update section home classroom.' });
    }
  }
);

router.post(
  '/sections/auto-assign-home-rooms',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const commit = Boolean(req.body?.commit);
      const requestedDeptId = req.body?.departmentId ? Number(req.body.departmentId) : null;
      const targetDeptId =
        actor.role === 'HOD' || actor.role === 'DEPT_ADMIN'
          ? actor.departmentId || requestedDeptId
          : requestedDeptId;

      const [allDepts, allBuildings, allAccess, allRooms, allSections] = await Promise.all([
        db.select().from(departments),
        db.select().from(buildings),
        db.select().from(departmentBuildingAccess),
        db.select().from(rooms).where(eq(rooms.active, true)),
        db.select().from(sections).orderBy(asc(sections.departmentId), asc(sections.semester), asc(sections.name)),
      ]);

      const deptMap = new Map(allDepts.map((d) => [d.id, d]));
      const bldMap = new Map(allBuildings.map((b) => [b.id, b]));
      const scopedSections = targetDeptId
        ? allSections.filter((s) => s.departmentId === targetDeptId)
        : allSections;

      // Track already-claimed home rooms across sections in this run
      const usedRoomIds = new Set<number>();
      const assignments: Array<{
        sectionId: number;
        sectionLabel: string;
        studentCount: number;
        roomId: number | null;
        roomNumber: string | null;
        building: string | null;
        floor: string | null;
        warning?: string;
      }> = [];

      const classrooms = allRooms.filter(
        (r) =>
          isRoomAutoSchedulable(r) &&
          (r.roomType === 'CLASSROOM' || r.roomType === 'SEMINAR_HALL')
      );

      // Group by department & sort by semester so same-semester sections stay on same floor
      for (const sec of scopedSections) {
        const dept = deptMap.get(sec.departmentId);
        const homeBuildingIds = allAccess
          .filter((a) => a.departmentId === sec.departmentId && a.accessType === 'HOME')
          .map((a) => a.buildingId);
        const homeNames = new Set<string>(
          homeBuildingIds
            .map((bid) => bldMap.get(bid)?.name.toLowerCase())
            .filter((x): x is string => Boolean(x))
        );
        if (dept?.building) homeNames.add(dept.building.toLowerCase());

        const candidatePool = classrooms
          .filter((r) => !usedRoomIds.has(r.id) && r.capacity >= Math.max(1, sec.studentCount || 0))
          .sort((a, b) => {
            const aHome = homeNames.has(a.building.toLowerCase()) ? 0 : 1;
            const bHome = homeNames.has(b.building.toLowerCase()) ? 0 : 1;
            if (aHome !== bHome) return aHome - bHome;
            const aClass = a.roomType === 'CLASSROOM' ? 0 : 1;
            const bClass = b.roomType === 'CLASSROOM' ? 0 : 1;
            if (aClass !== bClass) return aClass - bClass;
            // Group by floor first, then closest capacity fit
            const floorCmp = String(a.floor || '').localeCompare(String(b.floor || ''), undefined, { numeric: true });
            if (floorCmp !== 0) return floorCmp;
            return a.capacity - b.capacity || a.roomNumber.localeCompare(b.roomNumber);
          });

        const chosen = candidatePool[0] || null;
        if (chosen) {
          usedRoomIds.add(chosen.id);
          assignments.push({
            sectionId: sec.id,
            sectionLabel: `${dept?.code || 'DEPT'} Sem ${sec.semester} - ${sec.name}`,
            studentCount: sec.studentCount,
            roomId: chosen.id,
            roomNumber: chosen.roomNumber,
            building: chosen.building,
            floor: chosen.floor,
            warning: !homeNames.has(chosen.building.toLowerCase())
              ? `Assigned outside HOME block (${chosen.building})`
              : undefined,
          });
        } else {
          assignments.push({
            sectionId: sec.id,
            sectionLabel: `${dept?.code || 'DEPT'} Sem ${sec.semester} - ${sec.name}`,
            studentCount: sec.studentCount,
            roomId: null,
            roomNumber: null,
            building: null,
            floor: null,
            warning: `No free classroom with capacity >= ${sec.studentCount} available.`,
          });
        }
      }

      if (commit) {
        const assignedIds = assignments.filter((a) => a.roomId !== null);
        for (const a of assignedIds) {
          await db.update(sections).set({ homeRoomId: a.roomId }).where(eq(sections.id, a.sectionId));
        }
        await db.insert(auditLogs).values({
          actorId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'AUTO_ASSIGN_HOME_ROOMS',
          entityType: 'section',
          entityId: targetDeptId ? `dept-${targetDeptId}` : 'all',
          summary: `Auto-assigned home classrooms for ${assignedIds.length} of ${assignments.length} sections.`,
        });
      }

      res.json({
        committed: commit,
        totalSections: assignments.length,
        assignedCount: assignments.filter((a) => a.roomId !== null).length,
        assignments,
      });
    } catch (err) {
      console.error('Auto-assign home rooms error:', err);
      res.status(500).json({ error: 'Unable to auto-assign section home classrooms.' });
    }
  }
);

export default router;
