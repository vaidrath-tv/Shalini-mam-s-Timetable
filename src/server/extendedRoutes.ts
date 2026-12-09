import { Router, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { db } from '../db/index.ts';
import {
  academicCalendarBlocks,
  auditLogs,
  calendarDayOverrides,
  changeRequests,
  departments,
  eventParticipationClaims,
  events,
  facultyAssignments,
  facultyProfiles,
  notificationAcknowledgments,
  notifications,
  personalCalendarEvents,
  roomBookings,
  rooms,
  sections,
  subjects,
  timingConfigs,
  timetableEntries,
  users,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  STAFF_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  type AuthRequest,
  type UserRole,
} from './auth.ts';
import {
  isWeekdayCode,
  resolveEffectiveDay,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules.ts';

const extendedRoutes = Router();

const PRIVATE_UPLOAD_DIR = path.resolve(process.cwd(), '.vvce-private-uploads');
const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024; // 3 MB per document
const DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

async function writeExtendedAudit(params: {
  actor?: AuthRequest['authUser'];
  action: string;
  entityType: string;
  entityId?: string | number | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  summary: string;
}) {
  try {
    await db.insert(auditLogs).values({
      actorId: params.actor?.id ?? null,
      actorEmail: params.actor?.email ?? 'system',
      actorRole: params.actor?.role ?? 'SYSTEM',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : null,
      beforeState: params.beforeState ?? null,
      afterState: params.afterState ?? null,
      summary: params.summary,
    });
  } catch (err) {
    console.error('Extended audit log insert failed:', err);
  }
}

function parseMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
  return h * 60 + min;
}

function timesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  const sA = parseMinutes(startA);
  const eA = parseMinutes(endA);
  const sB = parseMinutes(startB);
  const eB = parseMinutes(endB);
  if (sA < 0 || eA < 0 || sB < 0 || eB < 0) return false;
  return sA < eB && sB < eA;
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function dateToDayCode(isoDate?: string | null): string {
  if (isoDate && isValidIsoDate(isoDate)) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return DAY_CODES[dt.getUTCDay()];
  }
  const today = DAY_CODES[new Date().getDay()];
  return today;
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function nowHHMM(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function addMinutesHHMM(hhmm: string, delta: number): string {
  const mins = parseMinutes(hhmm);
  if (mins < 0) return '10:30';
  const clamped = Math.min(23 * 60 + 55, Math.max(0, mins + delta));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

function sanitizeFileName(raw: string): string {
  const cleaned = String(raw || 'document')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .slice(0, 120);
  return cleaned || 'document';
}

function detectAllowedFileMagic(buffer: Buffer): { mimeType: string; ext: string } | null {
  if (buffer.length < 4) return null;
  // PDF: %PDF-
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return { mimeType: 'application/pdf', ext: '.pdf' };
  }
  // PNG: 89 50 4E 47
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { mimeType: 'image/png', ext: '.png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }
  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: '.webp' };
  }
  return null;
}

async function storePrivateClaimDocuments(
  rawDocs: unknown
): Promise<{
  saved: Array<{
    id: string;
    docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE';
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storageName: string;
    uploadedAt: string;
  }>;
  error?: string;
}> {
  if (!Array.isArray(rawDocs) || rawDocs.length === 0) {
    return { saved: [] };
  }
  if (rawDocs.length > 5) {
    return { saved: [], error: 'A maximum of 5 supporting documents can be uploaded per submission.' };
  }

  await fs.mkdir(PRIVATE_UPLOAD_DIR, { recursive: true });
  const saved: Array<{
    id: string;
    docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE';
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storageName: string;
    uploadedAt: string;
  }> = [];

  for (const item of rawDocs) {
    if (!item || typeof item !== 'object') {
      return { saved: [], error: 'Invalid document attachment payload.' };
    }
    const obj = item as Record<string, unknown>;
    const rawDocType = String(obj.docType || 'SUPPORTING').toUpperCase();
    const docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE' =
      rawDocType === 'PERMISSION_LETTER' || rawDocType === 'CERTIFICATE' ? rawDocType : 'SUPPORTING';
    const rawFileName = sanitizeFileName(String(obj.fileName || 'document.pdf'));
    const dataUrl = String(obj.dataUrl || obj.base64Data || '').trim();
    if (!dataUrl) {
      return { saved: [], error: `File "${rawFileName}" is empty.` };
    }

    const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    let buf: Buffer;
    try {
      buf = Buffer.from(base64Part, 'base64');
    } catch {
      return { saved: [], error: `Unable to decode uploaded file "${rawFileName}".` };
    }

    if (buf.length === 0 || buf.length > MAX_DOCUMENT_BYTES) {
      return {
        saved: [],
        error: `File "${rawFileName}" must be between 1 byte and 3 MB.`,
      };
    }

    const detected = detectAllowedFileMagic(buf);
    if (!detected) {
      return {
        saved: [],
        error: `File "${rawFileName}" is not a valid PDF, PNG, JPEG, or WebP document.`,
      };
    }

    const id = crypto.randomUUID();
    const storageName = `${id}${detected.ext}`;
    const destPath = path.resolve(PRIVATE_UPLOAD_DIR, storageName);
    if (!destPath.startsWith(PRIVATE_UPLOAD_DIR + path.sep)) {
      return { saved: [], error: 'Invalid file storage path.' };
    }

    await fs.writeFile(destPath, buf);
    saved.push({
      id,
      docType,
      fileName: rawFileName,
      mimeType: detected.mimeType,
      sizeBytes: buf.length,
      storageName,
      uploadedAt: new Date().toISOString(),
    });
  }

  return { saved };
}

// ============================================================================
// SHARED ROOM AVAILABILITY VALIDATOR & ROOM CHANGE PUBLISHER
// ============================================================================

export async function validateRoomAvailability(params: {
  roomId: number;
  date?: string | null;
  dayOfWeek?: string | null;
  startTime: string;
  endTime: string;
  excludeEntryId?: number | null;
  requiredCapacity?: number | null;
}) {
  const [allRooms, allEntries, allBookings, allEvents, allSections] = await Promise.all([
    db.select().from(rooms),
    db.select().from(timetableEntries),
    db.select().from(roomBookings),
    db.select().from(events),
    db.select().from(sections),
  ]);

  const targetRoom = allRooms.find((r) => r.id === params.roomId);
  if (!targetRoom) {
    return {
      valid: false,
      conflicts: ['Selected room does not exist in VVCE campus records.'],
      warnings: [] as string[],
      suggestedRooms: [] as Array<{ id: number; roomNumber: string; building: string; capacity: number; roomType: string }>,
    };
  }

  const sectionMap = new Map(allSections.map((s) => [s.id, s]));
  const date = params.date && isValidIsoDate(params.date) ? params.date : todayIsoDate();
  const dayCode = (params.dayOfWeek || dateToDayCode(date)).toUpperCase();
  const conflicts: string[] = [];
  const warnings: string[] = [];

  if (!targetRoom.active) {
    conflicts.push(`${targetRoom.roomNumber} is currently marked unavailable or under maintenance.`);
  }
  if (targetRoom.restrictions && /mainten|closed|unavailable|repair|restricted/i.test(targetRoom.restrictions)) {
    conflicts.push(`${targetRoom.roomNumber} has an active restriction: ${targetRoom.restrictions}`);
  }
  if (params.requiredCapacity && targetRoom.capacity < params.requiredCapacity) {
    conflicts.push(
      `Capacity mismatch: ${targetRoom.roomNumber} seats ${targetRoom.capacity}, but ${params.requiredCapacity} students/attendees are required.`
    );
  }
  if (dayCode === 'SUN') {
    warnings.push('Selected date falls on a Sunday; regular weekday academic schedules are closed.');
  }

  const evaluateRoomConflicts = (room: typeof targetRoom) => {
    const roomConflicts: string[] = [];
    if (!room.active) {
      roomConflicts.push('Room inactive / under maintenance');
    }
    if (room.restrictions && /mainten|closed|unavailable|repair|restricted/i.test(room.restrictions)) {
      roomConflicts.push(`Restricted: ${room.restrictions}`);
    }
    // 1. Official timetable conflict
    for (const entry of allEntries) {
      if (entry.isCancelled || entry.roomId !== room.id) continue;
      if (params.excludeEntryId && entry.id === params.excludeEntryId) continue;
      if (entry.dayOfWeek !== dayCode) continue;
      if (timesOverlap(params.startTime, params.endTime, entry.startTime, entry.endTime)) {
        const sec = sectionMap.get(entry.sectionId);
        roomConflicts.push(
          `Official class "${entry.title}" (${sec ? `Sem ${sec.semester} Sec ${sec.name}` : 'Scheduled class'}) occupies ${room.roomNumber} from ${entry.startTime} to ${entry.endTime}.`
        );
      }
    }
    // 2. Approved room bookings conflict
    for (const booking of allBookings) {
      if (booking.roomId !== room.id || booking.status !== 'APPROVED') continue;
      if (booking.bookingDate !== date) continue;
      if (timesOverlap(params.startTime, params.endTime, booking.startTime, booking.endTime)) {
        roomConflicts.push(
          `Approved reservation "${booking.title}" occupies ${room.roomNumber} from ${booking.startTime} to ${booking.endTime}.`
        );
      }
    }
    // 3. Official campus events conflict
    for (const ev of allEvents) {
      if (ev.status === 'CANCELLED' || ev.status === 'COMPLETED') continue;
      if (ev.eventDate !== date) continue;
      const venueNorm = ev.venue.toLowerCase();
      if (!venueNorm.includes(room.roomNumber.toLowerCase())) continue;
      if (timesOverlap(params.startTime, params.endTime, ev.startTime, ev.endTime)) {
        roomConflicts.push(
          `Official event "${ev.title}" is scheduled in ${ev.venue} from ${ev.startTime} to ${ev.endTime}.`
        );
      }
    }
    return roomConflicts;
  };

  for (const c of evaluateRoomConflicts(targetRoom)) {
    if (!conflicts.includes(c)) conflicts.push(c);
  }

  // Suggest alternative conflict-free rooms meeting capacity
  const suggestedRooms = allRooms
    .filter((r) => {
      if (r.id === targetRoom.id || !r.active) return false;
      if (params.requiredCapacity && r.capacity < params.requiredCapacity) return false;
      return evaluateRoomConflicts(r).length === 0;
    })
    .sort((a, b) => a.capacity - b.capacity)
    .slice(0, 6)
    .map((r) => ({
      id: r.id,
      roomNumber: r.roomNumber,
      building: r.building,
      capacity: r.capacity,
      roomType: r.roomType,
    }));

  return {
    valid: conflicts.length === 0,
    conflicts,
    warnings,
    suggestedRooms,
    room: targetRoom,
  };
}

export async function publishRoomChangeAndNotify(params: {
  entryId: number;
  newRoomId: number;
  changeDate?: string | null;
  reason: string;
  actor: NonNullable<AuthRequest['authUser']>;
  requestId?: number | null;
}) {
  const [entry] = await db.select().from(timetableEntries).where(eq(timetableEntries.id, params.entryId)).limit(1);
  if (!entry) {
    throw new Error('Timetable class entry not found.');
  }

  const [sectionRows, roomRows, facultyRows, subjectRows] = await Promise.all([
    db.select().from(sections).where(eq(sections.id, entry.sectionId)).limit(1),
    db.select().from(rooms),
    entry.facultyId ? db.select().from(facultyProfiles).where(eq(facultyProfiles.id, entry.facultyId)).limit(1) : Promise.resolve([]),
    entry.subjectId ? db.select().from(subjects).where(eq(subjects.id, entry.subjectId)).limit(1) : Promise.resolve([]),
  ]);

  const sec = sectionRows[0];
  const oldRoom = roomRows.find((r) => r.id === entry.roomId);
  const newRoom = roomRows.find((r) => r.id === params.newRoomId);
  if (!newRoom) {
    throw new Error('Selected new room does not exist.');
  }

  const effectiveDate = params.changeDate && isValidIsoDate(params.changeDate) ? params.changeDate : todayIsoDate();
  const validation = await validateRoomAvailability({
    roomId: newRoom.id,
    date: effectiveDate,
    dayOfWeek: entry.dayOfWeek,
    startTime: entry.startTime,
    endTime: entry.endTime,
    excludeEntryId: entry.id,
    requiredCapacity: sec?.studentCount ?? null,
  });

  if (!validation.valid) {
    const err = new Error(validation.conflicts[0] || 'Selected room is unavailable due to a scheduling conflict.');
    (err as Error & { statusCode?: number; conflicts?: string[]; suggestedRooms?: unknown[] }).statusCode = 409;
    (err as Error & { conflicts?: string[] }).conflicts = validation.conflicts;
    (err as Error & { suggestedRooms?: unknown[] }).suggestedRooms = validation.suggestedRooms;
    throw err;
  }

  const oldRoomLabel = oldRoom ? `${oldRoom.roomNumber} (${oldRoom.building})` : 'Unassigned';
  const newRoomLabel = `${newRoom.roomNumber} (${newRoom.building})`;
  const subjectLabel = subjectRows[0] ? `${subjectRows[0].code} — ${subjectRows[0].name}` : entry.title;
  const sectionLabel = sec ? `Sem ${sec.semester} Section ${sec.name}` : `Section #${entry.sectionId}`;
  const timeLabel = `${entry.startTime}–${entry.endTime}`;
  const cleanReason = params.reason.trim();

  const [updatedEntry] = await db
    .update(timetableEntries)
    .set({
      roomId: newRoom.id,
      substitutionReason: `Room changed from ${oldRoom?.roomNumber || 'TBA'} to ${newRoom.roomNumber} (${effectiveDate}): ${cleanReason}`,
      updatedBy: params.actor.id,
      updatedAt: new Date(),
    })
    .where(eq(timetableEntries.id, entry.id))
    .returning();

  const structuredMessage =
    `CLASSROOM CHANGE\n` +
    `Subject: ${subjectLabel}\n` +
    `Section: ${sectionLabel}\n` +
    `Date: ${effectiveDate} (${entry.dayOfWeek})\n` +
    `Time: ${timeLabel}\n` +
    `Old Room: ${oldRoomLabel}\n` +
    `New Room: ${newRoomLabel}\n` +
    `Reason: ${cleanReason}\n` +
    `Changed by: ${params.actor.fullName} (${params.actor.role.replace(/_/g, ' ')})`;

  const sharedMeta = {
    requiresAck: true,
    actionView: 'timetable',
    entryId: entry.id,
    requestId: params.requestId ?? null,
    subject: subjectLabel,
    section: sectionLabel,
    date: effectiveDate,
    dayOfWeek: entry.dayOfWeek,
    time: timeLabel,
    oldRoom: oldRoomLabel,
    newRoom: newRoomLabel,
    reason: cleanReason,
    changedBy: params.actor.fullName,
  };

  // Targeted notifications: affected students, CR, relevant faculty, HOD, and Admin
  const notificationInserts: Array<typeof notifications.$inferInsert> = [
    {
      targetSectionId: entry.sectionId,
      targetDepartmentId: entry.departmentId,
      targetRole: 'STUDENT',
      category: 'ROOM_CHANGE',
      priority: 'URGENT',
      title: `CLASSROOM CHANGE: ${entry.title} moved to ${newRoom.roomNumber}`,
      message: structuredMessage,
      metadata: sharedMeta,
      createdBy: params.actor.id,
    },
    {
      targetSectionId: entry.sectionId,
      targetDepartmentId: entry.departmentId,
      targetRole: 'CR',
      category: 'ROOM_CHANGE',
      priority: 'URGENT',
      title: `CLASSROOM CHANGE: ${entry.title} moved to ${newRoom.roomNumber}`,
      message: structuredMessage,
      metadata: sharedMeta,
      createdBy: params.actor.id,
    },
    {
      targetDepartmentId: entry.departmentId,
      targetRole: 'HOD',
      category: 'ROOM_CHANGE',
      priority: 'HIGH',
      title: `CLASSROOM CHANGE: ${sectionLabel} (${entry.title})`,
      message: structuredMessage,
      metadata: sharedMeta,
      createdBy: params.actor.id,
    },
    {
      targetRole: 'SUPER_ADMIN',
      category: 'ROOM_CHANGE',
      priority: 'NORMAL',
      title: `CLASSROOM CHANGE: ${sectionLabel} (${oldRoom?.roomNumber || 'TBA'} → ${newRoom.roomNumber})`,
      message: structuredMessage,
      metadata: sharedMeta,
      createdBy: params.actor.id,
    },
  ];

  const fac = facultyRows[0];
  if (fac?.userId) {
    notificationInserts.push({
      userId: fac.userId,
      category: 'ROOM_CHANGE',
      priority: 'URGENT',
      title: `CLASSROOM CHANGE: Your ${entry.title} class moved to ${newRoom.roomNumber}`,
      message: structuredMessage,
      metadata: sharedMeta,
      createdBy: params.actor.id,
    });
  }

  await db.insert(notifications).values(notificationInserts);

  await writeExtendedAudit({
    actor: params.actor,
    action: 'PUBLISH_ROOM_CHANGE',
    entityType: 'timetable_entry',
    entityId: entry.id,
    beforeState: {
      roomId: entry.roomId,
      roomNumber: oldRoom?.roomNumber ?? null,
      building: oldRoom?.building ?? null,
      sectionId: entry.sectionId,
    },
    afterState: {
      roomId: newRoom.id,
      roomNumber: newRoom.roomNumber,
      building: newRoom.building,
      date: effectiveDate,
      reason: cleanReason,
      requestId: params.requestId ?? null,
    },
    summary: `Changed classroom for ${subjectLabel} (${sectionLabel}, ${entry.dayOfWeek} ${timeLabel}) from ${oldRoom?.roomNumber || 'TBA'} to ${newRoom.roomNumber}. Reason: ${cleanReason}`,
  });

  return {
    entry: updatedEntry,
    oldRoom: oldRoomLabel,
    newRoom: newRoomLabel,
    date: effectiveDate,
  };
}

// ============================================================================
// 1. FREE TIME FINDER — MODE A: FIND FACULTY + MEETING REQUEST
// ============================================================================

extendedRoutes.get('/free-time/faculty', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const search = String(req.query.search || '').trim().toLowerCase();
    const departmentId = req.query.departmentId ? Number(req.query.departmentId) : null;
    const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;
    const dateParam = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date : todayIsoDate();
    const dayParam = typeof req.query.day === 'string' && req.query.day.trim()
      ? req.query.day.trim().toUpperCase()
      : dateToDayCode(dateParam);
    const startTime = typeof req.query.startTime === 'string' && parseMinutes(req.query.startTime) >= 0
      ? req.query.startTime.trim()
      : nowHHMM();
    const endTime = typeof req.query.endTime === 'string' && parseMinutes(req.query.endTime) >= 0
      ? req.query.endTime.trim()
      : addMinutesHHMM(startTime, 60);
    const onlyAvailable = String(req.query.onlyAvailable || 'false') === 'true';
    const onlyMyFaculty = String(req.query.onlyMyFaculty || 'false') === 'true';

    const [allFaculty, allDepts, allSubjects, allSections, allRooms, allEntries, allAssignments, allTimings, allOverridesRaw, allBlocks] =
      await Promise.all([
        db.select().from(facultyProfiles),
        db.select().from(departments),
        db.select().from(subjects),
        db.select().from(sections),
        db.select().from(rooms),
        db.select().from(timetableEntries),
        db.select().from(facultyAssignments),
        db.select().from(timingConfigs),
        db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, dateParam)),
        db.select().from(academicCalendarBlocks),
      ]);

    const dayOverrides: CalendarDayOverrideRecord[] = allOverridesRaw.map((o) => ({
      id: o.id,
      academicYear: o.academicYear,
      date: o.date,
      kind: o.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY',
      followsDay: isWeekdayCode(o.followsDay) ? o.followsDay : null,
      scope: o.scope === 'DEPARTMENT' || o.scope === 'SEMESTER' ? o.scope : 'COLLEGE',
      semester: o.semester ?? null,
      departmentId: o.departmentId ?? null,
      reason: o.reason ?? null,
    }));

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const subjectMap = new Map(allSubjects.map((s) => [s.id, s]));
    const sectionMap = new Map(allSections.map((s) => [s.id, s]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));

    // Standard academic slots from timing config B (or first config)
    const defaultTiming = allTimings.find((t) => t.groupName === 'B') || allTimings[0];
    const standardSlots = (defaultTiming?.slots || []).filter((s) => !s.isBreak);

    // Determine faculty teaching the logged-in student's section
    const mySectionFacultyIds = new Set<number>();
    if (actor.sectionId) {
      for (const e of allEntries) {
        if (!e.isCancelled && e.sectionId === actor.sectionId && e.facultyId) {
          mySectionFacultyIds.add(e.facultyId);
        }
      }
      for (const a of allAssignments) {
        if (a.sectionId === actor.sectionId) {
          mySectionFacultyIds.add(a.facultyId);
        }
      }
    }

    const results = [];

    for (const fac of allFaculty) {
      if (fac.status === 'INACTIVE') continue;
      if (departmentId && fac.departmentId !== departmentId) continue;

      const facAllEntries = allEntries.filter((e) => !e.isCancelled && e.facultyId === fac.id);
      const facAssignments = allAssignments.filter((a) => a.facultyId === fac.id);

      const handledSubjectIdSet = new Set<number>();
      for (const sid of fac.eligibleSubjectIds || []) handledSubjectIdSet.add(sid);
      for (const a of facAssignments) handledSubjectIdSet.add(a.subjectId);
      for (const e of facAllEntries) {
        if (e.subjectId) handledSubjectIdSet.add(e.subjectId);
      }

      if (subjectId && !handledSubjectIdSet.has(subjectId)) continue;

      const subjectsHandled = Array.from(handledSubjectIdSet)
        .map((sid) => {
          const s = subjectMap.get(sid);
          return s ? `${s.code} — ${s.name}` : null;
        })
        .filter((x): x is string => Boolean(x));

      const dept = deptMap.get(fac.departmentId);
      const teachesMySection = mySectionFacultyIds.has(fac.id);

      if (onlyMyFaculty && !teachesMySection) continue;

      if (search) {
        const hay = `${fac.fullName} ${fac.email} ${fac.designation} ${dept?.code || ''} ${dept?.name || ''} ${subjectsHandled.join(' ')}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }

      // Calculate availability strictly from real timetable entries & status
      let status: 'FREE' | 'IN_CLASS' | 'BUSY' | 'UNKNOWN' = 'UNKNOWN';
      let statusLabel = 'Availability unknown';
      let currentActivity: string | null = null;
      let location: string | null = dept?.building ? `${dept.code} Faculty Cabin · ${dept.building}` : null;

      const dayEntries = facAllEntries
        .filter((e) => {
          if (e.specificDate) return e.specificDate === dateParam;
          const eff = resolveEffectiveDay(
            dateParam,
            { semester: e.semester, departmentId: e.departmentId },
            dayOverrides,
            allBlocks
          );
          return eff.isWorking && eff.effectiveDay === e.dayOfWeek;
        })
        .sort((a, b) => parseMinutes(a.startTime) - parseMinutes(b.startTime));

      const facDateRes = resolveEffectiveDay(dateParam, { departmentId: fac.departmentId }, dayOverrides, allBlocks);

      const availableTimeSlots: Array<{ startTime: string; endTime: string; label: string }> = [];
      let nextClass: {
        title: string;
        startTime: string;
        endTime: string;
        roomNumber: string;
        sectionLabel: string;
      } | null = null;

      if (fac.status === 'ON_LEAVE') {
        status = 'BUSY';
        statusLabel = 'On Leave / Unavailable';
        currentActivity = 'Faculty is currently marked on leave.';
      } else if (!facDateRes.isWorking && dayEntries.length === 0) {
        status = 'UNKNOWN';
        statusLabel = facDateRes.badge || 'Non-working Day';
        currentActivity = facDateRes.note;
      } else if (facAllEntries.length === 0) {
        // NEVER claim Free when no timetable data exists!
        status = 'UNKNOWN';
        statusLabel = 'Availability unknown';
        currentActivity = 'No scheduled timetable entries found for this faculty.';
      } else {
        // Compute available slots from standard teaching slots minus busy timetable entries
        for (const slot of standardSlots) {
          const busy = dayEntries.some((e) => timesOverlap(slot.startTime, slot.endTime, e.startTime, e.endTime));
          if (!busy) {
            availableTimeSlots.push({
              startTime: slot.startTime,
              endTime: slot.endTime,
              label: `${slot.startTime}–${slot.endTime}`,
            });
          }
        }

        const overlappingClass = dayEntries.find((e) => timesOverlap(startTime, endTime, e.startTime, e.endTime));
        if (overlappingClass) {
          const rm = overlappingClass.roomId ? roomMap.get(overlappingClass.roomId) : null;
          const sec = sectionMap.get(overlappingClass.sectionId);
          status = 'IN_CLASS';
          statusLabel = 'In Class';
          currentActivity = `${overlappingClass.title}${sec ? ` (Sem ${sec.semester} Sec ${sec.name})` : ''} · ${overlappingClass.startTime}–${overlappingClass.endTime}`;
          location = rm ? `${rm.roomNumber} · ${rm.building}` : location;
        } else {
          // Check if faculty explicitly marked slot unavailable in facultyProfiles.availability
          const reqStartMin = parseMinutes(startTime);
          const matchingSlot = standardSlots.find(
            (s) => parseMinutes(s.startTime) <= reqStartMin && reqStartMin < parseMinutes(s.endTime)
          );
          const availArr = fac.availability?.[dayParam];
          const isExplicitlyUnavailable =
            Array.isArray(availArr) && availArr.length > 0 && matchingSlot && !availArr.includes(matchingSlot.index);

          if (isExplicitlyUnavailable) {
            status = 'BUSY';
            statusLabel = 'Busy';
            currentActivity = 'Marked unavailable in faculty schedule for this slot.';
          } else {
            status = 'FREE';
            statusLabel = 'Free (No scheduled class)';
            currentActivity = 'No scheduled class during the selected time window.';
          }
        }

        const queryStartMin = parseMinutes(startTime);
        const upcoming = dayEntries.find((e) => parseMinutes(e.startTime) >= queryStartMin);
        if (upcoming) {
          const rm = upcoming.roomId ? roomMap.get(upcoming.roomId) : null;
          const sec = sectionMap.get(upcoming.sectionId);
          nextClass = {
            title: upcoming.title,
            startTime: upcoming.startTime,
            endTime: upcoming.endTime,
            roomNumber: rm?.roomNumber || 'TBA',
            sectionLabel: sec ? `Sem ${sec.semester} Sec ${sec.name}` : 'Assigned Section',
          };
        }
      }

      if (onlyAvailable && status !== 'FREE') continue;

      results.push({
        facultyId: fac.id,
        userId: fac.userId,
        fullName: fac.fullName,
        email: fac.email,
        departmentId: fac.departmentId,
        departmentCode: dept?.code || 'DEPT',
        departmentName: dept?.name || 'Department',
        designation: fac.designation,
        subjectsHandled,
        teachesMySection,
        status,
        statusLabel,
        currentActivity,
        availableTimeSlots,
        nextClass,
        location,
        disclaimer:
          'Calculated from published VVCE timetable records. Having no scheduled class does not guarantee immediate meeting availability — submit a meeting request to confirm.',
      });
    }

    // Prioritize "my subject faculty" first, then Free, then alphabetical
    const statusOrder = { FREE: 0, IN_CLASS: 1, BUSY: 2, UNKNOWN: 3 };
    results.sort((a, b) => {
      if (a.teachesMySection !== b.teachesMySection) return a.teachesMySection ? -1 : 1;
      if (statusOrder[a.status] !== statusOrder[b.status]) return statusOrder[a.status] - statusOrder[b.status];
      return a.fullName.localeCompare(b.fullName);
    });

    res.json({
      day: dayParam,
      date: dateParam,
      startTime,
      endTime,
      results,
    });
  } catch (err) {
    console.error('Free time faculty search error:', err);
    res.status(500).json({ error: 'Failed to query faculty availability.' });
  }
});

extendedRoutes.post('/free-time/meeting-request', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { facultyId, date, startTime, endTime, topic, notes } = req.body || {};

    if (!facultyId || !date || !isValidIsoDate(String(date)) || !topic?.trim()) {
      return res.status(400).json({ error: 'Faculty member, valid date, and meeting topic are required.' });
    }
    const cleanStart = String(startTime || '11:00').trim();
    const cleanEnd = String(endTime || '11:30').trim();
    if (parseMinutes(cleanStart) < 0 || parseMinutes(cleanEnd) <= parseMinutes(cleanStart)) {
      return res.status(400).json({ error: 'Please specify a valid start and end time.' });
    }

    const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, Number(facultyId))).limit(1);
    if (!fac) {
      return res.status(404).json({ error: 'Selected faculty member not found.' });
    }

    const nowIso = new Date().toISOString();
    const [created] = await db
      .insert(changeRequests)
      .values({
        requesterId: actor.id,
        requesterRole: actor.role,
        departmentId: fac.departmentId,
        sectionId: actor.sectionId ?? null,
        requestType: 'FACULTY_MEETING',
        title: `Meeting Request: ${String(topic).trim()} (${fac.fullName})`,
        description:
          `${actor.fullName}${actor.prn ? ` (${actor.prn})` : ''} requested a meeting on ${date} from ${cleanStart} to ${cleanEnd}.\n` +
          (notes ? `Notes: ${String(notes).trim()}` : 'Please confirm or suggest an alternate slot.'),
        proposedChanges: {
          facultyId: fac.id,
          facultyName: fac.fullName,
          meetingDate: String(date),
          startTime: cleanStart,
          endTime: cleanEnd,
          topic: String(topic).trim(),
          notes: notes ? String(notes).trim() : null,
          priority: 'NORMAL',
          assignedReviewerId: fac.userId ?? null,
          assignedReviewerName: fac.fullName,
          assignedReviewerRole: 'FACULTY',
          history: [
            {
              action: 'Faculty Meeting Requested',
              status: 'PENDING_REVIEW',
              actorName: actor.fullName,
              actorRole: actor.role,
              remarks: `${date} ${cleanStart}–${cleanEnd}`,
              timestamp: nowIso,
            },
          ],
        },
        impactSummary: `Student consultation requested for ${date} (${cleanStart}–${cleanEnd}).`,
        status: 'PENDING_REVIEW',
      })
      .returning();

    if (fac.userId) {
      await db.insert(notifications).values({
        userId: fac.userId,
        category: 'FACULTY_MEETING',
        priority: 'NORMAL',
        title: `Student Meeting Request: ${String(topic).trim()}`,
        message: `${actor.fullName}${actor.prn ? ` (${actor.prn})` : ''} requested a meeting on ${date} from ${cleanStart} to ${cleanEnd}.`,
        metadata: { requestId: created.id, actionView: 'requests' },
        createdBy: actor.id,
      });
    }

    await writeExtendedAudit({
      actor,
      action: 'REQUEST_FACULTY_MEETING',
      entityType: 'change_request',
      entityId: created.id,
      summary: `${actor.fullName} requested a meeting with ${fac.fullName} on ${date} (${cleanStart}–${cleanEnd}).`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Meeting request error:', err);
    res.status(500).json({ error: 'Unable to send faculty meeting request.' });
  }
});

// ============================================================================
// 2. FREE TIME FINDER — MODE B: FIND FREE ROOMS + BOOKINGS
// ============================================================================

extendedRoutes.get('/free-time/rooms', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const dateParam = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date : todayIsoDate();
    const dayCode = dateToDayCode(dateParam);
    const startTime = typeof req.query.startTime === 'string' && parseMinutes(req.query.startTime) >= 0
      ? req.query.startTime.trim()
      : '11:00';
    const endTime = typeof req.query.endTime === 'string' && parseMinutes(req.query.endTime) >= 0
      ? req.query.endTime.trim()
      : '12:00';
    const building = String(req.query.building || '').trim().toLowerCase();
    const minCapacity = req.query.minCapacity ? Number(req.query.minCapacity) : 0;
    const roomType = String(req.query.roomType || '').trim().toUpperCase();
    const onlyAvailable = String(req.query.onlyAvailable || 'false') === 'true';

    if (parseMinutes(endTime) <= parseMinutes(startTime)) {
      return res.status(400).json({ error: 'End time must be after start time.' });
    }

    const [allRooms, allEntries, allBookings, allEvents, allSections, roomOverridesRaw, roomBlocks] = await Promise.all([
      db.select().from(rooms),
      db.select().from(timetableEntries),
      db.select().from(roomBookings),
      db.select().from(events),
      db.select().from(sections),
      db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, dateParam)),
      db.select().from(academicCalendarBlocks),
    ]);

    const roomOverrides: CalendarDayOverrideRecord[] = roomOverridesRaw.map((o) => ({
      id: o.id,
      academicYear: o.academicYear,
      date: o.date,
      kind: o.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY',
      followsDay: isWeekdayCode(o.followsDay) ? o.followsDay : null,
      scope: o.scope === 'DEPARTMENT' || o.scope === 'SEMESTER' ? o.scope : 'COLLEGE',
      semester: o.semester ?? null,
      departmentId: o.departmentId ?? null,
      reason: o.reason ?? null,
    }));

    const isEntryActiveOnDate = (e: typeof allEntries[number]) => {
      if (e.isCancelled) return false;
      if (e.specificDate) return e.specificDate === dateParam;
      const eff = resolveEffectiveDay(
        dateParam,
        { semester: e.semester, departmentId: e.departmentId },
        roomOverrides,
        roomBlocks
      );
      return eff.isWorking && eff.effectiveDay === e.dayOfWeek;
    };

    const sectionMap = new Map(allSections.map((s) => [s.id, s]));
    const results = [];

    for (const room of allRooms) {
      if (building && !room.building.toLowerCase().includes(building)) continue;
      if (minCapacity > 0 && room.capacity < minCapacity) continue;
      if (roomType && roomType !== 'ALL' && room.roomType !== roomType) continue;

      let status: 'AVAILABLE' | 'OCCUPIED' | 'BOOKED' | 'EVENT' | 'MAINTENANCE' | 'UNVERIFIED' = 'AVAILABLE';
      let statusLabel = 'Available';
      let currentConflict: string | null = null;

      if (!room.active || (room.restrictions && /mainten|closed|unavailable|repair|restricted/i.test(room.restrictions))) {
        status = 'MAINTENANCE';
        statusLabel = 'Maintenance / Restricted';
        currentConflict = room.restrictions || 'Marked unavailable by campus administration.';
      } else if (dayCode === 'SUN') {
        status = 'UNVERIFIED';
        statusLabel = 'Unverified (Sunday)';
        currentConflict = 'Campus classrooms are closed on Sundays unless specially approved.';
      } else {
        // Check official timetable using resolveEffectiveDay (honours holidays & substituted Saturdays)
        const classConflict = allEntries.find(
          (e) =>
            e.roomId === room.id &&
            isEntryActiveOnDate(e) &&
            timesOverlap(startTime, endTime, e.startTime, e.endTime)
        );
        if (classConflict) {
          const sec = sectionMap.get(classConflict.sectionId);
          status = 'OCCUPIED';
          statusLabel = 'Occupied (Class)';
          currentConflict = `${classConflict.title}${sec ? ` · Sem ${sec.semester} Sec ${sec.name}` : ''} (${classConflict.startTime}–${classConflict.endTime})`;
        } else {
          // Check official campus events
          const eventConflict = allEvents.find(
            (ev) =>
              ev.status !== 'CANCELLED' &&
              ev.status !== 'COMPLETED' &&
              ev.eventDate === dateParam &&
              ev.venue.toLowerCase().includes(room.roomNumber.toLowerCase()) &&
              timesOverlap(startTime, endTime, ev.startTime, ev.endTime)
          );
          if (eventConflict) {
            status = 'EVENT';
            statusLabel = 'Reserved for Event';
            currentConflict = `${eventConflict.title} (${eventConflict.startTime}–${eventConflict.endTime})`;
          } else {
            // Check approved room bookings
            const bookingConflict = allBookings.find(
              (b) =>
                b.roomId === room.id &&
                b.status === 'APPROVED' &&
                b.bookingDate === dateParam &&
                timesOverlap(startTime, endTime, b.startTime, b.endTime)
            );
            if (bookingConflict) {
              status = 'BOOKED';
              statusLabel = 'Booked';
              currentConflict = `${bookingConflict.title} (${bookingConflict.startTime}–${bookingConflict.endTime})`;
            }
          }
        }
      }

      if (onlyAvailable && status !== 'AVAILABLE') continue;

      // Find next scheduled usage after startTime on that date/day
      const startMin = parseMinutes(startTime);
      const upcomingItems: Array<{ label: string; startTime: string; endTime: string }> = [];

      for (const e of allEntries) {
        if (e.roomId === room.id && isEntryActiveOnDate(e) && parseMinutes(e.startTime) >= startMin) {
          upcomingItems.push({ label: e.title, startTime: e.startTime, endTime: e.endTime });
        }
      }
      for (const b of allBookings) {
        if (b.roomId === room.id && b.status === 'APPROVED' && b.bookingDate === dateParam && parseMinutes(b.startTime) >= startMin) {
          upcomingItems.push({ label: `Booking: ${b.title}`, startTime: b.startTime, endTime: b.endTime });
        }
      }
      for (const ev of allEvents) {
        if (
          ev.status !== 'CANCELLED' &&
          ev.eventDate === dateParam &&
          ev.venue.toLowerCase().includes(room.roomNumber.toLowerCase()) &&
          parseMinutes(ev.startTime) >= startMin
        ) {
          upcomingItems.push({ label: `Event: ${ev.title}`, startTime: ev.startTime, endTime: ev.endTime });
        }
      }
      upcomingItems.sort((a, b) => parseMinutes(a.startTime) - parseMinutes(b.startTime));

      results.push({
        roomId: room.id,
        roomNumber: room.roomNumber,
        building: room.building,
        floor: room.floor,
        roomType: room.roomType,
        capacity: room.capacity,
        equipment: room.equipment || [],
        status,
        statusLabel,
        availableTime: `${startTime}–${endTime}`,
        currentConflict,
        nextBooking: upcomingItems[0] || null,
        restrictions: room.restrictions,
      });
    }

    const order = { AVAILABLE: 0, BOOKED: 1, OCCUPIED: 2, EVENT: 3, UNVERIFIED: 4, MAINTENANCE: 5 };
    results.sort((a, b) => {
      if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
      return a.roomNumber.localeCompare(b.roomNumber);
    });

    res.json({
      date: dateParam,
      day: dayCode,
      startTime,
      endTime,
      results,
    });
  } catch (err) {
    console.error('Free rooms search error:', err);
    res.status(500).json({ error: 'Unable to check free rooms right now.' });
  }
});

extendedRoutes.get('/room-bookings', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const [allBookings, allRooms, allUsers] = await Promise.all([
      isAdmin
        ? db.select().from(roomBookings).orderBy(desc(roomBookings.createdAt)).limit(100)
        : db
            .select()
            .from(roomBookings)
            .where(eq(roomBookings.requesterId, actor.id))
            .orderBy(desc(roomBookings.createdAt))
            .limit(60),
      db.select().from(rooms),
      db.select({ id: users.id, fullName: users.fullName, prn: users.prn }).from(users),
    ]);

    const roomMap = new Map(allRooms.map((r) => [r.id, r]));
    const userMap = new Map(allUsers.map((u) => [u.id, u]));

    res.json(
      allBookings.map((b) => {
        const rm = roomMap.get(b.roomId);
        const usr = userMap.get(b.requesterId);
        return {
          ...b,
          roomNumber: rm?.roomNumber || `Room #${b.roomId}`,
          building: rm?.building || 'Campus',
          requesterName: usr?.fullName || 'VVCE Member',
          requesterPrn: usr?.prn || null,
        };
      })
    );
  } catch (err) {
    console.error('List room bookings error:', err);
    res.status(500).json({ error: 'Unable to load room bookings.' });
  }
});

