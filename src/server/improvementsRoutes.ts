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
  campusSettings,
  departments,
  eventAttachments,
  eventRegistrations,
  events,
  examSchedules,
  facultyAssignments,
  facultyProfiles,
  notifications,
  promotionRuns,
  roomBookings,
  rooms,
  sections,
  studentAcademicRecords,
  subjectAllotments,
  subjects,
  timetableEntries,
  timingConfigs,
  users,
} from '../db/schema.ts';
import {
  ADMIN_ROLES,
  STAFF_ROLES,
  TOP_ADMIN_ROLES,
  requireAuth,
  requireRoles,
  type AuthRequest,
} from './auth.ts';
import { ensureSeeded } from './seed.ts';
import {
  detectConflicts,
  isWorkloadViolationCode,
  type SchedulerEntry,
  type TimingSlotDef,
} from './scheduler.ts';
import {
  isWeekdayCode,
  resolveEffectiveDay,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules.ts';

const router = Router();

const EVENT_UPLOAD_DIR = path.resolve(process.cwd(), '.vvce-private-uploads', 'events');
const MAX_EVENT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
const DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

export interface SchedulingBuildingSettings {
  buildingTravelTimeMinutes: number;
  preferHomeBuilding: boolean;
  defaultMaxSubjects: number;
}

export interface PromotionRulesConfig {
  minInternalMarks: number;
  maxAllowedBacklogs: number;
}

export interface BacklogSubjectEntry {
  subjectId?: number | null;
  subjectCode: string;
  subjectName: string;
  semester: number;
  cleared: boolean;
  clearedInYear?: string | null;
}

export type PromotionOutcome =
  | 'PROMOTED'
  | 'PROMOTED_WITH_BACKLOGS'
  | 'DETAINED'
  | 'WITHHELD'
  | 'GRADUATED';

const DEFAULT_SCHEDULING_SETTINGS: SchedulingBuildingSettings = {
  buildingTravelTimeMinutes: 10,
  preferHomeBuilding: true,
  defaultMaxSubjects: 2,
};

const DEFAULT_PROMOTION_RULES: PromotionRulesConfig = {
  minInternalMarks: 40,
  maxAllowedBacklogs: 4,
};

const DEFAULT_AUTO_ARCHIVE_DAYS = 3;

async function writeImpAudit(params: {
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
    console.error('Improvements audit log insert failed:', err);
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

function dateToDayCode(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return DAY_CODES[new Date().getDay()];
  const [y, m, d] = isoDate.split('-').map(Number);
  return DAY_CODES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function sanitizeFileName(raw: string): string {
  const cleaned = String(raw || 'attachment')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .slice(0, 140);
  return cleaned || 'attachment';
}

const ALLOWED_ATTACHMENT_TYPES: Record<string, { mimeType: string; kind: string; magic: 'PDF' | 'JPG' | 'PNG' | 'OLE2' | 'ZIP' }> = {
  '.pdf': { mimeType: 'application/pdf', kind: 'PDF', magic: 'PDF' },
  '.ppt': { mimeType: 'application/vnd.ms-powerpoint', kind: 'PPT', magic: 'OLE2' },
  '.pptx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    kind: 'PPT',
    magic: 'ZIP',
  },
  '.doc': { mimeType: 'application/msword', kind: 'DOCUMENT', magic: 'OLE2' },
  '.docx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    kind: 'DOCUMENT',
    magic: 'ZIP',
  },
  '.jpg': { mimeType: 'image/jpeg', kind: 'POSTER', magic: 'JPG' },
  '.jpeg': { mimeType: 'image/jpeg', kind: 'POSTER', magic: 'JPG' },
  '.png': { mimeType: 'image/png', kind: 'POSTER', magic: 'PNG' },
};

function matchesMagic(buf: Buffer, magic: 'PDF' | 'JPG' | 'PNG' | 'OLE2' | 'ZIP'): boolean {
  if (buf.length < 4) return false;
  if (magic === 'PDF') {
    return buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;
  }
  if (magic === 'PNG') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (magic === 'JPG') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (magic === 'OLE2') {
    return (
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1
    );
  }
  if (magic === 'ZIP') {
    return (
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      ((buf[2] === 0x03 && buf[3] === 0x04) ||
        (buf[2] === 0x05 && buf[3] === 0x06) ||
        (buf[2] === 0x07 && buf[3] === 0x08))
    );
  }
  return false;
}

// ============================================================================
// SHARED SETTINGS HELPERS (EXPORTED FOR SCHEDULER & ROUTES)
// ============================================================================

export async function getSchedulingBuildingSettings(): Promise<SchedulingBuildingSettings> {
  try {
    const [row] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'scheduling_building_settings'))
      .limit(1);
    const val = (row?.value || {}) as Partial<SchedulingBuildingSettings>;
    const travel = Number(val.buildingTravelTimeMinutes);
    const maxSubj = Number(val.defaultMaxSubjects);
    return {
      buildingTravelTimeMinutes:
        Number.isFinite(travel) && travel >= 0 && travel <= 60
          ? Math.round(travel)
          : DEFAULT_SCHEDULING_SETTINGS.buildingTravelTimeMinutes,
      preferHomeBuilding:
        typeof val.preferHomeBuilding === 'boolean'
          ? val.preferHomeBuilding
          : DEFAULT_SCHEDULING_SETTINGS.preferHomeBuilding,
      defaultMaxSubjects:
        Number.isFinite(maxSubj) && maxSubj >= 1 && maxSubj <= 6
          ? Math.round(maxSubj)
          : DEFAULT_SCHEDULING_SETTINGS.defaultMaxSubjects,
    };
  } catch {
    return { ...DEFAULT_SCHEDULING_SETTINGS };
  }
}

export async function getBuildingTravelTimeMinutes(): Promise<number> {
  const s = await getSchedulingBuildingSettings();
  return s.buildingTravelTimeMinutes;
}

async function getPromotionRules(): Promise<PromotionRulesConfig> {
  try {
    const [row] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'promotion_rules'))
      .limit(1);
    const val = (row?.value || {}) as Partial<PromotionRulesConfig>;
    return {
      minInternalMarks:
        Number.isFinite(Number(val.minInternalMarks)) ? Number(val.minInternalMarks) : DEFAULT_PROMOTION_RULES.minInternalMarks,
      maxAllowedBacklogs:
        Number.isFinite(Number(val.maxAllowedBacklogs)) ? Number(val.maxAllowedBacklogs) : DEFAULT_PROMOTION_RULES.maxAllowedBacklogs,
    };
  } catch {
    return { ...DEFAULT_PROMOTION_RULES };
  }
}

async function getAutoArchiveDays(): Promise<number> {
  try {
    const [row] = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'event_lifecycle_settings'))
      .limit(1);
    const days = Number((row?.value as { autoArchiveAfterDays?: number } | undefined)?.autoArchiveAfterDays);
    return Number.isFinite(days) && days >= 1 && days <= 30 ? Math.round(days) : DEFAULT_AUTO_ARCHIVE_DAYS;
  } catch {
    return DEFAULT_AUTO_ARCHIVE_DAYS;
  }
}

// ============================================================================
// A. SCHEDULED EVENT LIFECYCLE CHECK (AUTO-COMPLETE, AUTO-ARCHIVE, 2-DAY REMINDER)
// ============================================================================

let lifecycleIntervalHandle: ReturnType<typeof setInterval> | null = null;

export async function runEventLifecycleSweep(actor?: AuthRequest['authUser']): Promise<{
  autoCompleted: number;
  autoArchived: number;
  deadlineRemindersSent: number;
  checkedAt: string;
}> {
  await ensureSeeded();
  const now = new Date();
  const nowIso = now.toISOString();
  const today = todayIsoDate();
  const currentHHMM = nowHHMM();
  const archiveDays = await getAutoArchiveDays();

  const allEvents = await db.select().from(events);
  let autoCompleted = 0;
  let autoArchived = 0;
  let deadlineRemindersSent = 0;

  for (const ev of allEvents) {
    // 1. Auto-complete UPCOMING/ONGOING events once their end time has passed
    if (ev.status === 'UPCOMING' || ev.status === 'ONGOING') {
      const eventPassed =
        ev.eventDate < today ||
        (ev.eventDate === today && parseMinutes(ev.endTime) >= 0 && parseMinutes(ev.endTime) <= parseMinutes(currentHHMM));

      if (eventPassed) {
        await db
          .update(events)
          .set({ status: 'COMPLETED', completedAt: now })
          .where(eq(events.id, ev.id));
        autoCompleted += 1;
        await writeImpAudit({
          actor,
          action: 'AUTO_COMPLETE_EVENT',
          entityType: 'event',
          entityId: ev.id,
          beforeState: { status: ev.status },
          afterState: { status: 'COMPLETED', completedAt: nowIso },
          summary: `Auto-completed event "${ev.title}" (${ev.eventDate} ${ev.endTime}) after end time elapsed.`,
        });
        continue;
      }

      // 2. Send 2-day registration deadline reminder if deadline is 0–2 days away
      if (ev.registrationDeadline && !ev.deadlineReminderSentAt && /^\d{4}-\d{2}-\d{2}$/.test(ev.registrationDeadline)) {
        const deadlineDate = new Date(`${ev.registrationDeadline}T23:59:59`);
        const diffDays = (deadlineDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
        if (diffDays >= 0 && diffDays <= 2.2) {
          const daysText = diffDays < 1 ? 'today' : `in ${Math.ceil(diffDays)} day(s) (${ev.registrationDeadline})`;
          await db.insert(notifications).values({
            targetDepartmentId: ev.departmentId,
            category: 'EVENT',
            priority: 'HIGH',
            title: `Registration Deadline Reminder: ${ev.title}`,
            message: `Registration for "${ev.title}" (${ev.eventDate} at ${ev.venue}) closes ${daysText}.${ev.registrationUrl ? ` Register via the event portal.` : ''}`,
            metadata: {
              eventId: ev.id,
              actionView: 'events',
              reminderType: 'DEADLINE_2_DAY',
              registrationDeadline: ev.registrationDeadline,
            },
            createdBy: actor?.id ?? ev.createdBy ?? null,
            isDemo: false,
          });

          // Also notify students who bookmarked/saved the event but haven't registered yet
          const savedRows = await db
            .select({ userId: eventRegistrations.userId })
            .from(eventRegistrations)
            .where(
              and(
                eq(eventRegistrations.eventId, ev.id),
                eq(eventRegistrations.saved, true),
                eq(eventRegistrations.registered, false)
              )
            );
          for (const s of savedRows) {
            await db.insert(notifications).values({
              userId: s.userId,
              category: 'EVENT',
              priority: 'HIGH',
              title: `Saved Event Deadline Approaching: ${ev.title}`,
              message: `Reminder: Registration for your saved event "${ev.title}" closes ${daysText}.`,
              metadata: { eventId: ev.id, actionView: 'events', reminderType: 'DEADLINE_2_DAY' },
              createdBy: actor?.id ?? ev.createdBy ?? null,
              isDemo: false,
            });
          }

          await db
            .update(events)
            .set({ deadlineReminderSentAt: now })
            .where(eq(events.id, ev.id));
          deadlineRemindersSent += 1;

          await writeImpAudit({
            actor,
            action: 'EVENT_DEADLINE_REMINDER',
            entityType: 'event',
            entityId: ev.id,
            summary: `Sent 2-day registration deadline reminder for "${ev.title}" (deadline: ${ev.registrationDeadline}).`,
          });
        }
      }
    }

    // 3. Auto-archive COMPLETED events older than autoArchiveAfterDays (default 3 days)
    if (ev.status === 'COMPLETED') {
      const referenceDate = ev.completedAt
        ? new Date(ev.completedAt)
        : /^\d{4}-\d{2}-\d{2}$/.test(ev.eventDate)
        ? new Date(`${ev.eventDate}T23:59:59`)
        : null;
      if (referenceDate) {
        const ageDays = (now.getTime() - referenceDate.getTime()) / (1000 * 60 * 60 * 24);
        if (ageDays >= archiveDays) {
          await db
            .update(events)
            .set({ status: 'ARCHIVED', archivedAt: now })
            .where(eq(events.id, ev.id));
          autoArchived += 1;
          await writeImpAudit({
            actor,
            action: 'AUTO_ARCHIVE_EVENT',
            entityType: 'event',
            entityId: ev.id,
            beforeState: { status: 'COMPLETED' },
            afterState: { status: 'ARCHIVED', archivedAt: nowIso },
            summary: `Auto-archived completed event "${ev.title}" (${archiveDays}+ days post-completion); hidden from Upcoming and preserved in History & Reports.`,
          });
        }
      }
    }
  }

  return { autoCompleted, autoArchived, deadlineRemindersSent, checkedAt: nowIso };
}

export function startEventLifecycleScheduler(): void {
  if (lifecycleIntervalHandle) return;
  const initialTimer = setTimeout(() => {
    runEventLifecycleSweep().catch((err) => {
      console.error('Initial event lifecycle sweep failed:', err);
    });
  }, 5000);
  if (typeof initialTimer.unref === 'function') initialTimer.unref();

  lifecycleIntervalHandle = setInterval(() => {
    runEventLifecycleSweep().catch((err) => {
      console.error('Scheduled event lifecycle sweep failed:', err);
    });
  }, 10 * 60 * 1000);
  if (typeof lifecycleIntervalHandle.unref === 'function') lifecycleIntervalHandle.unref();
}

router.post('/events/lifecycle-sweep', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const result = await runEventLifecycleSweep(req.authUser);
    res.json(result);
  } catch (err) {
    console.error('Manual lifecycle sweep failed:', err);
    res.status(500).json({ error: 'Unable to run event lifecycle sweep.' });
  }
});