extendedRoutes.post('/room-bookings', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { roomId, purpose, title, bookingDate, startTime, endTime, attendeeCount, notes } = req.body || {};

    if (!roomId || !bookingDate || !isValidIsoDate(String(bookingDate)) || !startTime || !endTime || !title?.trim()) {
      return res.status(400).json({ error: 'Room, booking title, valid date, start time, and end time are required.' });
    }
    if (parseMinutes(String(endTime)) <= parseMinutes(String(startTime))) {
      return res.status(400).json({ error: 'End time must be after start time.' });
    }

    const attendees = Math.max(1, Number(attendeeCount) || 4);
    const validation = await validateRoomAvailability({
      roomId: Number(roomId),
      date: String(bookingDate),
      startTime: String(startTime),
      endTime: String(endTime),
      requiredCapacity: attendees,
    });

    if (!validation.valid) {
      return res.status(409).json({
        error: validation.conflicts[0] || 'Room is not available for the selected date and time.',
        conflicts: validation.conflicts,
        suggestedRooms: validation.suggestedRooms,
      });
    }

    // Prevent duplicate pending booking by another user for same room & overlapping time
    const pendingSameDay = await db
      .select()
      .from(roomBookings)
      .where(and(eq(roomBookings.roomId, Number(roomId)), eq(roomBookings.bookingDate, String(bookingDate))));
    const overlapPending = pendingSameDay.find(
      (b) => (b.status === 'APPROVED' || b.status === 'PENDING') && timesOverlap(String(startTime), String(endTime), b.startTime, b.endTime)
    );
    if (overlapPending) {
      return res.status(409).json({
        error: `Room already has an active ${overlapPending.status.toLowerCase()} booking (${overlapPending.startTime}–${overlapPending.endTime}). Please choose another time or room.`,
        suggestedRooms: validation.suggestedRooms,
      });
    }

    const isAutoApproved = ADMIN_ROLES.includes(actor.role);
    const status = isAutoApproved ? 'APPROVED' : 'PENDING';

    const [created] = await db
      .insert(roomBookings)
      .values({
        roomId: Number(roomId),
        requesterId: actor.id,
        requesterRole: actor.role,
        purpose: String(purpose || 'GROUP_STUDY').toUpperCase(),
        title: String(title).trim(),
        bookingDate: String(bookingDate),
        startTime: String(startTime),
        endTime: String(endTime),
        attendeeCount: attendees,
        notes: notes ? String(notes).trim() : null,
        status,
        reviewedBy: isAutoApproved ? actor.id : null,
        reviewNotes: isAutoApproved ? 'Directly reserved by administrator.' : null,
      })
      .returning();

    const roomLabel = validation.room?.roomNumber || `Room #${roomId}`;

    if (!isAutoApproved) {
      await db.insert(notifications).values({
        targetRole: 'SUPER_ADMIN',
        category: 'ROOM_BOOKING',
        priority: 'NORMAL',
        title: `Room Booking Request: ${roomLabel} (${bookingDate})`,
        message: `${actor.fullName} requested ${roomLabel} on ${bookingDate} (${startTime}–${endTime}) for ${String(title).trim()}.`,
        metadata: { bookingId: created.id, actionView: 'freetime' },
        createdBy: actor.id,
      });
    }

    await writeExtendedAudit({
      actor,
      action: 'CREATE_ROOM_BOOKING',
      entityType: 'room_booking',
      entityId: created.id,
      afterState: { roomId: created.roomId, bookingDate: created.bookingDate, startTime, endTime, status },
      summary: `${actor.fullName} ${isAutoApproved ? 'booked' : 'requested'} ${roomLabel} on ${bookingDate} (${startTime}–${endTime}) for "${created.title}".`,
    });

    res.status(201).json({
      ...created,
      roomNumber: validation.room?.roomNumber,
      building: validation.room?.building,
    });
  } catch (err) {
    console.error('Create room booking error:', err);
    res.status(500).json({ error: 'Unable to submit room booking.' });
  }
});