// ============================================================================
// A.4 EVENT ATTACHMENTS (MAX 10 MB; PDF / PPT / PPTX / DOC / DOCX / JPG / PNG)
// ============================================================================

router.post('/events/:id/attachments', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({ error: 'Invalid event ID.' });
    }
    const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (!ev) return res.status(404).json({ error: 'Event not found.' });

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    if (!isAdmin && ev.createdBy !== actor.id) {
      return res.status(403).json({ error: 'Only the event organizer or an administrator can upload attachments.' });
    }

    const { fileName, dataUrl, base64Data, kind } = req.body || {};
    const cleanName = sanitizeFileName(String(fileName || ''));
    const ext = path.extname(cleanName).toLowerCase();
    const spec = ALLOWED_ATTACHMENT_TYPES[ext];
    if (!spec) {
      return res.status(400).json({
        error: 'Unsupported file type. Allowed formats: PDF, PPT, PPTX, DOC, DOCX, JPG, PNG.',
      });
    }

    const rawEncoded = String(dataUrl || base64Data || '').trim();
    if (!rawEncoded) {
      return res.status(400).json({ error: 'File content is empty.' });
    }
    const base64Part = rawEncoded.includes(',') ? rawEncoded.split(',')[1] : rawEncoded;
    let buf: Buffer;
    try {
      buf = Buffer.from(base64Part, 'base64');
    } catch {
      return res.status(400).json({ error: 'Unable to decode uploaded attachment.' });
    }

    if (buf.length === 0 || buf.length > MAX_EVENT_ATTACHMENT_BYTES) {
      return res.status(400).json({
        error: 'Attachment must be between 1 byte and 10 MB.',
      });
    }

    if (!matchesMagic(buf, spec.magic)) {
      return res.status(400).json({
        error: `File signature does not match ${ext.toUpperCase()}. Please upload a genuine PDF, PPT, PPTX, DOC, DOCX, JPG, or PNG file.`,
      });
    }

    await fs.mkdir(EVENT_UPLOAD_DIR, { recursive: true });
    const attachmentUid = crypto.randomUUID();
    const storageName = `${attachmentUid}${ext}`;
    const destPath = path.resolve(EVENT_UPLOAD_DIR, storageName);
    if (!destPath.startsWith(EVENT_UPLOAD_DIR + path.sep)) {
      return res.status(400).json({ error: 'Invalid attachment storage path.' });
    }

    await fs.writeFile(destPath, buf);

    const safeKind = ['BROCHURE', 'PPT', 'PDF', 'POSTER', 'DOCUMENT'].includes(String(kind || '').toUpperCase())
      ? String(kind).toUpperCase()
      : spec.kind;

    const [created] = await db
      .insert(eventAttachments)
      .values({
        eventId,
        attachmentUid,
        kind: safeKind,
        fileName: cleanName,
        mimeType: spec.mimeType,
        sizeBytes: buf.length,
        storageName,
        uploadedBy: actor.id,
      })
      .returning();

    await writeImpAudit({
      actor,
      action: 'UPLOAD_EVENT_ATTACHMENT',
      entityType: 'event',
      entityId: eventId,
      afterState: { attachmentUid, fileName: cleanName, kind: safeKind, sizeBytes: buf.length },
      summary: `Uploaded ${safeKind.toLowerCase()} attachment "${cleanName}" (${Math.ceil(buf.length / 1024)} KB) to event "${ev.title}".`,
    });

    res.status(201).json({
      id: created.id,
      attachmentUid: created.attachmentUid,
      eventId: created.eventId,
      kind: created.kind,
      fileName: created.fileName,
      mimeType: created.mimeType,
      sizeBytes: created.sizeBytes,
      createdAt: created.createdAt,
    });
  } catch (err) {
    console.error('Upload event attachment error:', err);
    res.status(500).json({ error: 'Failed to upload event attachment.' });
  }
});

router.get('/events/:id/attachments/:attachmentUid', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const eventId = Number(req.params.id);
    const attachmentUid = String(req.params.attachmentUid || '').trim();
    if (!Number.isInteger(eventId) || eventId <= 0 || !attachmentUid) {
      return res.status(400).json({ error: 'Invalid attachment request.' });
    }

    const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (!ev) return res.status(404).json({ error: 'Event not found.' });

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isCreator = ev.createdBy === actor.id;
    if (!isAdmin && !isCreator && ['PENDING_APPROVAL', 'REJECTED'].includes(ev.status)) {
      return res.status(403).json({ error: 'You do not have access to this event attachment.' });
    }

    const [att] = await db
      .select()
      .from(eventAttachments)
      .where(and(eq(eventAttachments.eventId, eventId), eq(eventAttachments.attachmentUid, attachmentUid)))
      .limit(1);
    if (!att) return res.status(404).json({ error: 'Attachment not found.' });

    const filePath = path.resolve(EVENT_UPLOAD_DIR, att.storageName);
    if (!filePath.startsWith(EVENT_UPLOAD_DIR + path.sep)) {
      return res.status(400).json({ error: 'Invalid attachment path.' });
    }

    const data = await fs.readFile(filePath).catch(() => null);
    if (!data) {
      return res.status(404).json({ error: 'Attachment file is no longer available on disk.' });
    }

    res.setHeader('Content-Type', att.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFileName(att.fileName)}"`);
    res.send(data);
  } catch (err) {
    console.error('Download event attachment error:', err);
    res.status(500).json({ error: 'Unable to download event attachment.' });
  }
});

router.delete('/events/:id/attachments/:attachmentUid', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const eventId = Number(req.params.id);
    const attachmentUid = String(req.params.attachmentUid || '').trim();
    const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (!ev) return res.status(404).json({ error: 'Event not found.' });

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    if (!isAdmin && ev.createdBy !== actor.id) {
      return res.status(403).json({ error: 'Only the event organizer or an administrator can delete attachments.' });
    }

    const [att] = await db
      .select()
      .from(eventAttachments)
      .where(and(eq(eventAttachments.eventId, eventId), eq(eventAttachments.attachmentUid, attachmentUid)))
      .limit(1);
    if (!att) return res.status(404).json({ error: 'Attachment not found.' });

    const filePath = path.resolve(EVENT_UPLOAD_DIR, att.storageName);
    if (filePath.startsWith(EVENT_UPLOAD_DIR + path.sep)) {
      await fs.unlink(filePath).catch(() => {});
    }

    await db.delete(eventAttachments).where(eq(eventAttachments.id, att.id));

    await writeImpAudit({
      actor,
      action: 'DELETE_EVENT_ATTACHMENT',
      entityType: 'event',
      entityId: eventId,
      beforeState: { attachmentUid: att.attachmentUid, fileName: att.fileName },
      summary: `Removed attachment "${att.fileName}" from event "${ev.title}".`,
    });

    res.json({ deleted: true, attachmentUid });
  } catch (err) {
    console.error('Delete event attachment error:', err);
    res.status(500).json({ error: 'Unable to delete attachment.' });
  }
});

// Explicitly block hard-delete of events (cancel-only policy)
router.delete('/events/:id', requireAuth, (_req, res: Response) => {
  res.status(405).json({
    error: 'Events cannot be hard-deleted. Please cancel the event with a cancellation reason so students are notified and history is preserved.',
  });
});

// ============================================================================
// B. BLOCK-AWARE SCHEDULING SETTINGS & FREE STUDY ROOMS FINDER
// ============================================================================

router.get('/admin/scheduling-settings', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const settings = await getSchedulingBuildingSettings();
    res.json(settings);
  } catch (err) {
    console.error('Get scheduling settings error:', err);
    res.status(500).json({ error: 'Unable to load building travel settings.' });
  }
});