extendedRoutes.patch('/room-bookings/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const [existing] = await db.select().from(roomBookings).where(eq(roomBookings.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Room booking not found.' });

    const { status, reviewNotes } = req.body || {};
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isOwner = existing.requesterId === actor.id;

    if (status === 'CANCELLED') {
      if (!isOwner && !isAdmin) {
        return res.status(403).json({ error: 'Only the requester or an administrator can cancel this booking.' });
      }
    } else if (status === 'APPROVED' || status === 'REJECTED') {
      if (!isAdmin) {
        return res.status(403).json({ error: 'Only authorized administrators can approve or reject room bookings.' });
      }
    } else {
      return res.status(400).json({ error: 'Invalid booking status update.' });
    }

    if (status === 'APPROVED') {
      const check = await validateRoomAvailability({
        roomId: existing.roomId,
        date: existing.bookingDate,
        startTime: existing.startTime,
        endTime: existing.endTime,
        requiredCapacity: existing.attendeeCount,
      });
      if (!check.valid) {
        return res.status(409).json({
          error: check.conflicts[0] || 'Room is no longer available due to a schedule conflict.',
          conflicts: check.conflicts,
        });
      }
    }

    const [updated] = await db
      .update(roomBookings)
      .set({
        status,
        reviewedBy: isAdmin ? actor.id : existing.reviewedBy,
        reviewNotes: typeof reviewNotes === 'string' && reviewNotes.trim() ? reviewNotes.trim() : existing.reviewNotes,
        updatedAt: new Date(),
      })
      .where(eq(roomBookings.id, id))
      .returning();

    const [rm] = await db.select().from(rooms).where(eq(rooms.id, existing.roomId)).limit(1);
    const roomLabel = rm?.roomNumber || `Room #${existing.roomId}`;

    if (status === 'APPROVED' || status === 'REJECTED') {
      await db.insert(notifications).values({
        userId: existing.requesterId,
        category: 'ROOM_BOOKING',
        priority: status === 'REJECTED' ? 'HIGH' : 'NORMAL',
        title: `Room Booking ${status === 'APPROVED' ? 'Approved' : 'Rejected'}: ${roomLabel}`,
        message: `Your room reservation for ${roomLabel} on ${existing.bookingDate} (${existing.startTime}–${existing.endTime}) was ${status.toLowerCase()} by ${actor.fullName}.${updated.reviewNotes ? ` Remarks: ${updated.reviewNotes}` : ''}`,
        metadata: { bookingId: updated.id, actionView: 'freetime' },
        createdBy: actor.id,
      });
    }

    await writeExtendedAudit({
      actor,
      action: `ROOM_BOOKING_${status}`,
      entityType: 'room_booking',
      entityId: updated.id,
      summary: `${status} room booking #${updated.id} (${roomLabel}, ${existing.bookingDate} ${existing.startTime}–${existing.endTime}).`,
    });

    res.json(updated);
  } catch (err) {
    console.error('Update room booking error:', err);
    res.status(500).json({ error: 'Unable to update room booking.' });
  }
});

// ============================================================================
// 3. ROOM CHANGE MANAGEMENT (CR REQUESTS & FACULTY/ADMIN DIRECT OR APPROVAL)
// ============================================================================

extendedRoutes.post('/room-changes/validate', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (!['CR', ...STAFF_ROLES].includes(actor.role)) {
      return res.status(403).json({ error: 'Only Class Representatives, Faculty, and Administrators can check room changes.' });
    }
    const { entryId, newRoomId, date } = req.body || {};
    if (!entryId || !newRoomId) {
      return res.status(400).json({ error: 'Class entry and proposed room are required.' });
    }

    const [entry] = await db.select().from(timetableEntries).where(eq(timetableEntries.id, Number(entryId))).limit(1);
    if (!entry) return res.status(404).json({ error: 'Timetable class not found.' });

    if (actor.role === 'CR' && (!actor.sectionId || entry.sectionId !== actor.sectionId)) {
      return res.status(403).json({ error: 'Class Representatives can only validate room changes for their own section.' });
    }

    const [sec] = await db.select().from(sections).where(eq(sections.id, entry.sectionId)).limit(1);
    const result = await validateRoomAvailability({
      roomId: Number(newRoomId),
      date: typeof date === 'string' && isValidIsoDate(date) ? date : todayIsoDate(),
      dayOfWeek: entry.dayOfWeek,
      startTime: entry.startTime,
      endTime: entry.endTime,
      excludeEntryId: entry.id,
      requiredCapacity: sec?.studentCount ?? null,
    });

    res.json({
      valid: result.valid,
      conflicts: result.conflicts,
      warnings: result.warnings,
      suggestedRooms: result.suggestedRooms,
    });
  } catch (err) {
    console.error('Validate room change error:', err);
    res.status(500).json({ error: 'Unable to validate room change.' });
  }
});