router.put('/admin/scheduling-settings', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const before = await getSchedulingBuildingSettings();
    const rawMinutes =
      req.body?.buildingTravelTimeMinutes !== undefined
        ? Number(req.body.buildingTravelTimeMinutes)
        : before.buildingTravelTimeMinutes;
    if (!Number.isFinite(rawMinutes) || rawMinutes < 0 || rawMinutes > 60) {
      return res.status(400).json({ error: 'Building travel time must be between 0 and 60 minutes.' });
    }
    const rawMaxSubj =
      req.body?.defaultMaxSubjects !== undefined
        ? Number(req.body.defaultMaxSubjects)
        : before.defaultMaxSubjects;
    if (!Number.isFinite(rawMaxSubj) || rawMaxSubj < 1 || rawMaxSubj > 6) {
      return res.status(400).json({ error: 'Default max subjects per faculty must be between 1 and 6.' });
    }
    const nextValue: SchedulingBuildingSettings = {
      buildingTravelTimeMinutes: Math.round(rawMinutes),
      preferHomeBuilding:
        typeof req.body?.preferHomeBuilding === 'boolean'
          ? req.body.preferHomeBuilding
          : before.preferHomeBuilding,
      defaultMaxSubjects: Math.round(rawMaxSubj),
    };

    await db
      .insert(campusSettings)
      .values({
        key: 'scheduling_building_settings',
        value: nextValue as unknown as Record<string, unknown>,
        updatedBy: req.authUser!.id,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: campusSettings.key,
        set: {
          value: nextValue as unknown as Record<string, unknown>,
          updatedBy: req.authUser!.id,
          updatedAt: new Date(),
        },
      });

    await writeImpAudit({
      actor: req.authUser,
      action: 'UPDATE_SCHEDULING_BUILDING_SETTINGS',
      entityType: 'campus_settings',
      entityId: 'scheduling_building_settings',
      beforeState: before as unknown as Record<string, unknown>,
      afterState: nextValue as unknown as Record<string, unknown>,
      summary: `Updated scheduling settings: travel time ${nextValue.buildingTravelTimeMinutes} min, prefer home building: ${nextValue.preferHomeBuilding ? 'Yes' : 'No'}, default max subjects/faculty: ${nextValue.defaultMaxSubjects}.`,
    });

    res.json(nextValue);
  } catch (err) {
    console.error('Update scheduling settings error:', err);
    res.status(500).json({ error: 'Unable to save building travel settings.' });
  }
});

router.get('/study-rooms/free', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const queryDate =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date.trim())
        ? req.query.date.trim()
        : todayIsoDate();
    const queryTime =
      typeof req.query.startTime === 'string' && parseMinutes(req.query.startTime) >= 0
        ? req.query.startTime.trim()
        : nowHHMM();
    const queryBuilding = typeof req.query.building === 'string' ? req.query.building.trim().toLowerCase() : '';
    const minCap = Number(req.query.minCapacity) || 0;
    const onlyStudyRooms = String(req.query.onlyStudyRooms || 'false').toLowerCase() === 'true';

    const dayCode = dateToDayCode(queryDate);
    const checkMin = parseMinutes(queryTime);
    const dayEndMin = parseMinutes('17:30');

    const [allRooms, allEntries, allBookings, allEvents, allExams, allBlocks, dayOverridesRaw] = await Promise.all([
      db.select().from(rooms),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(roomBookings).where(eq(roomBookings.status, 'APPROVED')),
      db.select().from(events),
      db.select().from(examSchedules),
      db.select().from(academicCalendarBlocks),
      db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, queryDate)),
    ]);

    const dayOverrides: CalendarDayOverrideRecord[] = dayOverridesRaw.map((o) => ({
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

    // Check if this date is within an EXAM_WEEK block or has published exam schedules
    const examBlock = allBlocks.find(
      (b) => b.blockType === 'EXAM_WEEK' && queryDate >= b.startDate && queryDate <= b.endDate
    );
    const dayExams = allExams.filter((ex) => ex.examDate === queryDate && ex.status !== 'CANCELLED');
    const isExamDay = Boolean(examBlock || dayExams.length > 0);

    // Collect EVERY room ID used as an exam hall on this date (either direct roomId or in seatAllocations)
    const examHallIntervalsByRoom = new Map<number, Array<{ startMin: number; endMin: number; label: string }>>();
    const examHallRoomIdsWholeDay = new Set<number>();
    for (const ex of dayExams) {
      const sMin = parseMinutes(ex.startTime);
      const eMin = parseMinutes(ex.endTime);
      const label = `Exam Hall: ${ex.testLabel} (${ex.title})`;
      const involvedIds = new Set<number>();
      if (ex.roomId) involvedIds.add(ex.roomId);
      if (Array.isArray(ex.seatAllocations)) {
        for (const sa of ex.seatAllocations) {
          if (sa.roomId) involvedIds.add(Number(sa.roomId));
        }
      }
      for (const rid of involvedIds) {
        examHallRoomIdsWholeDay.add(rid);
        const list = examHallIntervalsByRoom.get(rid) || [];
        list.push({
          startMin: sMin >= 0 ? sMin : 0,
          endMin: eMin >= 0 ? eMin : 24 * 60,
          label,
        });
        examHallIntervalsByRoom.set(rid, list);
      }
    }

    const dayEvents = allEvents.filter(
      (ev) => ev.eventDate === queryDate && !['CANCELLED', 'REJECTED', 'ARCHIVED'].includes(ev.status)
    );
    const dayBookings = allBookings.filter((b) => b.bookingDate === queryDate);
    const dayTimetable = allEntries.filter((e) => {
      if (!e.roomId) return false;
      if (e.specificDate) return e.specificDate === queryDate;
      const eff = resolveEffectiveDay(
        queryDate,
        { semester: e.semester, departmentId: e.departmentId },
        dayOverrides,
        allBlocks
      );
      return eff.isWorking && eff.effectiveDay === e.dayOfWeek;
    });

    const eligibleTypes = onlyStudyRooms
      ? new Set(['STUDY_ROOM'])
      : new Set(['STUDY_ROOM', 'CLASSROOM', 'SEMINAR_HALL']);

    let excludedExamHallCount = 0;
    const freeRooms: Array<{
      roomId: number;
      roomNumber: string;
      building: string;
      floor: string;
      roomType: string;
      capacity: number;
      equipment: string[];
      freeUntil: string;
      freeDurationMinutes: number | null;
      nextActivity: { label: string; startTime: string; endTime: string } | null;
      isDedicatedStudyRoom: boolean;
      restrictions: string | null;
    }> = [];

    for (const rm of allRooms) {
      if (!rm.active) continue;
      if (!eligibleTypes.has(rm.roomType)) continue;
      if (queryBuilding && rm.building.toLowerCase() !== queryBuilding) continue;
      if (minCap > 0 && rm.capacity < minCap) continue;

      // Strictly exclude any room used as an exam hall on exam days
      if (examHallRoomIdsWholeDay.has(rm.id)) {
        excludedExamHallCount += 1;
        continue;
      }

      // Build all busy intervals for this room on queryDate
      const busyIntervals: Array<{ startMin: number; endMin: number; startTime: string; endTime: string; label: string }> = [];

      // On non-exam days (or if regular classes aren't suspended), include timetable classes
      if (!examBlock) {
        for (const e of dayTimetable) {
          if (e.roomId !== rm.id) continue;
          const sMin = parseMinutes(e.startTime);
          const eMin = parseMinutes(e.endTime);
          if (sMin >= 0 && eMin > sMin) {
            busyIntervals.push({
              startMin: sMin,
              endMin: eMin,
              startTime: e.startTime,
              endTime: e.endTime,
              label: e.title,
            });
          }
        }
      }

      for (const b of dayBookings) {
        if (b.roomId !== rm.id) continue;
        const sMin = parseMinutes(b.startTime);
        const eMin = parseMinutes(b.endTime);
        if (sMin >= 0 && eMin > sMin) {
          busyIntervals.push({
            startMin: sMin,
            endMin: eMin,
            startTime: b.startTime,
            endTime: b.endTime,
            label: `Reserved: ${b.title}`,
          });
        }
      }

      for (const ev of dayEvents) {
        if (!ev.venue.toLowerCase().includes(rm.roomNumber.toLowerCase())) continue;
        const sMin = parseMinutes(ev.startTime);
        const eMin = parseMinutes(ev.endTime);
        if (sMin >= 0 && eMin > sMin) {
          busyIntervals.push({
            startMin: sMin,
            endMin: eMin,
            startTime: ev.startTime,
            endTime: ev.endTime,
            label: `Event: ${ev.title}`,
          });
        }
      }

      // If occupied at checkMin, skip (not free right now / at chosen time)
      const isOccupiedNow = busyIntervals.some((iv) => checkMin >= iv.startMin && checkMin < iv.endMin);
      if (isOccupiedNow) continue;

      // Find the earliest upcoming busy interval after checkMin
      const upcoming = busyIntervals
        .filter((iv) => iv.startMin > checkMin)
        .sort((a, b) => a.startMin - b.startMin)[0];

      const freeUntil = upcoming ? upcoming.startTime : '17:30 (End of Day)';
      const freeDurationMinutes = upcoming
        ? Math.max(0, upcoming.startMin - checkMin)
        : dayEndMin > checkMin
        ? dayEndMin - checkMin
        : null;

      freeRooms.push({
        roomId: rm.id,
        roomNumber: rm.roomNumber,
        building: rm.building,
        floor: rm.floor,
        roomType: rm.roomType,
        capacity: rm.capacity,
        equipment: Array.isArray(rm.equipment) ? rm.equipment : [],
        freeUntil,
        freeDurationMinutes,
        nextActivity: upcoming
          ? { label: upcoming.label, startTime: upcoming.startTime, endTime: upcoming.endTime }
          : null,
        isDedicatedStudyRoom: rm.roomType === 'STUDY_ROOM',
        restrictions: rm.restrictions,
      });
    }

    // Sort: dedicated STUDY_ROOM first, then longest free duration, then roomNumber
    freeRooms.sort((a, b) => {
      if (a.isDedicatedStudyRoom !== b.isDedicatedStudyRoom) {
        return a.isDedicatedStudyRoom ? -1 : 1;
      }
      const durA = a.freeDurationMinutes ?? 9999;
      const durB = b.freeDurationMinutes ?? 9999;
      if (durA !== durB) return durB - durA;
      return a.roomNumber.localeCompare(b.roomNumber);
    });

    res.json({
      date: queryDate,
      dayOfWeek: dayCode,
      startTime: queryTime,
      isExamDay,
      examBlockTitle: examBlock?.title || (dayExams.length > 0 ? dayExams[0].testLabel : null),
      excludedExamHallCount,
      totalFreeRooms: freeRooms.length,
      dedicatedStudyRoomCount: freeRooms.filter((r) => r.isDedicatedStudyRoom).length,
      rooms: freeRooms,
    });
  } catch (err) {
    console.error('Free study rooms query error:', err);
    res.status(500).json({ error: 'Unable to fetch free study rooms right now.' });
  }
});

// ============================================================================
// C. SEMESTER PROMOTION & DETENTION WIZARD (ADMIN ONLY)
// ============================================================================

function computeNextAcademicYear(currentYear: string): string {
  const m = /^(\d{4})-(\d{2,4})$/.exec(String(currentYear || '').trim());
  if (!m) return '2027-28';
  const y1 = Number(m[1]) + 1;
  const suffix = m[2].length === 2 ? String((y1 + 1) % 100).padStart(2, '0') : String(y1 + 1);
  return `${y1}-${suffix}`;
}

function evaluateStudentOutcome(params: {
  semester: number;
  internalMarksAvg: number;
  backlogCount: number;
  rules: PromotionRulesConfig;
}): { outcome: PromotionOutcome; reasons: string[] } {
  const { semester, internalMarksAvg, backlogCount, rules } = params;
  const reasons: string[] = [];

  if (backlogCount > rules.maxAllowedBacklogs) {
    reasons.push(`${backlogCount} backlog(s) exceed maximum allowed (${rules.maxAllowedBacklogs})`);
    return { outcome: 'DETAINED', reasons };
  }

  if (internalMarksAvg < rules.minInternalMarks) {
    reasons.push(`Internal marks avg ${internalMarksAvg.toFixed(1)} is below minimum ${rules.minInternalMarks}`);
    return { outcome: 'WITHHELD', reasons };
  }

  if (backlogCount > 0) {
    reasons.push(`Meets internal marks criteria with ${backlogCount} active backlog(s) for supplementary exams`);
    return { outcome: 'PROMOTED_WITH_BACKLOGS', reasons };
  }

  if (semester >= 8) {
    reasons.push('Cleared final semester criteria for graduation');
    return { outcome: 'GRADUATED', reasons };
  }

  reasons.push('Meets all internal marks and backlog criteria');
  return { outcome: 'PROMOTED', reasons };
}

async function buildPromotionPreviewData(params: {
  actor: AuthRequest['authUser'] & {};
  departmentId: number;
  semester: number;
  academicYear: string;
  nextAcademicYear: string;
  rules: PromotionRulesConfig;
  overridesMap: Map<number, { outcome: PromotionOutcome; reason: string }>;
  metricsOverrideMap: Map<
    number,
    { internalMarksAvg?: number; backlogSubjects?: BacklogSubjectEntry[] }
  >;
}) {
  const { actor, departmentId, semester, academicYear, nextAcademicYear, rules, overridesMap, metricsOverrideMap } = params;

  // Enforce department scoping for HOD / DEPT_ADMIN
  if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && actor.departmentId !== departmentId) {
    throw new Error('FORBIDDEN_DEPT');
  }

  const [deptRows, allSections, deptStudents, allRecords] = await Promise.all([
    db.select().from(departments).where(eq(departments.id, departmentId)).limit(1),
    db.select().from(sections).where(eq(sections.departmentId, departmentId)),
    db
      .select()
      .from(users)
      .where(
        and(
          eq(users.departmentId, departmentId),
          eq(users.semester, semester),
          eq(users.active, true)
        )
      ),
    db.select().from(studentAcademicRecords).where(eq(studentAcademicRecords.departmentId, departmentId)),
  ]);

  const dept = deptRows[0];
  if (!dept) throw new Error('DEPT_NOT_FOUND');

  const eligibleStudents = deptStudents.filter(
    (u) => (u.role === 'STUDENT' || u.role === 'CR') && (u.accountStatus || 'ACTIVE') === 'ACTIVE'
  );

  const secById = new Map(allSections.map((s) => [s.id, s]));
  const toSemester = Math.min(8, semester + 1);

  const studentsPreview = eligibleStudents
    .sort((a, b) => (a.prn || a.fullName).localeCompare(b.prn || b.fullName))
    .map((stu) => {
      const curSec = stu.sectionId ? secById.get(stu.sectionId) : null;
      const curSecName = curSec?.name || 'A';

      // Latest academic record for this semester (or prior records for cumulative backlogs)
      const stuRecords = allRecords
        .filter((r) => r.studentUserId === stu.id)
        .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());
      const curSemRecord = stuRecords.find((r) => r.semester === semester && r.academicYear === academicYear) || stuRecords[0];

      let internalMarksAvg = curSemRecord ? Number(curSemRecord.internalMarksAvg) : 68;
      // Collect active uncleared backlog subjects across academic history
      const backlogMap = new Map<string, BacklogSubjectEntry>();
      for (const rec of stuRecords) {
        for (const bl of Array.isArray(rec.backlogSubjects) ? rec.backlogSubjects : []) {
          if (!bl.cleared) {
            backlogMap.set(`${bl.subjectCode}-${bl.semester}`, bl);
          }
        }
      }
      let backlogSubjects = Array.from(backlogMap.values());

      // Apply inline metric overrides if provided in preview/apply payload
      const metricPatch = metricsOverrideMap.get(stu.id);
      if (metricPatch) {
        if (typeof metricPatch.internalMarksAvg === 'number' && Number.isFinite(metricPatch.internalMarksAvg)) {
          internalMarksAvg = Math.max(0, Math.min(100, metricPatch.internalMarksAvg));
        }
        if (Array.isArray(metricPatch.backlogSubjects)) {
          backlogSubjects = metricPatch.backlogSubjects.filter((b) => b && b.subjectCode && !b.cleared);
        }
      }

      const backlogCount = backlogSubjects.filter((b) => !b.cleared).length;
      const evalRes = evaluateStudentOutcome({
        semester,
        internalMarksAvg,
        backlogCount,
        rules,
      });

      const ov = overridesMap.get(stu.id);
      const manualOverride = Boolean(ov && ov.outcome !== evalRes.outcome);
      const finalOutcome: PromotionOutcome = ov ? ov.outcome : evalRes.outcome;
      const overrideReason = ov?.reason?.trim() || null;

      // Determine destination semester, section name, and academic year
      let targetSemester = semester;
      let targetSectionName = curSecName;
      let targetAcademicYear = academicYear;

      if (finalOutcome === 'PROMOTED' || finalOutcome === 'PROMOTED_WITH_BACKLOGS') {
        targetSemester = toSemester;
        targetSectionName = curSecName;
        targetAcademicYear = nextAcademicYear;
      } else if (finalOutcome === 'GRADUATED') {
        targetSemester = 8;
        targetSectionName = curSecName;
        targetAcademicYear = academicYear;
      } else if (finalOutcome === 'DETAINED') {
        // Keep in same semester, moved to the next batch's section
        targetSemester = semester;
        targetSectionName = `${curSecName} (${nextAcademicYear})`;
        targetAcademicYear = nextAcademicYear;
      } else {
        // WITHHELD — stays in current semester & section pending resolution
        targetSemester = semester;
        targetSectionName = curSecName;
        targetAcademicYear = academicYear;
      }

      return {
        userId: stu.id,
        fullName: stu.fullName,
        prn: stu.prn,
        email: stu.email,
        currentSemester: semester,
        currentSectionId: stu.sectionId,
        currentSectionName: curSec ? `Sem ${curSec.semester} - Sec ${curSec.name}` : `Sem ${semester} - Sec A`,
        rawSectionLetter: curSecName,
        internalMarksAvg: Math.round(internalMarksAvg * 10) / 10,
        backlogSubjects,
        backlogCount,
        autoOutcome: evalRes.outcome,
        finalOutcome,
        manualOverride,
        overrideReason,
        reasons: evalRes.reasons,
        targetSemester,
        targetSectionName:
          finalOutcome === 'GRADUATED'
            ? 'Passed Out / Alumni'
            : finalOutcome === 'WITHHELD'
            ? `Hold in Sem ${semester} - Sec ${curSecName}`
            : `Sem ${targetSemester} - Sec ${targetSectionName}`,
        targetRawSectionName: targetSectionName,
        targetAcademicYear,
        beforeAccountStatus: stu.accountStatus || 'ACTIVE',
      };
    });

  const summary = {
    total: studentsPreview.length,
    promoted: studentsPreview.filter((s) => s.finalOutcome === 'PROMOTED').length,
    promotedWithBacklogs: studentsPreview.filter((s) => s.finalOutcome === 'PROMOTED_WITH_BACKLOGS').length,
    detained: studentsPreview.filter((s) => s.finalOutcome === 'DETAINED').length,
    withheld: studentsPreview.filter((s) => s.finalOutcome === 'WITHHELD').length,
    graduated: studentsPreview.filter((s) => s.finalOutcome === 'GRADUATED').length,
  };

  return {
    department: dept,
    fromSemester: semester,
    toSemester,
    academicYear,
    nextAcademicYear,
    rules,
    summary,
    students: studentsPreview,
    existingSections: allSections,
  };
}

router.get('/admin/promotion/rules', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const rules = await getPromotionRules();
    res.json(rules);
  } catch (err) {
    console.error('Get promotion rules error:', err);
    res.status(500).json({ error: 'Unable to load promotion rules.' });
  }
});

router.put('/admin/promotion/rules', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const minInternalMarks = Number(req.body?.minInternalMarks);
    const maxAllowedBacklogs = Number(req.body?.maxAllowedBacklogs);

    if (!Number.isFinite(minInternalMarks) || minInternalMarks < 0 || minInternalMarks > 100) {
      return res.status(400).json({ error: 'Minimum internal marks must be between 0 and 100.' });
    }
    if (!Number.isFinite(maxAllowedBacklogs) || maxAllowedBacklogs < 0 || maxAllowedBacklogs > 20) {
      return res.status(400).json({ error: 'Maximum allowed backlogs must be between 0 and 20.' });
    }

    const before = await getPromotionRules();
    const nextRules: PromotionRulesConfig = {
      minInternalMarks: Math.round(minInternalMarks * 10) / 10,
      maxAllowedBacklogs: Math.round(maxAllowedBacklogs),
    };

    await db
      .insert(campusSettings)
      .values({
        key: 'promotion_rules',
        value: nextRules as unknown as Record<string, unknown>,
        updatedBy: req.authUser!.id,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: campusSettings.key,
        set: {
          value: nextRules as unknown as Record<string, unknown>,
          updatedBy: req.authUser!.id,
          updatedAt: new Date(),
        },
      });

    await writeImpAudit({
      actor: req.authUser,
      action: 'UPDATE_PROMOTION_RULES',
      entityType: 'campus_settings',
      entityId: 'promotion_rules',
      beforeState: before as unknown as Record<string, unknown>,
      afterState: nextRules as unknown as Record<string, unknown>,
      summary: `Updated semester promotion rules: Min Internal Marks ${nextRules.minInternalMarks}, Max Backlogs ${nextRules.maxAllowedBacklogs}.`,
    });

    res.json(nextRules);
  } catch (err) {
    console.error('Update promotion rules error:', err);
    res.status(500).json({ error: 'Unable to save promotion rules.' });
  }
});