extendedRoutes.post('/room-changes', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (!['CR', ...STAFF_ROLES].includes(actor.role)) {
      return res.status(403).json({ error: 'Only Class Representatives, Faculty, and Administrators can submit room changes.' });
    }

    const { entryId, newRoomId, date, reason, publishImmediately } = req.body || {};
    if (!entryId || !newRoomId || !String(reason || '').trim()) {
      return res.status(400).json({ error: 'Affected class, proposed new room, and reason are required.' });
    }

    const [entry] = await db.select().from(timetableEntries).where(eq(timetableEntries.id, Number(entryId))).limit(1);
    if (!entry) return res.status(404).json({ error: 'Affected class entry not found.' });

    const [secRows, allRooms, facRows] = await Promise.all([
      db.select().from(sections).where(eq(sections.id, entry.sectionId)).limit(1),
      db.select().from(rooms),
      entry.facultyId ? db.select().from(facultyProfiles).where(eq(facultyProfiles.id, entry.facultyId)).limit(1) : Promise.resolve([]),
    ]);

    const sec = secRows[0];
    const oldRoom = allRooms.find((r) => r.id === entry.roomId);
    const newRoom = allRooms.find((r) => r.id === Number(newRoomId));
    if (!newRoom) return res.status(404).json({ error: 'Proposed room not found.' });
    if (entry.roomId === newRoom.id) {
      return res.status(400).json({ error: 'Proposed room is the same as the currently assigned room.' });
    }

    // Strict RBAC ownership checks
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const fac = facRows[0];
    let isAuthorizedFaculty = false;
    if (actor.role === 'FACULTY') {
      const [myFac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.userId, actor.id)).limit(1);
      isAuthorizedFaculty = Boolean(myFac && entry.facultyId === myFac.id);
      if (!isAuthorizedFaculty) {
        return res.status(403).json({ error: 'Faculty can only modify classrooms for classes assigned to them.' });
      }
    }
    if (actor.role === 'CR' && (!actor.sectionId || entry.sectionId !== actor.sectionId)) {
      return res.status(403).json({ error: 'Class Representatives can only request room changes for their own section.' });
    }

    const effectiveDate = typeof date === 'string' && isValidIsoDate(date) ? date : todayIsoDate();
    const validation = await validateRoomAvailability({
      roomId: newRoom.id,
      date: effectiveDate,
      dayOfWeek: entry.dayOfWeek,
      startTime: entry.startTime,
      endTime: entry.endTime,
      excludeEntryId: entry.id,
      requiredCapacity: sec?.studentCount ?? null,
    });

    if (!validation.valid) {
      return res.status(409).json({
        error: validation.conflicts[0] || 'Proposed room has a conflict or restriction.',
        conflicts: validation.conflicts,
        suggestedRooms: validation.suggestedRooms,
      });
    }

    // CR NEVER bypasses approval. Faculty (for own class) & Admin can publish immediately if requested.
    const canPublishNow = (isAdmin || isAuthorizedFaculty) && Boolean(publishImmediately);

    if (canPublishNow) {
      const published = await publishRoomChangeAndNotify({
        entryId: entry.id,
        newRoomId: newRoom.id,
        changeDate: effectiveDate,
        reason: String(reason).trim(),
        actor,
      });
      return res.status(200).json({
        mode: 'PUBLISHED',
        message: `Classroom updated to ${newRoom.roomNumber} and all affected students, CR, faculty, and administration have been notified.`,
        ...published,
      });
    }

    // Submit for approval workflow (mandatory for CR, optional for Faculty)
    const nowIso = new Date().toISOString();
    const sectionLabel = sec ? `Sem ${sec.semester} Section ${sec.name}` : `Section #${entry.sectionId}`;
    const reviewerUserId = fac?.userId ?? null;
    const reviewerName = fac?.fullName || 'Department Administration';

    const [createdReq] = await db
      .insert(changeRequests)
      .values({
        requesterId: actor.id,
        requesterRole: actor.role,
        departmentId: entry.departmentId,
        sectionId: entry.sectionId,
        requestType: 'ROOM_CHANGE',
        title: `Room Change: ${entry.title} (${oldRoom?.roomNumber || 'TBA'} → ${newRoom.roomNumber})`,
        description: `${String(reason).trim()}`,
        proposedChanges: {
          entryId: entry.id,
          subjectTitle: entry.title,
          sectionLabel,
          changeDate: effectiveDate,
          dayOfWeek: entry.dayOfWeek,
          startTime: entry.startTime,
          endTime: entry.endTime,
          oldRoomId: entry.roomId,
          oldRoomNumber: oldRoom?.roomNumber || 'TBA',
          newRoomId: newRoom.id,
          newRoomNumber: newRoom.roomNumber,
          reason: String(reason).trim(),
          priority: 'HIGH',
          assignedReviewerId: reviewerUserId,
          assignedReviewerName: reviewerName,
          assignedReviewerRole: reviewerUserId ? 'FACULTY' : 'HOD',
          history: [
            {
              action: 'Room Change Requested',
              status: 'PENDING_REVIEW',
              actorName: actor.fullName,
              actorRole: actor.role,
              remarks: `${oldRoom?.roomNumber || 'TBA'} → ${newRoom.roomNumber} on ${effectiveDate} (${entry.startTime}–${entry.endTime})`,
              timestamp: nowIso,
            },
          ],
        },
        impactSummary: `Venue shift for ${sectionLabel} (${entry.dayOfWeek} ${entry.startTime}–${entry.endTime}) from ${oldRoom?.roomNumber || 'TBA'} to ${newRoom.roomNumber}. Validated conflict-free.`,
        status: 'PENDING_REVIEW',
      })
      .returning();

    // Notify assigned faculty + dept HOD/Admin for approval
    const reviewNotifs: Array<typeof notifications.$inferInsert> = [
      {
        targetDepartmentId: entry.departmentId,
        targetRole: 'HOD',
        category: 'ROOM_CHANGE',
        priority: 'HIGH',
        title: `Room Change Approval Needed: ${entry.title}`,
        message: `${actor.fullName} (${actor.role}) requested moving ${entry.title} (${sectionLabel}, ${effectiveDate} ${entry.startTime}–${entry.endTime}) from ${oldRoom?.roomNumber || 'TBA'} to ${newRoom.roomNumber}. Reason: ${String(reason).trim()}`,
        metadata: { requestId: createdReq.id, actionView: 'requests' },
        createdBy: actor.id,
      },
      {
        targetRole: 'SUPER_ADMIN',
        category: 'ROOM_CHANGE',
        priority: 'NORMAL',
        title: `Room Change Request: ${sectionLabel}`,
        message: `${actor.fullName} requested moving ${entry.title} from ${oldRoom?.roomNumber || 'TBA'} to ${newRoom.roomNumber}.`,
        metadata: { requestId: createdReq.id, actionView: 'requests' },
        createdBy: actor.id,
      },
    ];
    if (reviewerUserId) {
      reviewNotifs.push({
        userId: reviewerUserId,
        category: 'ROOM_CHANGE',
        priority: 'HIGH',
        title: `CR Room Change Request: ${entry.title}`,
        message: `${actor.fullName} requested moving your ${entry.title} class (${sectionLabel}, ${effectiveDate} ${entry.startTime}–${entry.endTime}) from ${oldRoom?.roomNumber || 'TBA'} to ${newRoom.roomNumber}. Reason: ${String(reason).trim()}`,
        metadata: { requestId: createdReq.id, actionView: 'requests' },
        createdBy: actor.id,
      });
    }
    await db.insert(notifications).values(reviewNotifs);

    await writeExtendedAudit({
      actor,
      action: 'REQUEST_ROOM_CHANGE',
      entityType: 'change_request',
      entityId: createdReq.id,
      afterState: {
        entryId: entry.id,
        oldRoomNumber: oldRoom?.roomNumber || 'TBA',
        newRoomNumber: newRoom.roomNumber,
        date: effectiveDate,
        reason: String(reason).trim(),
      },
      summary: `${actor.fullName} (${actor.role}) submitted room change request #${createdReq.id}: ${entry.title} (${oldRoom?.roomNumber || 'TBA'} → ${newRoom.roomNumber}).`,
    });

    res.status(201).json({
      mode: 'PENDING_APPROVAL',
      message: 'Room change request submitted for faculty/admin verification and approval.',
      request: createdReq,
    });
  } catch (err) {
    const e = err as Error & { statusCode?: number; conflicts?: string[]; suggestedRooms?: unknown[] };
    if (e.statusCode === 409) {
      return res.status(409).json({
        error: e.message,
        conflicts: e.conflicts || [],
        suggestedRooms: e.suggestedRooms || [],
      });
    }
    console.error('Submit room change error:', err);
    res.status(500).json({ error: 'Failed to process room change.' });
  }
});

// ============================================================================
// 4. PERSONAL CALENDAR (STRICT OWNER ISOLATION — NEVER TOUCHES OFFICIAL DATA)
// ============================================================================

extendedRoutes.get('/personal-calendar', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const rows = await db
      .select()
      .from(personalCalendarEvents)
      .where(eq(personalCalendarEvents.userId, actor.id))
      .orderBy(personalCalendarEvents.eventDate, personalCalendarEvents.startTime);

    res.json(rows);
  } catch (err) {
    console.error('Get personal calendar error:', err);
    res.status(500).json({ error: 'Unable to load personal calendar.' });
  }
});

extendedRoutes.post('/personal-calendar', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const {
      title,
      description,
      eventDate,
      startTime,
      endTime,
      category,
      color,
      reminderMinutes,
      recurrence,
      notes,
      sourceType,
      sourceId,
    } = req.body || {};

    if (!title?.trim() || !eventDate || !isValidIsoDate(String(eventDate)) || !startTime || !endTime) {
      return res.status(400).json({ error: 'Title, valid date, start time, and end time are required.' });
    }
    if (parseMinutes(String(endTime)) <= parseMinutes(String(startTime))) {
      return res.status(400).json({ error: 'End time must be after start time.' });
    }

    const allowedRecurrence = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'];
    const cleanRecurrence = allowedRecurrence.includes(String(recurrence || 'NONE').toUpperCase())
      ? String(recurrence || 'NONE').toUpperCase()
      : 'NONE';

    const allowedSource = ['PERSONAL', 'OFFICIAL_TIMETABLE', 'OFFICIAL_EVENT'];
    const cleanSource = allowedSource.includes(String(sourceType || 'PERSONAL').toUpperCase())
      ? String(sourceType || 'PERSONAL').toUpperCase()
      : 'PERSONAL';

    const cleanColor = /^#[0-9A-Fa-f]{6}$/.test(String(color || '')) ? String(color) : '#0F294A';

    const [created] = await db
      .insert(personalCalendarEvents)
      .values({
        userId: actor.id,
        title: String(title).trim().slice(0, 140),
        description: typeof description === 'string' ? description.trim().slice(0, 1000) : '',
        eventDate: String(eventDate),
        startTime: String(startTime),
        endTime: String(endTime),
        category: String(category || 'STUDY_SESSION').trim().toUpperCase().slice(0, 48),
        color: cleanColor,
        reminderMinutes: reminderMinutes === null || reminderMinutes === '' ? null : Number(reminderMinutes),
        recurrence: cleanRecurrence,
        notes: typeof notes === 'string' ? notes.trim().slice(0, 1000) : '',
        sourceType: cleanSource,
        sourceId: sourceId ? Number(sourceId) : null,
      })
      .returning();

    res.status(201).json(created);
  } catch (err) {
    console.error('Create personal calendar event error:', err);
    res.status(500).json({ error: 'Unable to save personal calendar item.' });
  }
});

extendedRoutes.patch('/personal-calendar/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const [existing] = await db
      .select()
      .from(personalCalendarEvents)
      .where(and(eq(personalCalendarEvents.id, id), eq(personalCalendarEvents.userId, actor.id)))
      .limit(1);

    if (!existing) {
      return res.status(404).json({ error: 'Personal calendar event not found.' });
    }

    const body = req.body || {};
    const nextDate = body.eventDate !== undefined ? String(body.eventDate) : existing.eventDate;
    const nextStart = body.startTime !== undefined ? String(body.startTime) : existing.startTime;
    const nextEnd = body.endTime !== undefined ? String(body.endTime) : existing.endTime;

    if (!isValidIsoDate(nextDate)) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD required).' });
    }
    if (parseMinutes(nextEnd) <= parseMinutes(nextStart)) {
      return res.status(400).json({ error: 'End time must be after start time.' });
    }

    const allowedRecurrence = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'];
    const nextRecurrence =
      body.recurrence !== undefined && allowedRecurrence.includes(String(body.recurrence).toUpperCase())
        ? String(body.recurrence).toUpperCase()
        : existing.recurrence;

    const nextColor =
      body.color !== undefined && /^#[0-9A-Fa-f]{6}$/.test(String(body.color)) ? String(body.color) : existing.color;

    const [updated] = await db
      .update(personalCalendarEvents)
      .set({
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 140) : existing.title,
        description: typeof body.description === 'string' ? body.description.trim().slice(0, 1000) : existing.description,
        eventDate: nextDate,
        startTime: nextStart,
        endTime: nextEnd,
        category:
          typeof body.category === 'string' && body.category.trim()
            ? body.category.trim().toUpperCase().slice(0, 48)
            : existing.category,
        color: nextColor,
        reminderMinutes:
          body.reminderMinutes !== undefined
            ? body.reminderMinutes === null || body.reminderMinutes === ''
              ? null
              : Number(body.reminderMinutes)
            : existing.reminderMinutes,
        recurrence: nextRecurrence,
        notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 1000) : existing.notes,
        updatedAt: new Date(),
      })
      .where(and(eq(personalCalendarEvents.id, id), eq(personalCalendarEvents.userId, actor.id)))
      .returning();

    res.json(updated);
  } catch (err) {
    console.error('Update personal calendar event error:', err);
    res.status(500).json({ error: 'Unable to update personal calendar item.' });
  }
});