router.post('/admin/promotion/preview', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const departmentId = Number(req.body?.departmentId);
    const semester = Number(req.body?.semester);
    const academicYear = String(req.body?.academicYear || '2026-27').trim();
    const nextAcademicYear = String(req.body?.nextAcademicYear || computeNextAcademicYear(academicYear)).trim();
    const dryRun = Boolean(req.body?.dryRun);

    if (!Number.isInteger(departmentId) || departmentId <= 0 || !Number.isInteger(semester) || semester < 1 || semester > 8) {
      return res.status(400).json({ error: 'Valid department and semester (1–8) are required.' });
    }

    const storedRules = await getPromotionRules();
    const rules: PromotionRulesConfig = {
      minInternalMarks:
        req.body?.rules?.minInternalMarks !== undefined ? Number(req.body.rules.minInternalMarks) : storedRules.minInternalMarks,
      maxAllowedBacklogs:
        req.body?.rules?.maxAllowedBacklogs !== undefined ? Number(req.body.rules.maxAllowedBacklogs) : storedRules.maxAllowedBacklogs,
    };

    const overridesMap = new Map<number, { outcome: PromotionOutcome; reason: string }>();
    if (Array.isArray(req.body?.overrides)) {
      for (const ov of req.body.overrides) {
        const uid = Number(ov?.userId);
        const out = String(ov?.outcome || '').toUpperCase() as PromotionOutcome;
        const reason = String(ov?.reason || '').trim();
        if (uid > 0 && ['PROMOTED', 'PROMOTED_WITH_BACKLOGS', 'DETAINED', 'WITHHELD', 'GRADUATED'].includes(out)) {
          if (dryRun && !reason) {
            return res.status(400).json({ error: `A manual override reason is required for student #${uid}.` });
          }
          overridesMap.set(uid, { outcome: out, reason });
        }
      }
    }

    const metricsOverrideMap = new Map<
      number,
      { internalMarksAvg?: number; backlogSubjects?: BacklogSubjectEntry[] }
    >();
    if (Array.isArray(req.body?.studentMetrics)) {
      for (const m of req.body.studentMetrics) {
        const uid = Number(m?.userId);
        if (uid > 0) {
          metricsOverrideMap.set(uid, {
            internalMarksAvg: m.internalMarksAvg !== undefined ? Number(m.internalMarksAvg) : undefined,
            backlogSubjects: Array.isArray(m.backlogSubjects) ? m.backlogSubjects : undefined,
          });
        }
      }
    }

    const preview = await buildPromotionPreviewData({
      actor,
      departmentId,
      semester,
      academicYear,
      nextAcademicYear,
      rules,
      overridesMap,
      metricsOverrideMap,
    });

    res.json({
      dryRun,
      departmentId: preview.department.id,
      departmentCode: preview.department.code,
      departmentName: preview.department.name,
      fromSemester: preview.fromSemester,
      toSemester: preview.toSemester,
      academicYear: preview.academicYear,
      nextAcademicYear: preview.nextAcademicYear,
      rules: preview.rules,
      summary: preview.summary,
      students: preview.students.map((s) => ({
        userId: s.userId,
        fullName: s.fullName,
        prn: s.prn,
        email: s.email,
        currentSemester: s.currentSemester,
        currentSectionId: s.currentSectionId,
        currentSectionName: s.currentSectionName,
        internalMarksAvg: s.internalMarksAvg,
        backlogSubjects: s.backlogSubjects,
        backlogCount: s.backlogCount,
        autoOutcome: s.autoOutcome,
        finalOutcome: s.finalOutcome,
        manualOverride: s.manualOverride,
        overrideReason: s.overrideReason,
        reasons: s.reasons,
        targetSemester: s.targetSemester,
        targetSectionName: s.targetSectionName,
        targetAcademicYear: s.targetAcademicYear,
      })),
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'FORBIDDEN_DEPT') {
      return res.status(403).json({ error: 'Department admins and HODs can only run promotions for their own department.' });
    }
    if (err instanceof Error && err.message === 'DEPT_NOT_FOUND') {
      return res.status(404).json({ error: 'Selected department not found.' });
    }
    console.error('Promotion preview error:', err);
    res.status(500).json({ error: 'Unable to compute semester promotion preview.' });
  }
});

router.post('/admin/promotion/apply', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const departmentId = Number(req.body?.departmentId);
    const semester = Number(req.body?.semester);
    const academicYear = String(req.body?.academicYear || '2026-27').trim();
    const nextAcademicYear = String(req.body?.nextAcademicYear || computeNextAcademicYear(academicYear)).trim();

    if (!Number.isInteger(departmentId) || departmentId <= 0 || !Number.isInteger(semester) || semester < 1 || semester > 8) {
      return res.status(400).json({ error: 'Valid department and semester (1–8) are required.' });
    }

    const storedRules = await getPromotionRules();
    const rules: PromotionRulesConfig = {
      minInternalMarks:
        req.body?.rules?.minInternalMarks !== undefined ? Number(req.body.rules.minInternalMarks) : storedRules.minInternalMarks,
      maxAllowedBacklogs:
        req.body?.rules?.maxAllowedBacklogs !== undefined ? Number(req.body.rules.maxAllowedBacklogs) : storedRules.maxAllowedBacklogs,
    };

    const overridesMap = new Map<number, { outcome: PromotionOutcome; reason: string }>();
    if (Array.isArray(req.body?.overrides)) {
      for (const ov of req.body.overrides) {
        const uid = Number(ov?.userId);
        const out = String(ov?.outcome || '').toUpperCase() as PromotionOutcome;
        const reason = String(ov?.reason || '').trim();
        if (uid > 0 && ['PROMOTED', 'PROMOTED_WITH_BACKLOGS', 'DETAINED', 'WITHHELD', 'GRADUATED'].includes(out)) {
          if (!reason) {
            return res.status(400).json({ error: `A reason is required for every manual promotion override (student #${uid}).` });
          }
          overridesMap.set(uid, { outcome: out, reason });
        }
      }
    }

    const metricsOverrideMap = new Map<
      number,
      { internalMarksAvg?: number; backlogSubjects?: BacklogSubjectEntry[] }
    >();
    if (Array.isArray(req.body?.studentMetrics)) {
      for (const m of req.body.studentMetrics) {
        const uid = Number(m?.userId);
        if (uid > 0) {
          metricsOverrideMap.set(uid, {
            internalMarksAvg: m.internalMarksAvg !== undefined ? Number(m.internalMarksAvg) : undefined,
            backlogSubjects: Array.isArray(m.backlogSubjects) ? m.backlogSubjects : undefined,
          });
        }
      }
    }

    const preview = await buildPromotionPreviewData({
      actor,
      departmentId,
      semester,
      academicYear,
      nextAcademicYear,
      rules,
      overridesMap,
      metricsOverrideMap,
    });

    if (preview.students.length === 0) {
      return res.status(400).json({ error: 'No active students found in the selected department and semester.' });
    }

    // Helper to find or create target section for promoted or detained students
    const sectionCache = [...preview.existingSections];
    const ensureTargetSection = async (targetSem: number, sectionLetter: string, targetYear: string): Promise<number> => {
      const existing = sectionCache.find(
        (s) =>
          s.departmentId === departmentId &&
          s.semester === targetSem &&
          s.name.toLowerCase() === sectionLetter.toLowerCase() &&
          s.academicYear === targetYear
      );
      if (existing) return existing.id;

      // Also check same semester + letter if year wasn't differentiated yet for promoted cohorts
      const existingLoose =
        targetYear === academicYear
          ? sectionCache.find(
              (s) =>
                s.departmentId === departmentId &&
                s.semester === targetSem &&
                s.name.toLowerCase() === sectionLetter.toLowerCase()
            )
          : null;
      if (existingLoose) return existingLoose.id;

      const [createdSec] = await db
        .insert(sections)
        .values({
          departmentId,
          semester: targetSem,
          name: sectionLetter,
          timingGroup: targetSem <= 2 ? 'A' : 'B',
          studentCount: 60,
          labBatches: ['B1', 'B2'],
          academicYear: targetYear,
          active: true,
          isDemo: false,
        })
        .returning();
      sectionCache.push(createdSec);
      return createdSec.id;
    };

    // Create the promotion_runs record first so academic records can link to promotionRunId
    const [runRow] = await db
      .insert(promotionRuns)
      .values({
        departmentId,
        fromSemester: preview.fromSemester,
        toSemester: preview.toSemester,
        academicYear: preview.academicYear,
        nextAcademicYear: preview.nextAcademicYear,
        rulesSnapshot: preview.rules,
        summary: preview.summary,
        studentSnapshots: [],
        status: 'APPLIED',
        executedBy: actor.id,
      })
      .returning();

    const snapshots: typeof promotionRuns.$inferInsert.studentSnapshots = [];

    for (const s of preview.students) {
      const before = {
        semester: s.currentSemester,
        sectionId: s.currentSectionId,
        academicYear,
        accountStatus: s.beforeAccountStatus,
      };

      let afterSemester: number | null = s.currentSemester;
      let afterSectionId: number | null = s.currentSectionId;
      let afterAcademicYear: string | null = academicYear;
      let afterAccountStatus = s.beforeAccountStatus;

      if (s.finalOutcome === 'PROMOTED' || s.finalOutcome === 'PROMOTED_WITH_BACKLOGS') {
        afterSemester = s.targetSemester;
        afterAcademicYear = nextAcademicYear;
        afterSectionId = await ensureTargetSection(s.targetSemester, s.rawSectionLetter, nextAcademicYear);
      } else if (s.finalOutcome === 'DETAINED') {
        // Keep in same semester, move to next batch's section
        afterSemester = semester;
        afterAcademicYear = nextAcademicYear;
        afterSectionId = await ensureTargetSection(semester, s.targetRawSectionName, nextAcademicYear);
      } else if (s.finalOutcome === 'GRADUATED') {
        afterSemester = 8;
        afterAcademicYear = academicYear;
        afterAccountStatus = 'PASSED_OUT';
      } else {
        // WITHHELD: stay in current semester & section
        afterSemester = semester;
        afterSectionId = s.currentSectionId;
        afterAcademicYear = academicYear;
      }

      // Update user record (sync yearOfStudy & mark lastPromotedAcademicYear so recalculation never double-promotes)
      const [existingStuRow] = await db
        .select({ preferences: users.preferences })
        .from(users)
        .where(eq(users.id, s.userId))
        .limit(1);
      const stuPrefs = ((existingStuRow?.preferences as Record<string, unknown>) || {});
      const prevAssign = (stuPrefs.academicAssignment as Record<string, unknown> | undefined) || {};
      const hasAcademicOverride = prevAssign.manualOverride === true;

      if (!hasAcademicOverride || s.manualOverride) {
        const nextYearOfStudy = afterSemester ? Math.ceil(afterSemester / 2) : null;
        await db
          .update(users)
          .set({
            semester: afterSemester,
            yearOfStudy: nextYearOfStudy,
            sectionId: afterSectionId,
            academicYear: afterAcademicYear,
            accountStatus: afterAccountStatus,
            academicReviewStatus: s.finalOutcome === 'GRADUATED' ? 'COMPLETION_REVIEW' : hasAcademicOverride ? 'OVERRIDDEN' : 'VALID',
            preferences: {
              ...stuPrefs,
              academicAssignment: {
                ...prevAssign,
                lastPromotedAcademicYear: nextAcademicYear,
                lastPromotionRunId: runRow.id,
                updatedAt: new Date().toISOString(),
              },
            },
          })
          .where(eq(users.id, s.userId));
      }

      // Record full semester academic history entry (preserving backlog subjects for supplementary exams)
      const [record] = await db
        .insert(studentAcademicRecords)
        .values({
          studentUserId: s.userId,
          departmentId,
          academicYear,
          semester,
          sectionId: s.currentSectionId,
          sectionName: s.currentSectionName,
          internalMarksAvg: s.internalMarksAvg,
          subjectMarks: [],
          backlogSubjects: s.backlogSubjects.map((b) => ({
            subjectId: b.subjectId ?? null,
            subjectCode: b.subjectCode,
            subjectName: b.subjectName,
            semester: b.semester,
            cleared: false,
            clearedInYear: null,
          })),
          outcome: s.finalOutcome,
          overrideOutcome: s.manualOverride ? s.finalOutcome : null,
          overrideReason: s.overrideReason,
          promotionRunId: runRow.id,
        })
        .returning();

      snapshots.push({
        userId: s.userId,
        fullName: s.fullName,
        prn: s.prn,
        before,
        after: {
          semester: afterSemester,
          sectionId: afterSectionId,
          academicYear: afterAcademicYear,
          accountStatus: afterAccountStatus,
        },
        outcome: s.finalOutcome,
        autoOutcome: s.autoOutcome,
        manualOverride: s.manualOverride,
        overrideReason: s.overrideReason,
        internalMarksAvg: s.internalMarksAvg,
        backlogSubjects: s.backlogSubjects.map((b) => ({
          subjectId: b.subjectId ?? null,
          subjectCode: b.subjectCode,
          subjectName: b.subjectName,
          semester: b.semester,
          cleared: false,
        })),
        academicRecordId: record.id,
      });

      // Notify every student individually
      const outcomeLabel = s.finalOutcome.replace(/_/g, ' ');
      const backlogText =
        s.backlogSubjects.length > 0
          ? ` Supplementary backlog subject(s): ${s.backlogSubjects.map((b) => `${b.subjectCode} (${b.subjectName})`).join(', ')}.`
          : '';
      const overrideText = s.manualOverride && s.overrideReason ? ` Admin note: ${s.overrideReason}.` : '';
      const destinationText =
        s.finalOutcome === 'PROMOTED' || s.finalOutcome === 'PROMOTED_WITH_BACKLOGS'
          ? `You have been moved to ${s.targetSectionName} (${nextAcademicYear}).`
          : s.finalOutcome === 'DETAINED'
          ? `You remain in Semester ${semester} and have been assigned to the next batch section (${s.targetSectionName}).`
          : s.finalOutcome === 'GRADUATED'
          ? `Congratulations on completing Semester 8! Your account is now marked Passed Out.`
          : `Your Semester ${semester} promotion result is currently Withheld pending administrative review.`;

      await db.insert(notifications).values({
        userId: s.userId,
        category: 'OFFICIAL_NOTICE',
        priority: s.finalOutcome === 'DETAINED' || s.finalOutcome === 'WITHHELD' ? 'URGENT' : 'HIGH',
        title: `Semester ${semester} Promotion Result: ${outcomeLabel}`,
        message: `${destinationText} Recorded Internal Marks Avg: ${s.internalMarksAvg}.${backlogText}${overrideText}`,
        metadata: {
          promotionRunId: runRow.id,
          outcome: s.finalOutcome,
          actionView: 'profile',
        },
        createdBy: actor.id,
        isDemo: false,
      });
    }

    // Store complete snapshots on the promotion run
    const [finalRun] = await db
      .update(promotionRuns)
      .set({ studentSnapshots: snapshots })
      .where(eq(promotionRuns.id, runRow.id))
      .returning();

    await writeImpAudit({
      actor,
      action: 'APPLY_SEMESTER_PROMOTION',
      entityType: 'promotion_run',
      entityId: finalRun.id,
      afterState: {
        departmentCode: preview.department.code,
        fromSemester: preview.fromSemester,
        toSemester: preview.toSemester,
        academicYear,
        nextAcademicYear,
        summary: preview.summary,
        overridesCount: snapshots.filter((x) => x.manualOverride).length,
      },
      summary: `Executed Semester Promotion #${finalRun.id} for ${preview.department.code} Sem ${semester} (${academicYear} → ${nextAcademicYear}): ${preview.summary.promoted} promoted, ${preview.summary.promotedWithBacklogs} promoted with backlogs, ${preview.summary.detained} detained, ${preview.summary.withheld} withheld.`,
    });

    res.status(201).json({
      run: finalRun,
      notifiedCount: snapshots.length,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'FORBIDDEN_DEPT') {
      return res.status(403).json({ error: 'Department admins and HODs can only apply promotions for their own department.' });
    }
    if (err instanceof Error && err.message === 'DEPT_NOT_FOUND') {
      return res.status(404).json({ error: 'Selected department not found.' });
    }
    console.error('Apply semester promotion error:', err);
    res.status(500).json({ error: 'Unable to apply semester promotion run.' });
  }
});