extendedRoutes.delete('/personal-calendar/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const [deleted] = await db
      .delete(personalCalendarEvents)
      .where(and(eq(personalCalendarEvents.id, id), eq(personalCalendarEvents.userId, actor.id)))
      .returning();

    if (!deleted) {
      return res.status(404).json({ error: 'Personal calendar event not found.' });
    }
    res.json({ deleted: true, id: deleted.id });
  } catch (err) {
    console.error('Delete personal calendar event error:', err);
    res.status(500).json({ error: 'Unable to delete personal calendar item.' });
  }
});

// ============================================================================
// 5. EVENT PARTICIPATION CLAIMS
// ============================================================================

function stripStorageNames(
  docs: Array<{
    id: string;
    docType: 'SUPPORTING' | 'PERMISSION_LETTER' | 'CERTIFICATE';
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storageName?: string;
    uploadedAt: string;
  }>
) {
  return (docs || []).map(({ id, docType, fileName, mimeType, sizeBytes, uploadedAt }) => ({
    id,
    docType,
    fileName,
    mimeType,
    sizeBytes,
    uploadedAt,
  }));
}

extendedRoutes.get('/event-claims', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isFaculty = actor.role === 'FACULTY';

    const [allClaims, allUsers, allDepts, allSections] = await Promise.all([
      db.select().from(eventParticipationClaims).orderBy(desc(eventParticipationClaims.createdAt)).limit(150),
      db.select({ id: users.id, fullName: users.fullName, prn: users.prn, email: users.email }).from(users),
      db.select().from(departments),
      db.select().from(sections),
    ]);

    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const sectionMap = new Map(allSections.map((s) => [s.id, s]));

    const filtered = allClaims.filter((c) => {
      if (isTopAdmin) return true;
      if (isAdmin) {
        if (!actor.departmentId) return true;
        return c.departmentId === actor.departmentId || c.assignedReviewerId === actor.id;
      }
      if (isFaculty) {
        return c.assignedReviewerId === actor.id || c.facultyCoordinatorId === actor.id;
      }
      // Students and CRs only see their own claims
      return c.studentUserId === actor.id;
    });

    res.json(
      filtered.map((c) => {
        const student = userMap.get(c.studentUserId);
        const reviewer = c.assignedReviewerId ? userMap.get(c.assignedReviewerId) : null;
        const dept = c.departmentId ? deptMap.get(c.departmentId) : null;
        const sec = c.sectionId ? sectionMap.get(c.sectionId) : null;
        return {
          ...c,
          documents: stripStorageNames(c.documents || []),
          studentName: student?.fullName || 'VVCE Student',
          studentPrn: student?.prn || null,
          studentEmail: student?.email || '',
          departmentCode: dept?.code || null,
          sectionLabel: sec ? `Sem ${sec.semester} Sec ${sec.name}` : null,
          assignedReviewerName: reviewer?.fullName || c.facultyCoordinatorName || 'Department Reviewer',
        };
      })
    );
  } catch (err) {
    console.error('List event claims error:', err);
    res.status(500).json({ error: 'Unable to load event participation claims.' });
  }
});

extendedRoutes.post('/event-claims', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (!['STUDENT', 'CR'].includes(actor.role)) {
      return res.status(403).json({ error: 'Event participation claims are submitted by students and class representatives.' });
    }

    const {
      eventName,
      organizer,
      eventCategory,
      eventDate,
      startTime,
      endTime,
      venue,
      participationType,
      teamName,
      facultyCoordinatorId,
      facultyCoordinatorName,
      description,
      documents: rawDocs,
    } = req.body || {};

    if (
      !eventName?.trim() ||
      !organizer?.trim() ||
      !eventDate ||
      !isValidIsoDate(String(eventDate)) ||
      !startTime ||
      !endTime ||
      !venue?.trim() ||
      !description?.trim()
    ) {
      return res.status(400).json({
        error: 'Event name, organizer, date, start/end time, venue, and description are required.',
      });
    }
    if (parseMinutes(String(endTime)) <= parseMinutes(String(startTime))) {
      return res.status(400).json({ error: 'Event end time must be after start time.' });
    }

    const docResult = await storePrivateClaimDocuments(rawDocs);
    if (docResult.error) {
      return res.status(400).json({ error: docResult.error });
    }

    // Resolve reviewer: selected faculty coordinator userId, or department HOD, or Super Admin
    let assignedReviewerId: number | null = null;
    let resolvedCoordinatorName: string | null = facultyCoordinatorName ? String(facultyCoordinatorName).trim() : null;

    if (facultyCoordinatorId) {
      // Accepts either faculty_profiles.id or users.id
      const [facProfile] = await db
        .select()
        .from(facultyProfiles)
        .where(eq(facultyProfiles.id, Number(facultyCoordinatorId)))
        .limit(1);
      if (facProfile?.userId) {
        assignedReviewerId = facProfile.userId;
        resolvedCoordinatorName = facProfile.fullName;
      } else {
        const [directUser] = await db
          .select({ id: users.id, fullName: users.fullName, role: users.role })
          .from(users)
          .where(and(eq(users.id, Number(facultyCoordinatorId)), eq(users.active, true)))
          .limit(1);
        if (directUser && STAFF_ROLES.includes(directUser.role as UserRole)) {
          assignedReviewerId = directUser.id;
          resolvedCoordinatorName = directUser.fullName;
        }
      }
    }

    if (!assignedReviewerId && actor.departmentId) {
      const [hod] = await db
        .select({ id: users.id, fullName: users.fullName })
        .from(users)
        .where(and(eq(users.departmentId, actor.departmentId), eq(users.role, 'HOD'), eq(users.active, true)))
        .limit(1);
      if (hod) {
        assignedReviewerId = hod.id;
        if (!resolvedCoordinatorName) resolvedCoordinatorName = hod.fullName;
      }
    }

    if (!assignedReviewerId) {
      const [adminUser] = await db
        .select({ id: users.id, fullName: users.fullName })
        .from(users)
        .where(and(eq(users.role, 'SUPER_ADMIN'), eq(users.active, true)))
        .limit(1);
      if (adminUser) {
        assignedReviewerId = adminUser.id;
      }
    }

    const nowIso = new Date().toISOString();
    const [created] = await db
      .insert(eventParticipationClaims)
      .values({
        studentUserId: actor.id,
        departmentId: actor.departmentId ?? null,
        sectionId: actor.sectionId ?? null,
        eventName: String(eventName).trim().slice(0, 160),
        organizer: String(organizer).trim().slice(0, 140),
        eventCategory: String(eventCategory || 'HACKATHON').trim().toUpperCase().slice(0, 48),
        eventDate: String(eventDate),
        startTime: String(startTime),
        endTime: String(endTime),
        venue: String(venue).trim().slice(0, 140),
        participationType: String(participationType || 'PARTICIPANT').trim().toUpperCase().slice(0, 48),
        teamName: teamName ? String(teamName).trim().slice(0, 100) : null,
        facultyCoordinatorId: assignedReviewerId,
        facultyCoordinatorName: resolvedCoordinatorName,
        description: String(description).trim().slice(0, 1500),
        assignedReviewerId,
        status: 'PENDING_VERIFICATION',
        reviewerRemarks: null,
        documents: docResult.saved,
        history: [
          {
            action: 'Claim Submitted',
            status: 'SUBMITTED',
            actorName: actor.fullName,
            actorRole: actor.role,
            remarks: `${docResult.saved.length} document(s) attached.`,
            timestamp: nowIso,
          },
          {
            action: 'Routed for Verification',
            status: 'PENDING_VERIFICATION',
            actorName: 'VVCE SmartCampus Workflow',
            actorRole: 'SYSTEM',
            remarks: `Assigned to ${resolvedCoordinatorName || 'Department Reviewer'}.`,
            timestamp: nowIso,
          },
        ],
      })
      .returning();

    if (assignedReviewerId) {
      await db.insert(notifications).values({
        userId: assignedReviewerId,
        category: 'EVENT_CLAIM',
        priority: 'HIGH',
        title: `Event Participation Claim for Verification: ${created.eventName}`,
        message: `${actor.fullName}${actor.prn ? ` (${actor.prn})` : ''} submitted an event participation claim for "${created.eventName}" on ${created.eventDate} (${created.startTime}–${created.endTime}).`,
        metadata: { claimId: created.id, actionView: 'claims' },
        createdBy: actor.id,
      });
    }

    await writeExtendedAudit({
      actor,
      action: 'SUBMIT_EVENT_CLAIM',
      entityType: 'event_participation_claim',
      entityId: created.id,
      afterState: {
        eventName: created.eventName,
        eventDate: created.eventDate,
        documentsCount: docResult.saved.length,
        assignedReviewerId,
      },
      summary: `${actor.fullName} submitted event participation claim #${created.id} for "${created.eventName}" (${created.eventDate}).`,
    });

    res.status(201).json({
      ...created,
      documents: stripStorageNames(created.documents || []),
    });
  } catch (err) {
    console.error('Submit event claim error:', err);
    res.status(500).json({ error: 'Unable to submit event participation claim.' });
  }
});

extendedRoutes.get('/event-claims/:id/documents/:docId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const claimId = Number(req.params.id);
    const docId = String(req.params.docId || '').trim();

    const [claim] = await db
      .select()
      .from(eventParticipationClaims)
      .where(eq(eventParticipationClaims.id, claimId))
      .limit(1);
    if (!claim) return res.status(404).json({ error: 'Claim not found.' });

    const isOwner = claim.studentUserId === actor.id;
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const isDeptAdmin =
      ADMIN_ROLES.includes(actor.role) && (!actor.departmentId || claim.departmentId === actor.departmentId);
    const isAssignedStaff =
      actor.role === 'FACULTY' &&
      (claim.assignedReviewerId === actor.id || claim.facultyCoordinatorId === actor.id);

    if (!isOwner && !isTopAdmin && !isDeptAdmin && !isAssignedStaff) {
      return res.status(403).json({ error: 'You are not authorized to access documents for this claim.' });
    }

    const doc = (claim.documents || []).find((d) => d.id === docId);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });

    const filePath = path.resolve(PRIVATE_UPLOAD_DIR, doc.storageName);
    if (!filePath.startsWith(PRIVATE_UPLOAD_DIR + path.sep)) {
      return res.status(400).json({ error: 'Invalid document reference.' });
    }

    const fileBytes = await fs.readFile(filePath);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFileName(doc.fileName)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(fileBytes);
  } catch (err) {
    console.error('Download claim document error:', err);
    res.status(404).json({ error: 'Document file is unavailable.' });
  }
});