router.get('/admin/promotion/runs', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const [allRuns, allDepts, allUsers] = await Promise.all([
      db.select().from(promotionRuns).orderBy(desc(promotionRuns.executedAt)),
      db.select().from(departments),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
    ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const userMap = new Map(allUsers.map((u) => [u.id, u.fullName]));

    const visible = TOP_ADMIN_ROLES.includes(actor.role)
      ? allRuns
      : allRuns.filter((r) => !actor.departmentId || r.departmentId === actor.departmentId);

    const latestAppliedId = visible.find((r) => r.status === 'APPLIED')?.id ?? null;

    res.json(
      visible.map((r) => {
        const d = deptMap.get(r.departmentId);
        return {
          id: r.id,
          departmentId: r.departmentId,
          departmentCode: d?.code || '',
          departmentName: d?.name || '',
          fromSemester: r.fromSemester,
          toSemester: r.toSemester,
          academicYear: r.academicYear,
          nextAcademicYear: r.nextAcademicYear,
          rulesSnapshot: r.rulesSnapshot,
          summary: r.summary,
          status: r.status,
          executedByName: r.executedBy ? userMap.get(r.executedBy) || 'Admin' : 'Admin',
          executedAt: r.executedAt,
          undoneByName: r.undoneBy ? userMap.get(r.undoneBy) || 'Admin' : null,
          undoneAt: r.undoneAt,
          canUndo: r.status === 'APPLIED' && r.id === latestAppliedId,
          studentCount: Array.isArray(r.studentSnapshots) ? r.studentSnapshots.length : 0,
        };
      })
    );
  } catch (err) {
    console.error('List promotion runs error:', err);
    res.status(500).json({ error: 'Unable to load promotion history.' });
  }
});

router.post('/admin/promotion/runs/:id/undo', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const runId = Number(req.params.id);
    if (!Number.isInteger(runId) || runId <= 0) {
      return res.status(400).json({ error: 'Invalid promotion run ID.' });
    }

    const [run] = await db.select().from(promotionRuns).where(eq(promotionRuns.id, runId)).limit(1);
    if (!run) return res.status(404).json({ error: 'Promotion run not found.' });

    if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && actor.departmentId !== run.departmentId) {
      return res.status(403).json({ error: 'You can only undo promotion runs for your own department.' });
    }

    if (run.status !== 'APPLIED') {
      return res.status(400).json({ error: 'This promotion run has already been undone.' });
    }

    // Ensure it is the latest applied run in scope
    const recentApplied = await db
      .select({ id: promotionRuns.id, departmentId: promotionRuns.departmentId })
      .from(promotionRuns)
      .where(eq(promotionRuns.status, 'APPLIED'))
      .orderBy(desc(promotionRuns.executedAt));

    const scopedApplied = TOP_ADMIN_ROLES.includes(actor.role)
      ? recentApplied
      : recentApplied.filter((r) => !actor.departmentId || r.departmentId === actor.departmentId);

    if (scopedApplied[0]?.id !== run.id) {
      return res.status(409).json({ error: 'Only the most recent applied promotion run can be undone.' });
    }

    const snapshots = Array.isArray(run.studentSnapshots) ? run.studentSnapshots : [];
    const recordIdsToDelete: number[] = [];

    for (const snap of snapshots) {
      await db
        .update(users)
        .set({
          semester: snap.before.semester,
          sectionId: snap.before.sectionId,
          academicYear: snap.before.academicYear,
          accountStatus: snap.before.accountStatus || 'ACTIVE',
        })
        .where(eq(users.id, snap.userId));

      if (snap.academicRecordId) {
        recordIdsToDelete.push(snap.academicRecordId);
      }

      await db.insert(notifications).values({
        userId: snap.userId,
        category: 'OFFICIAL_NOTICE',
        priority: 'HIGH',
        title: `Semester Promotion Batch #${run.id} Reverted`,
        message: `VVCE Administration has undone Semester ${run.fromSemester} promotion run #${run.id}. Your enrollment has been restored to Semester ${snap.before.semester ?? run.fromSemester} (${snap.before.academicYear || run.academicYear}).`,
        metadata: { promotionRunId: run.id, actionView: 'profile' },
        createdBy: actor.id,
        isDemo: false,
      });
    }

    if (recordIdsToDelete.length > 0) {
      await db.delete(studentAcademicRecords).where(inArray(studentAcademicRecords.id, recordIdsToDelete));
    }

    const [updatedRun] = await db
      .update(promotionRuns)
      .set({
        status: 'UNDONE',
        undoneBy: actor.id,
        undoneAt: new Date(),
      })
      .where(eq(promotionRuns.id, run.id))
      .returning();

    await writeImpAudit({
      actor,
      action: 'UNDO_SEMESTER_PROMOTION',
      entityType: 'promotion_run',
      entityId: run.id,
      beforeState: { status: 'APPLIED', studentsAffected: snapshots.length },
      afterState: { status: 'UNDONE', restoredStudents: snapshots.length },
      summary: `Undid Semester Promotion run #${run.id} (Sem ${run.fromSemester} → Sem ${run.toSemester}); restored ${snapshots.length} student record(s).`,
    });

    res.json({ undone: true, run: updatedRun, restoredCount: snapshots.length });
  } catch (err) {
    console.error('Undo promotion run error:', err);
    res.status(500).json({ error: 'Unable to undo promotion run.' });
  }
});