extendedRoutes.post('/event-claims/:id/supplement', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const claimId = Number(req.params.id);
    const [claim] = await db
      .select()
      .from(eventParticipationClaims)
      .where(eq(eventParticipationClaims.id, claimId))
      .limit(1);
    if (!claim) return res.status(404).json({ error: 'Claim not found.' });
    if (claim.studentUserId !== actor.id) {
      return res.status(403).json({ error: 'Only the student who submitted this claim can add supplemental details.' });
    }
    if (claim.status !== 'INFO_REQUESTED') {
      return res.status(400).json({ error: 'Supplemental information can only be added when requested by a reviewer.' });
    }

    const { message, documents: rawDocs } = req.body || {};
    if (!String(message || '').trim() && (!Array.isArray(rawDocs) || rawDocs.length === 0)) {
      return res.status(400).json({ error: 'Please provide a response message or upload a supporting document.' });
    }

    const docResult = await storePrivateClaimDocuments(rawDocs);
    if (docResult.error) return res.status(400).json({ error: docResult.error });

    const nextDocs = [...(claim.documents || []), ...docResult.saved];
    const nextHistory = [
      ...(claim.history || []),
      {
        action: 'Student Provided Additional Information',
        status: 'PENDING_VERIFICATION',
        actorName: actor.fullName,
        actorRole: actor.role,
        remarks: `${String(message || '').trim()}${docResult.saved.length > 0 ? ` (+${docResult.saved.length} document)` : ''}`,
        timestamp: new Date().toISOString(),
      },
    ];

    const [updated] = await db
      .update(eventParticipationClaims)
      .set({
        status: 'PENDING_VERIFICATION',
        documents: nextDocs,
        history: nextHistory,
        updatedAt: new Date(),
      })
      .where(eq(eventParticipationClaims.id, claimId))
      .returning();

    if (claim.assignedReviewerId) {
      await db.insert(notifications).values({
        userId: claim.assignedReviewerId,
        category: 'EVENT_CLAIM',
        priority: 'HIGH',
        title: `Supplemental Proof Added: ${claim.eventName}`,
        message: `${actor.fullName} responded to your information request on claim #${claim.id}.`,
        metadata: { claimId: claim.id, actionView: 'claims' },
        createdBy: actor.id,
      });
    }

    await writeExtendedAudit({
      actor,
      action: 'SUPPLEMENT_EVENT_CLAIM',
      entityType: 'event_participation_claim',
      entityId: claim.id,
      summary: `${actor.fullName} provided supplemental information (${docResult.saved.length} file(s)) on claim #${claim.id}.`,
    });

    res.json({ ...updated, documents: stripStorageNames(updated.documents || []) });
  } catch (err) {
    console.error('Supplement event claim error:', err);
    res.status(500).json({ error: 'Unable to submit supplemental information.' });
  }
});

extendedRoutes.patch('/event-claims/:id/review', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (!STAFF_ROLES.includes(actor.role)) {
      return res.status(403).json({ error: 'Only authorized Faculty, Coordinators, or Administrators can verify event claims.' });
    }

    const claimId = Number(req.params.id);
    const [claim] = await db
      .select()
      .from(eventParticipationClaims)
      .where(eq(eventParticipationClaims.id, claimId))
      .limit(1);
    if (!claim) return res.status(404).json({ error: 'Claim not found.' });

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isAssigned = claim.assignedReviewerId === actor.id || claim.facultyCoordinatorId === actor.id;
    if (!isAdmin && !isAssigned) {
      return res.status(403).json({ error: 'You are not the assigned reviewer for this event participation claim.' });
    }

    const { action, remarks } = req.body || {};
    const cleanAction = String(action || '').toUpperCase();
    const cleanRemarks = typeof remarks === 'string' && remarks.trim() ? remarks.trim() : null;

    if (!['VERIFY', 'APPROVE', 'VERIFY_AND_FORWARD', 'REQUEST_INFO', 'REJECT'].includes(cleanAction)) {
      return res.status(400).json({ error: 'Action must be VERIFY, APPROVE, REQUEST_INFO, or REJECT.' });
    }
    if ((cleanAction === 'REJECT' || cleanAction === 'REQUEST_INFO') && !cleanRemarks) {
      return res.status(400).json({ error: 'Remarks / reason are required when rejecting or requesting additional information.' });
    }

    let nextStatus = claim.status;
    let actionLabel = 'Claim Reviewed';

    if (cleanAction === 'VERIFY' || cleanAction === 'APPROVE' || cleanAction === 'VERIFY_AND_FORWARD') {
      nextStatus = 'APPROVED';
      actionLabel = 'Event Participation Verified & Approved';
    } else if (cleanAction === 'REQUEST_INFO') {
      nextStatus = 'INFO_REQUESTED';
      actionLabel = 'Additional Information Requested';
    } else if (cleanAction === 'REJECT') {
      nextStatus = 'REJECTED';
      actionLabel = 'Claim Rejected';
    }

    const nextHistory = [
      ...(claim.history || []),
      {
        action: actionLabel,
        status: nextStatus,
        actorName: actor.fullName,
        actorRole: actor.role,
        remarks: cleanRemarks || undefined,
        timestamp: new Date().toISOString(),
      },
    ];

    const [updated] = await db
      .update(eventParticipationClaims)
      .set({
        status: nextStatus,
        reviewerRemarks: cleanRemarks || claim.reviewerRemarks,
        history: nextHistory,
        updatedAt: new Date(),
      })
      .where(eq(eventParticipationClaims.id, claimId))
      .returning();

    // Notify student
    await db.insert(notifications).values({
      userId: claim.studentUserId,
      category: 'EVENT_CLAIM',
      priority: cleanAction === 'REJECT' || cleanAction === 'REQUEST_INFO' ? 'HIGH' : 'NORMAL',
      title: `Event Claim Update: ${claim.eventName}`,
      message:
        nextStatus === 'APPROVED'
          ? `Your participation in "${claim.eventName}" has been verified and approved by ${actor.fullName}.${cleanRemarks ? ` Notes: ${cleanRemarks}` : ''}`
          : cleanAction === 'REQUEST_INFO'
          ? `${actor.fullName} requested additional information for "${claim.eventName}": ${cleanRemarks}`
          : `Your event claim for "${claim.eventName}" was rejected by ${actor.fullName}. Reason: ${cleanRemarks}`,
      metadata: { claimId: claim.id, actionView: 'claims' },
      createdBy: actor.id,
    });

    await writeExtendedAudit({
      actor,
      action: 'REVIEW_EVENT_CLAIM',
      entityType: 'event_participation_claim',
      entityId: claim.id,
      beforeState: { status: claim.status },
      afterState: { status: nextStatus },
      summary: `${actor.fullName} performed ${cleanAction} on event claim #${claim.id} ("${claim.eventName}").`,
    });

    res.json({ ...updated, documents: stripStorageNames(updated.documents || []) });
  } catch (err) {
    console.error('Review event claim error:', err);
    res.status(500).json({ error: 'Unable to review event participation claim.' });
  }
});

// ============================================================================
// 6. NOTIFICATION ACKNOWLEDGMENTS ("I have seen this update")
// ============================================================================

extendedRoutes.post('/notifications/:id/acknowledge', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const notificationId = Number(req.params.id);
    const [notif] = await db.select().from(notifications).where(eq(notifications.id, notificationId)).limit(1);
    if (!notif) return res.status(404).json({ error: 'Notification not found.' });

    const [existing] = await db
      .select()
      .from(notificationAcknowledgments)
      .where(
        and(
          eq(notificationAcknowledgments.notificationId, notificationId),
          eq(notificationAcknowledgments.userId, actor.id)
        )
      )
      .limit(1);

    if (!existing) {
      await db.insert(notificationAcknowledgments).values({
        notificationId,
        userId: actor.id,
      });
    }

    // Also mark notification read for this user
    if (notif.userId === actor.id) {
      await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, notificationId));
    } else {
      const [uRow] = await db.select({ preferences: users.preferences }).from(users).where(eq(users.id, actor.id)).limit(1);
      const prefs = ((uRow?.preferences as Record<string, unknown>) || {});
      const prevIds = Array.isArray(prefs.readNotificationIds) ? (prefs.readNotificationIds as number[]) : [];
      if (!prevIds.includes(notificationId)) {
        await db
          .update(users)
          .set({ preferences: { ...prefs, readNotificationIds: [...prevIds, notificationId] } })
          .where(eq(users.id, actor.id));
      }
    }

    const ackRows = await db
      .select()
      .from(notificationAcknowledgments)
      .where(eq(notificationAcknowledgments.notificationId, notificationId));

    res.json({
      acknowledged: true,
      notificationId,
      acknowledgmentCount: ackRows.length,
    });
  } catch (err) {
    console.error('Acknowledge notification error:', err);
    res.status(500).json({ error: 'Unable to record acknowledgment.' });
  }
});

extendedRoutes.get('/notifications/:id/acknowledgments', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    if (!['CR', ...STAFF_ROLES].includes(actor.role)) {
      return res.status(403).json({ error: 'Only Class Representatives, Faculty, and Administrators can view acknowledgment lists.' });
    }
    const notificationId = Number(req.params.id);
    const ackRows = await db
      .select()
      .from(notificationAcknowledgments)
      .where(eq(notificationAcknowledgments.notificationId, notificationId))
      .orderBy(desc(notificationAcknowledgments.acknowledgedAt));

    const userIds = ackRows.map((a) => a.userId);
    const matchedUsers =
      userIds.length > 0
        ? await db
            .select({ id: users.id, fullName: users.fullName, prn: users.prn, role: users.role })
            .from(users)
            .where(inArray(users.id, userIds))
        : [];
    const userMap = new Map(matchedUsers.map((u) => [u.id, u]));

    res.json({
      notificationId,
      count: ackRows.length,
      acknowledgments: ackRows.map((a) => {
        const u = userMap.get(a.userId);
        return {
          userId: a.userId,
          fullName: u?.fullName || 'VVCE Member',
          prn: u?.prn || null,
          role: u?.role || 'STUDENT',
          acknowledgedAt: a.acknowledgedAt,
        };
      }),
    });
  } catch (err) {
    console.error('List acknowledgments error:', err);
    res.status(500).json({ error: 'Unable to fetch acknowledgment status.' });
  }
});

export default extendedRoutes;