// Full academic history & supplementary backlog subjects per student
router.get('/students/:id/academic-history', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const studentId = Number(req.params.id);
    if (!Number.isInteger(studentId) || studentId <= 0) {
      return res.status(400).json({ error: 'Invalid student ID.' });
    }

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    if (!isAdmin && actor.id !== studentId) {
      return res.status(403).json({ error: 'You can only view your own academic history.' });
    }

    const [stuRows, records, allDepts] = await Promise.all([
      db
        .select({
          id: users.id,
          fullName: users.fullName,
          prn: users.prn,
          email: users.email,
          departmentId: users.departmentId,
          semester: users.semester,
          sectionId: users.sectionId,
          academicYear: users.academicYear,
          accountStatus: users.accountStatus,
        })
        .from(users)
        .where(eq(users.id, studentId))
        .limit(1),
      db
        .select()
        .from(studentAcademicRecords)
        .where(eq(studentAcademicRecords.studentUserId, studentId))
        .orderBy(studentAcademicRecords.semester, desc(studentAcademicRecords.recordedAt)),
      db.select().from(departments),
    ]);

    const stu = stuRows[0];
    if (!stu) return res.status(404).json({ error: 'Student not found.' });

    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));

    // Deduplicate active supplementary backlogs across history
    const activeBacklogsMap = new Map<string, BacklogSubjectEntry>();
    for (const r of records) {
      for (const b of Array.isArray(r.backlogSubjects) ? r.backlogSubjects : []) {
        const key = `${b.subjectCode}-${b.semester}`;
        if (b.cleared) {
          activeBacklogsMap.delete(key);
        } else {
          activeBacklogsMap.set(key, b);
        }
      }
    }

    res.json({
      student: {
        ...stu,
        departmentCode: stu.departmentId ? deptMap.get(stu.departmentId) || null : null,
      },
      activeSupplementaryBacklogs: Array.from(activeBacklogsMap.values()),
      records: records.map((r) => ({
        ...r,
        departmentCode: r.departmentId ? deptMap.get(r.departmentId) || null : null,
      })),
    });
  } catch (err) {
    console.error('Get student academic history error:', err);
    res.status(500).json({ error: 'Unable to load student academic history.' });
  }
});

router.put('/admin/students/:id/academic-record', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const studentId = Number(req.params.id);
    const [stu] = await db.select().from(users).where(eq(users.id, studentId)).limit(1);
    if (!stu) return res.status(404).json({ error: 'Student not found.' });

    if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && actor.departmentId !== stu.departmentId) {
      return res.status(403).json({ error: 'You can only update academic records for your own department.' });
    }

    const semester = Number(req.body?.semester || stu.semester || 1);
    const academicYear = String(req.body?.academicYear || stu.academicYear || '2026-27').trim();
    const internalMarksAvg = Math.max(0, Math.min(100, Number(req.body?.internalMarksAvg ?? 68)));
    const backlogSubjects: BacklogSubjectEntry[] = Array.isArray(req.body?.backlogSubjects)
      ? req.body.backlogSubjects
          .filter((b: unknown) => b && typeof b === 'object' && (b as Record<string, unknown>).subjectCode)
          .map((b: Record<string, unknown>) => ({
            subjectId: b.subjectId ? Number(b.subjectId) : null,
            subjectCode: String(b.subjectCode).trim().toUpperCase(),
            subjectName: String(b.subjectName || b.subjectCode).trim(),
            semester: Number(b.semester || semester),
            cleared: Boolean(b.cleared),
            clearedInYear: b.cleared ? String(b.clearedInYear || academicYear) : null,
          }))
      : [];

    const existing = await db
      .select()
      .from(studentAcademicRecords)
      .where(
        and(
          eq(studentAcademicRecords.studentUserId, studentId),
          eq(studentAcademicRecords.semester, semester),
          eq(studentAcademicRecords.academicYear, academicYear)
        )
      )
      .limit(1);

    let saved;
    if (existing[0]) {
      [saved] = await db
        .update(studentAcademicRecords)
        .set({
          internalMarksAvg,
          backlogSubjects,
          updatedAt: new Date(),
        })
        .where(eq(studentAcademicRecords.id, existing[0].id))
        .returning();
    } else {
      const [sec] = stu.sectionId
        ? await db.select().from(sections).where(eq(sections.id, stu.sectionId)).limit(1)
        : [];
      [saved] = await db
        .insert(studentAcademicRecords)
        .values({
          studentUserId: studentId,
          departmentId: stu.departmentId,
          academicYear,
          semester,
          sectionId: stu.sectionId,
          sectionName: sec ? `Sem ${sec.semester} - Sec ${sec.name}` : `Sem ${semester}`,
          internalMarksAvg,
          backlogSubjects,
          outcome: 'IN_PROGRESS',
        })
        .returning();
    }

    await writeImpAudit({
      actor,
      action: 'UPDATE_STUDENT_ACADEMIC_RECORD',
      entityType: 'student_academic_record',
      entityId: saved.id,
      afterState: { studentId, semester, internalMarksAvg, backlogCount: backlogSubjects.filter((b) => !b.cleared).length },
      summary: `Updated academic record for ${stu.fullName} (${stu.prn || stu.email}) Sem ${semester}: Internal ${internalMarksAvg}, Backlogs ${backlogSubjects.filter((b) => !b.cleared).length}.`,
    });

    res.json(saved);
  } catch (err) {
    console.error('Update student academic record error:', err);
    res.status(500).json({ error: 'Unable to update student academic record.' });
  }
});

// Helper endpoint to list department subjects for adding backlog subjects in the promotion wizard
router.get('/admin/promotion/subjects', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const departmentId = Number(req.query.departmentId);
    const maxSem = Number(req.query.semester) || 8;
    const allSubs = departmentId
      ? await db.select().from(subjects).where(eq(subjects.departmentId, departmentId))
      : await db.select().from(subjects);
    res.json(
      allSubs
        .filter((s) => s.semester <= maxSem)
        .sort((a, b) => a.semester - b.semester || a.code.localeCompare(b.code))
    );
  } catch (err) {
    console.error('Load promotion subjects error:', err);
    res.status(500).json({ error: 'Unable to load subjects.' });
  }
});

// ============================================================================
// TIMETABLE & FACULTY HARD-RULE COMPLIANCE CHECK
// ============================================================================
router.get('/admin/compliance-check', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isDeptScoped = actor.role === 'DEPT_ADMIN' || actor.role === 'HOD';
    const filterDeptId = isDeptScoped
      ? actor.departmentId || null
      : req.query.departmentId
      ? Number(req.query.departmentId)
      : null;
    const filterSemester = req.query.semester ? Number(req.query.semester) : null;
    const filterSectionId = req.query.sectionId ? Number(req.query.sectionId) : null;

    const [
      allDepts,
      allSections,
      allSubjects,
      rawFaculty,
      allAssignments,
      allRooms,
      allTimings,
      allEntries,
      allAllotments,
      schedSettings,
    ] = await Promise.all([
      db.select().from(departments),
      db.select().from(sections),
      db.select().from(subjects),
      db.select().from(facultyProfiles),
      db.select().from(facultyAssignments),
      db.select().from(rooms),
      db.select().from(timingConfigs),
      db.select().from(timetableEntries),
      db.select().from(subjectAllotments),
      getSchedulingBuildingSettings(),
    ]);

    const activeFaculty = rawFaculty.filter((f) => (f.status || 'ACTIVE').toUpperCase() !== 'INACTIVE');
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const subjectMap = new Map(allSubjects.map((s) => [s.id, s]));
    const facultyMap = new Map(activeFaculty.map((f) => [f.id, f]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));
    const allotBySubj = new Map(allAllotments.map((a) => [a.subjectId, a]));

    const recurringEntries = allEntries.filter((e) => !e.isCancelled && !e.specificDate);

    // 1. Section × Subject weekly hours compliance (theory, lab, tutorial)
    const filteredSections = allSections
      .filter((s) => s.active)
      .filter((s) => !filterDeptId || s.departmentId === filterDeptId)
      .filter((s) => !filterSemester || s.semester === filterSemester)
      .filter((s) => !filterSectionId || s.id === filterSectionId)
      .sort((a, b) => a.departmentId - b.departmentId || a.semester - b.semester || a.name.localeCompare(b.name));

    const sectionCompliance: Array<{
      sectionId: number;
      sectionLabel: string;
      departmentId: number;
      departmentCode: string;
      semester: number;
      timingGroup: string;
      studentCount: number;
      labBatches: string[];
      totalRequiredHours: number;
      totalScheduledHours: number;
      metCount: number;
      shortfallCount: number;
      excessCount: number;
      unassignedCount: number;
      isCompliant: boolean;
      subjects: Array<{
        subjectId: number;
        subjectCode: string;
        subjectName: string;
        requiredTheory: number;
        scheduledTheory: number;
        requiredLab: number;
        scheduledLab: number;
        labBatchSplit: boolean;
        batchLabHours: Record<string, number>;
        requiredTutorial: number;
        scheduledTutorial: number;
        requiredTotal: number;
        scheduledTotal: number;
        delta: number;
        status: 'MET' | 'SHORTFALL' | 'EXCESS';
        facultyNames: string[];
        isUnassigned: boolean;
      }>;
    }> = [];

    for (const sec of filteredSections) {
      const dept = deptMap.get(sec.departmentId);
      const secLabel = `${dept?.code || 'DEPT'} Sem ${sec.semester}-${sec.name}`;
      const batches = Array.isArray(sec.labBatches) && sec.labBatches.length > 0 ? sec.labBatches : ['B1', 'B2'];
      const secEntries = recurringEntries.filter((e) => e.sectionId === sec.id);
      const secSubjects = allSubjects
        .filter((s) => s.departmentId === sec.departmentId && s.semester === sec.semester)
        .sort((a, b) => a.code.localeCompare(b.code));

      const subjectRows = secSubjects.map((subj) => {
        const allot = allotBySubj.get(subj.id);
        const reqTheory = allot ? allot.weeklyLectureHours : subj.weeklyTheoryHours;
        const reqLab = allot ? allot.weeklyLabHours : subj.weeklyLabHours;
        const reqTut = allot ? allot.weeklyTutorialHours : subj.weeklyTutorialHours;

        const matchingEntries = secEntries.filter((e) => e.subjectId === subj.id);
        const schedTheory = matchingEntries
          .filter((e) => e.entryType === 'LECTURE')
          .reduce((sum, e) => sum + (e.durationSlots || 1), 0);
        const schedTut = matchingEntries
          .filter((e) => e.entryType === 'TUTORIAL')
          .reduce((sum, e) => sum + (e.durationSlots || 1), 0);

        const labEntries = matchingEntries.filter((e) => e.entryType === 'LAB');
        const batchLabHours: Record<string, number> = {};
        let schedLabEffective = 0;
        let labBatchDeficit = false;

        if (reqLab > 0 && subj.labBatchSplit) {
          for (const b of batches) batchLabHours[b] = 0;
          let unbatchedLab = 0;
          for (const le of labEntries) {
            const dur = le.durationSlots || 1;
            if (le.labBatch && batchLabHours[le.labBatch] !== undefined) {
              batchLabHours[le.labBatch] += dur;
            } else if (le.labBatch) {
              batchLabHours[le.labBatch] = (batchLabHours[le.labBatch] || 0) + dur;
            } else {
              unbatchedLab += dur;
            }
          }
          if (unbatchedLab > 0) {
            for (const b of batches) batchLabHours[b] += unbatchedLab;
          }
          const vals = batches.map((b) => batchLabHours[b] || 0);
          schedLabEffective = vals.length > 0 ? Math.min(...vals) : 0;
          const maxBatchVal = vals.length > 0 ? Math.max(...vals) : 0;
          if (schedLabEffective < reqLab) labBatchDeficit = true;
          if (maxBatchVal > reqLab && schedLabEffective >= reqLab) {
            schedLabEffective = maxBatchVal;
          }
        } else {
          schedLabEffective = labEntries.reduce((sum, e) => sum + (e.durationSlots || 1), 0);
        }

        const reqTotal = reqTheory + reqLab + reqTut;
        const schedTotal = schedTheory + schedLabEffective + schedTut;

        let status: 'MET' | 'SHORTFALL' | 'EXCESS' = 'MET';
        if (
          labBatchDeficit ||
          schedTheory < reqTheory ||
          schedLabEffective < reqLab ||
          schedTut < reqTut
        ) {
          status = 'SHORTFALL';
        } else if (
          schedTheory > reqTheory ||
          schedLabEffective > reqLab ||
          schedTut > reqTut
        ) {
          status = 'EXCESS';
        }

        // Faculty assigned via timetable entries OR faculty_assignments
        const facIdSet = new Set<number>();
        for (const e of matchingEntries) {
          if (e.facultyId) facIdSet.add(e.facultyId);
        }
        for (const a of allAssignments) {
          if (a.sectionId === sec.id && a.subjectId === subj.id) {
            facIdSet.add(a.facultyId);
          }
        }
        const facultyNames = Array.from(facIdSet)
          .map((id) => facultyMap.get(id)?.fullName)
          .filter((n): n is string => Boolean(n));

        return {
          subjectId: subj.id,
          subjectCode: subj.code,
          subjectName: subj.name,
          requiredTheory: reqTheory,
          scheduledTheory: schedTheory,
          requiredLab: reqLab,
          scheduledLab: schedLabEffective,
          labBatchSplit: subj.labBatchSplit,
          batchLabHours,
          requiredTutorial: reqTut,
          scheduledTutorial: schedTut,
          requiredTotal: reqTotal,
          scheduledTotal: schedTotal,
          delta: schedTotal - reqTotal,
          status,
          facultyNames,
          isUnassigned: reqTotal > 0 && facultyNames.length === 0,
        };
      });

      const totalRequiredHours = subjectRows.reduce((s, r) => s + r.requiredTotal, 0);
      const totalScheduledHours = subjectRows.reduce((s, r) => s + r.scheduledTotal, 0);
      const metCount = subjectRows.filter((r) => r.status === 'MET').length;
      const shortfallCount = subjectRows.filter((r) => r.status === 'SHORTFALL').length;
      const excessCount = subjectRows.filter((r) => r.status === 'EXCESS').length;
      const unassignedCount = subjectRows.filter((r) => r.isUnassigned).length;

      sectionCompliance.push({
        sectionId: sec.id,
        sectionLabel: secLabel,
        departmentId: sec.departmentId,
        departmentCode: dept?.code || '',
        semester: sec.semester,
        timingGroup: sec.timingGroup,
        studentCount: sec.studentCount,
        labBatches: batches,
        totalRequiredHours,
        totalScheduledHours,
        metCount,
        shortfallCount,
        excessCount,
        unassignedCount,
        isCompliant: shortfallCount === 0 && excessCount === 0 && unassignedCount === 0,
        subjects: subjectRows,
      });
    }

    // 2. Faculty Compliance (global distinct subjects across ALL sections/sems/depts + weekly & peak daily hours)
    const filteredFaculty = activeFaculty
      .filter((f) => !filterDeptId || f.departmentId === filterDeptId)
      .sort((a, b) => a.departmentId - b.departmentId || a.fullName.localeCompare(b.fullName));

    const facultyCompliance = filteredFaculty.map((f) => {
      const dept = deptMap.get(f.departmentId);
      const facEntries = recurringEntries.filter((e) => e.facultyId === f.id);
      const facAssigns = allAssignments.filter((a) => a.facultyId === f.id);

      const subjSectionMap = new Map<number, Set<number>>();
      for (const e of facEntries) {
        if (!e.subjectId) continue;
        if (!subjSectionMap.has(e.subjectId)) subjSectionMap.set(e.subjectId, new Set());
        subjSectionMap.get(e.subjectId)!.add(e.sectionId);
      }
      for (const a of facAssigns) {
        if (!subjSectionMap.has(a.subjectId)) subjSectionMap.set(a.subjectId, new Set());
        subjSectionMap.get(a.subjectId)!.add(a.sectionId);
      }

      const distinctSubjects = Array.from(subjSectionMap.entries()).map(([sid, secIds]) => {
        const s = subjectMap.get(sid);
        return {
          subjectId: sid,
          code: s?.code || `SUB-${sid}`,
          name: s?.name || 'Subject',
          sectionsCount: secIds.size,
        };
      });

      const dailyBreakdown: Record<string, number> = { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0, SAT: 0 };
      let weeklyHours = 0;
      for (const e of facEntries) {
        const dur = e.durationSlots || 1;
        weeklyHours += dur;
        dailyBreakdown[e.dayOfWeek] = (dailyBreakdown[e.dayOfWeek] || 0) + dur;
      }

      let peakDailyHours = 0;
      let peakDay: string | null = null;
      for (const [day, hrs] of Object.entries(dailyBreakdown)) {
        if (hrs > peakDailyHours) {
          peakDailyHours = hrs;
          peakDay = day;
        }
      }

      const maxSubjects = Math.max(1, f.maxSubjects || schedSettings.defaultMaxSubjects || 2);
      const exceedsMaxSubjects = distinctSubjects.length > maxSubjects;
      const exceedsWeeklyHours = weeklyHours > f.maxWeeklyHours;
      const exceedsDailyHours = peakDailyHours > f.maxDailyHours;
      const overrideReasons = facAssigns
        .filter((a) => a.isOverride && a.overrideReason)
        .map((a) => a.overrideReason as string);
      const hasLimitOverride = facAssigns.some((a) => a.isOverride);

      const hasAnyExceed = exceedsMaxSubjects || exceedsWeeklyHours || exceedsDailyHours;
      const status: 'COMPLIANT' | 'OVERRIDDEN' | 'VIOLATION' = !hasAnyExceed
        ? hasLimitOverride
          ? 'OVERRIDDEN'
          : 'COMPLIANT'
        : hasLimitOverride
        ? 'OVERRIDDEN'
        : 'VIOLATION';

      return {
        facultyId: f.id,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        designation: f.designation,
        departmentId: f.departmentId,
        departmentCode: dept?.code || '',
        distinctSubjectCount: distinctSubjects.length,
        maxSubjects,
        distinctSubjects,
        weeklyHours,
        maxWeeklyHours: f.maxWeeklyHours,
        peakDailyHours,
        peakDay,
        maxDailyHours: f.maxDailyHours,
        dailyBreakdown,
        exceedsMaxSubjects,
        exceedsWeeklyHours,
        exceedsDailyHours,
        hasLimitOverride,
        overrideReasons,
        status,
      };
    });

    // 3. Hard Time & Room Conflicts scan
    const existingFacultyAssignmentSubjects = new Map<number, Set<number>>();
    for (const a of allAssignments) {
      if (!existingFacultyAssignmentSubjects.has(a.facultyId)) {
        existingFacultyAssignmentSubjects.set(a.facultyId, new Set());
      }
      existingFacultyAssignmentSubjects.get(a.facultyId)!.add(a.subjectId);
    }

    const schedulerEntries: SchedulerEntry[] = recurringEntries.map((e) => ({
      id: e.id,
      departmentId: e.departmentId,
      semester: e.semester,
      sectionId: e.sectionId,
      labBatch: e.labBatch,
      dayOfWeek: e.dayOfWeek,
      slotIndex: e.slotIndex,
      startTime: e.startTime,
      endTime: e.endTime,
      durationSlots: e.durationSlots,
      entryType: e.entryType,
      subjectId: e.subjectId,
      facultyId: e.facultyId,
      roomId: e.roomId,
      title: e.title,
      isLocked: e.isLocked,
      isCancelled: e.isCancelled,
      specificDate: e.specificDate,
    }));

    const allConflicts = detectConflicts(
      schedulerEntries,
      new Map(allTimings.map((t) => [t.groupName, (t.slots || []) as TimingSlotDef[]])),
      new Map(allSections.map((s) => [s.id, s.timingGroup])),
      facultyMap,
      roomMap,
      new Map(allSections.map((s) => [s.id, s.studentCount])),
      schedSettings.buildingTravelTimeMinutes,
      {
        subjectMap,
        sectionBatchCountMap: new Map(
          allSections.map((s) => [s.id, Array.isArray(s.labBatches) && s.labBatches.length > 0 ? s.labBatches.length : 2])
        ),
        sectionLabelMap: new Map(
          allSections.map((s) => [s.id, `${deptMap.get(s.departmentId)?.code || 'DEPT'} Sem ${s.semester}-${s.name}`])
        ),
        existingFacultyAssignmentSubjects,
        defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      }
    );

    const entryDeptById = new Map(recurringEntries.map((e) => [e.id, e.departmentId]));
    const scopedConflicts = filterDeptId
      ? allConflicts.filter((c) => {
          if (c.facultyId && facultyMap.get(c.facultyId)?.departmentId === filterDeptId) return true;
          if (c.entryIds && c.entryIds.some((id) => entryDeptById.get(id) === filterDeptId)) return true;
          return false;
        })
      : allConflicts;

    const hardConflicts = scopedConflicts.filter((c) => c.severity === 'ERROR' && !isWorkloadViolationCode(c.code));
    const workloadViolations = scopedConflicts.filter((c) => c.severity === 'ERROR' && isWorkloadViolationCode(c.code));

    const totalSubjectChecks = sectionCompliance.reduce((s, sec) => s + sec.subjects.length, 0);
    const metSubjectChecks = sectionCompliance.reduce((s, sec) => s + sec.metCount, 0);
    const shortfallSubjectChecks = sectionCompliance.reduce((s, sec) => s + sec.shortfallCount, 0);
    const excessSubjectChecks = sectionCompliance.reduce((s, sec) => s + sec.excessCount, 0);
    const unassignedSubjectChecks = sectionCompliance.reduce((s, sec) => s + sec.unassignedCount, 0);

    res.json({
      generatedAt: new Date().toISOString(),
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      summary: {
        totalSections: sectionCompliance.length,
        compliantSections: sectionCompliance.filter((s) => s.isCompliant).length,
        totalSubjectChecks,
        metSubjectChecks,
        shortfallSubjectChecks,
        excessSubjectChecks,
        unassignedSubjectChecks,
        subjectCompliancePct: totalSubjectChecks > 0 ? Math.round((metSubjectChecks / totalSubjectChecks) * 100) : 100,
        totalFaculty: facultyCompliance.length,
        compliantFaculty: facultyCompliance.filter((f) => f.status === 'COMPLIANT').length,
        overriddenFaculty: facultyCompliance.filter((f) => f.status === 'OVERRIDDEN').length,
        violatingFaculty: facultyCompliance.filter((f) => f.status === 'VIOLATION').length,
        hardConflictCount: hardConflicts.length,
        workloadViolationCount: workloadViolations.length,
      },
      sections: sectionCompliance,
      faculty: facultyCompliance,
      hardConflicts,
      workloadViolations,
    });
  } catch (err) {
    console.error('Compliance check error:', err);
    res.status(500).json({ error: 'Unable to run compliance check.' });
  }
});

export default router;
