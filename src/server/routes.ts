import { Router, type Response } from 'express';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  departments,
  academicYears,
  sections,
  users,
  subjects,
  facultyProfiles,
  facultyAssignments,
  facultyRoomAllocations,
  buildings,
  buildingFloors,
  rooms,
  timingConfigs,
  timetableVersions,
  timetableEntries,
  events,
  eventRegistrations,
  eventAttachments,
  notifications,
  changeRequests,
  importJobs,
  auditLogs,
  chatSessions,
  campusSettings,
  notificationAcknowledgments,
  academicCalendarBlocks,
  calendarDayOverrides,
  mentorAssignments,
  roomBookings,
  examSchedules,
} from '../db/schema.ts';
import extendedRoutes, { publishRoomChangeAndNotify } from './extendedRoutes.ts';
import adminUpgradeRoutes from './adminUpgradeRoutes.ts';
import builderRoutes from './builderRoutes.ts';
import aiTimetableRoutes from './aiTimetableRoutes.ts';
import improvementsRoutes, { getSchedulingBuildingSettings } from './improvementsRoutes.ts';
import facultyRoomRoutes, { autoAllocateFacultyRoom, getActiveFacultyRoomMap } from './facultyRoomRoutes.ts';
import campusDirectoryRoutes from './campusDirectoryRoutes.ts';
import timetableExportRoutes from './timetableExportRoutes.ts';
import calendarAndBlocksRoutes from './calendarAndBlocksRoutes.ts';
import mentoringAndIssuesRoutes from './mentoringAndIssuesRoutes.ts';
import examUpgradeRoutes from './examUpgradeRoutes.ts';
import saturdayAndLabRoutes from './saturdayAndLabRoutes.ts';
import studentAcademicRoutes from './studentAcademicRoutes.ts';
import { getScopedExamsForUser } from './examService.ts';
import { getFacultyTaughtSectionIds, scopeTimetableEntriesForUser } from './timetableScope.ts';
import {
  addDaysIso,
  buildTimetableIcs,
  isValidIsoDate,
  isWeekdayCode,
  resolveEffectiveDay,
  toIsoDateLocal,
  type CalendarDayOverrideRecord,
} from '../lib/calendarRules.ts';
import {
  ADMIN_ROLES,
  BLOCKED_PERSONAL_EMAIL_MESSAGE,
  DEAN_EMAIL,
  MANAGED_ADMIN_ROLES,
  PRINCIPAL_EMAIL,
  STAFF_ROLES,
  TOP_ADMIN_ROLES,
  authRateLimiter,
  clearAuthCookies,
  deriveCsrfToken,
  extractRequestToken,
  generateSecureTempPassword,
  hashPassword,
  isAllowedCollegeEmail,
  isBasicUnverifiedFaculty,
  isDeanAccount,
  isPermanentAccount,
  isPrincipalAccount,
  issueSessionToken,
  normalizeDob,
  normalizeLoginIdentifier,
  requireAuth,
  requireRoles,
  setAuthCookies,
  toAuthenticatedUser,
  validateStrongPassword,
  verifyCsrfForRequest,
  verifyPassword,
  verifySessionToken,
  type AccountStatus,
  type AuthenticatedUser,
  type AuthRequest,
  type UserRole,
} from './auth.ts';
import { buildAccountEmailHtml, sendMail } from './mailer.ts';
import {
  ONE_TIME_PASSWORD_TTL_HOURS,
  deliverDefaultPasswordNoticeEmail,
  deliverOneTimePasswordEmail,
  isDefaultPasswordEligibleRole,
  isOneTimePasswordExpired,
  isPasswordMatchingDefault,
  issueOneTimePasswordExpiry,
  resolveDefaultPasswordPatchForRole,
  resolveInitialAccountPassword,
} from './passwordService.ts';
import {
  GoogleAccountError,
  findDuplicateIdentifiers,
  formatPrnForStorage,
  isGoogleEmailVerified,
  normalizeEmailKey,
  normalizeIdentifierKey,
  parseStudentInstitutionalEmail,
  resolveGoogleSignInAccount,
} from './googleAccountService.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { DEFAULT_VVCE_LOGO_URL, ensureSeeded } from './seed.ts';
import {
  allocateFacultyAutomatically,
  analyzeTimetableImpact,
  detectConflicts,
  generateConstrainedTimetable,
  isWorkloadViolationCode,
  timesOverlapMinutes,
  validateTimetablePlacement,
  type AdminAllocationOverrideInput,
  type SchedulerEntry,
  type TimingSlotDef,
} from './scheduler.ts';
import { askCampusAssistant, type AssistantContext } from './gemini.ts';
import { toPrivateProfilePayload, validateProfileUpdatePayload } from './profileService.ts';
import {
  ROOM_MANAGE_ROLES,
  canManageRoomsAndBlocks,
  checkDuplicateRoomNumberInBlock,
  isRoomAutoSchedulable,
  normalizeBuildingMatchKey,
} from '../lib/roomTypes.ts';
import {
  buildUsageMapsForRooms,
  findOrCreateFloorByName,
  getRoomDeleteCheck,
  isPgUniqueViolation,
  normalizeFacilitiesInput,
  validateRoomStatus,
  validateSpaceType,
} from './roomsService.ts';

const router = Router();

// Ensure initial DEMO pilot seed exists lazily on first API request (never at module load)
router.use(async (_req, res, next) => {
  try {
    await ensureSeeded();
    next();
  } catch (err) {
    console.error('Database initialization error:', err);
    res.status(503).json({ error: 'Campus database is initializing. Please retry in a moment.' });
  }
});

async function writeAudit(params: {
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
  } catch (e) {
    console.error('Audit log insert failed:', e);
  }
}

function getTodayDayCode(): string {
  const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const code = map[new Date().getDay()];
  return code === 'SUN' ? 'MON' : code;
}

function sanitizeUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeImageSource(src?: string | null): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed) && trimmed.length <= 700_000) {
    return trimmed;
  }
  return sanitizeUrl(trimmed);
}

// ============================================================================
// 1. PUBLIC BRANDING & AUTHENTICATION
// ============================================================================

router.get('/branding', async (_req, res: Response) => {
  try {
    const rows = await db.select().from(campusSettings).where(eq(campusSettings.key, 'branding')).limit(1);
    const stored = rows[0]?.value as Record<string, unknown> | undefined;
    const rawLogo = stored?.logoUrl ? String(stored.logoUrl).trim() : '';
    const effectiveLogo =
      !rawLogo ||
      rawLogo === '/src/assets/images/vvce_official_logo_1795737770589.jpg' ||
      rawLogo === '/assets/aistudio/image_8a9db344.png'
        ? DEFAULT_VVCE_LOGO_URL
        : rawLogo;
    res.json({
      shortName: 'VVCE',
      city: 'Mysuru, Karnataka',
      productName: 'VVCE SmartCampus',
      ...(stored || {}),
      institutionName:
        stored?.institutionName && !/vivekananda/i.test(String(stored.institutionName))
          ? String(stored.institutionName)
          : 'Vidyavardhaka College of Engineering',
      logoUrl: effectiveLogo,
    });
  } catch (err) {
    console.error('Failed to fetch branding:', err);
    res.status(500).json({ error: 'Unable to load branding settings.' });
  }
});

router.put('/branding', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { institutionName, shortName, city, productName, logoUrl, pilotBannerText } = req.body || {};
    let safeLogo = '';
    if (typeof logoUrl === 'string' && logoUrl.trim()) {
      const trimmed = logoUrl.trim();
      if (trimmed.startsWith('data:image/png;base64,') || trimmed.startsWith('data:image/jpeg;base64,') || trimmed.startsWith('data:image/webp;base64,')) {
        if (trimmed.length > 500_000) {
          return res.status(400).json({ error: 'Logo image exceeds 350 KB limit.' });
        }
        safeLogo = trimmed;
      } else {
        const validated = sanitizeUrl(trimmed);
        if (!validated) return res.status(400).json({ error: 'Logo URL must be a valid HTTP(S) URL or PNG/JPEG upload.' });
        safeLogo = validated;
      }
    }

    const value = {
      institutionName: String(institutionName || 'Vidyavardhaka College of Engineering').slice(0, 140),
      shortName: String(shortName || 'VVCE').slice(0, 20),
      city: String(city || 'Mysuru, Karnataka').slice(0, 80),
      productName: String(productName || 'VVCE SmartCampus').slice(0, 60),
      logoUrl: safeLogo,
      pilotBannerText: String(pilotBannerText || '').slice(0, 200),
    };

    await db
      .insert(campusSettings)
      .values({ key: 'branding', value, updatedBy: req.authUser!.id, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: campusSettings.key,
        set: { value, updatedBy: req.authUser!.id, updatedAt: new Date() },
      });

    await writeAudit({
      actor: req.authUser,
      action: 'UPDATE_BRANDING',
      entityType: 'campus_settings',
      entityId: 'branding',
      afterState: value,
      summary: 'Updated institutional branding and VVCE logo configuration.',
    });

    res.json(value);
  } catch (err) {
    console.error('Failed to update branding:', err);
    res.status(500).json({ error: 'Failed to save institutional branding.' });
  }
});

async function findUserByIdentifier(identifier: string): Promise<typeof users.$inferSelect | undefined> {
  const cleanId = identifier.trim();
  const lowerId = cleanId.toLowerCase();
  const upperNoSpaceId = cleanId.replace(/\s+/g, '').toUpperCase();

  if (cleanId.includes('@')) {
    const matched = await db
      .select()
      .from(users)
      .where(sql`LOWER(${users.email}) = ${lowerId}`)
      .limit(1);
    return matched[0];
  }

  // Case-insensitive PRN or Employee ID match
  const matched = await db
    .select()
    .from(users)
    .where(
      or(
        sql`UPPER(REPLACE(COALESCE(${users.prn}, ''), ' ', '')) = ${upperNoSpaceId}`,
        sql`UPPER(REPLACE(COALESCE(${users.employeeId}, ''), ' ', '')) = ${upperNoSpaceId}`
      )
    )
    .limit(1);
  if (matched[0]) return matched[0];

  // Also support Faculty Institutional Code (e.g., VVCE-AIML-01)
  const [facMatch] = await db
    .select({ userId: facultyProfiles.userId, email: facultyProfiles.email })
    .from(facultyProfiles)
    .where(sql`UPPER(REPLACE(${facultyProfiles.facultyCode}, ' ', '')) = ${upperNoSpaceId}`)
    .limit(1);

  if (facMatch) {
    if (facMatch.userId) {
      const [facUser] = await db.select().from(users).where(eq(users.id, facMatch.userId)).limit(1);
      if (facUser) return facUser;
    }
    const [facUserByEmail] = await db
      .select()
      .from(users)
      .where(sql`LOWER(${users.email}) = ${facMatch.email.toLowerCase()}`)
      .limit(1);
    if (facUserByEmail) return facUserByEmail;
  }

  // Rule 8: Faculty can also sign in using the part before '@' in their college email
  // (case-insensitive, unique match only — never matches ambiguous prefixes or students).
  if (lowerId && !lowerId.includes('@')) {
    const localMatches = await db
      .select()
      .from(users)
      .where(
        and(
          sql`LOWER(SPLIT_PART(TRIM(COALESCE(${users.email}, '')), '@', 1)) = ${lowerId}`,
          sql`${users.role} IN ('FACULTY', 'HOD', 'DEAN')`
        )
      )
      .limit(2);
    if (localMatches.length === 1) {
      return localMatches[0];
    }
  }

  return undefined;
}

function isRoleAllowedForPortal(role: string, portal: string): boolean {
  const normalized = portal.trim().toUpperCase();
  if (normalized === 'STUDENT_CR' || normalized === 'STUDENT' || normalized === 'CR') {
    return role === 'STUDENT' || role === 'CR';
  }
  if (normalized === 'FACULTY') {
    return role === 'FACULTY' || role === 'HOD' || role === 'DEAN';
  }
  if (normalized === 'NON_FACULTY' || normalized === 'STAFF') {
    return role === 'NON_FACULTY';
  }
  if (normalized === 'ADMIN') {
    return ADMIN_ROLES.includes(role as UserRole);
  }
  return false;
}

const MAX_LOGIN_FAILURES = 5;
const LOCKOUT_MINUTES = 15;
const FORGOT_PASSWORD_MAX_PER_HOUR = 3;
const FORGOT_PASSWORD_WINDOW_MS = 60 * 60 * 1000;
const FORGOT_PASSWORD_GENERIC_MESSAGE = 'If the account exists, an email has been sent.';
const forgotPasswordRequestsByUser = new Map<number, number[]>();

router.post('/auth/login', authRateLimiter(40, 15 * 60 * 1000), async (req, res: Response) => {
  try {
    const { identifier, password, portal } = req.body || {};
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
      return res.status(400).json({ error: 'Please enter your PRN / Employee ID or @vvce.ac.in email and password.' });
    }

    const cleanId = normalizeLoginIdentifier(identifier);
    const isEmailInput = cleanId.includes('@');
    if (!isEmailInput && /\s/.test(cleanId)) {
      return res.status(400).json({ error: 'Enter your PRN or Employee ID without spaces.' });
    }

    // Strict domain policy: ONLY @vvce.ac.in emails are accepted; block personal emails (gmail, etc.)
    if (isEmailInput && !isAllowedCollegeEmail(cleanId)) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'auth',
        summary: `Blocked login attempt using non-VVCE email domain: ${cleanId.toLowerCase()}.`,
      });
      return res.status(403).json({ error: BLOCKED_PERSONAL_EMAIL_MESSAGE });
    }

    const user = await findUserByIdentifier(cleanId);
    if (!user) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'auth',
        summary: `Account not found during login attempt for identifier: ${cleanId.toLowerCase()}.`,
      });
      return res.status(404).json({
        error: 'Account not found. Please check your institutional email, PRN, or Employee ID, or contact VVCE Administration.',
      });
    }

    // Also verify matched user's email is an @vvce.ac.in institutional record
    if (isEmailInput && !isAllowedCollegeEmail(user.email)) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: user.id,
        summary: `Blocked login for non-VVCE email account: ${user.email}.`,
      });
      return res.status(403).json({ error: BLOCKED_PERSONAL_EMAIL_MESSAGE });
    }

    // Enforce temporary account lockout after repeated failed attempts
    if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
      const minsLeft = Math.max(1, Math.ceil((new Date(user.lockedUntil).getTime() - Date.now()) / 60000));
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: user.id,
        summary: `Blocked login attempt for temporarily locked account ${user.prn || user.employeeId || user.email}.`,
      });
      return res.status(429).json({
        error: `Account temporarily locked due to repeated failed login attempts. Try again in ${minsLeft} minute(s) or use Forgot password.`,
      });
    }

    // Enforce soft-disable / institutional account status BEFORE granting access
    const accStatus = (user.accountStatus || (user.active ? 'ACTIVE' : 'DISABLED')) as AccountStatus;
    if (!user.active || accStatus !== 'ACTIVE') {
      const statusLabel = accStatus.replace(/_/g, ' ');
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: user.id,
        summary: `Blocked login for ${statusLabel} account ${user.prn || user.employeeId || user.email}.`,
      });
      return res.status(403).json({
        error: `Account does not have active access permission (status: ${statusLabel}${user.disabledReason ? ` — ${user.disabledReason}` : ''}). Contact VVCE Administration for assistance.`,
      });
    }

    if (!user.passwordHash) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: user.id,
        summary: `Blocked password login for uninitialized account ${user.email}.`,
      });
      return res.status(403).json({
        error: isPrincipalAccount(user)
          ? 'Principal Super Admin account is not yet configured. Set PRINCIPAL_INITIAL_PASSWORD in the server environment and restart.'
          : isDeanAccount(user)
          ? 'Permanent Dean account is not yet configured. Set DEAN_INITIAL_PASSWORD in the server environment and restart.'
          : 'No active password is set for this account. Use Forgot password or ask VVCE Administration to issue a one-time password.',
      });
    }

    // Strict exact, case-sensitive password match (never trim or lowercase passwords)
    const passwordMatches = verifyPassword(password, user.passwordHash);

    if (!passwordMatches) {
      const nextFailures = (user.failedLoginAttempts || 0) + 1;
      const shouldLock = nextFailures >= MAX_LOGIN_FAILURES;
      const lockUntil = shouldLock ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000) : null;
      await db
        .update(users)
        .set({
          failedLoginAttempts: nextFailures,
          lockedUntil: lockUntil,
        })
        .where(eq(users.id, user.id));

      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: user.id,
        summary: shouldLock
          ? `Blocked login and temporarily locked ${user.prn || user.employeeId || user.email} for ${LOCKOUT_MINUTES} min after ${nextFailures} failed attempts.`
          : `Blocked login due to invalid password for ${user.prn || user.employeeId || user.email} (attempt ${nextFailures}/${MAX_LOGIN_FAILURES}).`,
      });

      if (shouldLock) {
        return res.status(429).json({
          error: `Too many failed attempts. Account temporarily locked for ${LOCKOUT_MINUTES} minutes.`,
        });
      }

      const remaining = MAX_LOGIN_FAILURES - nextFailures;
      return res.status(401).json({
        error: `Invalid credentials. Please check your password. (${remaining} attempt${remaining === 1 ? '' : 's'} remaining before temporary lockout)`,
      });
    }

    const isUsingDefaultPassword =
      isDefaultPasswordEligibleRole(user.role) && isPasswordMatchingDefault(password);

    // Enforce 72-hour expiration on random/one-time passwords (default password never expires for Student/CR/Faculty)
    if (!isUsingDefaultPassword && user.mustResetPassword && isOneTimePasswordExpired(user.tempPasswordExpiresAt)) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: user.id,
        summary: `Blocked login due to expired one-time password for ${user.prn || user.employeeId || user.email}.`,
      });
      return res.status(403).json({
        error: `Your one-time password has expired (${ONE_TIME_PASSWORD_TTL_HOURS}-hour limit). Use Forgot password or contact VVCE Administration to issue a new one.`,
      });
    }

    // Strict server-side login category validation — frontend selection NEVER grants a role
    if (typeof portal === 'string' && portal.trim()) {
      if (!isRoleAllowedForPortal(user.role, portal)) {
        await writeAudit({
          action: 'LOGIN_BLOCKED',
          entityType: 'user',
          entityId: user.id,
          summary: `Blocked login for ${user.prn || user.employeeId || user.email} (DB role: ${user.role}) attempting unauthorized portal "${portal}".`,
        });
        return res.status(403).json({
          error: 'Account does not have the required permission for the selected login role. Please choose your assigned institutional role category.',
        });
      }
    }

    // Clear failed attempts, record lastLoginAt, and sync default-password flags (never force reset for default password)
    const now = new Date();
    const existingPrefs =
      user.preferences && typeof user.preferences === 'object'
        ? { ...(user.preferences as Record<string, unknown>) }
        : {};
    let prefsChanged = false;
    const loginUpdateSet: {
      failedLoginAttempts: number;
      lockedUntil: null;
      lastLoginAt: Date;
      mustResetPassword?: boolean;
      tempPasswordExpiresAt?: null;
      preferences?: Record<string, unknown>;
    } = {
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: now,
    };

    if (isUsingDefaultPassword) {
      if (user.mustResetPassword) loginUpdateSet.mustResetPassword = false;
      if (user.tempPasswordExpiresAt) loginUpdateSet.tempPasswordExpiresAt = null;
      if (existingPrefs.usingDefaultPassword !== true) {
        existingPrefs.usingDefaultPassword = true;
        prefsChanged = true;
      }
    } else if (existingPrefs.usingDefaultPassword === true) {
      delete existingPrefs.usingDefaultPassword;
      prefsChanged = true;
    }
    if (prefsChanged) {
      loginUpdateSet.preferences = existingPrefs;
    }

    const [freshUser] = await db
      .update(users)
      .set(loginUpdateSet)
      .where(eq(users.id, user.id))
      .returning();

    const finalRow = freshUser || { ...user, ...loginUpdateSet };
    const authUser = toAuthenticatedUser(finalRow);
    const rememberSession = req.body?.rememberSession === true;
    const token = issueSessionToken(authUser.id, authUser.role, finalRow.tokenVersion ?? 1, rememberSession);
    const csrfToken = setAuthCookies(res, req, token, rememberSession);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      user: authUser,
      csrfToken,
      ...(isUsingDefaultPassword ? { defaultPasswordReminder: true } : {}),
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error. Unable to complete sign-in right now.' });
  }
});

router.post('/auth/google', authRateLimiter(25, 15 * 60 * 1000), async (req, res: Response) => {
  try {
    const { idToken, portal } = req.body || {};
    if (typeof idToken !== 'string' || !idToken.trim()) {
      return res.status(400).json({ error: 'Missing Google sign-in token.' });
    }

    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!isGoogleEmailVerified(decoded)) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'auth',
        summary: `Blocked Google Sign-In attempt with unverified email: ${decoded.email || 'missing'}.`,
      });
      return res.status(403).json({
        error: 'Google account did not return a verified @vvce.ac.in email address.',
      });
    }

    const normalizedEmail = normalizeEmailKey(decoded.email);

    let resolved: Awaited<ReturnType<typeof resolveGoogleSignInAccount<typeof users.$inferSelect>>>;
    try {
      resolved = await resolveGoogleSignInAccount({
        uid: decoded.uid,
        email: normalizedEmail,
        fullName: decoded.name || null,
        avatarUrl: decoded.picture || null,
        emailVerified: decoded.email_verified === true,
      });
    } catch (syncErr) {
      if (syncErr instanceof GoogleAccountError) {
        await writeAudit({
          action: 'LOGIN_BLOCKED',
          entityType: 'auth',
          summary: `Blocked Google Sign-In (${syncErr.code}) for ${normalizedEmail}.`,
        });
        return res.status(syncErr.statusCode).json({ error: syncErr.message, code: syncErr.code });
      }
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'auth',
        summary: `Blocked Google Sign-In for ${normalizedEmail}.`,
      });
      return res.status(403).json({ error: BLOCKED_PERSONAL_EMAIL_MESSAGE });
    }

    const synced = resolved.user;
    if (resolved.isNew && resolved.isBasicFaculty) {
      await writeAudit({
        action: 'GOOGLE_SIGNIN_BASIC_FACULTY_CREATED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Activated new basic unverified Faculty account via verified Google Sign-In for ${synced.email}. Restricted to own profile, own timetable, and public announcements until admin verification.`,
      });
    } else if (resolved.isNew && resolved.needsBranchAssignment) {
      await writeAudit({
        action: 'GOOGLE_SIGNIN_STUDENT_ACTIVE_BRANCH_UNASSIGNED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Activated new student account via verified Google Sign-In for ${synced.email} (PRN: ${synced.prn}) with branch left blank for admin assignment.`,
      });
    } else if (resolved.isNew && resolved.autoApproved) {
      await writeAudit({
        action: 'GOOGLE_SIGNIN_STUDENT_AUTO_APPROVED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Auto-approved and activated new student account via verified Google Sign-In for ${synced.email} (PRN: ${synced.prn}).`,
      });
    } else if (resolved.autoApproved) {
      await writeAudit({
        action: resolved.isBasicFaculty ? 'GOOGLE_SIGNIN_BASIC_FACULTY_ACTIVATED' : 'GOOGLE_SIGNIN_STUDENT_AUTO_APPROVED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Migrated and activated previously pending Google account ${synced.email} as ${synced.role}${synced.prn ? ` (PRN: ${synced.prn})` : ''}.`,
      });
    } else if (resolved.linkedNow || resolved.filledFields.length > 0) {
      await writeAudit({
        action: 'GOOGLE_ACCOUNT_LINKED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Linked Google identity to existing account ${synced.email}${resolved.filledFields.length ? ` (filled empty: ${resolved.filledFields.join(', ')})` : ''}. Password, role, and approval status unchanged.`,
      });
    }

    if (synced.accountStatus === 'PENDING_APPROVAL') {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Blocked Google Sign-In for pending-review account ${synced.email}.`,
      });
      return res.status(403).json({
        error: 'Your account is pending administrator approval. Please contact VVCE Administration.',
        code: 'PENDING_APPROVAL',
        isNewPending: resolved.isNew,
        needsAdminReview: true,
      });
    }

    if (!synced.active || (synced.accountStatus && synced.accountStatus !== 'ACTIVE')) {
      await writeAudit({
        action: 'LOGIN_BLOCKED',
        entityType: 'user',
        entityId: synced.id,
        summary: `Blocked Google Sign-In for disabled account ${synced.email}.`,
      });
      return res.status(403).json({ error: 'Account does not have active access permission. Contact VVCE Administration.' });
    }

    if (typeof portal === 'string' && portal.trim()) {
      if (!isRoleAllowedForPortal(synced.role, portal)) {
        await writeAudit({
          action: 'LOGIN_BLOCKED',
          entityType: 'user',
          entityId: synced.id,
          summary: `Blocked Google login for ${synced.email} (DB role: ${synced.role}) attempting unauthorized portal "${portal}".`,
        });
        return res.status(403).json({
          error: 'Account does not have the required permission for the selected login role category.',
        });
      }
    }

    await db
      .update(users)
      .set({ lastLoginAt: new Date(), failedLoginAttempts: 0, lockedUntil: null })
      .where(eq(users.id, synced.id));

    const authUser = toAuthenticatedUser(synced);
    const rememberSession = req.body?.rememberSession === true;
    const token = issueSessionToken(authUser.id, authUser.role, synced.tokenVersion ?? 1, rememberSession);
    const csrfToken = setAuthCookies(res, req, token, rememberSession);

    res.setHeader('Cache-Control', 'no-store');
    res.json({ user: authUser, csrfToken });
  } catch (err) {
    console.error('Google auth verification error:', err);
    res.status(401).json({ error: 'Invalid credentials. Could not verify Google Sign-In token.' });
  }
});

router.post('/auth/logout', async (req: AuthRequest, res: Response) => {
  try {
    const { token, source } = extractRequestToken(req);
    if (token && source) {
      const payload = verifySessionToken(token);
      if (source === 'cookie' && payload) {
        if (!verifyCsrfForRequest(req, token)) {
          return res.status(403).json({
            error: 'Invalid or missing security token. Please refresh the page and try again.',
          });
        }
      }
      if (payload?.userId) {
        const [row] = await db
          .select({ id: users.id, tokenVersion: users.tokenVersion })
          .from(users)
          .where(eq(users.id, payload.userId))
          .limit(1);
        if (row && (payload.tv === undefined || payload.tv === (row.tokenVersion ?? 1))) {
          await db
            .update(users)
            .set({ tokenVersion: (row.tokenVersion ?? 1) + 1 })
            .where(eq(users.id, row.id));
        }
      }
    }
    clearAuthCookies(res, req);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ signedOut: true });
  } catch (err) {
    console.error('Logout error:', err);
    clearAuthCookies(res, req);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ signedOut: true });
  }
});

// Self-service Forgot Password: works for all active accounts (including principal@vvce.ac.in),
// rate-limited to 3 requests/hour/account, emails a new strong temporary password, never reveals account existence.
async function handleForgotPassword(req: AuthRequest, res: Response) {
  try {
    const { identifier } = req.body || {};
    const cleanId = typeof identifier === 'string' ? normalizeLoginIdentifier(identifier) : '';
    if (!cleanId || cleanId.length < 3) {
      return res.status(400).json({ error: 'Enter your PRN / Employee ID or @vvce.ac.in college email.' });
    }

    const isEmailInput = cleanId.includes('@');
    if (isEmailInput && !isAllowedCollegeEmail(cleanId)) {
      await writeAudit({
        action: 'FORGOT_PASSWORD_REQUEST',
        entityType: 'auth',
        summary: `Ignored forgot-password request for non-VVCE email: ${cleanId.toLowerCase()}.`,
      });
      return res.json({ submitted: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
    }

    const matchedUser = await findUserByIdentifier(cleanId);
    if (!matchedUser) {
      await writeAudit({
        action: 'FORGOT_PASSWORD_REQUEST',
        entityType: 'auth',
        summary: `Forgot-password request received for unmatched identifier: ${cleanId.toLowerCase()}.`,
      });
      return res.json({ submitted: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
    }

    const isActive = matchedUser.active && (!matchedUser.accountStatus || matchedUser.accountStatus === 'ACTIVE');
    if (!isActive && !isPermanentAccount(matchedUser)) {
      await writeAudit({
        action: 'FORGOT_PASSWORD_REQUEST',
        entityType: 'user',
        entityId: matchedUser.id,
        summary: `Ignored forgot-password request for inactive account ${matchedUser.email}.`,
      });
      return res.json({ submitted: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
    }

    // Per-account rate limit: max 3 requests per hour
    const now = Date.now();
    const recent = (forgotPasswordRequestsByUser.get(matchedUser.id) || []).filter(
      (ts) => now - ts < FORGOT_PASSWORD_WINDOW_MS
    );
    if (recent.length >= FORGOT_PASSWORD_MAX_PER_HOUR) {
      forgotPasswordRequestsByUser.set(matchedUser.id, recent);
      await writeAudit({
        action: 'FORGOT_PASSWORD_REQUEST',
        entityType: 'user',
        entityId: matchedUser.id,
        summary: `Rate-limited forgot-password request for ${matchedUser.email} (exceeded ${FORGOT_PASSWORD_MAX_PER_HOUR} requests/hour).`,
      });
      return res.json({ submitted: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
    }

    recent.push(now);
    forgotPasswordRequestsByUser.set(matchedUser.id, recent);

    const tempPassword = generateSecureTempPassword(14);
    const expiresAt = issueOneTimePasswordExpiry();
    await db
      .update(users)
      .set({
        passwordHash: hashPassword(tempPassword),
        tempPasswordExpiresAt: expiresAt,
        mustResetPassword: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        tokenVersion: (matchedUser.tokenVersion || 1) + 1,
      })
      .where(eq(users.id, matchedUser.id));

    const loginIdDisplay = matchedUser.prn || matchedUser.employeeId || matchedUser.email;
    await deliverOneTimePasswordEmail({
      to: matchedUser.email,
      recipientName: matchedUser.fullName,
      loginId: loginIdDisplay,
      temporaryPassword: tempPassword,
      expiresAt,
      heading: 'Temporary Password Issued',
      subject: '[VVCE SmartCampus] Password Reset — One-Time Password',
      intro: `A password reset was requested for your VVCE SmartCampus account. Use the one-time temporary password below to sign in and set a new strong password immediately. This password expires in ${ONE_TIME_PASSWORD_TTL_HOURS} hours.`,
      footerNote: 'For security, your previous sessions have been signed out and you must change this password at next login. If you did not request this reset, contact VVCE Administration immediately.',
    });

    // NEVER log tempPassword in audit logs
    await writeAudit({
      action: 'FORGOT_PASSWORD_REQUEST',
      entityType: 'user',
      entityId: matchedUser.id,
      summary: `Issued 72-hour one-time password via college email for ${matchedUser.email} (${loginIdDisplay}) and enforced password change on next login.`,
    });

    return res.json({ submitted: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Unable to process password reset request right now.' });
  }
}

router.post('/auth/forgot-password', authRateLimiter(20, 15 * 60 * 1000), handleForgotPassword);
router.post('/auth/forgot-password-request', authRateLimiter(20, 15 * 60 * 1000), handleForgotPassword);
router.post('/auth/password-reset', authRateLimiter(20, 15 * 60 * 1000), handleForgotPassword);

router.post('/auth/change-password', requireAuth, authRateLimiter(15, 15 * 60 * 1000), async (req: AuthRequest, res: Response) => {
  try {
    const { currentPassword, newPassword, wasGenerated } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }
    const strengthErr = validateStrongPassword(newPassword);
    if (strengthErr) {
      return res.status(400).json({ error: strengthErr });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ error: 'New password must be different from your current password.' });
    }
    if (isPasswordMatchingDefault(newPassword)) {
      return res.status(400).json({ error: 'New password must be different from the institutional default password.' });
    }

    const [row] = await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1);
    if (!row) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    if (!verifyPassword(currentPassword, row.passwordHash)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    const nextTokenVersion = (row.tokenVersion || 1) + 1;
    const nextPrefs =
      row.preferences && typeof row.preferences === 'object'
        ? { ...(row.preferences as Record<string, unknown>) }
        : {};
    delete nextPrefs.usingDefaultPassword;
    const [updated] = await db
      .update(users)
      .set({
        passwordHash: hashPassword(newPassword),
        tempPasswordExpiresAt: null,
        mustResetPassword: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        tokenVersion: nextTokenVersion,
        preferences: nextPrefs,
      })
      .where(eq(users.id, row.id))
      .returning();

    // ONLY email the password if the user saved an app-generated password (NEVER email user-typed passwords!)
    let emailedGeneratedPassword = false;
    if (wasGenerated === true && isAllowedCollegeEmail(row.email)) {
      const loginIdDisplay = row.prn || row.employeeId || row.email;
      const textBody = [
        `Dear ${row.fullName},`,
        '',
        'You saved a generated strong password for your VVCE SmartCampus account. Keep this record safe and do not share it.',
        '',
        `Login ID: ${loginIdDisplay}`,
        `College Email: ${row.email}`,
        `Generated Password: ${newPassword}`,
        '',
        'If you did not make this change, reset your password immediately or contact VVCE Administration.',
      ].join('\n');

      const htmlBody = buildAccountEmailHtml({
        heading: 'Your Generated SmartCampus Password',
        recipientName: row.fullName,
        intro: 'You chose to save a generated strong password for your VVCE SmartCampus account. A copy has been sent to your college email as requested.',
        details: [
          { label: 'Login ID', value: loginIdDisplay },
          { label: 'College Email', value: row.email },
          { label: 'Generated Password', value: newPassword },
        ],
        footerNote: 'VVCE SmartCampus never emails passwords that you type yourself. Keep this email private.',
      });

      await sendMail({
        to: row.email,
        subject: '[VVCE SmartCampus] Your Generated Account Password',
        text: textBody,
        html: htmlBody,
        sensitive: true,
      });
      emailedGeneratedPassword = true;
    }

    // NEVER log the password in audit logs
    await writeAudit({
      actor: req.authUser,
      action: 'PASSWORD_CHANGED',
      entityType: 'user',
      entityId: row.id,
      summary: `${row.email} updated their account password${emailedGeneratedPassword ? ' (generated password emailed to college address)' : ''}.`,
    });

    const authUser = toAuthenticatedUser(updated);
    const rememberSession = Boolean(req.authRememberSession);
    const token = issueSessionToken(authUser.id, authUser.role, nextTokenVersion, rememberSession);
    const csrfToken = setAuthCookies(res, req, token, rememberSession);

    res.setHeader('Cache-Control', 'no-store');
    res.json({ updated: true, user: authUser, csrfToken, emailedGeneratedPassword });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Unable to update password right now.' });
  }
});

// Rule 9: After Google sign-in, allow setting/resetting a password from Security after re-verifying with Google.
router.post('/auth/set-password-google', requireAuth, authRateLimiter(15, 15 * 60 * 1000), async (req: AuthRequest, res: Response) => {
  try {
    const { idToken, newPassword } = req.body || {};
    if (typeof idToken !== 'string' || !idToken.trim()) {
      return res.status(400).json({ error: 'Please re-verify your identity with Google first.' });
    }
    if (typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ error: 'New password is required.' });
    }
    const strengthErr = validateStrongPassword(newPassword);
    if (strengthErr) {
      return res.status(400).json({ error: strengthErr });
    }
    if (isPasswordMatchingDefault(newPassword)) {
      return res.status(400).json({ error: 'New password must be different from the institutional default password.' });
    }

    let decoded: { uid: string; email?: string; email_verified?: boolean };
    try {
      decoded = await adminAuth.verifyIdToken(idToken.trim());
    } catch {
      return res.status(401).json({ error: 'Google re-verification failed or expired. Please try again.' });
    }

    if (!isGoogleEmailVerified(decoded)) {
      return res.status(403).json({ error: 'Google did not return a verified email address.' });
    }

    const [row] = await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1);
    if (!row) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const tokenEmail = normalizeEmailKey(decoded.email);
    const accountEmail = normalizeEmailKey(row.email);
    const tokenUid = String(decoded.uid || '').trim();

    if (row.uid) {
      if (tokenUid !== row.uid) {
        await writeAudit({
          actor: req.authUser,
          action: 'PASSWORD_SET_GOOGLE_BLOCKED',
          entityType: 'user',
          entityId: row.id,
          summary: `Blocked Google re-verified password setup due to Google identity mismatch for ${row.email}.`,
        });
        return res.status(403).json({
          error: 'Google re-verification did not match the Google account linked to this profile.',
          code: 'GOOGLE_REVERIFY_MISMATCH',
        });
      }
    } else {
      if (tokenEmail !== accountEmail) {
        return res.status(403).json({
          error: 'Google re-verification email does not match your signed-in account email.',
          code: 'GOOGLE_REVERIFY_MISMATCH',
        });
      }
      const [uidConflict] = await db.select({ id: users.id }).from(users).where(eq(users.uid, tokenUid)).limit(1);
      if (uidConflict && uidConflict.id !== row.id) {
        return res.status(409).json({
          error: 'This Google account is already linked to a different VVCE account.',
          code: 'GOOGLE_UID_ALREADY_LINKED',
        });
      }
    }

    const nextTokenVersion = (row.tokenVersion || 1) + 1;
    const nextPrefs =
      row.preferences && typeof row.preferences === 'object'
        ? { ...(row.preferences as Record<string, unknown>) }
        : {};
    delete nextPrefs.usingDefaultPassword;
    const [updated] = await db
      .update(users)
      .set({
        ...(row.uid ? {} : { uid: tokenUid }),
        passwordHash: hashPassword(newPassword),
        tempPasswordExpiresAt: null,
        mustResetPassword: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        tokenVersion: nextTokenVersion,
        preferences: nextPrefs,
      })
      .where(eq(users.id, row.id))
      .returning();

    await writeAudit({
      actor: req.authUser,
      action: 'PASSWORD_SET_VIA_GOOGLE_REVERIFY',
      entityType: 'user',
      entityId: row.id,
      summary: `${row.email} set their account password after re-verifying with Google.`,
    });

    const authUser = toAuthenticatedUser(updated);
    const rememberSession = Boolean(req.authRememberSession);
    const token = issueSessionToken(authUser.id, authUser.role, nextTokenVersion, rememberSession);
    const csrfToken = setAuthCookies(res, req, token, rememberSession);

    res.setHeader('Cache-Control', 'no-store');
    res.json({ updated: true, user: authUser, csrfToken });
  } catch (err) {
    console.error('Set password via Google error:', err);
    res.status(500).json({ error: 'Unable to set password right now.' });
  }
});

router.get('/auth/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const [row] = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
    if (!row) return res.status(404).json({ error: 'User account not found.' });

    res.setHeader('Cache-Control', 'no-store');
    res.json({ profile: toPrivateProfilePayload(row) });
  } catch (err) {
    console.error('Get profile error:', err);
    res.status(500).json({ error: 'Unable to load profile details.' });
  }
});

router.patch('/auth/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    // Students and CRs cannot directly edit institutionally verified profile fields
    if (!STAFF_ROLES.includes(actor.role)) {
      return res.status(403).json({
        error: 'Students cannot directly modify verified institutional profile fields. Submit a Phone Number Change Request for review.',
      });
    }

    const isPrincipal = actor.role === 'SUPER_ADMIN';
    const validation = validateProfileUpdatePayload(req.body, isPrincipal);
    if (!validation.ok) {
      return res.status(validation.status).json({ error: validation.error });
    }

    const [row] = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
    if (!row) return res.status(404).json({ error: 'User account not found.' });

    const existingPrefs = ((row.preferences as Record<string, unknown>) || {});
    const nextPrefs: Record<string, unknown> = { ...existingPrefs };
    let prefsChanged = false;

    if ('phone' in validation.prefUpdates) {
      nextPrefs.phone = validation.prefUpdates.phone ?? null;
      prefsChanged = true;
    }

    if ('designation' in validation.prefUpdates) {
      nextPrefs.designation = validation.prefUpdates.designation ?? null;
      prefsChanged = true;
    }

    const updatePayload: Partial<typeof users.$inferInsert> = { ...validation.userUpdates };
    if (prefsChanged) {
      updatePayload.preferences = nextPrefs as typeof users.$inferInsert['preferences'];
    }

    let updated = row;
    if (Object.keys(updatePayload).length > 0) {
      const [saved] = await db
        .update(users)
        .set(updatePayload)
        .where(eq(users.id, row.id))
        .returning();
      updated = saved;
    }

    // Audit only field names — never log personal values or base64 image data
    const fieldsLabel = validation.updatedFields.length > 0 ? validation.updatedFields.join(', ') : 'none';
    await writeAudit({
      actor,
      action: 'UPDATE_PROFILE',
      entityType: 'user',
      entityId: row.id,
      summary: `${row.email} updated own profile fields: ${fieldsLabel}.`,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      user: toAuthenticatedUser(updated),
      profile: toPrivateProfilePayload(updated),
    });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Unable to update profile details.' });
  }
});

router.get('/auth/me', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    const [dept] = u.departmentId
      ? await db.select().from(departments).where(eq(departments.id, u.departmentId)).limit(1)
      : [];
    const [sec] = u.sectionId
      ? await db.select().from(sections).where(eq(sections.id, u.sectionId)).limit(1)
      : [];
    const [fac] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.userId, u.id)).limit(1);

    const csrfToken =
      req.authTokenSource === 'cookie' && req.authSessionToken
        ? deriveCsrfToken(req.authSessionToken)
        : null;

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      user: u,
      csrfToken,
      department: dept || null,
      section: sec || null,
      facultyProfile: fac || null,
    });
  } catch (err) {
    console.error('Auth me error:', err);
    res.status(500).json({ error: 'Unable to fetch user profile.' });
  }
});

router.patch('/auth/preferences', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { preferences } = req.body || {};
    const [row] = await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1);
    if (!row) return res.status(404).json({ error: 'User not found.' });

    const existing = ((row.preferences as Record<string, unknown>) || {});
    const incoming = (preferences && typeof preferences === 'object' ? { ...preferences } : {}) as Record<string, unknown>;
    // Prevent clients from overwriting server-managed security/profile/capability keys via preferences
    delete incoming.aadhaarHash;
    delete incoming.aadhaarLast4;
    delete incoming.phone;
    delete incoming.designation;
    delete incoming.capabilities;
    delete incoming.facultyVerified;
    delete incoming.accessTier;
    delete incoming.adminApprovedPersonalEmail;
    delete incoming.adminEdited;
    delete incoming.adminLocked;
    delete incoming.pendingOnboarding;
    delete incoming.joiningYear;
    delete incoming.secondaryRoles;
    delete incoming.readNotificationIds;

    const merged = { ...existing, ...incoming };
    const [updated] = await db.update(users).set({ preferences: merged }).where(eq(users.id, row.id)).returning();
    res.json({ preferences: toAuthenticatedUser(updated).preferences });
  } catch (err) {
    console.error('Preferences error:', err);
    res.status(500).json({ error: 'Unable to update preferences.' });
  }
});

// ============================================================================
// 2. REFERENCE ENTITIES (DEPARTMENTS, SECTIONS, SUBJECTS, ROOMS, TIMINGS)
// ============================================================================

router.get('/reference', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isStudentOrCr = actor.role === 'STUDENT' || actor.role === 'CR';
    const isFaculty = actor.role === 'FACULTY';
    const isDeptScopedAdmin = actor.role === 'HOD' || actor.role === 'DEPT_ADMIN';

    const [
      allDepts,
      allYears,
      allSections,
      allSubjects,
      allRooms,
      allTimings,
      allFaculty,
      activeFacultyRoomMap,
      allEntries,
      allAssignments,
      allMentors,
    ] = await Promise.all([
      db.select().from(departments).orderBy(departments.code),
      db.select().from(academicYears).orderBy(desc(academicYears.isCurrent)),
      db.select().from(sections).orderBy(sections.semester, sections.name),
      db.select().from(subjects).orderBy(subjects.semester, subjects.code),
      db.select().from(rooms).orderBy(rooms.roomNumber),
      db.select().from(timingConfigs).orderBy(timingConfigs.groupName),
      db.select().from(facultyProfiles).orderBy(facultyProfiles.fullName),
      getActiveFacultyRoomMap(),
      isStudentOrCr || isFaculty ? db.select().from(timetableEntries) : Promise.resolve([]),
      isStudentOrCr || isFaculty ? db.select().from(facultyAssignments) : Promise.resolve([]),
      isStudentOrCr
        ? db.select().from(mentorAssignments).where(and(eq(mentorAssignments.studentUserId, actor.id), eq(mentorAssignments.active, true)))
        : Promise.resolve([]),
    ]);

    let scopedSections = allSections;
    let scopedSubjects = allSubjects;
    let scopedRooms = allRooms;
    let scopedFaculty = allFaculty;

    if (isStudentOrCr) {
      // Strictly limit sections to student/CR's own section ONLY
      scopedSections = actor.sectionId ? allSections.filter((s) => s.id === actor.sectionId) : [];
      const mySec = scopedSections[0] || null;
      const myEntries = actor.sectionId
        ? allEntries.filter(
            (e) =>
              e.sectionId === actor.sectionId &&
              (!actor.labBatch || !e.labBatch || e.labBatch === actor.labBatch)
          )
        : [];
      const myAssigns = actor.sectionId ? allAssignments.filter((a) => a.sectionId === actor.sectionId) : [];

      const neededFacultyIds = new Set<number>();
      for (const e of myEntries) if (e.facultyId) neededFacultyIds.add(e.facultyId);
      for (const a of myAssigns) if (a.facultyId) neededFacultyIds.add(a.facultyId);
      if (mySec?.classTeacherId) neededFacultyIds.add(mySec.classTeacherId);
      for (const m of allMentors) if (m.mentorFacultyId) neededFacultyIds.add(m.mentorFacultyId);

      const neededRoomIds = new Set<number>();
      for (const e of myEntries) if (e.roomId) neededRoomIds.add(e.roomId);
      if (mySec?.homeRoomId) neededRoomIds.add(mySec.homeRoomId);

      const neededSubjectIds = new Set<number>();
      for (const e of myEntries) if (e.subjectId) neededSubjectIds.add(e.subjectId);
      for (const a of myAssigns) if (a.subjectId) neededSubjectIds.add(a.subjectId);

      scopedFaculty = allFaculty.filter((f) => neededFacultyIds.has(f.id));
      scopedRooms = allRooms.filter((r) => neededRoomIds.has(r.id));
      scopedSubjects = allSubjects.filter(
        (s) =>
          neededSubjectIds.has(s.id) ||
          (actor.departmentId && s.departmentId === actor.departmentId && (!actor.semester || s.semester === actor.semester))
      );
    } else if (isFaculty) {
      const myFac = allFaculty.find(
        (f) => (f.userId && f.userId === actor.id) || f.email.toLowerCase() === actor.email.toLowerCase()
      );
      if (isBasicUnverifiedFaculty(actor)) {
        scopedSections = [];
        scopedSubjects = [];
        scopedRooms = [];
        scopedFaculty = myFac ? [myFac] : [];
      } else {
        const taughtSectionIds = getFacultyTaughtSectionIds({
          facultyId: myFac?.id ?? null,
          allEntries,
          allAssignments,
          allSections,
        });
        scopedSections = allSections.filter((s) => taughtSectionIds.has(s.id));
        scopedFaculty = myFac ? allFaculty.filter((f) => f.id === myFac.id || f.departmentId === myFac.departmentId) : [];
      }
    } else if (isDeptScopedAdmin && actor.departmentId) {
      scopedSections = allSections.filter((s) => s.departmentId === actor.departmentId);
      scopedSubjects = allSubjects.filter((s) => s.departmentId === actor.departmentId);
      scopedFaculty = allFaculty.filter((f) => f.departmentId === actor.departmentId);
    }

    res.json({
      departments: allDepts,
      academicYears: allYears,
      sections: scopedSections,
      subjects: scopedSubjects,
      rooms: scopedRooms,
      timings: allTimings,
      faculty: scopedFaculty.map((f) => ({
        ...f,
        assignedRoom: activeFacultyRoomMap.get(f.id) || null,
      })),
    });
  } catch (err) {
    console.error('Reference data fetch error:', err);
    res.status(500).json({ error: 'Unable to load academic directory data.' });
  }
});

router.post('/departments', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { code, name, hodName, building } = req.body || {};
    if (!code?.trim() || !name?.trim()) {
      return res.status(400).json({ error: 'Department code and name are required.' });
    }
    const [created] = await db
      .insert(departments)
      .values({
        code: code.trim().toUpperCase(),
        name: name.trim(),
        hodName: String(hodName || '').trim(),
        building: String(building || 'Main Academic Block').trim(),
        active: true,
        isDemo: false,
      })
      .returning();

    await writeAudit({
      actor: req.authUser,
      action: 'CREATE_DEPARTMENT',
      entityType: 'department',
      entityId: created.id,
      afterState: created as unknown as Record<string, unknown>,
      summary: `Created department ${created.code} — ${created.name}.`,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error('Create dept error:', err);
    res.status(400).json({ error: 'Could not create department. Ensure the department code is unique.' });
  }
});

router.patch('/departments/:id', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { name, hodName, building, active } = req.body || {};
    const [updated] = await db
      .update(departments)
      .set({
        ...(name !== undefined ? { name: String(name).trim() } : {}),
        ...(hodName !== undefined ? { hodName: String(hodName).trim() } : {}),
        ...(building !== undefined ? { building: String(building).trim() } : {}),
        ...(active !== undefined ? { active: Boolean(active) } : {}),
      })
      .where(eq(departments.id, id))
      .returning();
    if (!updated) return res.status(404).json({ error: 'Department not found.' });
    res.json(updated);
  } catch (err) {
    console.error('Update dept error:', err);
    res.status(500).json({ error: 'Failed to update department.' });
  }
});

router.post('/sections', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { departmentId, semester, name, studentCount, labBatches, academicYear } = req.body || {};
    const sem = Number(semester);
    if (!departmentId || !sem || !name?.trim()) {
      return res.status(400).json({ error: 'Department, semester, and section name are required.' });
    }
    const timingGroup = [1, 2, 7, 8].includes(sem) ? 'A' : 'B';
    const [created] = await db
      .insert(sections)
      .values({
        departmentId: Number(departmentId),
        semester: sem,
        name: name.trim().toUpperCase(),
        timingGroup,
        studentCount: Number(studentCount) || 60,
        labBatches: Array.isArray(labBatches) && labBatches.length ? labBatches : ['B1', 'B2'],
        academicYear: academicYear || '2026-27',
        isDemo: false,
      })
      .returning();
    res.status(201).json(created);
  } catch (err) {
    console.error('Create section error:', err);
    res.status(500).json({ error: 'Failed to create section.' });
  }
});

router.post('/subjects', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const {
      code,
      name,
      departmentId,
      semester,
      credits,
      weeklyTheoryHours,
      weeklyLabHours,
      weeklyTutorialHours,
      requiredRoomType,
      consecutivePeriods,
      labBatchSplit,
    } = req.body || {};
    if (!code?.trim() || !name?.trim() || !departmentId || !semester) {
      return res.status(400).json({ error: 'Subject code, name, department, and semester are required.' });
    }
    const [created] = await db
      .insert(subjects)
      .values({
        code: code.trim().toUpperCase(),
        name: name.trim(),
        departmentId: Number(departmentId),
        semester: Number(semester),
        credits: Number(credits) || 3,
        weeklyTheoryHours: Number(weeklyTheoryHours) || 0,
        weeklyLabHours: Number(weeklyLabHours) || 0,
        weeklyTutorialHours: Number(weeklyTutorialHours) || 0,
        requiredRoomType: requiredRoomType || 'CLASSROOM',
        consecutivePeriods: Number(consecutivePeriods) || 1,
        labBatchSplit: Boolean(labBatchSplit),
        isDemo: false,
      })
      .returning();
    res.status(201).json(created);
  } catch (err) {
    console.error('Create subject error:', err);
    res.status(500).json({ error: 'Failed to create subject.' });
  }
});

router.delete('/subjects/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    await db.delete(subjects).where(eq(subjects.id, Number(req.params.id)));
    res.json({ deleted: true });
  } catch (err) {
    console.error('Delete subject error:', err);
    res.status(500).json({ error: 'Failed to delete subject.' });
  }
});

router.get('/rooms', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const buildingIdParam = req.query.buildingId ? Number(req.query.buildingId) : null;
    const floorIdParam = req.query.floorId ? Number(req.query.floorId) : null;
    const roomTypeParam = req.query.roomType ? String(req.query.roomType).trim().toUpperCase() : '';
    const searchParam = req.query.search ? String(req.query.search).trim().toLowerCase() : '';
    const unassignedOnly = String(req.query.unassignedOnly || '').toLowerCase() === 'true';

    const [allRooms, allBuildings, allDepts] = await Promise.all([
      db.select().from(rooms).orderBy(rooms.building, rooms.roomNumber),
      db.select().from(buildings),
      db.select().from(departments),
    ]);

    const usageMap = await buildUsageMapsForRooms(allRooms);
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));

    const filtered = allRooms.filter((r) => {
      const matchedBuilding =
        r.buildingId != null
          ? allBuildings.find((b) => b.id === r.buildingId) || null
          : allBuildings.find(
              (b) =>
                normalizeBuildingMatchKey(b.name) === normalizeBuildingMatchKey(r.building) ||
                normalizeBuildingMatchKey(b.code) === normalizeBuildingMatchKey(r.building)
            ) || null;

      if (unassignedOnly && matchedBuilding) return false;
      if (buildingIdParam && (!matchedBuilding || matchedBuilding.id !== buildingIdParam)) return false;
      if (floorIdParam && r.floorId !== floorIdParam) return false;
      if (roomTypeParam && roomTypeParam !== 'ALL' && r.roomType.toUpperCase() !== roomTypeParam) return false;
      if (searchParam) {
        const hay = `${r.roomNumber} ${r.name || ''} ${r.building} ${r.floor} ${r.roomType} ${r.labDesignation || ''} ${r.notes || ''} ${(r.equipment || []).join(' ')}`.toLowerCase();
        if (!hay.includes(searchParam)) return false;
      }
      return true;
    });

    const enriched = filtered.map((r) => {
      const dept = r.departmentId ? deptMap.get(r.departmentId) || null : null;
      return {
        ...r,
        departmentCode: dept?.code ?? null,
        departmentName: dept?.name ?? null,
        isAutoSchedulable: isRoomAutoSchedulable(r),
        usage: usageMap.get(r.id) || {
          timetableEntries: 0,
          bookings: 0,
          facultyAllocations: 0,
          sectionHomeRooms: 0,
          examSchedules: 0,
          examSeatAssignments: 0,
        },
      };
    });

    res.json({
      rooms: enriched,
      canManage: canManageRoomsAndBlocks(req.authUser?.role),
    });
  } catch (err) {
    console.error('List rooms error:', err);
    res.status(500).json({ error: 'Unable to load rooms.' });
  }
});

router.post('/rooms', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const {
      roomNumber,
      name,
      buildingId,
      floorId,
      building,
      floor,
      departmentId,
      roomType,
      capacity,
      equipment,
      facilities,
      labDesignation,
      restrictions,
      status,
      notes,
    } = req.body || {};

    const cleanRoomNo = String(roomNumber || '').trim().toUpperCase();
    if (!cleanRoomNo) return res.status(400).json({ error: 'Room number is required.' });

    const validType = validateSpaceType(roomType || 'CLASSROOM');
    if (!validType) {
      return res.status(400).json({ error: 'Invalid space type selected.' });
    }
    const validStatus = validateRoomStatus(status || 'AVAILABLE');
    if (!validStatus) {
      return res.status(400).json({ error: 'Invalid room status selected.' });
    }

    const numericCap = capacity === undefined || capacity === null || capacity === '' ? 0 : Number(capacity);
    if (!Number.isFinite(numericCap) || numericCap < 0 || numericCap > 5000) {
      return res.status(400).json({ error: 'Capacity must be a number between 0 and 5000.' });
    }

    let resolvedBuildingId: number | null = buildingId ? Number(buildingId) : null;
    let resolvedBuildingName = String(building || '').trim();
    if (resolvedBuildingId !== null) {
      const [bld] = await db.select().from(buildings).where(eq(buildings.id, resolvedBuildingId)).limit(1);
      if (!bld) return res.status(404).json({ error: 'Selected block not found.' });
      resolvedBuildingName = bld.name;
    } else if (!resolvedBuildingName) {
      return res.status(400).json({ error: 'Block / building is required.' });
    } else {
      // Exact-match existing building if admin supplied matching name/code
      const allBlds = await db.select().from(buildings);
      const matched = allBlds.find(
        (b) =>
          normalizeBuildingMatchKey(b.name) === normalizeBuildingMatchKey(resolvedBuildingName) ||
          normalizeBuildingMatchKey(b.code) === normalizeBuildingMatchKey(resolvedBuildingName)
      );
      if (matched) {
        resolvedBuildingId = matched.id;
        resolvedBuildingName = matched.name;
      }
    }

    let resolvedFloorId: number | null = floorId ? Number(floorId) : null;
    let resolvedFloorName = String(floor || 'Ground Floor').trim() || 'Ground Floor';
    if (resolvedFloorId !== null) {
      const [fl] = await db.select().from(buildingFloors).where(eq(buildingFloors.id, resolvedFloorId)).limit(1);
      if (!fl) return res.status(404).json({ error: 'Selected floor not found.' });
      if (resolvedBuildingId !== null && fl.buildingId !== resolvedBuildingId) {
        return res.status(400).json({ error: 'Selected floor does not belong to the selected block.' });
      }
      resolvedFloorName = fl.name;
    } else if (resolvedBuildingId !== null) {
      const fl = await findOrCreateFloorByName(resolvedBuildingId, resolvedFloorName);
      resolvedFloorId = fl.id;
      resolvedFloorName = fl.name;
    }

    // Per-block room number uniqueness check (case-insensitive)
    const allRooms = await db.select().from(rooms);
    const dupCheck = checkDuplicateRoomNumberInBlock(allRooms, {
      roomNumber: cleanRoomNo,
      buildingId: resolvedBuildingId,
      building: resolvedBuildingName,
    });
    if (dupCheck.duplicate) {
      return res.status(409).json({
        error: `Room number "${cleanRoomNo}" already exists in ${resolvedBuildingName}. Room numbers must be unique within a block.`,
      });
    }

    const cleanFacilities = normalizeFacilitiesInput(facilities ?? equipment);
    const resolvedDeptId = departmentId !== undefined && departmentId !== null && departmentId !== '' ? Number(departmentId) : null;
    if (resolvedDeptId !== null && (!Number.isInteger(resolvedDeptId) || resolvedDeptId <= 0)) {
      return res.status(400).json({ error: 'Invalid department selected.' });
    }

    const [created] = await db
      .insert(rooms)
      .values({
        roomNumber: cleanRoomNo,
        name: String(name || '').trim(),
        buildingId: resolvedBuildingId,
        floorId: resolvedFloorId,
        building: resolvedBuildingName,
        floor: resolvedFloorName,
        departmentId: resolvedDeptId,
        roomType: validType,
        capacity: Math.floor(numericCap),
        equipment: cleanFacilities,
        labDesignation: labDesignation ? String(labDesignation).trim() : null,
        restrictions: restrictions ? String(restrictions).trim() : null,
        status: validStatus,
        notes: String(notes || '').trim(),
        active: validStatus !== 'INACTIVE',
        isDemo: false,
      })
      .returning();

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'CREATE_ROOM',
      entityType: 'room',
      entityId: String(created.id),
      afterState: created as unknown as Record<string, unknown>,
      summary: `Created space ${created.roomNumber}${created.name ? ` (${created.name})` : ''} [${created.roomType}] in ${created.building}, ${created.floor}.`,
    });

    res.status(201).json({ ...created, isAutoSchedulable: isRoomAutoSchedulable(created) });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'A room with this number already exists in the selected block.' });
    }
    console.error('Create room error:', err);
    res.status(400).json({ error: 'Failed to create room. Ensure room number is unique within this block.' });
  }
});

router.patch('/rooms/:id', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'Invalid room ID.' });
    }
    const [existing] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Room / space not found.' });
    }

    const {
      roomNumber,
      name,
      buildingId,
      floorId,
      building,
      floor,
      departmentId,
      roomType,
      capacity,
      equipment,
      facilities,
      labDesignation,
      restrictions,
      status,
      notes,
      active,
    } = req.body || {};

    const nextRoomNumber = roomNumber !== undefined ? String(roomNumber || '').trim().toUpperCase() : existing.roomNumber;
    if (!nextRoomNumber) {
      return res.status(400).json({ error: 'Room number cannot be empty.' });
    }

    let nextBuildingId = existing.buildingId;
    let nextBuildingName = existing.building;
    if (buildingId !== undefined) {
      if (buildingId === null || buildingId === '') {
        nextBuildingId = null;
        if (building !== undefined && String(building).trim()) {
          nextBuildingName = String(building).trim();
        }
      } else {
        const parsedBid = Number(buildingId);
        const [bld] = await db.select().from(buildings).where(eq(buildings.id, parsedBid)).limit(1);
        if (!bld) return res.status(404).json({ error: 'Target block not found.' });
        nextBuildingId = bld.id;
        nextBuildingName = bld.name;
      }
    } else if (building !== undefined && String(building).trim()) {
      nextBuildingName = String(building).trim();
    }

    let nextFloorId = existing.floorId;
    let nextFloorName = existing.floor;
    if (floorId !== undefined && floorId !== null && floorId !== '') {
      const parsedFid = Number(floorId);
      const [fl] = await db.select().from(buildingFloors).where(eq(buildingFloors.id, parsedFid)).limit(1);
      if (!fl) return res.status(404).json({ error: 'Target floor not found.' });
      if (nextBuildingId !== null && fl.buildingId !== nextBuildingId) {
        return res.status(400).json({ error: 'Selected floor does not belong to the target block.' });
      }
      nextFloorId = fl.id;
      nextFloorName = fl.name;
    } else if (floor !== undefined && String(floor).trim()) {
      nextFloorName = String(floor).trim();
      if (nextBuildingId !== null) {
        const fl = await findOrCreateFloorByName(nextBuildingId, nextFloorName);
        nextFloorId = fl.id;
        nextFloorName = fl.name;
      } else {
        nextFloorId = null;
      }
    } else if (nextBuildingId !== existing.buildingId && nextBuildingId !== null) {
      // Moving to a new block without specifying floorId: match or create same floor name in new block
      const fl = await findOrCreateFloorByName(nextBuildingId, nextFloorName || 'Ground Floor');
      nextFloorId = fl.id;
      nextFloorName = fl.name;
    }

    let nextRoomType = existing.roomType;
    if (roomType !== undefined) {
      const validType = validateSpaceType(roomType);
      if (!validType) return res.status(400).json({ error: 'Invalid space type selected.' });
      nextRoomType = validType;
    }

    let nextStatus = existing.status || 'AVAILABLE';
    if (status !== undefined) {
      const validStatus = validateRoomStatus(status);
      if (!validStatus) return res.status(400).json({ error: 'Invalid room status selected.' });
      nextStatus = validStatus;
    }

    let nextCapacity = existing.capacity;
    if (capacity !== undefined) {
      const parsedCap = Number(capacity);
      if (!Number.isFinite(parsedCap) || parsedCap < 0 || parsedCap > 5000) {
        return res.status(400).json({ error: 'Capacity must be a number between 0 and 5000.' });
      }
      nextCapacity = Math.floor(parsedCap);
    }

    let nextDeptId = existing.departmentId;
    if (departmentId !== undefined) {
      nextDeptId = departmentId === null || departmentId === '' ? null : Number(departmentId);
      if (nextDeptId !== null && (!Number.isInteger(nextDeptId) || nextDeptId <= 0)) {
        return res.status(400).json({ error: 'Invalid department selected.' });
      }
    }

    // Per-block uniqueness validation
    const allRooms = await db.select().from(rooms);
    const dupCheck = checkDuplicateRoomNumberInBlock(
      allRooms,
      {
        roomNumber: nextRoomNumber,
        buildingId: nextBuildingId,
        building: nextBuildingName,
      },
      roomId
    );
    if (dupCheck.duplicate) {
      return res.status(409).json({
        error: `Room number "${nextRoomNumber}" already exists in ${nextBuildingName}. Room numbers must be unique within a block.`,
      });
    }

    const nextActive =
      active !== undefined
        ? Boolean(active)
        : status !== undefined
        ? nextStatus !== 'INACTIVE'
        : existing.active;

    const [updated] = await db
      .update(rooms)
      .set({
        roomNumber: nextRoomNumber,
        name: name !== undefined ? String(name || '').trim() : existing.name,
        buildingId: nextBuildingId,
        floorId: nextFloorId,
        building: nextBuildingName,
        floor: nextFloorName,
        departmentId: nextDeptId,
        roomType: nextRoomType,
        capacity: nextCapacity,
        equipment: facilities !== undefined || equipment !== undefined
          ? normalizeFacilitiesInput(facilities ?? equipment)
          : existing.equipment,
        labDesignation: labDesignation !== undefined ? (labDesignation ? String(labDesignation).trim() : null) : existing.labDesignation,
        restrictions: restrictions !== undefined ? (restrictions ? String(restrictions).trim() : null) : existing.restrictions,
        status: nextStatus,
        notes: notes !== undefined ? String(notes || '').trim() : existing.notes,
        active: nextActive,
      })
      .where(eq(rooms.id, roomId))
      .returning();

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'UPDATE_ROOM',
      entityType: 'room',
      entityId: String(roomId),
      beforeState: existing as unknown as Record<string, unknown>,
      afterState: updated as unknown as Record<string, unknown>,
      summary: `Updated space ${updated.roomNumber} (${updated.building}, ${updated.floor}, ${updated.roomType}).`,
    });

    res.json({ ...updated, isAutoSchedulable: isRoomAutoSchedulable(updated) });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'Another space in this block already uses this room number.' });
    }
    console.error('Update room error:', err);
    res.status(500).json({ error: 'Unable to update space.' });
  }
});

router.delete('/rooms/:id', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'Invalid room ID.' });
    }
    const check = await getRoomDeleteCheck(roomId);
    if (!check.room) {
      return res.status(404).json({ error: 'Room / space not found.' });
    }
    if (check.blockers.blocked) {
      return res.status(409).json({
        error: `Cannot delete "${check.room.roomNumber}" because it is currently used by ${check.blockers.summary}. Reassign or remove those references first.`,
        blockers: check.blockers.items,
        counts: check.counts,
      });
    }

    await db.delete(rooms).where(eq(rooms.id, roomId));

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'DELETE_ROOM',
      entityType: 'room',
      entityId: String(roomId),
      beforeState: check.room as unknown as Record<string, unknown>,
      summary: `Deleted unused space ${check.room.roomNumber} (${check.room.building}, ${check.room.floor}).`,
    });

    res.json({ deleted: true, id: roomId, roomNumber: check.room.roomNumber });
  } catch (err) {
    console.error('Delete room error:', err);
    res.status(500).json({ error: 'Unable to delete space.' });
  }
});

router.post('/rooms/assign-block', requireAuth, requireRoles(...ROOM_MANAGE_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { roomIds, buildingId, floorId } = req.body || {};
    const validRoomIds = Array.isArray(roomIds)
      ? Array.from(new Set(roomIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)))
      : [];
    const targetBuildingId = Number(buildingId);

    if (validRoomIds.length === 0 || !Number.isInteger(targetBuildingId) || targetBuildingId <= 0) {
      return res.status(400).json({ error: 'Select at least one room and a target block.' });
    }

    const [targetBuilding] = await db.select().from(buildings).where(eq(buildings.id, targetBuildingId)).limit(1);
    if (!targetBuilding) return res.status(404).json({ error: 'Target block not found.' });

    let explicitFloor: typeof buildingFloors.$inferSelect | null = null;
    if (floorId !== undefined && floorId !== null && floorId !== '') {
      const [fl] = await db
        .select()
        .from(buildingFloors)
        .where(and(eq(buildingFloors.id, Number(floorId)), eq(buildingFloors.buildingId, targetBuildingId)))
        .limit(1);
      if (!fl) return res.status(404).json({ error: 'Selected floor not found in target block.' });
      explicitFloor = fl;
    }

    const allRooms = await db.select().from(rooms);
    const roomById = new Map(allRooms.map((r) => [r.id, r]));
    const updatedRooms: typeof rooms.$inferSelect[] = [];
    const conflicts: string[] = [];

    // Validate all targets before mutating
    const workingRooms = [...allRooms];
    for (const rid of validRoomIds) {
      const r = roomById.get(rid);
      if (!r) {
        conflicts.push(`Room #${rid} not found`);
        continue;
      }
      const dup = checkDuplicateRoomNumberInBlock(
        workingRooms,
        { roomNumber: r.roomNumber, buildingId: targetBuilding.id, building: targetBuilding.name },
        r.id
      );
      if (dup.duplicate) {
        conflicts.push(`${r.roomNumber} (already exists in ${targetBuilding.name})`);
        continue;
      }
      const idx = workingRooms.findIndex((x) => x.id === r.id);
      if (idx >= 0) {
        workingRooms[idx] = { ...workingRooms[idx], buildingId: targetBuilding.id, building: targetBuilding.name };
      }
    }

    if (conflicts.length > 0) {
      return res.status(409).json({
        error: `Cannot assign room(s) due to duplicate room numbers in ${targetBuilding.name}: ${conflicts.join(', ')}. Rename conflicting rooms first.`,
        conflicts,
      });
    }

    for (const rid of validRoomIds) {
      const r = roomById.get(rid);
      if (!r) continue;
      const targetFloor = explicitFloor || (await findOrCreateFloorByName(targetBuilding.id, r.floor || 'Ground Floor'));
      const [updated] = await db
        .update(rooms)
        .set({
          buildingId: targetBuilding.id,
          building: targetBuilding.name,
          floorId: targetFloor.id,
          floor: targetFloor.name,
        })
        .where(eq(rooms.id, rid))
        .returning();
      updatedRooms.push(updated);
    }

    await db.insert(auditLogs).values({
      actorId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'ASSIGN_ROOMS_TO_BLOCK',
      entityType: 'building',
      entityId: String(targetBuilding.id),
      summary: `Assigned ${updatedRooms.length} legacy/unassigned room(s) (${updatedRooms.map((r) => r.roomNumber).join(', ')}) to ${targetBuilding.name}.`,
    });

    res.json({
      assignedCount: updatedRooms.length,
      rooms: updatedRooms,
      targetBuilding,
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json({ error: 'Duplicate room number detected in the target block.' });
    }
    console.error('Assign rooms to block error:', err);
    res.status(500).json({ error: 'Unable to assign rooms to block.' });
  }
});

router.put('/timings/:groupName', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const groupName = req.params.groupName.toUpperCase();
    if (groupName !== 'A' && groupName !== 'B') {
      return res.status(400).json({ error: 'Timing group must be A or B.' });
    }
    const {
      label,
      applicableSemesters,
      startTime,
      endTime,
      morningBreakStart,
      morningBreakEnd,
      lunchStart,
      lunchEnd,
      periodDurationMinutes,
      workingDays,
      saturdayEnabled,
      saturdayEndTime,
      allowBreakOverride,
      slots,
    } = req.body || {};

    const [updated] = await db
      .update(timingConfigs)
      .set({
        ...(label ? { label } : {}),
        ...(Array.isArray(applicableSemesters) ? { applicableSemesters } : {}),
        ...(startTime ? { startTime } : {}),
        ...(endTime ? { endTime } : {}),
        ...(morningBreakStart ? { morningBreakStart } : {}),
        ...(morningBreakEnd ? { morningBreakEnd } : {}),
        ...(lunchStart ? { lunchStart } : {}),
        ...(lunchEnd ? { lunchEnd } : {}),
        ...(periodDurationMinutes ? { periodDurationMinutes: Number(periodDurationMinutes) } : {}),
        ...(Array.isArray(workingDays) ? { workingDays } : {}),
        ...(saturdayEnabled !== undefined ? { saturdayEnabled: Boolean(saturdayEnabled) } : {}),
        ...(saturdayEndTime ? { saturdayEndTime } : {}),
        ...(allowBreakOverride !== undefined ? { allowBreakOverride: Boolean(allowBreakOverride) } : {}),
        ...(Array.isArray(slots) ? { slots } : {}),
        updatedAt: new Date(),
      })
      .where(eq(timingConfigs.groupName, groupName))
      .returning();

    await writeAudit({
      actor: req.authUser,
      action: 'UPDATE_TIMING_CONFIG',
      entityType: 'timing_config',
      entityId: groupName,
      afterState: updated as unknown as Record<string, unknown>,
      summary: `Updated VVCE Timing Group ${groupName} configuration.`,
    });

    res.json(updated);
  } catch (err) {
    console.error('Update timing error:', err);
    res.status(500).json({ error: 'Failed to update college timing configuration.' });
  }
});

// ============================================================================
// 3. FACULTY MANAGEMENT, AUTOMATIC ALLOCATION & WORKLOAD INTELLIGENCE
// ============================================================================

router.post('/faculty', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const {
      facultyCode,
      fullName,
      email,
      departmentId,
      designation,
      qualification,
      eligibleSubjectIds,
      maxWeeklyHours,
      maxDailyHours,
      maxSubjects,
      crossDepartmentAllowed,
      preferredRoomId,
      skipAutoRoomAllocation,
    } = req.body || {};

    if (!facultyCode?.trim() || !fullName?.trim() || !email?.trim() || !departmentId) {
      return res.status(400).json({ error: 'Faculty code, name, email, and department are required.' });
    }

    const schedSettings = await getSchedulingBuildingSettings();
    const resolvedMaxSubj = maxSubjects !== undefined && maxSubjects !== '' ? Number(maxSubjects) : schedSettings.defaultMaxSubjects;
    const resolvedMaxWeekly = maxWeeklyHours !== undefined && maxWeeklyHours !== '' ? Number(maxWeeklyHours) : 16;
    const resolvedMaxDaily = maxDailyHours !== undefined && maxDailyHours !== '' ? Number(maxDailyHours) : 4;

    if (!Number.isFinite(resolvedMaxSubj) || resolvedMaxSubj < 1 || resolvedMaxSubj > 6) {
      return res.status(400).json({ error: 'Max subjects per faculty must be between 1 and 6.' });
    }
    if (!Number.isFinite(resolvedMaxWeekly) || resolvedMaxWeekly < 1 || resolvedMaxWeekly > 40) {
      return res.status(400).json({ error: 'Max weekly hours must be between 1 and 40.' });
    }
    if (!Number.isFinite(resolvedMaxDaily) || resolvedMaxDaily < 1 || resolvedMaxDaily > 8) {
      return res.status(400).json({ error: 'Max daily hours must be between 1 and 8.' });
    }

    const [created] = await db
      .insert(facultyProfiles)
      .values({
        facultyCode: facultyCode.trim().toUpperCase(),
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        departmentId: Number(departmentId),
        designation: designation || 'Assistant Professor',
        qualification: qualification || 'M.Tech',
        eligibleSubjectIds: Array.isArray(eligibleSubjectIds) ? eligibleSubjectIds.map(Number) : [],
        maxWeeklyHours: Math.round(resolvedMaxWeekly),
        maxDailyHours: Math.round(resolvedMaxDaily),
        maxSubjects: Math.round(resolvedMaxSubj),
        crossDepartmentAllowed: Boolean(crossDepartmentAllowed),
        isDemo: false,
      })
      .returning();

    // Automatically allocate a vacant departmental faculty room (or apply optional manual override)
    const roomAllocation = await autoAllocateFacultyRoom({
      facultyId: created.id,
      departmentId: created.departmentId,
      designation: created.designation,
      preferredRoomId: preferredRoomId ? Number(preferredRoomId) : null,
      skipAutoAllocation: Boolean(skipAutoRoomAllocation),
      actor: req.authUser
        ? { id: req.authUser.id, email: req.authUser.email, role: req.authUser.role, fullName: req.authUser.fullName }
        : null,
    }).catch((allocErr) => {
      console.error('Auto room allocation warning on POST /faculty:', allocErr);
      return null;
    });

    res.status(201).json({
      ...created,
      roomAllocation,
    });
  } catch (err) {
    console.error('Create faculty error:', err);
    res.status(400).json({ error: 'Failed to create faculty record. Ensure faculty code and email are unique.' });
  }
});

router.patch('/faculty/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [before] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, id)).limit(1);
    if (!before) return res.status(404).json({ error: 'Faculty profile not found.' });

    const {
      fullName,
      designation,
      eligibleSubjectIds,
      maxWeeklyHours,
      maxDailyHours,
      maxSubjects,
      crossDepartmentAllowed,
      status,
    } = req.body || {};

    if (maxSubjects !== undefined) {
      const v = Number(maxSubjects);
      if (!Number.isFinite(v) || v < 1 || v > 6) {
        return res.status(400).json({ error: 'Max subjects per faculty must be between 1 and 6.' });
      }
    }
    if (maxWeeklyHours !== undefined) {
      const v = Number(maxWeeklyHours);
      if (!Number.isFinite(v) || v < 1 || v > 40) {
        return res.status(400).json({ error: 'Max weekly hours must be between 1 and 40.' });
      }
    }
    if (maxDailyHours !== undefined) {
      const v = Number(maxDailyHours);
      if (!Number.isFinite(v) || v < 1 || v > 8) {
        return res.status(400).json({ error: 'Max daily hours must be between 1 and 8.' });
      }
    }

    const [updated] = await db
      .update(facultyProfiles)
      .set({
        ...(fullName !== undefined ? { fullName } : {}),
        ...(designation !== undefined ? { designation } : {}),
        ...(Array.isArray(eligibleSubjectIds) ? { eligibleSubjectIds: eligibleSubjectIds.map(Number) } : {}),
        ...(maxWeeklyHours !== undefined ? { maxWeeklyHours: Math.round(Number(maxWeeklyHours)) } : {}),
        ...(maxDailyHours !== undefined ? { maxDailyHours: Math.round(Number(maxDailyHours)) } : {}),
        ...(maxSubjects !== undefined ? { maxSubjects: Math.round(Number(maxSubjects)) } : {}),
        ...(crossDepartmentAllowed !== undefined ? { crossDepartmentAllowed: Boolean(crossDepartmentAllowed) } : {}),
        ...(status !== undefined ? { status } : {}),
      })
      .where(eq(facultyProfiles.id, id))
      .returning();
    if (!updated) return res.status(404).json({ error: 'Faculty profile not found.' });

    const limitsChanged =
      before.maxSubjects !== updated.maxSubjects ||
      before.maxWeeklyHours !== updated.maxWeeklyHours ||
      before.maxDailyHours !== updated.maxDailyHours ||
      before.crossDepartmentAllowed !== updated.crossDepartmentAllowed;
    if (limitsChanged) {
      await writeAudit({
        actor: req.authUser,
        action: 'UPDATE_FACULTY_LIMITS',
        entityType: 'faculty_profile',
        entityId: updated.id,
        beforeState: {
          maxSubjects: before.maxSubjects,
          maxWeeklyHours: before.maxWeeklyHours,
          maxDailyHours: before.maxDailyHours,
          crossDepartmentAllowed: before.crossDepartmentAllowed,
        },
        afterState: {
          maxSubjects: updated.maxSubjects,
          maxWeeklyHours: updated.maxWeeklyHours,
          maxDailyHours: updated.maxDailyHours,
          crossDepartmentAllowed: updated.crossDepartmentAllowed,
        },
        summary: `Updated limits for ${updated.fullName}: maxSubjects=${updated.maxSubjects}, maxWeeklyHours=${updated.maxWeeklyHours}, maxDailyHours=${updated.maxDailyHours}.`,
      });
    }

    res.json(updated);
  } catch (err) {
    console.error('Update faculty error:', err);
    res.status(500).json({ error: 'Failed to update faculty profile.' });
  }
});

router.delete('/faculty/:id', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid faculty ID.' });
    }
    const [existing] = await db.select().from(facultyProfiles).where(eq(facultyProfiles.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Faculty profile not found.' });

    const [activeAlloc] = await db
      .select()
      .from(facultyRoomAllocations)
      .where(and(eq(facultyRoomAllocations.facultyId, id), eq(facultyRoomAllocations.status, 'ACTIVE')))
      .limit(1);
    if (activeAlloc) {
      await db
        .update(facultyRoomAllocations)
        .set({ status: 'RELEASED', releasedAt: new Date(), reason: 'Faculty profile removed by Administration' })
        .where(eq(facultyRoomAllocations.id, activeAlloc.id));
    }

    await db.delete(facultyProfiles).where(eq(facultyProfiles.id, id));
    await writeAudit({
      actor: req.authUser,
      action: 'DELETE_FACULTY_PROFILE',
      entityType: 'faculty_profile',
      entityId: id,
      summary: `Removed faculty profile ${existing.fullName} (${existing.facultyCode}).`,
    });
    res.json({ deleted: true, id });
  } catch (err) {
    console.error('Delete faculty error:', err);
    res.status(500).json({ error: 'Failed to delete faculty profile.' });
  }
});

router.get('/faculty/workload', requireAuth, requireRoles(...STAFF_ROLES), async (_req, res: Response) => {
  try {
    const [allFaculty, allEntries, allAssignments, allSubjects, allSections, allDepts, schedSettings, activeFacultyRoomMap] =
      await Promise.all([
        db.select().from(facultyProfiles).orderBy(facultyProfiles.fullName),
        db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
        db.select().from(facultyAssignments),
        db.select().from(subjects),
        db.select().from(sections),
        db.select().from(departments),
        getSchedulingBuildingSettings(),
        getActiveFacultyRoomMap(),
      ]);

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const subjMap = new Map(allSubjects.map((s) => [s.id, s]));
    const secMap = new Map(allSections.map((s) => [s.id, s]));

    const workload = allFaculty.map((f) => {
      const fEntries = allEntries.filter((e) => e.facultyId === f.id && !e.specificDate);
      const fAssigns = allAssignments.filter((a) => a.facultyId === f.id);
      const scheduledHours = fEntries.reduce((sum, e) => sum + e.durationSlots, 0);
      const assignedHours = fAssigns.reduce((sum, a) => sum + a.assignedHours, 0);
      const dailyBreakdown: Record<string, number> = { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0, SAT: 0 };
      for (const e of fEntries) {
        dailyBreakdown[e.dayOfWeek] = (dailyBreakdown[e.dayOfWeek] || 0) + e.durationSlots;
      }
      const distinctSubjectIds = Array.from(
        new Set([...fEntries.map((e) => e.subjectId), ...fAssigns.map((a) => a.subjectId)].filter(Boolean) as number[])
      );
      const distinctSubjects = distinctSubjectIds.map((sid) => {
        const s = subjMap.get(sid);
        return s ? `${s.code} ${s.name}` : `Subject #${sid}`;
      });
      const distinctSections = Array.from(
        new Set([...fEntries.map((e) => e.sectionId), ...fAssigns.map((a) => a.sectionId)].filter(Boolean) as number[])
      ).map((secId) => {
        const sec = secMap.get(secId);
        const d = sec ? deptMap.get(sec.departmentId) : null;
        return sec ? `${d?.code ?? ''} Sem ${sec.semester}-${sec.name}` : `Sec #${secId}`;
      });
      const effectiveMaxSubjects = f.maxSubjects > 0 ? f.maxSubjects : schedSettings.defaultMaxSubjects;
      const crossDept = fEntries.some((e) => e.departmentId !== f.departmentId);
      const exceedsMaxSubjects = distinctSubjectIds.length > effectiveMaxSubjects;
      const exceedsWeeklyHours = Math.max(scheduledHours, assignedHours) > f.maxWeeklyHours;
      const exceedsDailyHours = Object.values(dailyBreakdown).some((h) => h > f.maxDailyHours);
      const overrideAssignments = fAssigns.filter((a) => a.isOverride);
      const overrideReasons = overrideAssignments
        .map((a) => a.overrideReason)
        .filter((r): r is string => Boolean(r && r.trim()));
      const hasLimitOverride = overrideAssignments.length > 0 || exceedsMaxSubjects || exceedsWeeklyHours || exceedsDailyHours;
      const overloaded = exceedsWeeklyHours || exceedsDailyHours || exceedsMaxSubjects;
      const underallocated = scheduledHours < Math.max(4, Math.floor(f.maxWeeklyHours * 0.45));

      return {
        facultyId: f.id,
        facultyCode: f.facultyCode,
        fullName: f.fullName,
        email: f.email,
        departmentId: f.departmentId,
        departmentCode: deptMap.get(f.departmentId)?.code ?? '',
        designation: f.designation,
        status: f.status,
        scheduledHours,
        assignedHours,
        maxWeeklyHours: f.maxWeeklyHours,
        maxDailyHours: f.maxDailyHours,
        maxSubjects: effectiveMaxSubjects,
        distinctSubjectCount: distinctSubjectIds.length,
        crossDepartmentAllowed: f.crossDepartmentAllowed,
        remainingHours: Math.max(0, f.maxWeeklyHours - scheduledHours),
        utilizationPct: Math.round((scheduledHours / Math.max(1, f.maxWeeklyHours)) * 100),
        dailyBreakdown,
        subjectsAssigned: distinctSubjects,
        sectionsAssigned: distinctSections,
        crossDept,
        overloaded,
        underallocated,
        exceedsMaxSubjects,
        exceedsWeeklyHours,
        exceedsDailyHours,
        hasLimitOverride,
        overrideReasons,
        assignedRoom: activeFacultyRoomMap.get(f.id) || null,
      };
    });

    const assignmentsEnriched = allAssignments.map((a) => ({
      ...a,
      facultyName: allFaculty.find((f) => f.id === a.facultyId)?.fullName ?? 'Unassigned',
      subjectCode: subjMap.get(a.subjectId)?.code ?? '',
      subjectName: subjMap.get(a.subjectId)?.name ?? '',
      sectionLabel: (() => {
        const sec = secMap.get(a.sectionId);
        const d = sec ? deptMap.get(sec.departmentId) : null;
        return sec ? `${d?.code ?? ''} Sem ${sec.semester}-${sec.name}` : '';
      })(),
    }));

    res.json({ workload, assignments: assignmentsEnriched, defaultMaxSubjects: schedSettings.defaultMaxSubjects });
  } catch (err) {
    console.error('Workload fetch error:', err);
    res.status(500).json({ error: 'Unable to calculate faculty workload intelligence.' });
  }
});

// Helper: build global distinct subjects & hours per faculty across ALL sections/semesters/departments
function buildGlobalFacultyUsage(
  allAssignments: Array<typeof facultyAssignments.$inferSelect>,
  allEntries: Array<typeof timetableEntries.$inferSelect>,
  excludeUnlockedSectionId?: number
) {
  const globalSubjectIds = new Map<number, Set<number>>();
  const globalHours = new Map<number, number>();
  const sectionSubjHours = new Map<string, number>();

  for (const a of allAssignments) {
    if (excludeUnlockedSectionId !== undefined && a.sectionId === excludeUnlockedSectionId && !a.isLocked) continue;
    if (!globalSubjectIds.has(a.facultyId)) globalSubjectIds.set(a.facultyId, new Set());
    globalSubjectIds.get(a.facultyId)!.add(a.subjectId);
    const key = `${a.facultyId}:${a.sectionId}:${a.subjectId}`;
    sectionSubjHours.set(key, Math.max(sectionSubjHours.get(key) ?? 0, a.assignedHours));
  }

  for (const e of allEntries) {
    if (e.isCancelled || e.specificDate || !e.facultyId) continue;
    if (excludeUnlockedSectionId !== undefined && e.sectionId === excludeUnlockedSectionId && !e.isLocked) continue;
    if (e.subjectId) {
      if (!globalSubjectIds.has(e.facultyId)) globalSubjectIds.set(e.facultyId, new Set());
      globalSubjectIds.get(e.facultyId)!.add(e.subjectId);
    }
    const key = `${e.facultyId}:${e.sectionId}:${e.subjectId ?? e.id}`;
    const existing = sectionSubjHours.get(key) ?? 0;
    // Count scheduled timetable hours for this (faculty, section, subject)
    const schedForTuple = allEntries
      .filter(
        (x) =>
          !x.isCancelled &&
          !x.specificDate &&
          x.facultyId === e.facultyId &&
          x.sectionId === e.sectionId &&
          (x.subjectId ?? x.id) === (e.subjectId ?? e.id)
      )
      .reduce((s, x) => s + Math.max(1, x.durationSlots || 1), 0);
    sectionSubjHours.set(key, Math.max(existing, schedForTuple));
  }

  sectionSubjHours.forEach((hrs, key) => {
    const facId = Number(key.split(':')[0]);
    globalHours.set(facId, (globalHours.get(facId) ?? 0) + hrs);
  });

  return { globalSubjectIds, globalHours };
}

async function validateFacultyAssignmentLimits(params: {
  facultyId: number;
  subjectId: number;
  sectionId: number;
  assignedHours: number;
  excludeAssignmentId?: number;
}) {
  const { facultyId, subjectId, sectionId, assignedHours, excludeAssignmentId } = params;
  const [allFaculty, allAssignments, allEntries, schedSettings] = await Promise.all([
    db.select().from(facultyProfiles).where(eq(facultyProfiles.id, facultyId)).limit(1),
    db.select().from(facultyAssignments),
    db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
    getSchedulingBuildingSettings(),
  ]);
  const fac = allFaculty[0];
  if (!fac) return { fac: null, violations: ['Faculty profile not found.'] };

  const filteredAssignments = allAssignments.filter(
    (a) => a.id !== excludeAssignmentId && !(a.sectionId === sectionId && a.subjectId === subjectId)
  );
  const { globalSubjectIds, globalHours } = buildGlobalFacultyUsage(filteredAssignments, allEntries);
  // Exclude current section+subject entries from globalHours to avoid double-counting when reassigning
  const currentTupleHours = allEntries
    .filter((e) => !e.isCancelled && !e.specificDate && e.facultyId === facultyId && e.sectionId === sectionId && e.subjectId === subjectId)
    .reduce((s, e) => s + Math.max(1, e.durationSlots || 1), 0);

  const distinctSet = new Set<number>(globalSubjectIds.get(facultyId) ?? []);
  distinctSet.add(subjectId);
  const maxSubjects = fac.maxSubjects > 0 ? fac.maxSubjects : schedSettings.defaultMaxSubjects;
  const projectedWeekly = Math.max(0, (globalHours.get(facultyId) ?? 0) - currentTupleHours) + Math.max(1, assignedHours);

  const violations: string[] = [];
  if (distinctSet.size > maxSubjects) {
    violations.push(
      `${fac.fullName} would teach ${distinctSet.size} distinct subjects across campus, exceeding their hard limit of ${maxSubjects}.`
    );
  }
  if (projectedWeekly > fac.maxWeeklyHours) {
    violations.push(
      `${fac.fullName} would have ${projectedWeekly} weekly hours, exceeding their hard weekly limit of ${fac.maxWeeklyHours} hrs.`
    );
  }
  if (projectedWeekly > fac.maxDailyHours * 6) {
    violations.push(
      `${fac.fullName} cannot fit ${projectedWeekly} weekly hours within their hard daily limit of ${fac.maxDailyHours} hrs/day.`
    );
  }

  return { fac, violations, maxSubjects, distinctCount: distinctSet.size, projectedWeekly };
}

router.post('/faculty/allocate', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { sectionId, commit, overrides } = req.body || {};
    const secId = Number(sectionId);
    const [sec] = await db.select().from(sections).where(eq(sections.id, secId)).limit(1);
    if (!sec) return res.status(404).json({ error: 'Section not found.' });

    const [secSubjects, allFaculty, existingAssignments, allEntries, schedSettings] = await Promise.all([
      db.select().from(subjects).where(and(eq(subjects.departmentId, sec.departmentId), eq(subjects.semester, sec.semester))),
      db.select().from(facultyProfiles),
      db.select().from(facultyAssignments),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      getSchedulingBuildingSettings(),
    ]);

    const { globalSubjectIds, globalHours } = buildGlobalFacultyUsage(existingAssignments, allEntries, secId);
    const adminOverrides: AdminAllocationOverrideInput[] = Array.isArray(overrides)
      ? overrides
          .filter((o) => o && Number(o.subjectId) > 0 && Number(o.facultyId) > 0 && String(o.overrideReason || '').trim().length >= 5)
          .map((o) => ({
            subjectId: Number(o.subjectId),
            sectionId: o.sectionId ? Number(o.sectionId) : sec.id,
            facultyId: Number(o.facultyId),
            overrideReason: String(o.overrideReason).trim(),
          }))
      : [];

    const result = allocateFacultyAutomatically({
      sectionId: sec.id,
      departmentId: sec.departmentId,
      labBatches: sec.labBatches || ['B1', 'B2'],
      subjects: secSubjects,
      faculty: allFaculty,
      existingAssignments,
      existingGlobalHoursByFaculty: globalHours,
      existingGlobalSubjectIdsByFaculty: globalSubjectIds,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      adminOverrides,
    });

    if (commit) {
      // Remove unlocked assignments for this section, preserve locked ones!
      await db
        .delete(facultyAssignments)
        .where(and(eq(facultyAssignments.sectionId, sec.id), eq(facultyAssignments.isLocked, false)));

      for (const rec of result.allocations) {
        if (rec.assignedFacultyId && !rec.isLocked) {
          await db.insert(facultyAssignments).values({
            facultyId: rec.assignedFacultyId,
            subjectId: rec.subjectId,
            sectionId: sec.id,
            labBatch: rec.labBatch,
            assignedHours: rec.requiredHours,
            isLocked: Boolean(rec.isOverride),
            isOverride: Boolean(rec.isOverride),
            overrideReason: rec.overrideReason ?? null,
            assignedBy: req.authUser!.id,
          });
          if (rec.isOverride) {
            await writeAudit({
              actor: req.authUser,
              action: 'FACULTY_LIMIT_OVERRIDE',
              entityType: 'faculty_assignment',
              entityId: `${sec.id}:${rec.subjectId}`,
              afterState: {
                facultyId: rec.assignedFacultyId,
                facultyName: rec.assignedFacultyName,
                subjectCode: rec.subjectCode,
                sectionId: sec.id,
                overrideReason: rec.overrideReason,
              },
              summary: `Admin override: assigned ${rec.assignedFacultyName} to ${rec.subjectCode} (Sem ${sec.semester}-${sec.name}). Reason: ${rec.overrideReason}`,
            });
          }
        }
      }

      await writeAudit({
        actor: req.authUser,
        action: 'AUTO_ALLOCATE_FACULTY',
        entityType: 'section',
        entityId: sec.id,
        summary: `Ran strict automatic faculty allocation for Sem ${sec.semester}-${sec.name} (${result.allocations.length} subjects evaluated, ${result.unassignedSubjects.length} unassigned).`,
      });
    }

    res.json({ ...result, defaultMaxSubjects: schedSettings.defaultMaxSubjects });
  } catch (err) {
    console.error('Auto allocate error:', err);
    res.status(500).json({ error: 'Automatic faculty allocation failed.' });
  }
});

// Create or upsert a manual faculty assignment (used for resolving Unassigned subjects or Admin Override)
router.post('/faculty/assignments', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { facultyId, subjectId, sectionId, labBatch, assignedHours, isLocked = true, overrideReason } = req.body || {};
    const facId = Number(facultyId);
    const subjId = Number(subjectId);
    const secId = Number(sectionId);
    if (!facId || !subjId || !secId) {
      return res.status(400).json({ error: 'facultyId, subjectId, and sectionId are required.' });
    }

    const [subj] = await db.select().from(subjects).where(eq(subjects.id, subjId)).limit(1);
    const hours = Number(assignedHours) || (subj ? subj.weeklyTheoryHours + subj.weeklyTutorialHours + subj.weeklyLabHours : 3) || 3;

    const existingRows = await db
      .select()
      .from(facultyAssignments)
      .where(and(eq(facultyAssignments.sectionId, secId), eq(facultyAssignments.subjectId, subjId)));
    const existing = existingRows[0];

    const check = await validateFacultyAssignmentLimits({
      facultyId: facId,
      subjectId: subjId,
      sectionId: secId,
      assignedHours: hours,
      excludeAssignmentId: existing?.id,
    });
    if (!check.fac) return res.status(404).json({ error: 'Faculty profile not found.' });

    const reasonText = typeof overrideReason === 'string' ? overrideReason.trim() : '';
    if (check.violations.length > 0 && reasonText.length < 5) {
      return res.status(409).json({
        error: check.violations[0],
        violations: check.violations,
        requiresOverride: true,
      });
    }

    const isOverride = check.violations.length > 0;
    let saved;
    if (existing) {
      const [updated] = await db
        .update(facultyAssignments)
        .set({
          facultyId: facId,
          assignedHours: hours,
          isLocked: Boolean(isLocked),
          isOverride,
          overrideReason: isOverride ? reasonText : null,
          assignedBy: req.authUser!.id,
        })
        .where(eq(facultyAssignments.id, existing.id))
        .returning();
      saved = updated;
    } else {
      const [created] = await db
        .insert(facultyAssignments)
        .values({
          facultyId: facId,
          subjectId: subjId,
          sectionId: secId,
          labBatch: labBatch || null,
          assignedHours: hours,
          isLocked: Boolean(isLocked),
          isOverride,
          overrideReason: isOverride ? reasonText : null,
          assignedBy: req.authUser!.id,
        })
        .returning();
      saved = created;
    }

    await writeAudit({
      actor: req.authUser,
      action: isOverride ? 'FACULTY_LIMIT_OVERRIDE' : 'MANUAL_FACULTY_ASSIGNMENT',
      entityType: 'faculty_assignment',
      entityId: saved.id,
      afterState: {
        facultyId: facId,
        facultyName: check.fac.fullName,
        subjectId: subjId,
        subjectCode: subj?.code,
        sectionId: secId,
        isOverride,
        overrideReason: isOverride ? reasonText : null,
        violations: check.violations,
      },
      summary: isOverride
        ? `Admin override: assigned ${check.fac.fullName} to ${subj?.code || `Subject #${subjId}`} (${check.violations.join('; ')}). Reason: ${reasonText}`
        : `Assigned ${check.fac.fullName} to ${subj?.code || `Subject #${subjId}`} in section #${secId}.`,
    });

    res.status(existing ? 200 : 201).json({ assignment: saved, isOverride, violations: check.violations });
  } catch (err) {
    console.error('Create faculty assignment error:', err);
    res.status(500).json({ error: 'Failed to save faculty assignment.' });
  }
});

router.patch('/faculty/assignments/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(facultyAssignments).where(eq(facultyAssignments.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Assignment not found.' });

    const { facultyId, isLocked, overrideReason } = req.body || {};
    const nextFacId = facultyId !== undefined ? Number(facultyId) : existing.facultyId;

    let isOverride = existing.isOverride;
    let nextOverrideReason = existing.overrideReason;
    let violations: string[] = [];

    if (facultyId !== undefined && nextFacId !== existing.facultyId) {
      const check = await validateFacultyAssignmentLimits({
        facultyId: nextFacId,
        subjectId: existing.subjectId,
        sectionId: existing.sectionId,
        assignedHours: existing.assignedHours,
        excludeAssignmentId: existing.id,
      });
      if (!check.fac) return res.status(404).json({ error: 'Faculty profile not found.' });
      violations = check.violations;
      const reasonText = typeof overrideReason === 'string' ? overrideReason.trim() : '';
      if (violations.length > 0 && reasonText.length < 5) {
        return res.status(409).json({
          error: violations[0],
          violations,
          requiresOverride: true,
        });
      }
      isOverride = violations.length > 0;
      nextOverrideReason = isOverride ? reasonText : null;
    }

    const [updated] = await db
      .update(facultyAssignments)
      .set({
        ...(facultyId !== undefined ? { facultyId: nextFacId, isOverride, overrideReason: nextOverrideReason } : {}),
        ...(isLocked !== undefined ? { isLocked: Boolean(isLocked) } : {}),
      })
      .where(eq(facultyAssignments.id, id))
      .returning();
    if (!updated) return res.status(404).json({ error: 'Assignment not found.' });

    if (isOverride && facultyId !== undefined && nextFacId !== existing.facultyId) {
      await writeAudit({
        actor: req.authUser,
        action: 'FACULTY_LIMIT_OVERRIDE',
        entityType: 'faculty_assignment',
        entityId: updated.id,
        beforeState: existing as unknown as Record<string, unknown>,
        afterState: updated as unknown as Record<string, unknown>,
        summary: `Admin override on assignment #${updated.id}: ${violations.join('; ')}. Reason: ${nextOverrideReason}`,
      });
    }

    res.json(updated);
  } catch (err) {
    console.error('Update assignment error:', err);
    res.status(500).json({ error: 'Failed to update faculty assignment.' });
  }
});

// ============================================================================
// 4. TIMETABLE SYSTEM, AUTO-GENERATION, MANUAL EDITOR, IMPACT & ROLLBACK
// ============================================================================

async function loadSchedulingMaps() {
  const [allTimings, allSections, allFaculty, allRooms, allSubjects, allDepts] = await Promise.all([
    db.select().from(timingConfigs),
    db.select().from(sections),
    db.select().from(facultyProfiles),
    db.select().from(rooms),
    db.select().from(subjects),
    db.select().from(departments),
  ]);
  const deptMap = new Map(allDepts.map((d) => [d.id, d]));
  return {
    allTimings,
    allSections,
    allFaculty,
    allRooms,
    allSubjects,
    allDepts,
    slotsByGroup: new Map<string, TimingSlotDef[]>(allTimings.map((t) => [t.groupName, t.slots as TimingSlotDef[]])),
    sectionGroupMap: new Map(allSections.map((s) => [s.id, s.timingGroup])),
    sectionSizeMap: new Map(allSections.map((s) => [s.id, s.studentCount])),
    sectionBatchCountMap: new Map(allSections.map((s) => [s.id, Math.max(2, (s.labBatches || []).length)])),
    sectionLabelMap: new Map(
      allSections.map((s) => [s.id, `${deptMap.get(s.departmentId)?.code ?? ''} Sem ${s.semester}-${s.name}`.trim()])
    ),
    sectionInfoMap: new Map(
      allSections.map((s) => [s.id, { name: s.name, semester: s.semester, studentCount: s.studentCount, labBatches: s.labBatches || ['B1', 'B2'] }])
    ),
    facultyMap: new Map(allFaculty.map((f) => [f.id, f])),
    roomMap: new Map(allRooms.map((r) => [r.id, r])),
    subjectMap: new Map(allSubjects.map((s) => [s.id, s])),
    deptMap,
  };
}

router.get('/timetable', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { departmentId, semester, sectionId, labBatch, facultyId, roomId, entryType, dayOfWeek } = req.query;
    const [allEntries, maps, allAssignments, activeFacultyRoomMap, dayOverridesRaw] = await Promise.all([
      db.select().from(timetableEntries).orderBy(timetableEntries.dayOfWeek, timetableEntries.slotIndex),
      loadSchedulingMaps(),
      db.select().from(facultyAssignments),
      getActiveFacultyRoomMap(),
      db.select().from(calendarDayOverrides).orderBy(calendarDayOverrides.date),
    ]);

    const actor = req.authUser!;
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isFaculty = actor.role === 'FACULTY';
    const isBasicFac = isBasicUnverifiedFaculty(actor);
    const myFac = isFaculty
      ? maps.allFaculty.find(
          (f) => (f.userId && f.userId === actor.id) || f.email.toLowerCase() === actor.email.toLowerCase()
        )
      : null;

    const taughtSectionIds =
      isFaculty && !isBasicFac
        ? getFacultyTaughtSectionIds({
            facultyId: myFac?.id ?? null,
            allEntries,
            allAssignments,
            allSections: maps.allSections,
          })
        : new Set<number>();

    const scopedResult = isBasicFac
      ? {
          entries: myFac ? allEntries.filter((e) => e.facultyId === myFac.id) : [],
          forcedSectionId: null,
          forcedFacultyId: myFac?.id ?? null,
          taughtSectionIds: [] as number[],
          forbiddenReason: null,
        }
      : scopeTimetableEntriesForUser({
          actor,
          allEntries,
          query: {
            departmentId: departmentId ? String(departmentId) : null,
            semester: semester ? String(semester) : null,
            sectionId: sectionId ? String(sectionId) : null,
            labBatch: labBatch ? String(labBatch) : null,
            facultyId: facultyId ? String(facultyId) : null,
            roomId: roomId ? String(roomId) : null,
            entryType: entryType ? String(entryType) : null,
            dayOfWeek: dayOfWeek ? String(dayOfWeek) : null,
          },
          myFacultyId: myFac?.id ?? null,
          taughtSectionIds,
        });

    if (scopedResult.forbiddenReason) {
      return res.status(403).json({ error: scopedResult.forbiddenReason });
    }

    const filtered = scopedResult.entries;

    // Build lab handling faculty lookup: (sectionId:subjectId) -> assigned lab in-charge / instructors
    const labAssignBySecSubj = new Map<string, Array<{ facultyId: number; fullName: string; role: string; cabin: string | null }>>();
    for (const a of allAssignments) {
      const f = maps.facultyMap.get(a.facultyId);
      if (!f) continue;
      const roomInfo = activeFacultyRoomMap.get(f.id);
      const cabin = roomInfo ? `${roomInfo.roomNumber} (${roomInfo.building})` : null;
      const key = `${a.sectionId}:${a.subjectId}`;
      const list = labAssignBySecSubj.get(key) || [];
      if (!list.some((x) => x.facultyId === f.id)) {
        list.push({
          facultyId: f.id,
          fullName: f.fullName,
          role: a.labBatch ? 'Lab Instructor' : 'Lab In-Charge',
          cabin,
        });
        labAssignBySecSubj.set(key, list);
      }
    }

    const enriched = filtered.map((e) => {
      const subj = e.subjectId ? maps.subjectMap.get(e.subjectId) : null;
      const fac = e.facultyId ? maps.facultyMap.get(e.facultyId) : null;
      const room = e.roomId ? maps.roomMap.get(e.roomId) : null;
      const sec = maps.allSections.find((s) => s.id === e.sectionId);
      const dept = maps.deptMap.get(e.departmentId);
      const facRoom = fac ? activeFacultyRoomMap.get(fac.id) : null;
      const facultyCabin = facRoom ? `${facRoom.roomNumber} (${facRoom.building})` : null;

      let labInstructors: Array<{ facultyId: number; fullName: string; role: string; cabin?: string | null }> | undefined;
      if (String(e.entryType || '').toUpperCase() === 'LAB') {
        const list: Array<{ facultyId: number; fullName: string; role: string; cabin?: string | null }> = [];
        if (fac) {
          list.push({
            facultyId: fac.id,
            fullName: fac.fullName,
            role: 'Lab In-Charge',
            cabin: facultyCabin,
          });
        }
        if (e.subjectId) {
          const extras = labAssignBySecSubj.get(`${e.sectionId}:${e.subjectId}`) || [];
          for (const ex of extras) {
            if (!list.some((x) => x.facultyId === ex.facultyId)) {
              list.push({ ...ex, role: list.length === 0 ? 'Lab In-Charge' : 'Lab Instructor' });
            }
          }
        }
        labInstructors = list;
      }

      return {
        ...e,
        subjectCode: subj?.code ?? null,
        subjectName: subj?.name ?? null,
        facultyName: fac?.fullName ?? 'TBA',
        facultyCabin,
        labInstructors,
        roomNumber: room?.roomNumber ?? 'TBA',
        roomBuilding: room?.building ?? '',
        sectionName: sec?.name ?? '',
        timingGroup: sec?.timingGroup ?? 'B',
        departmentCode: dept?.code ?? '',
      };
    });

    const schedSettings = await getSchedulingBuildingSettings();
    const conflicts = isAdmin
      ? detectConflicts(
          allEntries,
          maps.slotsByGroup,
          maps.sectionGroupMap,
          maps.facultyMap,
          maps.roomMap,
          maps.sectionSizeMap,
          schedSettings.buildingTravelTimeMinutes
        )
      : [];

    const [blocks, approvedBookingsRaw, scopedExams] = await Promise.all([
      db.select().from(academicCalendarBlocks).orderBy(academicCalendarBlocks.startDate),
      db.select().from(roomBookings).where(eq(roomBookings.status, 'APPROVED')),
      getScopedExamsForUser(actor, {
        departmentId: actor.role === 'STUDENT' || actor.role === 'CR' ? actor.departmentId : departmentId ? Number(departmentId) : null,
        semester: actor.role === 'STUDENT' || actor.role === 'CR' ? actor.semester : semester ? Number(semester) : null,
      }),
    ]);

    const approvedBookings = approvedBookingsRaw.map((b) => {
      const rm = maps.roomMap.get(b.roomId);
      return {
        ...b,
        roomNumber: rm?.roomNumber ?? 'Room',
        building: rm?.building ?? '',
      };
    });

    const calendarDayOverridesList: CalendarDayOverrideRecord[] = dayOverridesRaw.map((o) => ({
      id: o.id,
      academicYear: o.academicYear,
      date: o.date,
      kind: o.kind === 'WORKING_AS' ? 'WORKING_AS' : 'HOLIDAY',
      followsDay: isWeekdayCode(o.followsDay) ? o.followsDay : null,
      scope: o.scope === 'DEPARTMENT' || o.scope === 'SEMESTER' ? o.scope : 'COLLEGE',
      semester: o.semester ?? null,
      departmentId: o.departmentId ?? null,
      reason: o.reason ?? null,
      createdBy: o.createdBy ?? null,
      createdAt: o.createdAt,
    }));

    res.json({
      entries: enriched,
      conflicts,
      timings: maps.allTimings,
      calendarBlocks: blocks,
      calendarDayOverrides: calendarDayOverridesList,
      approvedBookings,
      examSchedules: scopedExams,
      studentTimetableStatus:
        actor.role === 'STUDENT' || actor.role === 'CR'
          ? {
              missingFields: scopedResult.missingFields || [],
              missingMessage: scopedResult.missingMessage || null,
              hasPublishedEntries: enriched.length > 0,
            }
          : null,
    });
  } catch (err) {
    console.error('Get timetable error:', err);
    res.status(500).json({ error: 'Unable to fetch timetable.' });
  }
});

router.get('/timetable/free-time', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    const isStudentOrCr = u.role === 'STUDENT' || u.role === 'CR';
    const isFaculty = u.role === 'FACULTY';
    const isDeptScoped = u.role === 'HOD' || u.role === 'DEPT_ADMIN';
    const mode = isStudentOrCr ? 'student' : String(req.query.mode || 'student'); // student | faculty | rooms
    const dateParam = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date.trim() : null;
    const dayFilter = req.query.day ? String(req.query.day).toUpperCase() : null;
    const minConsecutive = Math.max(1, Number(req.query.minHours) || 1);
    const afterLunchOnly = req.query.afterLunch === 'true';

    const [allEntries, maps, allOverridesRaw, allBlocks] = await Promise.all([
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      loadSchedulingMaps(),
      db.select().from(calendarDayOverrides),
      db.select().from(academicCalendarBlocks),
    ]);

    const overrides: CalendarDayOverrideRecord[] = allOverridesRaw.map((o) => ({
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

    if (mode === 'rooms') {
      const targetDate = dateParam || toIsoDateLocal(new Date());
      const resolvedCollege = resolveEffectiveDay(targetDate, {}, overrides, allBlocks);
      const targetDay = dayFilter || resolvedCollege.effectiveDay || getTodayDayCode();
      const targetSlotIndex = req.query.slotIndex !== undefined ? Number(req.query.slotIndex) : null;
      const timingB = maps.slotsByGroup.get('B') || [];
      const teachable = timingB.filter((s) => !s.isBreak);
      const slotsToCheck = targetSlotIndex !== null ? teachable.filter((s) => s.index === targetSlotIndex) : teachable;

      const roomAvailability = slotsToCheck.map((slot) => {
        const busyRoomIds = new Set<number>();
        for (const e of allEntries) {
          if (!e.roomId) continue;
          const eff = dateParam
            ? resolveEffectiveDay(dateParam, { semester: e.semester, departmentId: e.departmentId }, overrides, allBlocks)
            : null;
          const matchDay = eff ? (eff.isWorking && eff.effectiveDay === e.dayOfWeek) : e.dayOfWeek === targetDay;
          if (matchDay && e.slotIndex <= slot.index && e.slotIndex + e.durationSlots > slot.index) {
            busyRoomIds.add(e.roomId);
          }
        }
        const freeRooms = maps.allRooms
          .filter((r) => r.active && !busyRoomIds.has(r.id))
          .map((r) => ({ id: r.id, roomNumber: r.roomNumber, building: r.building, roomType: r.roomType, capacity: r.capacity }));
        return {
          day: targetDay,
          date: dateParam,
          slotIndex: slot.index,
          startTime: slot.startTime,
          endTime: slot.endTime,
          freeRooms,
        };
      });

      return res.json({ mode: 'rooms', results: roomAvailability });
    }

    // Student or Faculty personal free-slot finder (strictly role-scoped)
    let relevantEntries = allEntries;
    let groupName = 'B';
    let targetCtx: { semester?: number | null; departmentId?: number | null } = {
      semester: u.semester,
      departmentId: u.departmentId,
    };

    if (mode === 'faculty' || isFaculty) {
      const facIdParam = !isFaculty && req.query.facultyId ? Number(req.query.facultyId) : null;
      const myFac = facIdParam
        ? maps.allFaculty.find((f) => f.id === facIdParam)
        : maps.allFaculty.find((f) => f.userId === u.id || f.email.toLowerCase() === u.email.toLowerCase());
      if (isDeptScoped && myFac && u.departmentId && myFac.departmentId !== u.departmentId) {
        return res.status(403).json({ error: 'Department admins can only inspect faculty in their own department.' });
      }
      relevantEntries = myFac ? allEntries.filter((e) => e.facultyId === myFac.id) : [];
    } else {
      // STUDENT / CR: strictly ignore sectionId query param and force own section + own labBatch
      const targetSecId = isStudentOrCr
        ? u.sectionId
        : req.query.sectionId
        ? Number(req.query.sectionId)
        : u.sectionId || maps.allSections[0]?.id;
      const sec = targetSecId ? maps.allSections.find((s) => s.id === targetSecId) : null;
      if (isDeptScoped && sec && u.departmentId && sec.departmentId !== u.departmentId) {
        return res.status(403).json({ error: 'Department admins can only inspect sections in their own department.' });
      }
      groupName = sec?.timingGroup || 'B';
      targetCtx = { semester: sec?.semester ?? u.semester, departmentId: sec?.departmentId ?? u.departmentId };
      relevantEntries = targetSecId
        ? allEntries.filter(
            (e) =>
              e.sectionId === targetSecId &&
              (!isStudentOrCr || !u.labBatch || !e.labBatch || e.labBatch === u.labBatch)
          )
        : [];
    }

    const timing = maps.allTimings.find((t) => t.groupName === groupName) || maps.allTimings[0];
    const slots = (timing?.slots as TimingSlotDef[]) || [];
    const lunchSlot = slots.find((s) => s.breakType === 'LUNCH');
    const lunchIndex = lunchSlot?.index ?? 5;

    let days: string[] = dayFilter ? [dayFilter] : ['MON', 'TUE', 'WED', 'THU', 'FRI'];
    if (dateParam) {
      const resolved = resolveEffectiveDay(dateParam, targetCtx, overrides, allBlocks);
      days = resolved.isWorking && resolved.effectiveDay ? [resolved.effectiveDay] : [];
    }

    const freeByDay: Array<{
      day: string;
      busyHours: number;
      freeBlocks: Array<{ startTime: string; endTime: string; hours: number; slotIndices: number[] }>;
    }> = [];

    for (const day of days) {
      const dayEntries = relevantEntries.filter((e) => e.dayOfWeek === day);
      const occupied = new Set<number>();
      for (const e of dayEntries) {
        for (let k = 0; k < e.durationSlots; k++) occupied.add(e.slotIndex + k);
      }

      const blocksOut: Array<{ startTime: string; endTime: string; hours: number; slotIndices: number[] }> = [];
      let currentRun: TimingSlotDef[] = [];

      const flush = () => {
        if (currentRun.length >= minConsecutive) {
          blocksOut.push({
            startTime: currentRun[0].startTime,
            endTime: currentRun[currentRun.length - 1].endTime,
            hours: currentRun.length,
            slotIndices: currentRun.map((s) => s.index),
          });
        }
        currentRun = [];
      };

      for (const s of slots) {
        if (s.isBreak) {
          flush();
          continue;
        }
        if (afterLunchOnly && s.index <= lunchIndex) {
          flush();
          continue;
        }
        if (occupied.has(s.index)) {
          flush();
        } else {
          currentRun.push(s);
        }
      }
      flush();

      freeByDay.push({ day, busyHours: occupied.size, freeBlocks: blocksOut });
    }

    const lightestDay = [...freeByDay].sort((a, b) => a.busyHours - b.busyHours)[0] || null;
    res.json({ mode, timingGroup: groupName, lightestDay, freeByDay });
  } catch (err) {
    console.error('Free time finder error:', err);
    res.status(500).json({ error: 'Unable to calculate free time slots.' });
  }
});

function assertTimetableDeptScope(
  actor: AuthRequest['authUser'],
  targetDepartmentId: number | null | undefined
): string | null {
  if (!actor) return 'Authentication required.';
  if (actor.role === 'HOD' || actor.role === 'DEPT_ADMIN') {
    if (!actor.departmentId) return 'Your account is not assigned to a department.';
    if (!targetDepartmentId || Number(targetDepartmentId) !== actor.departmentId) {
      return 'Department Admins and HODs can only manage timetables for their own department.';
    }
  }
  return null;
}

router.post('/timetable/generate', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { sectionId, preserveLocked = true, commit = false, versionLabel, overrides } = req.body || {};
    const secId = Number(sectionId);
    const maps = await loadSchedulingMaps();
    const sec = maps.allSections.find((s) => s.id === secId);
    if (!sec) return res.status(404).json({ error: 'Section not found.' });
    const deptScopeErr = assertTimetableDeptScope(req.authUser, sec.departmentId);
    if (deptScopeErr) return res.status(403).json({ error: deptScopeErr });

    const timing = maps.allTimings.find((t) => t.groupName === sec.timingGroup) || maps.allTimings[0];
    const secSubjects = maps.allSubjects.filter(
      (s) => s.departmentId === sec.departmentId && s.semester === sec.semester
    );

    const [allEntries, existingAssignments, schedSettings] = await Promise.all([
      db.select().from(timetableEntries),
      db.select().from(facultyAssignments),
      getSchedulingBuildingSettings(),
    ]);

    const externalEntries = allEntries.filter((e) => e.sectionId !== sec.id);
    const lockedEntries = preserveLocked
      ? allEntries.filter((e) => e.sectionId === sec.id && e.isLocked)
      : [];

    const { globalSubjectIds, globalHours } = buildGlobalFacultyUsage(existingAssignments, allEntries, sec.id);
    const adminOverrides: AdminAllocationOverrideInput[] = Array.isArray(overrides)
      ? overrides
          .filter((o) => o && Number(o.subjectId) > 0 && Number(o.facultyId) > 0 && String(o.overrideReason || '').trim().length >= 5)
          .map((o) => ({
            subjectId: Number(o.subjectId),
            sectionId: sec.id,
            facultyId: Number(o.facultyId),
            overrideReason: String(o.overrideReason).trim(),
          }))
      : [];

    // Step 1: Strict Automatic Faculty Allocation (hard maxSubjects / maxWeeklyHours / maxDailyHours)
    const allocResult = allocateFacultyAutomatically({
      sectionId: sec.id,
      departmentId: sec.departmentId,
      labBatches: sec.labBatches || ['B1', 'B2'],
      subjects: secSubjects,
      faculty: maps.allFaculty,
      existingAssignments,
      existingGlobalHoursByFaculty: globalHours,
      existingGlobalSubjectIdsByFaculty: globalSubjectIds,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      adminOverrides,
    });

    const secDept = maps.deptMap.get(sec.departmentId);
    const overriddenFacIds = new Set<number>(
      allocResult.allocations.filter((a) => a.isOverride && a.assignedFacultyId).map((a) => a.assignedFacultyId!)
    );

    // Step 2: Constrained Heuristic Scheduling (hard weekly/daily limits, room type/capacity, block-aware)
    const genResult = generateConstrainedTimetable({
      section: {
        id: sec.id,
        departmentId: sec.departmentId,
        semester: sec.semester,
        name: sec.name,
        timingGroup: sec.timingGroup,
        studentCount: sec.studentCount,
        labBatches: sec.labBatches || ['B1', 'B2'],
        homeRoomId: sec.homeRoomId ?? null,
      },
      timingSlots: timing.slots as TimingSlotDef[],
      workingDays: (timing.workingDays as string[]) || ['MON', 'TUE', 'WED', 'THU', 'FRI'],
      saturdayEnabled: timing.saturdayEnabled ?? false,
      saturdayEndTime: timing.saturdayEndTime,
      subjects: secSubjects,
      faculty: maps.allFaculty,
      rooms: maps.allRooms,
      allocations: allocResult.allocations,
      lockedEntries,
      externalEntries,
      allSlotsByGroup: maps.slotsByGroup,
      allSectionGroupMap: maps.sectionGroupMap,
      allSectionSizeMap: maps.sectionSizeMap,
      allSectionBatchCountMap: maps.sectionBatchCountMap,
      homeBuilding: schedSettings.preferHomeBuilding ? secDept?.building || null : null,
      buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      overriddenFacultyIds: overriddenFacIds,
    });

    let publishedVersion = null;
    if (commit) {
      // HARD BLOCK: Time conflicts, break overlaps, room type/capacity mismatches can NEVER be overridden
      const hardNonOverridable = genResult.conflicts.filter(
        (c) => c.severity === 'ERROR' && !isWorkloadViolationCode(c.code)
      );
      if (hardNonOverridable.length > 0) {
        return res.status(409).json({
          error: `Cannot publish timetable: ${hardNonOverridable[0].message}`,
          conflicts: hardNonOverridable,
          overridable: false,
        });
      }

      const workloadErrors = genResult.conflicts.filter(
        (c) => c.severity === 'ERROR' && isWorkloadViolationCode(c.code)
      );
      if (workloadErrors.length > 0 && overriddenFacIds.size === 0 && String(req.body?.overrideReason || '').trim().length < 5) {
        return res.status(409).json({
          error: `Faculty limit exceeded: ${workloadErrors[0].message} Provide an admin override reason to proceed.`,
          conflicts: workloadErrors,
          requiresOverride: true,
        });
      }

      const prevEntries = allEntries.filter((e) => e.sectionId === sec.id);
      const prevVersions = await db
        .select()
        .from(timetableVersions)
        .where(eq(timetableVersions.sectionId, sec.id))
        .orderBy(desc(timetableVersions.versionNumber));
      const nextNum = (prevVersions[0]?.versionNumber ?? 0) + 1;

      const ver = await db.transaction(async (tx) => {
        // Persist section's faculty assignments atomically (preserving locked + saving audited overrides)
        await tx
          .delete(facultyAssignments)
          .where(and(eq(facultyAssignments.sectionId, sec.id), eq(facultyAssignments.isLocked, false)));
        for (const rec of allocResult.allocations) {
          if (rec.assignedFacultyId && !rec.isLocked) {
            await tx.insert(facultyAssignments).values({
              facultyId: rec.assignedFacultyId,
              subjectId: rec.subjectId,
              sectionId: sec.id,
              labBatch: rec.labBatch,
              assignedHours: rec.requiredHours,
              isLocked: Boolean(rec.isOverride),
              isOverride: Boolean(rec.isOverride),
              overrideReason: rec.overrideReason ?? null,
              assignedBy: req.authUser!.id,
            });
          }
        }

        const [createdVer] = await tx
          .insert(timetableVersions)
          .values({
            versionNumber: nextNum,
            label: versionLabel || `Auto-Generated v${nextNum} — Sem ${sec.semester}-${sec.name}`,
            departmentId: sec.departmentId,
            semester: sec.semester,
            sectionId: sec.id,
            status: 'PUBLISHED',
            qualityScore: genResult.qualityScore,
            summary: `Scheduled ${genResult.metrics.scheduledHours}/${genResult.metrics.totalRequiredHours} hrs with quality score ${genResult.qualityScore}/100.`,
            snapshot: prevEntries,
            createdBy: req.authUser!.id,
            publishedAt: new Date(),
          })
          .returning();

        await tx.delete(timetableEntries).where(eq(timetableEntries.sectionId, sec.id));
        if (genResult.entries.length > 0) {
          await tx.insert(timetableEntries).values(
            genResult.entries.map((e) => ({
              versionId: createdVer.id,
              departmentId: e.departmentId,
              semester: e.semester,
              sectionId: e.sectionId,
              labBatch: e.labBatch ?? null,
              dayOfWeek: e.dayOfWeek,
              slotIndex: e.slotIndex,
              startTime: e.startTime,
              endTime: e.endTime,
              durationSlots: e.durationSlots,
              entryType: e.entryType,
              subjectId: e.subjectId ?? null,
              facultyId: e.facultyId ?? null,
              roomId: e.roomId ?? null,
              title: e.title,
              isLocked: Boolean(e.isLocked),
              isCancelled: false,
              updatedBy: req.authUser!.id,
            }))
          );
        }
        return createdVer;
      });
      publishedVersion = ver;

      for (const rec of allocResult.allocations) {
        if (rec.assignedFacultyId && !rec.isLocked && rec.isOverride) {
          await writeAudit({
            actor: req.authUser,
            action: 'FACULTY_LIMIT_OVERRIDE',
            entityType: 'faculty_assignment',
            entityId: `${sec.id}:${rec.subjectId}`,
            afterState: {
              facultyId: rec.assignedFacultyId,
              facultyName: rec.assignedFacultyName,
              subjectCode: rec.subjectCode,
              sectionId: sec.id,
              overrideReason: rec.overrideReason,
            },
            summary: `Admin override during timetable generation: ${rec.assignedFacultyName} -> ${rec.subjectCode} (Sem ${sec.semester}-${sec.name}). Reason: ${rec.overrideReason}`,
          });
        }
      }

      const dept = maps.deptMap.get(sec.departmentId);
      await db.insert(notifications).values({
        targetDepartmentId: sec.departmentId,
        targetSectionId: sec.id,
        category: 'TIMETABLE_CHANGE',
        priority: 'HIGH',
        title: `New Timetable Published: ${dept?.code ?? ''} Sem ${sec.semester}-${sec.name}`,
        message: `Version ${nextNum} has been generated and published (${genResult.metrics.scheduledHours} weekly hrs, ${genResult.conflicts.length} conflicts).`,
        createdBy: req.authUser!.id,
      });

      await writeAudit({
        actor: req.authUser,
        action: 'PUBLISH_GENERATED_TIMETABLE',
        entityType: 'timetable_version',
        entityId: ver.id,
        summary: `Published auto-generated timetable v${nextNum} for ${dept?.code ?? ''} Sem ${sec.semester}-${sec.name}.`,
      });
    }

    const enrichedEntries = genResult.entries.map((e) => ({
      ...e,
      subjectCode: e.subjectId ? maps.subjectMap.get(e.subjectId)?.code ?? null : null,
      facultyName: e.facultyId ? maps.facultyMap.get(e.facultyId)?.fullName ?? 'TBA' : 'TBA',
      roomNumber: e.roomId ? maps.roomMap.get(e.roomId)?.roomNumber ?? 'TBA' : 'TBA',
    }));

    res.json({
      section: sec,
      allocations: allocResult.allocations,
      unassignedSubjects: allocResult.unassignedSubjects,
      workloadWarnings: allocResult.workloadWarnings,
      entries: enrichedEntries,
      unscheduled: genResult.unscheduled,
      conflicts: genResult.conflicts,
      qualityScore: genResult.qualityScore,
      metrics: genResult.metrics,
      publishedVersion,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
    });
  } catch (err) {
    console.error('Timetable generate error:', err);
    res.status(500).json({ error: 'Automatic timetable generation failed.' });
  }
});

router.post('/timetable/impact', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { entryId, proposed } = req.body || {};
    const [allEntries, existingAssignments, schedSettings] = await Promise.all([
      db.select().from(timetableEntries),
      db.select().from(facultyAssignments),
      getSchedulingBuildingSettings(),
    ]);
    const before = allEntries.find((e) => e.id === Number(entryId));
    if (!before) return res.status(404).json({ error: 'Timetable entry not found.' });

    const maps = await loadSchedulingMaps();
    const secGroup = maps.sectionGroupMap.get(before.sectionId) || 'B';
    const slots = maps.slotsByGroup.get(secGroup) || [];
    const targetSlot = slots.find((s) => s.index === Number(proposed.slotIndex ?? before.slotIndex));
    const dur = Number(proposed.durationSlots ?? before.durationSlots);
    const endSlot = slots.find((s) => s.index === (targetSlot?.index ?? before.slotIndex) + dur - 1);

    const after: SchedulerEntry = {
      ...before,
      dayOfWeek: proposed.dayOfWeek || before.dayOfWeek,
      slotIndex: targetSlot?.index ?? before.slotIndex,
      startTime: proposed.startTime || targetSlot?.startTime || before.startTime,
      endTime: proposed.endTime || endSlot?.endTime || targetSlot?.endTime || before.endTime,
      durationSlots: dur,
      entryType: proposed.entryType || before.entryType,
      labBatch: proposed.labBatch !== undefined ? proposed.labBatch || null : before.labBatch,
      facultyId: proposed.facultyId !== undefined ? (proposed.facultyId ? Number(proposed.facultyId) : null) : before.facultyId,
      roomId: proposed.roomId !== undefined ? (proposed.roomId ? Number(proposed.roomId) : null) : before.roomId,
      subjectId: proposed.subjectId !== undefined ? (proposed.subjectId ? Number(proposed.subjectId) : null) : before.subjectId,
      title: proposed.title || before.title,
      isCancelled: proposed.isCancelled !== undefined ? Boolean(proposed.isCancelled) : before.isCancelled,
    };

    const existingFacSubjs = new Map<number, Set<number>>();
    for (const a of existingAssignments) {
      if (!existingFacSubjs.has(a.facultyId)) existingFacSubjs.set(a.facultyId, new Set());
      existingFacSubjs.get(a.facultyId)!.add(a.subjectId);
    }

    const impact = analyzeTimetableImpact({
      beforeEntry: before,
      afterEntry: after,
      allEntries,
      slotsByGroup: maps.slotsByGroup,
      sectionGroupMap: maps.sectionGroupMap,
      sectionInfoMap: maps.sectionInfoMap,
      facultyMap: maps.facultyMap,
      roomMap: maps.roomMap,
      subjectMap: maps.subjectMap,
      existingFacultyAssignmentSubjects: existingFacSubjs,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
    });

    res.json({ before, after, impact });
  } catch (err) {
    console.error('Impact analysis error:', err);
    res.status(500).json({ error: 'Unable to calculate change impact.' });
  }
});

router.post('/timetable/entries', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const b = req.body || {};
    const maps = await loadSchedulingMaps();
    const sec = maps.allSections.find((s) => s.id === Number(b.sectionId));
    if (!sec) return res.status(400).json({ error: 'Valid section is required.' });
    const deptScopeErr = assertTimetableDeptScope(req.authUser, sec.departmentId);
    if (deptScopeErr) return res.status(403).json({ error: deptScopeErr });
    const slots = maps.slotsByGroup.get(sec.timingGroup) || [];
    const slot = slots.find((s) => s.index === Number(b.slotIndex));
    if (!slot) return res.status(400).json({ error: 'Invalid timing slot.' });
    if (slot.isBreak) return res.status(400).json({ error: `Cannot schedule during ${slot.label}.` });

    const dur = Math.max(1, Math.floor(Number(b.durationSlots) || 1));
    const endSlot = slots.find((s) => s.index === slot.index + dur - 1);
    if (!endSlot) {
      return res.status(400).json({
        error: `Duration of ${dur} slot(s) starting at ${slot.label} extends beyond the configured teaching day.`,
      });
    }

    const candidate: SchedulerEntry = {
      departmentId: sec.departmentId,
      semester: sec.semester,
      sectionId: sec.id,
      labBatch: b.labBatch || null,
      dayOfWeek: String(b.dayOfWeek || 'MON').toUpperCase(),
      slotIndex: slot.index,
      startTime: slot.startTime,
      endTime: endSlot.endTime,
      durationSlots: dur,
      entryType: String(b.entryType || 'LECTURE').toUpperCase(),
      subjectId: b.subjectId ? Number(b.subjectId) : null,
      facultyId: b.facultyId ? Number(b.facultyId) : null,
      roomId: b.roomId ? Number(b.roomId) : null,
      title: String(b.title || 'Scheduled Session').trim(),
      isLocked: Boolean(b.isLocked),
      isCancelled: false,
      specificDate: b.specificDate || null,
    };

    const [allEntries, existingAssignments, allExams, allEvents, schedSettings] = await Promise.all([
      db.select().from(timetableEntries),
      db.select().from(facultyAssignments),
      db.select().from(examSchedules),
      db.select().from(events),
      getSchedulingBuildingSettings(),
    ]);

    const existingFacSubjs = new Map<number, Set<number>>();
    for (const a of existingAssignments) {
      if (!existingFacSubjs.has(a.facultyId)) existingFacSubjs.set(a.facultyId, new Set());
      existingFacSubjs.get(a.facultyId)!.add(a.subjectId);
    }

    const validation = validateTimetablePlacement({
      candidate,
      allEntries,
      slotsByGroup: maps.slotsByGroup,
      sectionGroupMap: maps.sectionGroupMap,
      facultyMap: maps.facultyMap,
      roomMap: maps.roomMap,
      sectionSizeMap: maps.sectionSizeMap,
      sectionBatchCountMap: maps.sectionBatchCountMap,
      sectionLabelMap: maps.sectionLabelMap,
      subjectMap: maps.subjectMap,
      existingFacultyAssignmentSubjects: existingFacSubjs,
      datedExams: allExams,
      datedEvents: allEvents,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
    });

    // HARD BLOCK: Time conflicts, room type mismatch, room capacity, and break overlap can NEVER be overridden
    if (validation.hardConflicts.length > 0) {
      return res.status(409).json({
        error: validation.hardConflicts[0].message,
        hardConflicts: validation.hardConflicts,
        conflicts: validation.allConflicts,
        overridable: false,
      });
    }

    // Workload limits (maxSubjects / maxWeeklyHours / maxDailyHours) require documented admin override
    const overrideReason = typeof b.overrideReason === 'string' ? b.overrideReason.trim() : '';
    if (validation.workloadViolations.length > 0 && overrideReason.length < 5) {
      return res.status(409).json({
        error: `${validation.workloadViolations[0].message} Provide an admin override reason (min 5 characters) to exceed faculty limits.`,
        workloadViolations: validation.workloadViolations,
        conflicts: validation.allConflicts,
        requiresOverride: true,
      });
    }

    const [created] = await db
      .insert(timetableEntries)
      .values({
        departmentId: candidate.departmentId,
        semester: candidate.semester,
        sectionId: candidate.sectionId,
        labBatch: candidate.labBatch ?? null,
        dayOfWeek: candidate.dayOfWeek,
        slotIndex: candidate.slotIndex,
        startTime: candidate.startTime,
        endTime: candidate.endTime,
        durationSlots: candidate.durationSlots,
        entryType: candidate.entryType,
        subjectId: candidate.subjectId ?? null,
        facultyId: candidate.facultyId ?? null,
        roomId: candidate.roomId ?? null,
        title: candidate.title,
        notes: b.notes || (validation.workloadViolations.length > 0 ? `Admin Override: ${overrideReason}` : null),
        isLocked: Boolean(candidate.isLocked),
        specificDate: candidate.specificDate ?? null,
        updatedBy: req.authUser!.id,
      })
      .returning();

    if (validation.workloadViolations.length > 0) {
      if (candidate.facultyId && candidate.subjectId) {
        const existingAssign = existingAssignments.find(
          (a) => a.sectionId === candidate.sectionId && a.subjectId === candidate.subjectId && a.facultyId === candidate.facultyId
        );
        if (existingAssign) {
          await db
            .update(facultyAssignments)
            .set({ isOverride: true, overrideReason })
            .where(eq(facultyAssignments.id, existingAssign.id));
        } else {
          await db.insert(facultyAssignments).values({
            facultyId: candidate.facultyId,
            subjectId: candidate.subjectId,
            sectionId: candidate.sectionId,
            labBatch: candidate.labBatch ?? null,
            assignedHours: candidate.durationSlots,
            isLocked: true,
            isOverride: true,
            overrideReason,
            assignedBy: req.authUser!.id,
          });
        }
      }
      await writeAudit({
        actor: req.authUser,
        action: 'TIMETABLE_WORKLOAD_OVERRIDE',
        entityType: 'timetable_entry',
        entityId: created.id,
        afterState: {
          entryId: created.id,
          violations: validation.workloadViolations,
          overrideReason,
        },
        summary: `Admin workload override on new slot "${created.title}" (${created.dayOfWeek} ${created.startTime}): ${validation.workloadViolations.map((v) => v.message).join('; ')} Reason: ${overrideReason}`,
      });
    }

    await writeAudit({
      actor: req.authUser,
      action: 'CREATE_TIMETABLE_ENTRY',
      entityType: 'timetable_entry',
      entityId: created.id,
      afterState: created as unknown as Record<string, unknown>,
      summary: `Added "${created.title}" on ${created.dayOfWeek} ${created.startTime}–${created.endTime}.`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create entry error:', err);
    res.status(500).json({ error: 'Failed to create timetable slot.' });
  }
});

router.put('/timetable/entries/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [allEntries, existingAssignments, allExams, allEvents, schedSettings] = await Promise.all([
      db.select().from(timetableEntries),
      db.select().from(facultyAssignments),
      db.select().from(examSchedules),
      db.select().from(events),
      getSchedulingBuildingSettings(),
    ]);
    const before = allEntries.find((e) => e.id === id);
    if (!before) return res.status(404).json({ error: 'Timetable entry not found.' });
    const deptScopeErr = assertTimetableDeptScope(req.authUser, before.departmentId);
    if (deptScopeErr) return res.status(403).json({ error: deptScopeErr });

    const maps = await loadSchedulingMaps();
    const secGroup = maps.sectionGroupMap.get(before.sectionId) || 'B';
    const slots = maps.slotsByGroup.get(secGroup) || [];
    const b = req.body || {};

    const nextSlotIdx = b.slotIndex !== undefined ? Number(b.slotIndex) : before.slotIndex;
    const targetSlot = slots.find((s) => s.index === nextSlotIdx);
    if (!targetSlot) {
      return res.status(400).json({ error: 'Invalid timing slot index.' });
    }
    if (targetSlot.isBreak) {
      return res.status(400).json({ error: `Cannot move class into ${targetSlot.label} (${targetSlot.startTime}–${targetSlot.endTime}).` });
    }
    const dur = b.durationSlots !== undefined ? Math.max(1, Math.floor(Number(b.durationSlots))) : before.durationSlots;
    const endSlot = slots.find((s) => s.index === nextSlotIdx + dur - 1);
    if (!endSlot) {
      return res.status(400).json({
        error: `Duration of ${dur} slot(s) starting at ${targetSlot.label} extends beyond the configured teaching day.`,
      });
    }

    const afterDraft: SchedulerEntry = {
      ...before,
      dayOfWeek: b.dayOfWeek ? String(b.dayOfWeek).toUpperCase() : before.dayOfWeek,
      slotIndex: nextSlotIdx,
      startTime: targetSlot?.startTime || before.startTime,
      endTime: endSlot?.endTime || before.endTime,
      durationSlots: dur,
      entryType: b.entryType ? String(b.entryType).toUpperCase() : before.entryType,
      labBatch: b.labBatch !== undefined ? b.labBatch || null : before.labBatch,
      subjectId: b.subjectId !== undefined ? (b.subjectId ? Number(b.subjectId) : null) : before.subjectId,
      facultyId: b.facultyId !== undefined ? (b.facultyId ? Number(b.facultyId) : null) : before.facultyId,
      roomId: b.roomId !== undefined ? (b.roomId ? Number(b.roomId) : null) : before.roomId,
      title: b.title !== undefined ? String(b.title).trim() : before.title,
      isLocked: b.isLocked !== undefined ? Boolean(b.isLocked) : before.isLocked,
      isCancelled: b.isCancelled !== undefined ? Boolean(b.isCancelled) : before.isCancelled,
    };

    const existingFacSubjs = new Map<number, Set<number>>();
    for (const a of existingAssignments) {
      if (!existingFacSubjs.has(a.facultyId)) existingFacSubjs.set(a.facultyId, new Set());
      existingFacSubjs.get(a.facultyId)!.add(a.subjectId);
    }

    const validation = afterDraft.isCancelled
      ? { hardConflicts: [], workloadViolations: [], warnings: [], allConflicts: [] }
      : validateTimetablePlacement({
          candidate: afterDraft,
          allEntries,
          slotsByGroup: maps.slotsByGroup,
          sectionGroupMap: maps.sectionGroupMap,
          facultyMap: maps.facultyMap,
          roomMap: maps.roomMap,
          sectionSizeMap: maps.sectionSizeMap,
          sectionBatchCountMap: maps.sectionBatchCountMap,
          sectionLabelMap: maps.sectionLabelMap,
          subjectMap: maps.subjectMap,
          existingFacultyAssignmentSubjects: existingFacSubjs,
          datedExams: allExams,
          datedEvents: allEvents,
          defaultMaxSubjects: schedSettings.defaultMaxSubjects,
          buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
        });

    const impact = analyzeTimetableImpact({
      beforeEntry: before,
      afterEntry: afterDraft,
      allEntries,
      slotsByGroup: maps.slotsByGroup,
      sectionGroupMap: maps.sectionGroupMap,
      sectionInfoMap: maps.sectionInfoMap,
      facultyMap: maps.facultyMap,
      roomMap: maps.roomMap,
      subjectMap: maps.subjectMap,
      existingFacultyAssignmentSubjects: existingFacSubjs,
      defaultMaxSubjects: schedSettings.defaultMaxSubjects,
      buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
    });

    // HARD BLOCK: Time conflicts (faculty/room/section), break overlaps, room type/capacity mismatches can NEVER be overridden
    if (validation.hardConflicts.length > 0) {
      return res.status(409).json({
        error: validation.hardConflicts[0].message,
        hardConflicts: validation.hardConflicts,
        impact,
        overridable: false,
      });
    }

    // Workload limits (maxSubjects / maxWeeklyHours / maxDailyHours) can ONLY be overridden by an admin with a documented reason
    const overrideReason = typeof b.overrideReason === 'string' ? b.overrideReason.trim() : '';
    if (validation.workloadViolations.length > 0 && overrideReason.length < 5) {
      return res.status(409).json({
        error: `${validation.workloadViolations[0].message} Provide an admin override reason (min 5 characters) to save.`,
        workloadViolations: validation.workloadViolations,
        impact,
        requiresOverride: true,
      });
    }

    const [updated] = await db
      .update(timetableEntries)
      .set({
        dayOfWeek: afterDraft.dayOfWeek,
        slotIndex: afterDraft.slotIndex,
        startTime: afterDraft.startTime,
        endTime: afterDraft.endTime,
        durationSlots: afterDraft.durationSlots,
        entryType: afterDraft.entryType,
        labBatch: afterDraft.labBatch ?? null,
        subjectId: afterDraft.subjectId ?? null,
        facultyId: afterDraft.facultyId ?? null,
        roomId: afterDraft.roomId ?? null,
        title: afterDraft.title,
        isLocked: Boolean(afterDraft.isLocked),
        isCancelled: Boolean(afterDraft.isCancelled),
        substitutionReason: b.substitutionReason ?? before.substitutionReason,
        notes: b.notes ?? before.notes,
        updatedBy: req.authUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(timetableEntries.id, id))
      .returning();

    if (validation.workloadViolations.length > 0) {
      if (updated.facultyId && updated.subjectId) {
        const existingAssign = existingAssignments.find(
          (a) => a.sectionId === updated.sectionId && a.subjectId === updated.subjectId && a.facultyId === updated.facultyId
        );
        if (existingAssign) {
          await db
            .update(facultyAssignments)
            .set({ isOverride: true, overrideReason })
            .where(eq(facultyAssignments.id, existingAssign.id));
        } else {
          await db.insert(facultyAssignments).values({
            facultyId: updated.facultyId,
            subjectId: updated.subjectId,
            sectionId: updated.sectionId,
            labBatch: updated.labBatch ?? null,
            assignedHours: updated.durationSlots,
            isLocked: true,
            isOverride: true,
            overrideReason,
            assignedBy: req.authUser!.id,
          });
        }
      }
      await writeAudit({
        actor: req.authUser,
        action: 'TIMETABLE_WORKLOAD_OVERRIDE',
        entityType: 'timetable_entry',
        entityId: updated.id,
        beforeState: before as unknown as Record<string, unknown>,
        afterState: { entryId: updated.id, violations: validation.workloadViolations, overrideReason },
        summary: `Admin workload override editing "${updated.title}" (${updated.dayOfWeek} ${updated.startTime}): ${validation.workloadViolations.map((v) => v.message).join('; ')} Reason: ${overrideReason}`,
      });
    }

    const meaningfulChange =
      before.dayOfWeek !== updated.dayOfWeek ||
      before.slotIndex !== updated.slotIndex ||
      before.roomId !== updated.roomId ||
      before.facultyId !== updated.facultyId ||
      before.isCancelled !== updated.isCancelled;

    if (meaningfulChange) {
      await db.insert(notifications).values({
        targetDepartmentId: updated.departmentId,
        targetSectionId: updated.sectionId,
        category: updated.isCancelled ? 'CANCELLATION' : before.roomId !== updated.roomId ? 'ROOM_CHANGE' : 'TIMETABLE_CHANGE',
        priority: 'HIGH',
        title: updated.isCancelled ? `Class Cancelled: ${updated.title}` : `Timetable Updated: ${updated.title}`,
        message: b.changeReason ? `${impact.summary} Reason: ${b.changeReason}` : impact.summary,
        createdBy: req.authUser!.id,
      });
    }

    await writeAudit({
      actor: req.authUser,
      action: 'UPDATE_TIMETABLE_ENTRY',
      entityType: 'timetable_entry',
      entityId: updated.id,
      beforeState: before as unknown as Record<string, unknown>,
      afterState: updated as unknown as Record<string, unknown>,
      summary: b.changeReason ? `${impact.summary} (${b.changeReason})` : impact.summary,
    });

    res.json({ entry: updated, impact });
  } catch (err) {
    console.error('Update timetable entry error:', err);
    res.status(500).json({ error: 'Failed to update timetable slot.' });
  }
});

router.delete('/timetable/entries/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(timetableEntries).where(eq(timetableEntries.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Entry not found.' });
    const deptScopeErr = assertTimetableDeptScope(req.authUser, existing.departmentId);
    if (deptScopeErr) return res.status(403).json({ error: deptScopeErr });
    if (existing.isLocked) {
      return res.status(400).json({ error: 'Unlock this slot before deleting it.' });
    }
    await db.delete(timetableEntries).where(eq(timetableEntries.id, id));
    await writeAudit({
      actor: req.authUser,
      action: 'DELETE_TIMETABLE_ENTRY',
      entityType: 'timetable_entry',
      entityId: id,
      beforeState: existing as unknown as Record<string, unknown>,
      summary: `Removed "${existing.title}" from ${existing.dayOfWeek} ${existing.startTime}.`,
    });
    res.json({ deleted: true });
  } catch (err) {
    console.error('Delete timetable entry error:', err);
    res.status(500).json({ error: 'Failed to remove timetable slot.' });
  }
});

router.get('/timetable/versions', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const rows = await db.select().from(timetableVersions).orderBy(desc(timetableVersions.createdAt)).limit(25);
    res.json(rows);
  } catch (err) {
    console.error('Versions error:', err);
    res.status(500).json({ error: 'Unable to fetch timetable version history.' });
  }
});

router.post('/timetable/versions/:id/rollback', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [ver] = await db.select().from(timetableVersions).where(eq(timetableVersions.id, id)).limit(1);
    if (!ver || !ver.sectionId || !Array.isArray(ver.snapshot) || ver.snapshot.length === 0) {
      return res.status(400).json({ error: 'No previous snapshot is stored for this version to roll back.' });
    }
    const deptScopeErr = assertTimetableDeptScope(req.authUser, ver.departmentId);
    if (deptScopeErr) return res.status(403).json({ error: deptScopeErr });

    const restored = ver.snapshot as Array<Record<string, unknown>>;
    await db.transaction(async (tx) => {
      await tx.delete(timetableEntries).where(eq(timetableEntries.sectionId, ver.sectionId!));
      await tx.insert(timetableEntries).values(
        restored.map((item) => ({
          departmentId: Number(item.departmentId),
          semester: Number(item.semester),
          sectionId: Number(item.sectionId),
          labBatch: (item.labBatch as string) || null,
          dayOfWeek: String(item.dayOfWeek),
          slotIndex: Number(item.slotIndex),
          startTime: String(item.startTime),
          endTime: String(item.endTime),
          durationSlots: Number(item.durationSlots) || 1,
          entryType: String(item.entryType || 'LECTURE'),
          subjectId: item.subjectId ? Number(item.subjectId) : null,
          facultyId: item.facultyId ? Number(item.facultyId) : null,
          roomId: item.roomId ? Number(item.roomId) : null,
          title: String(item.title || 'Restored Class'),
          notes: typeof item.notes === 'string' ? item.notes : null,
          substitutionReason: typeof item.substitutionReason === 'string' ? item.substitutionReason : null,
          specificDate: typeof item.specificDate === 'string' ? item.specificDate : null,
          isLocked: Boolean(item.isLocked),
          isCancelled: Boolean(item.isCancelled),
          updatedBy: req.authUser!.id,
        }))
      );
      await tx.update(timetableVersions).set({ status: 'ROLLED_BACK' }).where(eq(timetableVersions.id, id));
    });
    await writeAudit({
      actor: req.authUser,
      action: 'ROLLBACK_TIMETABLE',
      entityType: 'timetable_version',
      entityId: id,
      summary: `Rolled back timetable version v${ver.versionNumber} (${ver.label}).`,
    });

    res.json({ rolledBack: true, restoredCount: restored.length });
  } catch (err) {
    console.error('Rollback error:', err);
    res.status(500).json({ error: 'Rollback failed.' });
  }
});

router.get('/timetable/export.ics', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    if (u.role === 'NON_FACULTY') {
      return res.status(403).json({ error: 'Non-faculty accounts do not have an academic class timetable export.' });
    }

    const [maps, allEntries, allAssignments, allOverridesRaw, allBlocks] = await Promise.all([
      loadSchedulingMaps(),
      db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      db.select().from(facultyAssignments),
      db.select().from(calendarDayOverrides),
      db.select().from(academicCalendarBlocks),
    ]);

    const isStudentOrCr = u.role === 'STUDENT' || u.role === 'CR';
    const isFaculty = u.role === 'FACULTY';
    const myFac = isFaculty
      ? maps.allFaculty.find(
          (f) => (f.userId && f.userId === u.id) || f.email.toLowerCase() === u.email.toLowerCase()
        )
      : null;

    const taughtSectionIds = isFaculty
      ? getFacultyTaughtSectionIds({
          facultyId: myFac?.id ?? null,
          allEntries,
          allAssignments,
          allSections: maps.allSections,
        })
      : new Set<number>();

    // Strictly ignore sectionId for STUDENT/CR and force own section + own labBatch
    const requestedSectionId = isStudentOrCr
      ? u.sectionId
      : req.query.sectionId
      ? Number(req.query.sectionId)
      : isFaculty
      ? null
      : u.sectionId || maps.allSections[0]?.id || null;

    const scoped = scopeTimetableEntriesForUser({
      actor: u,
      allEntries,
      query: {
        sectionId: requestedSectionId,
        facultyId: isFaculty && myFac && !requestedSectionId ? myFac.id : null,
      },
      myFacultyId: myFac?.id ?? null,
      taughtSectionIds,
    });

    if (scoped.forbiddenReason) {
      return res.status(403).json({ error: scoped.forbiddenReason });
    }

    const overrides: CalendarDayOverrideRecord[] = allOverridesRaw.map((o) => ({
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

    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const startDateIso =
      typeof req.query.startDate === 'string' && isValidIsoDate(req.query.startDate)
        ? req.query.startDate.trim()
        : toIsoDateLocal(monday);
    const endDateIso =
      typeof req.query.endDate === 'string' && isValidIsoDate(req.query.endDate)
        ? req.query.endDate.trim()
        : addDaysIso(startDateIso, 111); // 16 weeks

    const icsEntries = scoped.entries.map((e) => ({
      id: e.id,
      dayOfWeek: e.dayOfWeek,
      startTime: e.startTime,
      endTime: e.endTime,
      title: e.title,
      entryType: e.entryType,
      roomNumber: e.roomId ? maps.roomMap.get(e.roomId)?.roomNumber ?? 'VVCE' : 'VVCE',
      facultyName: e.facultyId ? maps.facultyMap.get(e.facultyId)?.fullName ?? '' : '',
      semester: e.semester,
      departmentId: e.departmentId,
      specificDate: e.specificDate ?? null,
    }));

    const icsBody = buildTimetableIcs({
      entries: icsEntries,
      startDateIso,
      endDateIso,
      overrides,
      blocks: allBlocks,
      calendarName: 'VVCE SmartCampus Timetable',
    });

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="vvce-smartcampus-timetable.ics"');
    res.send(icsBody);
  } catch (err) {
    console.error('ICS export error:', err);
    res.status(500).json({ error: 'Unable to export calendar file.' });
  }
});

// ============================================================================
// 5. CAMPUS EVENTS, HACKATHONS, SPORTS, WORKSHOPS & ACADEMIC CALENDAR
// ============================================================================

router.get('/events', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { category, search, departmentId, venueBlock, eventDate, semester, sectionId, scope, includeArchived } = req.query;
    const [allEvents, allRegs, allDepts, allUsers, allAttachments] = await Promise.all([
      db.select().from(events).orderBy(events.eventDate, events.startTime),
      db.select().from(eventRegistrations),
      db.select().from(departments),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
      db.select().from(eventAttachments),
    ]);

    const myRegMap = new Map(
      allRegs.filter((r) => r.userId === actor.id).map((r) => [r.eventId, r])
    );
    const regCounts = new Map<number, number>();
    for (const r of allRegs) {
      if (r.registered) {
        regCounts.set(r.eventId, (regCounts.get(r.eventId) || 0) + 1);
      }
    }
    const attachmentsByEvent = new Map<number, Array<{
      id: number;
      eventId: number;
      attachmentUid: string;
      kind: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      createdAt: string;
    }>>();
    for (const att of allAttachments) {
      const list = attachmentsByEvent.get(att.eventId) || [];
      list.push({
        id: att.id,
        eventId: att.eventId,
        attachmentUid: att.attachmentUid,
        kind: att.kind,
        fileName: att.fileName,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        createdAt: att.createdAt.toISOString(),
      });
      attachmentsByEvent.set(att.eventId, list);
    }

    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const userMap = new Map(allUsers.map((u) => [u.id, u.fullName]));

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isStaff = STAFF_ROLES.includes(actor.role);

    const isBasicFac = isBasicUnverifiedFaculty(actor);

    let filtered = allEvents.filter((e) => {
      if (scope === 'mine') return isBasicFac ? false : e.createdBy === actor.id;
      if (scope === 'upcoming') {
        if (['ARCHIVED', 'COMPLETED', 'PENDING_APPROVAL', 'REJECTED'].includes(e.status)) return false;
      }
      if (includeArchived === 'false' && e.status === 'ARCHIVED') return false;
      if (isAdmin) return true;
      if (isBasicFac) {
        if (e.category === 'EXAM') return false;
        return !['PENDING_APPROVAL', 'REJECTED'].includes(e.status);
      }
      if (isStaff && e.createdBy === actor.id) return true;
      // Students & CR only see EXAM events belonging to their own department and semester
      if ((actor.role === 'STUDENT' || actor.role === 'CR') && e.category === 'EXAM') {
        if (!actor.departmentId || !actor.semester) return false;
        if (e.departmentId && e.departmentId !== actor.departmentId) return false;
        if (e.semester && e.semester !== actor.semester) return false;
      }
      if (actor.role === 'NON_FACULTY' && e.category === 'EXAM') return false;
      // Students & non-creators only see published/active/completed/archived/cancelled events (never pending approval or rejected)
      return !['PENDING_APPROVAL', 'REJECTED'].includes(e.status);
    });

    if (category && category !== 'ALL') {
      filtered = filtered.filter((e) => e.category === String(category).toUpperCase());
    }
    if (departmentId) {
      filtered = filtered.filter((e) => e.departmentId === Number(departmentId));
    }
    if (venueBlock && venueBlock !== 'ALL') {
      const targetBlock = String(venueBlock).toLowerCase();
      filtered = filtered.filter((e) => (e.venueBlock || '').toLowerCase() === targetBlock);
    }
    if (eventDate) {
      filtered = filtered.filter((e) => e.eventDate === String(eventDate));
    }
    if (semester) {
      filtered = filtered.filter((e) => e.semester === Number(semester));
    }
    if (sectionId) {
      filtered = filtered.filter((e) => e.sectionId === Number(sectionId));
    }
    if (search) {
      const q = String(search).toLowerCase();
      filtered = filtered.filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q) ||
          e.organizer.toLowerCase().includes(q) ||
          e.venue.toLowerCase().includes(q) ||
          (e.venueBlock || '').toLowerCase().includes(q)
      );
    }

    res.json(
      filtered.map((e) => {
        const orgDept = e.departmentId ? deptMap.get(e.departmentId) : null;
        return {
          ...e,
          departmentCode: orgDept?.code ?? 'ALL',
          departmentName: orgDept?.name ?? 'College-Wide',
          createdByName: e.createdBy ? userMap.get(e.createdBy) ?? 'VVCE Faculty' : 'VVCE Administration',
          registrationCount: regCounts.get(e.id) || 0,
          isRegistered: Boolean(myRegMap.get(e.id)?.registered),
          isSaved: Boolean(myRegMap.get(e.id)?.saved),
          attachments: attachmentsByEvent.get(e.id) || [],
        };
      })
    );
  } catch (err) {
    console.error('Events fetch error:', err);
    res.status(500).json({ error: 'Unable to load campus events.' });
  }
});

router.post('/events', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const b = req.body || {};
    if (!b.title?.trim() || !b.eventDate || !b.venue?.trim()) {
      return res.status(400).json({ error: 'Event title, date, and venue are required.' });
    }
    if (b.startTime && b.endTime && String(b.endTime) <= String(b.startTime)) {
      return res.status(400).json({ error: 'Event end time must be after start time.' });
    }

    const audience = String(b.targetAudience || (b.departmentId ? 'DEPARTMENT' : 'COLLEGE_WIDE')).toUpperCase();
    const needsApproval = actor.role === 'FACULTY' && audience === 'COLLEGE_WIDE';
    const initialStatus = needsApproval ? 'PENDING_APPROVAL' : 'UPCOMING';
    const deptId = b.departmentId ? Number(b.departmentId) : actor.role === 'FACULTY' && audience !== 'COLLEGE_WIDE' ? actor.departmentId : null;
    const sectionId = b.sectionId ? Number(b.sectionId) : null;
    const evStart = String(b.startTime || '10:00');
    const evEnd = String(b.endTime || '12:00');
    const evVenue = b.venue.trim();

    // Hard venue/room clash check against overlapping exams, events, approved room bookings, and effective-day timetable classes
    const [allRooms, existingEvents, existingExams, approvedBookings, dayOverridesRaw, calBlocks, activeTtEntries] =
      await Promise.all([
        db.select().from(rooms),
        db.select().from(events).where(eq(events.eventDate, b.eventDate)),
        db.select().from(examSchedules).where(eq(examSchedules.examDate, b.eventDate)),
        db.select().from(roomBookings).where(and(eq(roomBookings.bookingDate, b.eventDate), eq(roomBookings.status, 'APPROVED'))),
        db.select().from(calendarDayOverrides).where(eq(calendarDayOverrides.date, b.eventDate)),
        db.select().from(academicCalendarBlocks),
        db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
      ]);
    const matchedRoom = allRooms.find(
      (r) => r.roomNumber.toLowerCase() === evVenue.toLowerCase() || evVenue.toLowerCase().includes(r.roomNumber.toLowerCase())
    );
    for (const ex of existingExams) {
      if (ex.status === 'CANCELLED' || !timesOverlapMinutes(evStart, evEnd, ex.startTime, ex.endTime)) continue;
      const usedRoomIds = new Set<number>([
        ...(ex.roomId ? [ex.roomId] : []),
        ...((ex.seatAllocations as Array<{ roomId?: number }>) || []).map((s) => Number(s.roomId)).filter(Boolean),
      ]);
      if (matchedRoom && usedRoomIds.has(matchedRoom.id)) {
        return res.status(409).json({
          error: `Venue clash: ${matchedRoom.roomNumber} is allocated to exam "${ex.title}" on ${b.eventDate} (${ex.startTime}–${ex.endTime}).`,
        });
      }
    }
    for (const otherEv of existingEvents) {
      if (otherEv.status === 'CANCELLED' || otherEv.status === 'REJECTED') continue;
      if (!timesOverlapMinutes(evStart, evEnd, otherEv.startTime, otherEv.endTime)) continue;
      const sameVenue =
        otherEv.venue.trim().toLowerCase() === evVenue.toLowerCase() ||
        (matchedRoom && otherEv.venue.toLowerCase().includes(matchedRoom.roomNumber.toLowerCase()));
      if (sameVenue) {
        return res.status(409).json({
          error: `Venue clash: "${evVenue}" is already booked for event "${otherEv.title}" on ${b.eventDate} (${otherEv.startTime}–${otherEv.endTime}).`,
        });
      }
    }
    if (matchedRoom) {
      const clashBooking = approvedBookings.find(
        (bk) => bk.roomId === matchedRoom.id && timesOverlapMinutes(evStart, evEnd, bk.startTime, bk.endTime)
      );
      if (clashBooking) {
        return res.status(409).json({
          error: `Venue clash: ${matchedRoom.roomNumber} has an approved room booking "${clashBooking.title}" on ${b.eventDate} (${clashBooking.startTime}–${clashBooking.endTime}).`,
        });
      }
      // Check effective-day timetable occupancy for the matched room (honours holidays & substituted Saturdays)
      const normalizedOverrides: CalendarDayOverrideRecord[] = dayOverridesRaw.map((o) => ({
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
      const ttClash = activeTtEntries.find((tt) => {
        if (tt.roomId !== matchedRoom.id) return false;
        if (tt.specificDate) {
          return tt.specificDate === b.eventDate && timesOverlapMinutes(evStart, evEnd, tt.startTime, tt.endTime);
        }
        const eff = resolveEffectiveDay(
          b.eventDate,
          { semester: tt.semester, departmentId: tt.departmentId },
          normalizedOverrides,
          calBlocks
        );
        return (
          eff.isWorking &&
          eff.effectiveDay === tt.dayOfWeek &&
          timesOverlapMinutes(evStart, evEnd, tt.startTime, tt.endTime)
        );
      });
      if (ttClash && !b.overrideTimetableClash) {
        return res.status(409).json({
          error: `Venue clash: ${matchedRoom.roomNumber} has a scheduled class "${ttClash.title}" on ${b.eventDate} (${ttClash.startTime}–${ttClash.endTime}).`,
        });
      }
    }

    const [created] = await db
      .insert(events)
      .values({
        title: b.title.trim(),
        description: String(b.description || '').trim() || 'Official VVCE Campus Event.',
        organizer: String(b.organizer || actor.fullName || 'VVCE Mysuru').trim(),
        category: String(b.category || 'WORKSHOP').toUpperCase(),
        eventDate: b.eventDate,
        startTime: evStart,
        endTime: evEnd,
        venue: evVenue,
        venueBlock: typeof b.venueBlock === 'string' ? b.venueBlock.trim() : '',
        venueRoomNumber: typeof b.venueRoomNumber === 'string' ? b.venueRoomNumber.trim() : '',
        registrationDeadline: b.registrationDeadline || null,
        registrationUrl: sanitizeUrl(b.registrationUrl),
        howToApply: typeof b.howToApply === 'string' ? b.howToApply.trim() || null : null,
        eligibility: b.eligibility || (sectionId ? `Section Target` : deptId ? 'Department Students' : 'All VVCE Students'),
        targetAudience: audience,
        departmentId: deptId,
        semester: b.semester ? Number(b.semester) : null,
        sectionId,
        bannerUrl: sanitizeImageSource(b.bannerUrl),
        contactInfo: b.contactInfo || actor.email,
        status: initialStatus,
        isFeatured: ADMIN_ROLES.includes(actor.role) ? Boolean(b.isFeatured) : false,
        showOnTimetable: b.showOnTimetable !== false,
        isDemo: false,
        createdBy: actor.id,
      })
      .returning();

    if (needsApproval) {
      // Notify Admins / Dean that a college-wide faculty event requires approval
      const reviewers = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(eq(users.active, true));
      const adminReviewers = reviewers.filter((r) => TOP_ADMIN_ROLES.includes(r.role as UserRole));
      for (const rev of adminReviewers.slice(0, 4)) {
        await db.insert(notifications).values({
          userId: rev.id,
          category: 'EVENT',
          priority: 'HIGH',
          title: `Event Approval Requested: ${created.title}`,
          message: `${actor.fullName} submitted a College-Wide ${created.category.replace(/_/g, ' ')} event for ${created.eventDate} at ${created.venue}. Open Event Management to review.`,
          metadata: { eventId: created.id, actionView: 'events' },
          createdBy: actor.id,
        });
      }
    } else {
      // Targeted audience notification only
      await db.insert(notifications).values({
        targetDepartmentId: created.departmentId,
        targetSectionId: sectionId,
        category:
          created.category === 'HACKATHON'
            ? 'HACKATHON'
            : created.category === 'WORKSHOP'
            ? 'WORKSHOP'
            : created.category === 'SPORTS'
            ? 'SPORTS'
            : 'EVENT',
        priority: 'NORMAL',
        title: `New Campus Event: ${created.title}`,
        message: `${created.organizer} · ${created.eventDate} (${created.startTime}–${created.endTime}) · ${created.venue}`,
        metadata: { eventId: created.id, actionView: 'events' },
        createdBy: actor.id,
      });
    }

    await writeAudit({
      actor,
      action: needsApproval ? 'SUBMIT_EVENT_APPROVAL' : 'PUBLISH_EVENT',
      entityType: 'event',
      entityId: created.id,
      summary: `${needsApproval ? 'Submitted college-wide event for approval' : 'Published event'}: "${created.title}" (${created.eventDate}).`,
    });

    res.status(201).json({ ...created, attachments: [] });
  } catch (err) {
    console.error('Create event error:', err);
    res.status(500).json({ error: 'Failed to create campus event.' });
  }
});

router.patch('/events/:id', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const eventId = Number(req.params.id);
    const [existing] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Event not found.' });

    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isCreator = existing.createdBy === actor.id;
    if (!isAdmin && !isCreator) {
      return res.status(403).json({ error: 'You can only modify events that you created.' });
    }

    const b = req.body || {};
    const updates: Partial<typeof events.$inferInsert> = {};

    if (typeof b.title === 'string' && b.title.trim()) updates.title = b.title.trim();
    if (typeof b.description === 'string') updates.description = b.description.trim();
    if (typeof b.organizer === 'string' && b.organizer.trim()) updates.organizer = b.organizer.trim();
    if (typeof b.category === 'string' && b.category.trim()) updates.category = b.category.toUpperCase();
    if (typeof b.eventDate === 'string' && b.eventDate.trim()) updates.eventDate = b.eventDate.trim();
    if (typeof b.startTime === 'string' && b.startTime.trim()) updates.startTime = b.startTime.trim();
    if (typeof b.endTime === 'string' && b.endTime.trim()) updates.endTime = b.endTime.trim();
    if (typeof b.venue === 'string' && b.venue.trim()) updates.venue = b.venue.trim();
    if (b.venueBlock !== undefined) updates.venueBlock = typeof b.venueBlock === 'string' ? b.venueBlock.trim() : '';
    if (b.venueRoomNumber !== undefined) {
      updates.venueRoomNumber = typeof b.venueRoomNumber === 'string' ? b.venueRoomNumber.trim() : '';
    }
    if (b.registrationDeadline !== undefined) {
      updates.registrationDeadline = b.registrationDeadline ? String(b.registrationDeadline).trim() : null;
      if (updates.registrationDeadline !== existing.registrationDeadline) {
        // Reset reminder tracker if deadline changed so the 2-day reminder can fire for the new deadline
        updates.deadlineReminderSentAt = null;
      }
    }
    if (b.registrationUrl !== undefined) updates.registrationUrl = sanitizeUrl(b.registrationUrl);
    if (b.howToApply !== undefined) {
      updates.howToApply = typeof b.howToApply === 'string' ? b.howToApply.trim() || null : null;
    }
    if (b.eligibility !== undefined) updates.eligibility = b.eligibility || null;
    if (b.targetAudience !== undefined) updates.targetAudience = String(b.targetAudience).toUpperCase();
    if (b.departmentId !== undefined) updates.departmentId = b.departmentId ? Number(b.departmentId) : null;
    if (b.semester !== undefined) updates.semester = b.semester ? Number(b.semester) : null;
    if (b.sectionId !== undefined) updates.sectionId = b.sectionId ? Number(b.sectionId) : null;
    if (b.bannerUrl !== undefined) updates.bannerUrl = sanitizeImageSource(b.bannerUrl);
    if (b.contactInfo !== undefined) updates.contactInfo = b.contactInfo || null;
    if (b.showOnTimetable !== undefined) updates.showOnTimetable = Boolean(b.showOnTimetable);

    const nextStart = updates.startTime ?? existing.startTime;
    const nextEnd = updates.endTime ?? existing.endTime;
    const nextDate = updates.eventDate ?? existing.eventDate;
    const nextVenue = updates.venue ?? existing.venue;
    if (nextStart && nextEnd && String(nextEnd) <= String(nextStart)) {
      return res.status(400).json({ error: 'Event end time must be after start time.' });
    }

    const isBeingCancelled = typeof b.status === 'string' && b.status.toUpperCase() === 'CANCELLED';
    if (!isBeingCancelled && (updates.eventDate || updates.startTime || updates.endTime || updates.venue)) {
      const [allRooms, existingEvents, existingExams, approvedBookings] = await Promise.all([
        db.select().from(rooms),
        db.select().from(events).where(eq(events.eventDate, nextDate)),
        db.select().from(examSchedules).where(eq(examSchedules.examDate, nextDate)),
        db.select().from(roomBookings).where(and(eq(roomBookings.bookingDate, nextDate), eq(roomBookings.status, 'APPROVED'))),
      ]);
      const matchedRoom = allRooms.find(
        (r) => r.roomNumber.toLowerCase() === nextVenue.toLowerCase() || nextVenue.toLowerCase().includes(r.roomNumber.toLowerCase())
      );
      for (const ex of existingExams) {
        if (ex.status === 'CANCELLED' || !timesOverlapMinutes(nextStart, nextEnd, ex.startTime, ex.endTime)) continue;
        const usedRoomIds = new Set<number>([
          ...(ex.roomId ? [ex.roomId] : []),
          ...((ex.seatAllocations as Array<{ roomId?: number }>) || []).map((s) => Number(s.roomId)).filter(Boolean),
        ]);
        if (matchedRoom && usedRoomIds.has(matchedRoom.id)) {
          return res.status(409).json({
            error: `Venue clash: ${matchedRoom.roomNumber} is allocated to exam "${ex.title}" on ${nextDate} (${ex.startTime}–${ex.endTime}).`,
          });
        }
      }
      for (const otherEv of existingEvents) {
        if (otherEv.id === existing.id || otherEv.status === 'CANCELLED' || otherEv.status === 'REJECTED') continue;
        if (!timesOverlapMinutes(nextStart, nextEnd, otherEv.startTime, otherEv.endTime)) continue;
        const sameVenue =
          otherEv.venue.trim().toLowerCase() === nextVenue.toLowerCase() ||
          (matchedRoom && otherEv.venue.toLowerCase().includes(matchedRoom.roomNumber.toLowerCase()));
        if (sameVenue) {
          return res.status(409).json({
            error: `Venue clash: "${nextVenue}" is already booked for event "${otherEv.title}" on ${nextDate} (${otherEv.startTime}–${otherEv.endTime}).`,
          });
        }
      }
      if (matchedRoom) {
        const clashBooking = approvedBookings.find(
          (bk) => bk.roomId === matchedRoom.id && timesOverlapMinutes(nextStart, nextEnd, bk.startTime, bk.endTime)
        );
        if (clashBooking) {
          return res.status(409).json({
            error: `Venue clash: ${matchedRoom.roomNumber} has an approved room booking "${clashBooking.title}" on ${nextDate} (${clashBooking.startTime}–${clashBooking.endTime}).`,
          });
        }
      }
    }

    let auditAction = 'UPDATE_EVENT';
    if (typeof b.status === 'string') {
      const nextStatus = b.status.toUpperCase();
      if (nextStatus === 'CANCELLED') {
        const reason = String(b.cancelReason || '').trim();
        if (reason.length < 3) {
          return res.status(400).json({
            error: 'A cancellation reason (at least 3 characters) is required when cancelling an event.',
          });
        }
        updates.status = 'CANCELLED';
        updates.cancelReason = reason;
        updates.cancelledAt = new Date();
        updates.cancelledBy = actor.id;
        auditAction = 'CANCEL_EVENT';
      } else if ((nextStatus === 'UPCOMING' || nextStatus === 'REJECTED') && isAdmin) {
        updates.status = nextStatus;
        auditAction = nextStatus === 'UPCOMING' ? 'APPROVE_EVENT' : 'REJECT_EVENT';
      } else if (nextStatus === 'COMPLETED' && (isAdmin || isCreator)) {
        updates.status = 'COMPLETED';
        updates.completedAt = new Date();
      } else if (nextStatus === 'ARCHIVED' && isAdmin) {
        updates.status = 'ARCHIVED';
        updates.archivedAt = new Date();
        auditAction = 'ARCHIVE_EVENT';
      }
    }

    // Compute "What changed" diff for key scheduling & registration fields
    const whatChanged: string[] = [];
    if (nextDate !== existing.eventDate) {
      whatChanged.push(`Date: ${existing.eventDate} -> ${nextDate}`);
    }
    if (nextStart !== existing.startTime || nextEnd !== existing.endTime) {
      whatChanged.push(`Time: ${existing.startTime}-${existing.endTime} -> ${nextStart}-${nextEnd}`);
    }
    if (nextVenue !== existing.venue) {
      whatChanged.push(`Venue: ${existing.venue} -> ${nextVenue}`);
    }
    const nextVenueBlock = updates.venueBlock !== undefined ? updates.venueBlock : existing.venueBlock;
    if ((nextVenueBlock || '') !== (existing.venueBlock || '')) {
      whatChanged.push(`Block: ${existing.venueBlock || 'Unassigned'} -> ${nextVenueBlock || 'Unassigned'}`);
    }
    const nextDeadline =
      updates.registrationDeadline !== undefined ? updates.registrationDeadline : existing.registrationDeadline;
    if ((nextDeadline || null) !== (existing.registrationDeadline || null)) {
      whatChanged.push(
        `Registration Deadline: ${existing.registrationDeadline || 'None'} -> ${nextDeadline || 'Removed'}`
      );
    }
    const nextRegUrl = updates.registrationUrl !== undefined ? updates.registrationUrl : existing.registrationUrl;
    if ((nextRegUrl || null) !== (existing.registrationUrl || null)) {
      whatChanged.push(
        `Registration Link: ${existing.registrationUrl || 'None'} -> ${nextRegUrl || 'Removed'}`
      );
    }

    const [updated] = await db.update(events).set(updates).where(eq(events.id, eventId)).returning();

    // Send targeted notifications on status transitions or key field edits
    if (auditAction === 'APPROVE_EVENT') {
      if (existing.createdBy) {
        await db.insert(notifications).values({
          userId: existing.createdBy,
          category: 'EVENT',
          priority: 'NORMAL',
          title: `Event Approved & Published: ${updated.title}`,
          message: `Your event scheduled for ${updated.eventDate} at ${updated.venue} has been approved and is now live on the campus calendar.`,
          metadata: { eventId: updated.id, actionView: 'events' },
          createdBy: actor.id,
        });
      }
      await db.insert(notifications).values({
        targetDepartmentId: updated.departmentId,
        category: 'EVENT',
        priority: 'NORMAL',
        title: `New Campus Event: ${updated.title}`,
        message: `${updated.organizer} · ${updated.eventDate} (${updated.startTime}–${updated.endTime}) · ${updated.venue}`,
        metadata: { eventId: updated.id, actionView: 'events' },
        createdBy: actor.id,
      });
    } else if (auditAction === 'REJECT_EVENT' && existing.createdBy) {
      await db.insert(notifications).values({
        userId: existing.createdBy,
        category: 'EVENT',
        priority: 'HIGH',
        title: `Event Proposal Not Approved: ${updated.title}`,
        message: String(b.reviewNotes || 'Your proposed event was not approved for publication. Contact administration for details.'),
        metadata: { eventId: updated.id, actionView: 'events' },
        createdBy: actor.id,
      });
    } else if (auditAction === 'CANCEL_EVENT') {
      const reasonText = updated.cancelReason || 'Cancelled by organizer.';
      const regs = await db
        .select({ userId: eventRegistrations.userId })
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.registered, true)));

      // Notify every registered student individually
      for (const r of regs) {
        await db.insert(notifications).values({
          userId: r.userId,
          category: 'EVENT',
          priority: 'HIGH',
          title: `Event Cancelled: ${updated.title}`,
          message: `${updated.title} (${updated.eventDate} at ${updated.venue}) has been cancelled. Reason: ${reasonText}`,
          metadata: { eventId: updated.id, cancelReason: reasonText, actionView: 'events' },
          createdBy: actor.id,
        });
      }

      // Also notify the targeted audience (department or college-wide)
      await db.insert(notifications).values({
        targetDepartmentId: updated.departmentId,
        targetRole: 'STUDENT',
        category: 'EVENT',
        priority: 'HIGH',
        title: `Event Cancelled: ${updated.title}`,
        message: `${updated.title} (${updated.eventDate}, ${updated.venue}) has been cancelled. Reason: ${reasonText}`,
        metadata: { eventId: updated.id, cancelReason: reasonText, actionView: 'events' },
        createdBy: actor.id,
      });
    } else if (whatChanged.length > 0 && !['PENDING_APPROVAL', 'REJECTED'].includes(updated.status)) {
      const summaryText = `What changed: ${whatChanged.join(' | ')}`;
      const regs = await db
        .select({ userId: eventRegistrations.userId })
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.registered, true)));

      // Notify all registered students directly
      for (const r of regs) {
        await db.insert(notifications).values({
          userId: r.userId,
          category: 'EVENT',
          priority: 'HIGH',
          title: `Event Updated: ${updated.title}`,
          message: `${updated.title} details have been updated. ${summaryText}`,
          metadata: { eventId: updated.id, whatChanged, actionView: 'events' },
          createdBy: actor.id,
        });
      }

      // Notify targeted audience (department or college-wide)
      await db.insert(notifications).values({
        targetDepartmentId: updated.departmentId,
        targetRole: updated.targetAudience === 'FACULTY' ? 'FACULTY' : 'STUDENT',
        category: 'EVENT',
        priority: 'HIGH',
        title: `Event Schedule / Details Updated: ${updated.title}`,
        message: `${updated.title} (${updated.organizer}) was updated. ${summaryText}`,
        metadata: { eventId: updated.id, whatChanged, actionView: 'events' },
        createdBy: actor.id,
      });
    }

    const changeNote =
      auditAction === 'CANCEL_EVENT'
        ? ` Reason: ${updated.cancelReason}`
        : whatChanged.length > 0
        ? ` What changed: ${whatChanged.join('; ')}`
        : '';

    await writeAudit({
      actor,
      action: auditAction,
      entityType: 'event',
      entityId: updated.id,
      beforeState: {
        eventDate: existing.eventDate,
        startTime: existing.startTime,
        endTime: existing.endTime,
        venue: existing.venue,
        registrationDeadline: existing.registrationDeadline,
        registrationUrl: existing.registrationUrl,
        status: existing.status,
      },
      afterState: {
        eventDate: updated.eventDate,
        startTime: updated.startTime,
        endTime: updated.endTime,
        venue: updated.venue,
        registrationDeadline: updated.registrationDeadline,
        registrationUrl: updated.registrationUrl,
        status: updated.status,
        cancelReason: updated.cancelReason,
        whatChanged,
      },
      summary: `${auditAction.replace(/_/g, ' ')}: "${updated.title}" (status: ${updated.status}).${changeNote}`,
    });

    res.json({ ...updated, whatChanged });
  } catch (err) {
    console.error('Update event error:', err);
    res.status(500).json({ error: 'Failed to update event.' });
  }
});

router.get('/events/:id/registrations', requireAuth, requireRoles(...STAFF_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const eventId = Number(req.params.id);
    const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (!ev) return res.status(404).json({ error: 'Event not found.' });
    if (!ADMIN_ROLES.includes(actor.role) && ev.createdBy !== actor.id) {
      return res.status(403).json({ error: 'Only the event organizer or an administrator can view participant registrations.' });
    }

    const [regs, allUsers, allDepts] = await Promise.all([
      db
        .select()
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.registered, true))),
      db
        .select({
          id: users.id,
          fullName: users.fullName,
          prn: users.prn,
          email: users.email,
          departmentId: users.departmentId,
          semester: users.semester,
          active: users.active,
          accountStatus: users.accountStatus,
        })
        .from(users),
      db.select().from(departments),
    ]);
    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const deptMap = new Map(allDepts.map((d) => [d.id, d.code]));

    res.json(
      regs
        .filter((r) => {
          const u = userMap.get(r.userId);
          return Boolean(u && u.active && (u.accountStatus || 'ACTIVE') === 'ACTIVE');
        })
        .map((r) => {
          const u = userMap.get(r.userId);
          return {
            id: r.id,
            userId: r.userId,
            fullName: u?.fullName ?? 'VVCE Student',
            prn: u?.prn ?? null,
            email: u?.email ?? '',
            departmentCode: u?.departmentId ? deptMap.get(u.departmentId) ?? 'VVCE' : 'VVCE',
            semester: u?.semester ?? null,
            registeredAt: r.createdAt,
          };
        })
    );
  } catch (err) {
    console.error('Event registrations error:', err);
    res.status(500).json({ error: 'Unable to load event registrations.' });
  }
});

router.post('/events/:id/toggle', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({ error: 'Invalid event ID.' });
    }
    const { action } = req.body || {}; // 'register' | 'save'
    if (action !== 'register' && action !== 'save') {
      return res.status(400).json({ error: 'Action must be "register" or "save".' });
    }
    const [targetEvent] = await db.select({ id: events.id }).from(events).where(eq(events.id, eventId)).limit(1);
    if (!targetEvent) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    const existing = await db
      .select()
      .from(eventRegistrations)
      .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.userId, req.authUser!.id)))
      .limit(1);

    if (existing[0]) {
      const nextReg = action === 'register' ? !existing[0].registered : existing[0].registered;
      const nextSaved = action === 'save' ? !existing[0].saved : existing[0].saved;
      const [updated] = await db
        .update(eventRegistrations)
        .set({ registered: nextReg, saved: nextSaved })
        .where(eq(eventRegistrations.id, existing[0].id))
        .returning();
      return res.json(updated);
    }

    const [created] = await db
      .insert(eventRegistrations)
      .values({
        eventId,
        userId: req.authUser!.id,
        registered: action === 'register',
        saved: action === 'save',
      })
      .returning();
    res.json(created);
  } catch (err) {
    console.error('Event toggle error:', err);
    res.status(500).json({ error: 'Failed to update event status.' });
  }
});

// ============================================================================
// 6. CENTRAL REQUEST & APPROVAL SYSTEM, ROUTING, TARGETED NOTIFICATIONS & AUDIT
// ============================================================================

const DEFAULT_REQUEST_ROUTING: Record<string, string> = {
  PHONE_CHANGE: 'CLASS_TEACHER_OR_ADMIN',
  PROFILE_CORRECTION: 'DEPT_ADMIN',
  TIMETABLE_CHANGE: 'DEPT_ADMIN',
  ROOM_MISMATCH: 'DEPT_ADMIN',
  FACULTY_CORRECTION: 'HOD',
  ACADEMIC_CORRECTION: 'DEPT_ADMIN',
  EVENT_CORRECTION: 'FACULTY',
  GENERAL_REQUEST: 'CLASS_TEACHER_OR_ADMIN',
  SUBSTITUTION: 'HOD',
  LEAVE_REQUEST: 'HOD',
  ERROR_REPORT: 'DEPT_ADMIN',
};

const REQUEST_TYPE_LABELS: Record<string, string> = {
  PHONE_CHANGE: 'Phone Number Change',
  PROFILE_CORRECTION: 'Profile Information Correction',
  TIMETABLE_CHANGE: 'Timetable Correction',
  ROOM_MISMATCH: 'Room Correction',
  FACULTY_CORRECTION: 'Faculty Information Correction',
  ACADEMIC_CORRECTION: 'Academic Record Correction',
  EVENT_CORRECTION: 'Event Information Correction',
  GENERAL_REQUEST: 'General College Request',
  SUBSTITUTION: 'Faculty Substitution',
  LEAVE_REQUEST: 'Faculty Leave / Unavailability',
  ERROR_REPORT: 'Timetable Error Report',
};

async function getRequestRoutingConfig(): Promise<Record<string, string>> {
  const rows = await db
    .select()
    .from(campusSettings)
    .where(eq(campusSettings.key, 'request_routing'))
    .limit(1);
  if (rows[0]?.value && typeof rows[0].value === 'object') {
    return { ...DEFAULT_REQUEST_ROUTING, ...(rows[0].value as Record<string, string>) };
  }
  return { ...DEFAULT_REQUEST_ROUTING };
}

async function resolveReviewerForRequest(
  requestType: string,
  departmentId: number | null,
  routing: Record<string, string>
): Promise<{ id: number; fullName: string; role: string } | null> {
  const targetRule = routing[requestType] || 'DEPT_ADMIN';
  const activeUsers = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      role: users.role,
      departmentId: users.departmentId,
    })
    .from(users)
    .where(eq(users.active, true));

  const pickByRoles = (roles: string[], preferDept: boolean) => {
    if (preferDept && departmentId) {
      const deptMatch = activeUsers.find((u) => roles.includes(u.role) && u.departmentId === departmentId);
      if (deptMatch) return deptMatch;
    }
    return activeUsers.find((u) => roles.includes(u.role)) || null;
  };

  if (targetRule === 'CLASS_TEACHER_OR_ADMIN') {
    return (
      pickByRoles(['FACULTY'], true) ||
      pickByRoles(['HOD', 'DEPT_ADMIN'], true) ||
      pickByRoles(['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'], false)
    );
  }
  if (targetRule === 'FACULTY') {
    return pickByRoles(['FACULTY'], true) || pickByRoles(['HOD', 'DEPT_ADMIN', 'SUPER_ADMIN'], true);
  }
  if (targetRule === 'HOD') {
    return pickByRoles(['HOD'], true) || pickByRoles(['DEPT_ADMIN', 'DEAN', 'SUPER_ADMIN'], false);
  }
  if (targetRule === 'DEPT_ADMIN') {
    return pickByRoles(['DEPT_ADMIN', 'HOD'], true) || pickByRoles(['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'], false);
  }
  if (targetRule === 'DEAN') {
    return pickByRoles(['DEAN'], false) || pickByRoles(['SUPER_ADMIN', 'COLLEGE_ADMIN'], false);
  }
  return pickByRoles(['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'HOD'], false);
}

router.get('/request-routing', requireAuth, async (_req, res: Response) => {
  try {
    const config = await getRequestRoutingConfig();
    res.json(config);
  } catch {
    res.status(500).json({ error: 'Unable to load request routing configuration.' });
  }
});

router.put('/request-routing', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const body = req.body || {};
    const validTargets = new Set(['CLASS_TEACHER_OR_ADMIN', 'FACULTY', 'HOD', 'DEPT_ADMIN', 'DEAN', 'ADMIN']);
    const nextConfig: Record<string, string> = { ...DEFAULT_REQUEST_ROUTING };
    for (const key of Object.keys(DEFAULT_REQUEST_ROUTING)) {
      if (typeof body[key] === 'string' && validTargets.has(body[key])) {
        nextConfig[key] = body[key];
      }
    }

    const existing = await db
      .select()
      .from(campusSettings)
      .where(eq(campusSettings.key, 'request_routing'))
      .limit(1);

    if (existing[0]) {
      await db
        .update(campusSettings)
        .set({ value: nextConfig, updatedBy: req.authUser!.id, updatedAt: new Date() })
        .where(eq(campusSettings.key, 'request_routing'));
    } else {
      await db.insert(campusSettings).values({
        key: 'request_routing',
        value: nextConfig,
        updatedBy: req.authUser!.id,
      });
    }

    await writeAudit({
      actor: req.authUser,
      action: 'UPDATE_REQUEST_ROUTING',
      entityType: 'campus_settings',
      entityId: 'request_routing',
      summary: 'Updated institutional request routing configuration.',
    });

    res.json(nextConfig);
  } catch (err) {
    console.error('Update request routing error:', err);
    res.status(500).json({ error: 'Failed to update request routing.' });
  }
});

router.get('/change-requests/reviewers', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        fullName: users.fullName,
        email: users.email,
        role: users.role,
        departmentId: users.departmentId,
      })
      .from(users)
      .where(eq(users.active, true));
    res.json(rows.filter((r) => STAFF_ROLES.includes(r.role as UserRole)));
  } catch {
    res.status(500).json({ error: 'Unable to load reviewer list.' });
  }
});

router.get('/change-requests', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    const [allReqs, allUsers] = await Promise.all([
      db.select().from(changeRequests).orderBy(desc(changeRequests.createdAt)),
      db.select({ id: users.id, fullName: users.fullName, email: users.email, prn: users.prn, role: users.role }).from(users),
    ]);
    const userMap = new Map(allUsers.map((x) => [x.id, x]));
    const isTopAdmin = TOP_ADMIN_ROLES.includes(u.role);
    const isAdmin = ADMIN_ROLES.includes(u.role);

    const visible = allReqs.filter((r) => {
      const pc = (r.proposedChanges as Record<string, unknown>) || {};
      const assignedId = typeof pc.assignedReviewerId === 'number' ? pc.assignedReviewerId : null;

      if (isTopAdmin) return true;
      if (isAdmin) {
        return assignedId === u.id || !u.departmentId || r.departmentId === u.departmentId || r.requesterId === u.id;
      }
      if (u.role === 'FACULTY') {
        return r.requesterId === u.id || assignedId === u.id;
      }
      if (u.role === 'CR') {
        // CR sees their own requests + non-sensitive class timetable/room reports in their section (NEVER private student profile/phone requests)
        if (r.requesterId === u.id) return true;
        const sensitiveTypes = ['PHONE_CHANGE', 'PROFILE_CORRECTION', 'ACADEMIC_CORRECTION'];
        return Boolean(u.sectionId && r.sectionId === u.sectionId && !sensitiveTypes.includes(r.requestType));
      }
      // STUDENT sees strictly their own requests
      return r.requesterId === u.id;
    });

    res.json(
      visible.map((r) => {
        const pc = (r.proposedChanges as Record<string, unknown>) || {};
        const reqUser = userMap.get(r.requesterId);
        return {
          ...r,
          requesterName: reqUser?.fullName ?? 'Campus User',
          requesterEmail: reqUser?.email ?? '',
          requesterPrn: reqUser?.prn ?? null,
          assignedReviewerId: typeof pc.assignedReviewerId === 'number' ? pc.assignedReviewerId : null,
          assignedReviewerName: typeof pc.assignedReviewerName === 'string' ? pc.assignedReviewerName : null,
          assignedReviewerRole: typeof pc.assignedReviewerRole === 'string' ? pc.assignedReviewerRole : null,
          priority: typeof pc.priority === 'string' ? pc.priority : 'NORMAL',
          history: Array.isArray(pc.history) ? pc.history : [],
        };
      })
    );
  } catch (err) {
    console.error('Change requests error:', err);
    res.status(500).json({ error: 'Unable to load change requests.' });
  }
});

router.post('/change-requests', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const b = req.body || {};
    const requestType = String(b.requestType || 'GENERAL_REQUEST').toUpperCase();
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    const description = typeof b.description === 'string' ? b.description.trim() : '';
    const priority = ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(String(b.priority || '').toUpperCase())
      ? String(b.priority).toUpperCase()
      : 'NORMAL';

    if (!title || !description) {
      return res.status(400).json({ error: 'Request title and description are required.' });
    }

    const proposedChanges: Record<string, unknown> =
      b.proposedChanges && typeof b.proposedChanges === 'object' ? { ...b.proposedChanges } : {};

    if (requestType === 'PHONE_CHANGE') {
      const newPhone = String(proposedChanges.newPhone || b.newPhone || '').trim();
      const digitsOnly = newPhone.replace(/[^0-9]/g, '');
      if (digitsOnly.length < 10 || digitsOnly.length > 15) {
        return res.status(400).json({ error: 'Enter a valid phone number (10 to 15 digits).' });
      }
      proposedChanges.newPhone = newPhone.slice(0, 20);
      proposedChanges.oldPhone = actor.phone || null;
      proposedChanges.oldValues = { phone: actor.phone || 'Not set' };
      proposedChanges.newValues = { phone: newPhone.slice(0, 20) };
    }

    if (requestType === 'PROFILE_CHANGE') {
      const [currentRow] = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
      const [allDepts, allSecs] = await Promise.all([db.select().from(departments), db.select().from(sections)]);
      const deptLabel = (id: number | null) => {
        if (!id) return 'None';
        const d = allDepts.find((x) => x.id === id);
        return d ? `${d.code} — ${d.name}` : `#${id}`;
      };
      const secLabel = (id: number | null) => {
        if (!id) return 'None';
        const s = allSecs.find((x) => x.id === id);
        return s ? `Sem ${s.semester} - Sec ${s.name}` : `#${id}`;
      };

      const oldVals: Record<string, string> = {};
      const newVals: Record<string, string> = {};
      const fieldUpdates: Record<string, unknown> = {};
      const fu = (b.fieldUpdates && typeof b.fieldUpdates === 'object' ? b.fieldUpdates : {}) as Record<string, unknown>;

      const candPrn = typeof fu.prn === 'string' ? fu.prn : typeof b.newPrn === 'string' ? b.newPrn : '';
      const candFullName = typeof fu.fullName === 'string' ? fu.fullName : typeof b.newFullName === 'string' ? b.newFullName : '';
      const candDob = typeof fu.dob === 'string' ? fu.dob : typeof b.newDob === 'string' ? b.newDob : '';
      const candFatherName = typeof fu.fatherName === 'string' ? fu.fatherName : typeof b.newFatherName === 'string' ? b.newFatherName : '';
      const candDeptId = fu.departmentId ?? b.newDepartmentId;
      const candSecId = fu.sectionId ?? b.newSectionId;
      const candPhone = typeof fu.phone === 'string' ? fu.phone : typeof b.newPhone === 'string' ? b.newPhone : '';

      const isStudentOrCr = actor.role === 'STUDENT' || actor.role === 'CR';
      if (candPrn.trim() && candPrn.trim().toUpperCase() !== (currentRow?.prn || currentRow?.employeeId || '').toUpperCase()) {
        if (isStudentOrCr) {
          return res.status(400).json({ error: 'USN / PRN is fixed and cannot be changed through a profile change request.' });
        }
        const cleanNewPrn = candPrn.trim().replace(/\s+/g, '').toUpperCase();
        oldVals['Employee ID'] = currentRow?.employeeId || currentRow?.prn || 'Not set';
        newVals['Employee ID'] = cleanNewPrn;
        fieldUpdates.prn = cleanNewPrn;
      }
      if (candFullName.trim() && candFullName.trim() !== currentRow?.fullName) {
        oldVals['Full Name'] = currentRow?.fullName || '';
        newVals['Full Name'] = candFullName.trim();
        fieldUpdates.fullName = candFullName.trim();
      }
      if (candDob.trim() && candDob.trim() !== (currentRow?.dob || '')) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(candDob.trim())) {
          return res.status(400).json({ error: 'Date of Birth must be in YYYY-MM-DD format.' });
        }
        oldVals['Date of Birth'] = currentRow?.dob || 'Not set';
        newVals['Date of Birth'] = candDob.trim();
        fieldUpdates.dob = candDob.trim();
      }
      if (candFatherName.trim() && candFatherName.trim() !== (currentRow?.fatherName || '')) {
        oldVals["Father's Name"] = currentRow?.fatherName || 'Not set';
        newVals["Father's Name"] = candFatherName.trim();
        fieldUpdates.fatherName = candFatherName.trim();
      }
      if (candDeptId && Number(candDeptId) !== currentRow?.departmentId) {
        oldVals['Department'] = deptLabel(currentRow?.departmentId ?? null);
        newVals['Department'] = deptLabel(Number(candDeptId));
        fieldUpdates.departmentId = Number(candDeptId);
      }
      if (candSecId && Number(candSecId) !== currentRow?.sectionId) {
        oldVals['Section'] = secLabel(currentRow?.sectionId ?? null);
        newVals['Section'] = secLabel(Number(candSecId));
        fieldUpdates.sectionId = Number(candSecId);
      }
      if (candPhone.trim() && candPhone.trim() !== (actor.phone || '')) {
        oldVals['Phone'] = actor.phone || 'Not set';
        newVals['Phone'] = candPhone.trim().slice(0, 20);
        fieldUpdates.phone = candPhone.trim().slice(0, 20);
      }

      if (Object.keys(fieldUpdates).length === 0) {
        return res.status(400).json({
          error: isStudentOrCr
            ? 'Specify at least one profile field change (Name, DOB, Department, Section, Father’s Name, or Phone).'
            : 'Specify at least one profile field change (Employee ID, Name, DOB, Department, Father’s Name, or Phone).',
        });
      }
      proposedChanges.oldValues = oldVals;
      proposedChanges.newValues = newVals;
      proposedChanges.fieldUpdates = fieldUpdates;
    }

    const deptId = b.departmentId ? Number(b.departmentId) : actor.departmentId;
    const routing = await getRequestRoutingConfig();
    const assignedReviewer = await resolveReviewerForRequest(requestType, deptId, routing);
    const nowIso = new Date().toISOString();

    const history = [
      {
        action: 'Request Submitted',
        status: 'SUBMITTED',
        actorName: actor.fullName,
        actorRole: actor.role,
        remarks: description,
        timestamp: nowIso,
      },
      {
        action: assignedReviewer
          ? `Assigned to ${assignedReviewer.fullName} (${assignedReviewer.role.replace(/_/g, ' ')})`
          : 'Queued for Review',
        status: 'PENDING_REVIEW',
        actorName: 'SmartCampus Routing',
        actorRole: 'SYSTEM',
        remarks: `Routed automatically under ${REQUEST_TYPE_LABELS[requestType] || requestType} workflow.`,
        timestamp: nowIso,
      },
    ];

    proposedChanges.priority = priority;
    proposedChanges.assignedReviewerId = assignedReviewer?.id ?? null;
    proposedChanges.assignedReviewerName = assignedReviewer?.fullName ?? 'Department Administration';
    proposedChanges.assignedReviewerRole = assignedReviewer?.role ?? 'DEPT_ADMIN';
    proposedChanges.history = history;

    const [created] = await db
      .insert(changeRequests)
      .values({
        requesterId: actor.id,
        requesterRole: actor.role,
        requestType,
        targetEntryId: b.targetEntryId ? Number(b.targetEntryId) : null,
        departmentId: deptId,
        sectionId: b.sectionId ? Number(b.sectionId) : actor.sectionId,
        title,
        description,
        proposedChanges,
        impactSummary:
          b.impactSummary ||
          `Assigned to ${assignedReviewer?.fullName || 'Department Administration'} for review.`,
        status: 'PENDING_REVIEW',
      })
      .returning();

    // Send targeted reviewer notification with Student name, PRN, submission time & action link
    if (assignedReviewer) {
      const reqLabel = REQUEST_TYPE_LABELS[requestType] || requestType.replace(/_/g, ' ');
      const submittedStamp = new Date(nowIso).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      await db.insert(notifications).values({
        userId: assignedReviewer.id,
        category: requestType === 'PHONE_CHANGE' ? 'PROFILE_REQUEST' : 'REQUEST',
        priority,
        title: `New ${reqLabel} Request`,
        message: `${actor.role === 'STUDENT' || actor.role === 'CR' ? 'Student' : 'Requester'}: ${actor.fullName}${actor.prn ? ` · PRN: ${actor.prn}` : ''} · Submitted: ${submittedStamp} — "${title}". Open Request Inbox to review.`,
        metadata: {
          requestId: created.id,
          requestType,
          actionView: 'requests',
        },
        createdBy: actor.id,
      });
    }

    await writeAudit({
      actor,
      action: 'SUBMIT_CHANGE_REQUEST',
      entityType: 'change_request',
      entityId: created.id,
      summary: `${actor.role} submitted ${requestType}: "${created.title}" (assigned to ${assignedReviewer?.fullName || 'Admin'}).`,
    });

    res.status(201).json({
      ...created,
      requesterName: actor.fullName,
      requesterEmail: actor.email,
      requesterPrn: actor.prn,
      assignedReviewerId: assignedReviewer?.id ?? null,
      assignedReviewerName: assignedReviewer?.fullName ?? 'Department Administration',
      assignedReviewerRole: assignedReviewer?.role ?? 'DEPT_ADMIN',
      priority,
      history,
    });
  } catch (err) {
    console.error('Submit change request error:', err);
    res.status(500).json({ error: 'Failed to submit request.' });
  }
});

router.post('/change-requests/:id/reply', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const { message } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Please enter your response.' });
    }

    const [existing] = await db.select().from(changeRequests).where(eq(changeRequests.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Request not found.' });
    if (existing.requesterId !== actor.id) {
      return res.status(403).json({ error: 'Only the request submitter can reply to additional information requests.' });
    }

    const pc = ((existing.proposedChanges as Record<string, unknown>) || {});
    const history = Array.isArray(pc.history) ? [...pc.history] : [];
    history.push({
      action: 'Additional Information Provided',
      status: 'PENDING_REVIEW',
      actorName: actor.fullName,
      actorRole: actor.role,
      remarks: message.trim(),
      timestamp: new Date().toISOString(),
    });

    const [updated] = await db
      .update(changeRequests)
      .set({
        status: 'PENDING_REVIEW',
        proposedChanges: { ...pc, history },
        updatedAt: new Date(),
      })
      .where(eq(changeRequests.id, id))
      .returning();

    const assignedId = typeof pc.assignedReviewerId === 'number' ? pc.assignedReviewerId : null;
    if (assignedId) {
      await db.insert(notifications).values({
        userId: assignedId,
        category: 'REQUEST',
        priority: 'NORMAL',
        title: `Requester Replied: ${existing.title}`,
        message: `${actor.fullName} provided additional details: "${message.trim().slice(0, 140)}"`,
        metadata: { requestId: existing.id, actionView: 'requests' },
        createdBy: actor.id,
      });
    }

    res.json(updated);
  } catch (err) {
    console.error('Reply to request error:', err);
    res.status(500).json({ error: 'Failed to send reply.' });
  }
});

router.patch('/change-requests/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const [existing] = await db.select().from(changeRequests).where(eq(changeRequests.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'Request not found.' });

    const pc = ((existing.proposedChanges as Record<string, unknown>) || {});
    const assignedReviewerId = typeof pc.assignedReviewerId === 'number' ? pc.assignedReviewerId : null;
    const isAdmin = ADMIN_ROLES.includes(actor.role);
    const isAssignedFaculty = actor.role === 'FACULTY' && assignedReviewerId === actor.id;

    // CRs and Students are NEVER permitted to approve/reject requests (especially sensitive profile changes)
    if (!isAdmin && !isAssignedFaculty) {
      return res.status(403).json({
        error: 'You are not authorized to review or update this request.',
      });
    }
    if (existing.requesterId === actor.id && !TOP_ADMIN_ROLES.includes(actor.role)) {
      return res.status(403).json({
        error: 'You cannot review or approve your own request.',
      });
    }

    const { status, reviewNotes, reassignToUserId } = req.body || {};
    const history = Array.isArray(pc.history) ? [...pc.history] : [];
    const nowIso = new Date().toISOString();
    const nextPc: Record<string, unknown> = { ...pc };

    // Handle reassignment (Admin/HOD/Dean only)
    if (reassignToUserId && isAdmin) {
      const [targetUser] = await db
        .select({ id: users.id, fullName: users.fullName, role: users.role })
        .from(users)
        .where(and(eq(users.id, Number(reassignToUserId)), eq(users.active, true)))
        .limit(1);
      if (!targetUser || !STAFF_ROLES.includes(targetUser.role as UserRole)) {
        return res.status(400).json({ error: 'Selected reviewer is not an active staff member.' });
      }
      nextPc.assignedReviewerId = targetUser.id;
      nextPc.assignedReviewerName = targetUser.fullName;
      nextPc.assignedReviewerRole = targetUser.role;
      history.push({
        action: `Reassigned to ${targetUser.fullName} (${targetUser.role.replace(/_/g, ' ')})`,
        status: existing.status,
        actorName: actor.fullName,
        actorRole: actor.role,
        remarks: reviewNotes || 'Reassigned by administration.',
        timestamp: nowIso,
      });
      nextPc.history = history;

      const [reassigned] = await db
        .update(changeRequests)
        .set({ proposedChanges: nextPc, updatedAt: new Date() })
        .where(eq(changeRequests.id, id))
        .returning();

      await db.insert(notifications).values({
        userId: targetUser.id,
        category: 'REQUEST',
        priority: 'HIGH',
        title: `Request Reassigned to You: ${existing.title}`,
        message: `${actor.fullName} reassigned request #${existing.id} (${existing.requestType.replace(/_/g, ' ')}) to you for review.`,
        metadata: { requestId: existing.id, actionView: 'requests' },
        createdBy: actor.id,
      });

      await writeAudit({
        actor,
        action: 'REASSIGN_REQUEST',
        entityType: 'change_request',
        entityId: existing.id,
        summary: `Reassigned request "${existing.title}" to ${targetUser.fullName}.`,
      });

      return res.json(reassigned);
    }

    const allowedStatuses = ['APPROVED', 'REJECTED', 'INFO_REQUESTED', 'RESOLVED'];
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ error: 'Status must be APPROVED, REJECTED, INFO_REQUESTED, or RESOLVED.' });
    }

    const cleanRemarks = typeof reviewNotes === 'string' && reviewNotes.trim() ? reviewNotes.trim() : null;

    history.push({
      action:
        status === 'APPROVED'
          ? 'Reviewed & Approved'
          : status === 'REJECTED'
          ? 'Reviewed & Rejected'
          : status === 'INFO_REQUESTED'
          ? 'Additional Information Requested'
          : 'Marked Resolved',
      status,
      actorName: actor.fullName,
      actorRole: actor.role,
      remarks: cleanRemarks || undefined,
      timestamp: nowIso,
    });

    let finalStatus = status;
    let generatedTempPassword: string | null = null;

    // On PHONE_CHANGE approval: update actual user record + restricted audit log
    if (status === 'APPROVED' && existing.requestType === 'PHONE_CHANGE') {
      const newPhone = typeof pc.newPhone === 'string' ? pc.newPhone.trim() : '';
      if (!newPhone) {
        return res.status(400).json({ error: 'Proposed phone number is missing from this request.' });
      }
      const [studentRow] = await db.select().from(users).where(eq(users.id, existing.requesterId)).limit(1);
      if (studentRow) {
        const studentPrefs = ((studentRow.preferences as Record<string, unknown>) || {});
        const oldPhone = typeof studentPrefs.phone === 'string' ? studentPrefs.phone : null;
        await db
          .update(users)
          .set({ preferences: { ...studentPrefs, phone: newPhone } })
          .where(eq(users.id, studentRow.id));

        history.push({
          action: 'Database Record Updated',
          status: 'RESOLVED',
          actorName: actor.fullName,
          actorRole: actor.role,
          remarks: 'Verified contact phone number updated in institutional user record.',
          timestamp: new Date().toISOString(),
        });
        finalStatus = 'RESOLVED';

        await writeAudit({
          actor,
          action: 'APPROVE_PHONE_CHANGE',
          entityType: 'user',
          entityId: studentRow.id,
          beforeState: { phone: oldPhone },
          afterState: { phone: newPhone },
          summary: `Approved phone number change for ${studentRow.fullName} (${studentRow.prn || studentRow.email}) via Request #${existing.id}.`,
        });
      }
    }

    // On PROFILE_CHANGE approval: safely apply PRN / Name / DOB / Department / Section / Father's Name / Phone + cascade linked records
    if (status === 'APPROVED' && existing.requestType === 'PROFILE_CHANGE') {
      if (!isAdmin) {
        return res.status(403).json({ error: 'Only authorized administrators can approve institutional profile changes.' });
      }
      const updatesObj = (pc.fieldUpdates && typeof pc.fieldUpdates === 'object' ? pc.fieldUpdates : {}) as Record<string, unknown>;
      const [targetRow] = await db.select().from(users).where(eq(users.id, existing.requesterId)).limit(1);
      if (!targetRow) {
        return res.status(404).json({ error: 'Requester user account not found.' });
      }

      const patch: Partial<typeof users.$inferInsert> = {};
      const beforeState: Record<string, unknown> = {};
      const afterState: Record<string, unknown> = {};

      if (typeof updatesObj.prn === 'string' && updatesObj.prn.trim()) {
        const isStudent = targetRow.role === 'STUDENT' || targetRow.role === 'CR';
        if (isStudent) {
          return res.status(400).json({
            error: 'Student USN / PRN is fixed and cannot be modified through profile change requests.',
          });
        }
        const cleanPrn = updatesObj.prn.trim().replace(/\s+/g, '').toUpperCase();
        // Verify uniqueness across prn and employeeId
        const conflictRows = await db
          .select({ id: users.id })
          .from(users)
          .where(
            or(
              sql`UPPER(COALESCE(${users.prn}, '')) = ${cleanPrn}`,
              sql`UPPER(COALESCE(${users.employeeId}, '')) = ${cleanPrn}`
            )
          );
        if (conflictRows.some((r) => r.id !== targetRow.id)) {
          return res.status(409).json({
            error: `Cannot approve Employee ID change: "${cleanPrn}" is already assigned to another account.`,
          });
        }
        beforeState.employeeId = targetRow.employeeId;
        afterState.employeeId = cleanPrn;
        patch.employeeId = cleanPrn;
        // Linked records (timetable_entries, event_participation_claims, room_bookings) reference userId/facultyId,
        // and faculty_profiles.facultyCode is updated below if this is a faculty user.
        if (['FACULTY', 'HOD', 'DEAN'].includes(targetRow.role)) {
          await db
            .update(facultyProfiles)
            .set({ facultyCode: cleanPrn })
            .where(eq(facultyProfiles.userId, targetRow.id))
            .catch(() => {});
        }
      }

      if (typeof updatesObj.fullName === 'string' && updatesObj.fullName.trim()) {
        beforeState.fullName = targetRow.fullName;
        afterState.fullName = updatesObj.fullName.trim();
        patch.fullName = updatesObj.fullName.trim();
        if (['FACULTY', 'HOD', 'DEAN'].includes(targetRow.role)) {
          await db
            .update(facultyProfiles)
            .set({ fullName: updatesObj.fullName.trim() })
            .where(eq(facultyProfiles.userId, targetRow.id))
            .catch(() => {});
        }
      }
      if (typeof updatesObj.dob === 'string' && updatesObj.dob.trim()) {
        beforeState.dob = targetRow.dob;
        afterState.dob = updatesObj.dob.trim();
        patch.dob = updatesObj.dob.trim();
      }
      if (typeof updatesObj.fatherName === 'string' && updatesObj.fatherName.trim()) {
        beforeState.fatherName = targetRow.fatherName;
        afterState.fatherName = updatesObj.fatherName.trim();
        patch.fatherName = updatesObj.fatherName.trim();
      }
      if (updatesObj.departmentId) {
        const nextDeptId = Number(updatesObj.departmentId);
        beforeState.departmentId = targetRow.departmentId;
        afterState.departmentId = nextDeptId;
        patch.departmentId = nextDeptId;
        if (['FACULTY', 'HOD', 'DEAN'].includes(targetRow.role)) {
          await db
            .update(facultyProfiles)
            .set({ departmentId: nextDeptId })
            .where(eq(facultyProfiles.userId, targetRow.id))
            .catch(() => {});
        }
      }
      if (updatesObj.sectionId) {
        const nextSecId = Number(updatesObj.sectionId);
        const [secRow] = await db.select().from(sections).where(eq(sections.id, nextSecId)).limit(1);
        beforeState.sectionId = targetRow.sectionId;
        afterState.sectionId = nextSecId;
        patch.sectionId = nextSecId;
        if (secRow) patch.semester = secRow.semester;
      }
      if (typeof updatesObj.phone === 'string' && updatesObj.phone.trim()) {
        const existingPrefs = (targetRow.preferences as Record<string, unknown>) || {};
        beforeState.phone = existingPrefs.phone || null;
        afterState.phone = updatesObj.phone.trim().slice(0, 20);
        patch.preferences = { ...existingPrefs, phone: updatesObj.phone.trim().slice(0, 20) };
      }

      if (Object.keys(patch).length > 0) {
        await db.update(users).set(patch).where(eq(users.id, targetRow.id));
        history.push({
          action: 'Institutional Record Updated',
          status: 'RESOLVED',
          actorName: actor.fullName,
          actorRole: actor.role,
          remarks: `Applied verified profile updates (${Object.keys(afterState).join(', ')}). Linked timetable and claims preserved.`,
          timestamp: new Date().toISOString(),
        });
        finalStatus = 'RESOLVED';

        await writeAudit({
          actor,
          action: 'APPROVE_PROFILE_CHANGE',
          entityType: 'user',
          entityId: targetRow.id,
          beforeState,
          afterState,
          summary: `Approved profile change request #${existing.id} for ${targetRow.fullName} (${Object.keys(afterState).join(', ')}).`,
        });
      }
    }

    // On PASSWORD_RESET_REQUEST approval: generate secure random 72h temp password, email it (never log), show once only if SMTP unavailable
    if (status === 'APPROVED' && existing.requestType === 'PASSWORD_RESET_REQUEST') {
      if (!isAdmin) {
        return res.status(403).json({ error: 'Only authorized administrators can approve password reset requests.' });
      }
      const [targetRow] = await db.select().from(users).where(eq(users.id, existing.requesterId)).limit(1);
      if (targetRow) {
        const passSpec = resolveInitialAccountPassword({ role: targetRow.role });
        const otp = passSpec.password;
        const expiresAt = passSpec.expiresAt;
        const targetPrefs =
          targetRow.preferences && typeof targetRow.preferences === 'object'
            ? { ...(targetRow.preferences as Record<string, unknown>) }
            : {};
        if (passSpec.usedDefaultPassword) {
          targetPrefs.usingDefaultPassword = true;
        } else {
          delete targetPrefs.usingDefaultPassword;
        }
        await db
          .update(users)
          .set({
            passwordHash: hashPassword(otp),
            tempPasswordExpiresAt: expiresAt,
            mustResetPassword: passSpec.mustResetPassword,
            failedLoginAttempts: 0,
            lockedUntil: null,
            tokenVersion: (targetRow.tokenVersion || 1) + 1,
            preferences: targetPrefs,
          })
          .where(eq(users.id, targetRow.id));

        const loginIdDisplay = targetRow.prn || targetRow.employeeId || targetRow.email;
        const delivery = passSpec.usedDefaultPassword
          ? await deliverDefaultPasswordNoticeEmail({
              to: targetRow.email,
              recipientName: targetRow.fullName,
              loginId: loginIdDisplay,
              expiresAt,
              heading: 'Password Reset Approved',
              subject: '[VVCE SmartCampus] Password Reset Approved',
              intro: `Your password reset request #${existing.id} was approved. Sign in using the institutional default password. It does not expire, and you can change it anytime from My Profile > Security.`,
            })
          : await deliverOneTimePasswordEmail({
              to: targetRow.email,
              recipientName: targetRow.fullName,
              loginId: loginIdDisplay,
              temporaryPassword: otp,
              expiresAt: expiresAt!,
              heading: 'Password Reset Approved',
              subject: '[VVCE SmartCampus] Your One-Time Temporary Password',
              intro: `Your password reset request #${existing.id} was approved. Use this one-time password within ${ONE_TIME_PASSWORD_TTL_HOURS} hours to sign in and set your personal password.`,
            });
        generatedTempPassword =
          !passSpec.usedDefaultPassword && delivery.deliveryStatus === 'SHOW_ONCE' ? otp : null;

        history.push({
          action: passSpec.usedDefaultPassword ? 'Default Reset Issued' : 'One-Time Password Issued',
          status: 'RESOLVED',
          actorName: actor.fullName,
          actorRole: actor.role,
          remarks: passSpec.usedDefaultPassword
            ? 'Institutional default password applied (no expiry; optional change from My Profile > Security).'
            : delivery.emailed
            ? `72-hour one-time password emailed to ${targetRow.email}; user must set a new password at next sign-in.`
            : '72-hour one-time password generated (SMTP unavailable — shown once to administrator); user must set a new password at next sign-in.',
          timestamp: new Date().toISOString(),
        });
        finalStatus = 'RESOLVED';

        await writeAudit({
          actor,
          action: 'APPROVE_PASSWORD_RESET_REQUEST',
          entityType: 'user',
          entityId: targetRow.id,
          summary: passSpec.usedDefaultPassword
            ? `Approved password reset request #${existing.id} for ${targetRow.fullName} (${loginIdDisplay}) with default password (no expiry, mode: ${passSpec.passwordMode}, delivery: ${delivery.deliveryStatus}).`
            : `Approved password reset request #${existing.id} for ${targetRow.fullName} (${loginIdDisplay}) with 72-hour expiry (mode: ${passSpec.passwordMode}, delivery: ${delivery.deliveryStatus}).`,
        });
      }
    }

    // On ROOM_CHANGE approval: validate conflict-free, update timetable_entries, log audit, and broadcast CLASSROOM CHANGE notice
    if (status === 'APPROVED' && existing.requestType === 'ROOM_CHANGE' && pc.entryId && pc.newRoomId) {
      try {
        const published = await publishRoomChangeAndNotify({
          entryId: Number(pc.entryId),
          newRoomId: Number(pc.newRoomId),
          changeDate: typeof pc.changeDate === 'string' ? pc.changeDate : null,
          reason: typeof pc.reason === 'string' && pc.reason.trim() ? pc.reason.trim() : existing.description,
          actor,
          requestId: existing.id,
        });
        history.push({
          action: 'Timetable Updated & CLASSROOM CHANGE Published',
          status: 'RESOLVED',
          actorName: actor.fullName,
          actorRole: actor.role,
          remarks: `Room updated from ${published.oldRoom} to ${published.newRoom}. Affected students, CR, faculty, and administration notified.`,
          timestamp: new Date().toISOString(),
        });
        finalStatus = 'RESOLVED';
      } catch (roomErr) {
        const re = roomErr as Error & { statusCode?: number; conflicts?: string[] };
        return res.status(re.statusCode || 409).json({
          error: re.message || 'Unable to publish room change due to a schedule conflict.',
          conflicts: re.conflicts || [],
        });
      }
    }

    history.push({
      action: 'Requester Notified',
      status: finalStatus,
      actorName: 'SmartCampus Notifications',
      actorRole: 'SYSTEM',
      timestamp: new Date().toISOString(),
    });
    nextPc.history = history;

    const [updated] = await db
      .update(changeRequests)
      .set({
        status: finalStatus,
        reviewNotes: cleanRemarks,
        reviewedBy: actor.id,
        proposedChanges: nextPc,
        updatedAt: new Date(),
      })
      .where(eq(changeRequests.id, id))
      .returning();

    // Notify requester specifically
    const notifTitle =
      status === 'APPROVED'
        ? `Request Approved: ${updated.title}`
        : status === 'REJECTED'
        ? `Request Rejected: ${updated.title}`
        : status === 'INFO_REQUESTED'
        ? `More Info Requested: ${updated.title}`
        : `Request Resolved: ${updated.title}`;

    await db.insert(notifications).values({
      userId: updated.requesterId,
      category: existing.requestType === 'PHONE_CHANGE' ? 'PROFILE_REQUEST' : 'REQUEST',
      priority: status === 'INFO_REQUESTED' || status === 'REJECTED' ? 'HIGH' : 'NORMAL',
      title: notifTitle,
      message:
        cleanRemarks ||
        (status === 'APPROVED' && existing.requestType === 'PHONE_CHANGE'
          ? `Your phone number change request was approved by ${actor.fullName} and your profile has been updated.`
          : `Your request was marked ${finalStatus.replace(/_/g, ' ').toLowerCase()} by ${actor.fullName}.`),
      metadata: { requestId: updated.id, actionView: 'requests' },
      createdBy: actor.id,
    });

    await writeAudit({
      actor,
      action: `CHANGE_REQUEST_${status}`,
      entityType: 'change_request',
      entityId: updated.id,
      summary: `${status.replace(/_/g, ' ')} request "${updated.title}" (Request #${updated.id}).`,
    });

    res.json({
      ...updated,
      ...(generatedTempPassword ? { generatedTempPassword } : {}),
    });
  } catch (err) {
    console.error('Review change request error:', err);
    res.status(500).json({ error: 'Failed to update change request.' });
  }
});

// ============================================================================
// TARGETED NOTIFICATIONS (STRICT RECIPIENT SCOPING + PER-USER READ TRACKING)
// ============================================================================

router.get('/notifications', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    const [all, userRow, allAcks] = await Promise.all([
      db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(80),
      db.select({ preferences: users.preferences }).from(users).where(eq(users.id, u.id)).limit(1),
      db.select().from(notificationAcknowledgments),
    ]);
    const rawPrefs = ((userRow[0]?.preferences as Record<string, unknown>) || {});
    const readIds = new Set<number>(
      Array.isArray(rawPrefs.readNotificationIds)
        ? (rawPrefs.readNotificationIds as number[])
        : []
    );

    const ackCountMap = new Map<number, number>();
    const ackedByMeSet = new Set<number>();
    for (const a of allAcks) {
      ackCountMap.set(a.notificationId, (ackCountMap.get(a.notificationId) || 0) + 1);
      if (a.userId === u.id) ackedByMeSet.add(a.notificationId);
    }

    const isTopAdmin = TOP_ADMIN_ROLES.includes(u.role);

    const nowMs = Date.now();
    const mine = all.filter((n) => {
      const meta = (n.metadata as Record<string, unknown>) || {};
      // Enforce scheduledFor & expiresAt for non-admin recipients
      if (!isTopAdmin) {
        if (typeof meta.scheduledFor === 'string' && meta.scheduledFor) {
          const schedMs = new Date(meta.scheduledFor).getTime();
          if (!Number.isNaN(schedMs) && schedMs > nowMs) return false;
        }
        if (typeof meta.expiresAt === 'string' && meta.expiresAt) {
          const expMs = new Date(meta.expiresAt).getTime();
          if (!Number.isNaN(expMs) && expMs < nowMs) return false;
        }
      }
      // Direct user-targeted notification: strictly only visible to that recipient
      if (n.userId !== null && n.userId !== undefined) {
        return n.userId === u.id;
      }
      // Role-targeted notification: strictly only visible to matching role
      if (n.targetRole && n.targetRole !== u.role) {
        return false;
      }
      // Semester-targeted notification
      if (meta.targetSemester && !isTopAdmin && !ADMIN_ROLES.includes(u.role)) {
        if (Number(meta.targetSemester) !== u.semester) return false;
      }
      // Section-targeted notification: only matching section (or dept/top admins)
      if (n.targetSectionId) {
        if (isTopAdmin) return true;
        if (ADMIN_ROLES.includes(u.role) && (!u.departmentId || n.targetDepartmentId === u.departmentId)) {
          return true;
        }
        return u.sectionId === n.targetSectionId;
      }
      // Basic unverified faculty see ONLY direct notifications to them and public broadcast announcements
      if (isBasicUnverifiedFaculty(u)) {
        if (n.targetRole && n.targetRole !== 'FACULTY') return false;
        if (n.targetSectionId || n.targetDepartmentId || meta.targetSemester) return false;
        return ['OFFICIAL_NOTICE', 'ANNOUNCEMENT', 'GENERAL', 'EVENT', 'EVENT_REMINDER', 'HOLIDAY'].includes(
          String(n.category || '').toUpperCase()
        ) || n.targetRole === null;
      }
      // Department-targeted notification: only matching department (or top admins)
      if (n.targetDepartmentId) {
        if (isTopAdmin) return true;
        return u.departmentId === n.targetDepartmentId;
      }
      return true;
    });

    res.json(
      mine.map((n) => {
        const meta = (n.metadata as Record<string, unknown>) || {};
        const requiresAck = Boolean(meta.requiresAck) || n.category === 'ROOM_CHANGE';
        return {
          ...n,
          isRead: n.userId === u.id ? n.isRead : readIds.has(n.id),
          requiresAck,
          acknowledgedByMe: ackedByMeSet.has(n.id),
          acknowledgmentCount: ackCountMap.get(n.id) || 0,
        };
      })
    );
  } catch (err) {
    console.error('Notifications error:', err);
    res.status(500).json({ error: 'Unable to load notifications.' });
  }
});

router.post('/notifications', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { title, message, category, priority, targetRole, targetDepartmentId, targetSectionId } = req.body || {};
    if (!title?.trim() || !message?.trim()) {
      return res.status(400).json({ error: 'Title and message are required.' });
    }
    const [created] = await db
      .insert(notifications)
      .values({
        title: title.trim(),
        message: message.trim(),
        category: category || 'OFFICIAL_NOTICE',
        priority: priority || 'NORMAL',
        targetRole: targetRole || null,
        targetDepartmentId: targetDepartmentId ? Number(targetDepartmentId) : null,
        targetSectionId: targetSectionId ? Number(targetSectionId) : null,
        createdBy: req.authUser!.id,
        isDemo: false,
      })
      .returning();

    await writeAudit({
      actor: req.authUser,
      action: 'PUBLISH_ANNOUNCEMENT',
      entityType: 'notification',
      entityId: created.id,
      summary: `Published targeted announcement: "${created.title}".`,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('Create notification error:', err);
    res.status(500).json({ error: 'Failed to publish announcement.' });
  }
});

router.patch('/notifications/:id/read', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    const notifId = Number(req.params.id);
    const [notif] = await db.select().from(notifications).where(eq(notifications.id, notifId)).limit(1);
    if (!notif) return res.status(404).json({ error: 'Notification not found.' });

    if (notif.userId === u.id) {
      await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, notifId));
    } else if (notif.userId === null) {
      // Broadcast notification: track read per user in user preferences
      const [row] = await db.select({ preferences: users.preferences }).from(users).where(eq(users.id, u.id)).limit(1);
      const rawPrefs = ((row?.preferences as Record<string, unknown>) || {});
      const prev = Array.isArray(rawPrefs.readNotificationIds) ? (rawPrefs.readNotificationIds as number[]) : [];
      const next = Array.from(new Set([...prev, notifId])).slice(-200);
      await db.update(users).set({ preferences: { ...rawPrefs, readNotificationIds: next } }).where(eq(users.id, u.id));
    } else {
      return res.status(403).json({ error: 'Not authorized to modify this notification.' });
    }
    res.json({ updated: true });
  } catch {
    res.status(500).json({ error: 'Failed to mark notification as read.' });
  }
});

router.post('/notifications/read-all', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    // Mark direct user notifications read
    await db.update(notifications).set({ isRead: true }).where(eq(notifications.userId, u.id));

    // Mark current broadcast notifications read for this user only
    const broadcasts = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(sql`${notifications.userId} IS NULL`)
      .orderBy(desc(notifications.createdAt))
      .limit(100);
    const [row] = await db.select({ preferences: users.preferences }).from(users).where(eq(users.id, u.id)).limit(1);
    const rawPrefs = ((row?.preferences as Record<string, unknown>) || {});
    const prev = Array.isArray(rawPrefs.readNotificationIds) ? (rawPrefs.readNotificationIds as number[]) : [];
    const next = Array.from(new Set([...prev, ...broadcasts.map((b) => b.id)])).slice(-200);
    await db.update(users).set({ preferences: { ...rawPrefs, readNotificationIds: next } }).where(eq(users.id, u.id));

    res.json({ updated: true });
  } catch {
    res.status(500).json({ error: 'Failed to mark notifications as read.' });
  }
});

router.get('/search', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isStaff = STAFF_ROLES.includes(actor.role);
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ results: [] });
    const pattern = `%${q}%`;

    const [foundSubjects, foundFaculty, foundRooms, foundEvents, foundNotices] = await Promise.all([
      isStaff
        ? db.select().from(subjects).where(or(ilike(subjects.name, pattern), ilike(subjects.code, pattern))).limit(8)
        : Promise.resolve([]),
      isStaff
        ? db.select().from(facultyProfiles).where(or(ilike(facultyProfiles.fullName, pattern), ilike(facultyProfiles.email, pattern))).limit(8)
        : Promise.resolve([]),
      isStaff
        ? db.select().from(rooms).where(or(ilike(rooms.roomNumber, pattern), ilike(rooms.building, pattern))).limit(8)
        : Promise.resolve([]),
      db.select().from(events).where(or(ilike(events.title, pattern), ilike(events.category, pattern), ilike(events.venue, pattern))).limit(8),
      db.select().from(notifications).where(or(ilike(notifications.title, pattern), ilike(notifications.message, pattern))).limit(6),
    ]);

    const visibleEvents = isStaff
      ? foundEvents
      : foundEvents.filter((e) => !['PENDING_APPROVAL', 'REJECTED'].includes(e.status));
    const visibleNotices = foundNotices.filter(
      (n) => (!n.userId || n.userId === actor.id) && (!n.targetRole || n.targetRole === actor.role)
    );

    const results = [
      ...foundSubjects.map((s) => ({ type: 'SUBJECT', id: s.id, title: `${s.code} — ${s.name}`, subtitle: `Semester ${s.semester} · ${s.credits} Credits`, targetView: 'academics' })),
      ...foundFaculty.map((f) => ({ type: 'FACULTY', id: f.id, title: f.fullName, subtitle: `${f.designation} · ${f.email}`, targetView: 'faculty' })),
      ...foundRooms.map((r) => ({ type: 'ROOM', id: r.id, title: `${r.roomNumber} (${r.roomType.replace('_', ' ')})`, subtitle: `${r.building} · Capacity ${r.capacity}`, targetView: 'rooms' })),
      ...visibleEvents.map((e) => ({ type: 'EVENT', id: e.id, title: e.title, subtitle: `${e.category} · ${e.eventDate} · ${e.venue}`, targetView: 'events' })),
      ...visibleNotices.map((n) => ({ type: 'NOTICE', id: n.id, title: n.title, subtitle: n.category.replace('_', ' '), targetView: 'notifications' })),
    ];

    res.json({ results });
  } catch (err) {
    console.error('Global search error:', err);
    res.status(500).json({ error: 'Search failed.' });
  }
});

router.get('/audit-logs', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const moduleFilter = typeof req.query.module === 'string' ? req.query.module.toLowerCase() : '';
    const rows = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(120);
    // Never expose raw sensitive payloads to general audit log view
    const sanitized = rows
      .filter((r) => (!moduleFilter || moduleFilter === 'all' ? true : r.entityType.toLowerCase().includes(moduleFilter)))
      .map((r) => ({
        id: r.id,
        actorEmail: r.actorEmail || 'system',
        actorRole: r.actorRole || 'SYSTEM',
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        summary: r.summary,
        createdAt: r.createdAt,
      }));
    res.json(sanitized);
  } catch {
    res.status(500).json({ error: 'Unable to load audit logs.' });
  }
});

// ============================================================================
// 7. COMPLETE ADMIN USER & ACCOUNT MANAGEMENT
// ============================================================================

const ALL_USER_ROLES: UserRole[] = [
  'SUPER_ADMIN',
  'COLLEGE_ADMIN',
  'DEAN',
  'DEPT_ADMIN',
  'HOD',
  'FACULTY',
  'NON_FACULTY',
  'CR',
  'STUDENT',
];

const VALID_ACCOUNT_STATUSES: AccountStatus[] = [
  'ACTIVE',
  'PENDING_APPROVAL',
  'DISABLED',
  'TRANSFERRED_OUT',
  'PASSED_OUT',
  'SUSPENDED',
];

function normalizeDobString(raw: unknown): { value: string | null; ddmmyyyy: string | null; valid: boolean } {
  const res = normalizeDob(raw);
  return { value: res.iso, ddmmyyyy: res.ddmmyyyy, valid: res.valid };
}

router.get('/users', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const [rows, allFac, allEntries, allSubjects, allSections, allDepts, activeFacultyRoomMap] = await Promise.all([
      isTopAdmin || !actor.departmentId
        ? db.select().from(users).orderBy(users.role, users.fullName)
        : db.select().from(users).where(eq(users.departmentId, actor.departmentId)).orderBy(users.role, users.fullName),
      db.select().from(facultyProfiles),
      db.select().from(timetableEntries),
      db.select().from(subjects),
      db.select().from(sections),
      db.select().from(departments),
      getActiveFacultyRoomMap(),
    ]);

    const facByUserId = new Map<number, typeof allFac[number]>();
    const facByEmail = new Map<string, typeof allFac[number]>();
    for (const f of allFac) {
      if (f.userId) facByUserId.set(f.userId, f);
      facByEmail.set(f.email.toLowerCase(), f);
    }
    const subjById = new Map(allSubjects.map((s) => [s.id, `${s.code} ${s.name}`]));
    const deptById = new Map(allDepts.map((d) => [d.id, d.code]));
    const secById = new Map(allSections.map((s) => [s.id, `${deptById.get(s.departmentId) || ''} Sem ${s.semester}-${s.name}`]));

    res.json(
      rows.map((row) => {
        const safe = toAuthenticatedUser(row);
        const fac = facByUserId.get(row.id) || facByEmail.get(row.email.toLowerCase());
        const facEntries = fac ? allEntries.filter((e) => e.facultyId === fac.id && !e.isCancelled) : [];
        const assignedHours = facEntries.reduce((sum, e) => sum + e.durationSlots, 0);
        const assignedSubjects = Array.from(
          new Set(facEntries.map((e) => (e.subjectId ? subjById.get(e.subjectId) : e.title)).filter(Boolean) as string[])
        );
        const assignedSections = Array.from(
          new Set(facEntries.map((e) => secById.get(e.sectionId)).filter(Boolean) as string[])
        );

        return {
          id: safe.id,
          prn: safe.prn,
          employeeId: safe.employeeId || fac?.facultyCode || null,
          email: safe.email,
          fullName: safe.fullName,
          dob: safe.dob,
          fatherName: safe.fatherName,
          role: safe.role,
          authorizedRoles: safe.authorizedRoles,
          departmentId: safe.departmentId,
          semester: safe.semester,
          sectionId: safe.sectionId,
          labBatch: safe.labBatch,
          academicYear: safe.academicYear,
          phone: safe.phone,
          designation: safe.designation || fac?.designation || null,
          facultyId: fac?.id ?? null,
          facultyCode: fac?.facultyCode ?? safe.employeeId ?? null,
          maxWeeklyHours: fac?.maxWeeklyHours ?? null,
          assignedRoom: fac ? activeFacultyRoomMap.get(fac.id) || null : null,
          assignedHours,
          assignedSubjects,
          assignedSections,
          mustResetPassword: safe.mustResetPassword,
          tempPasswordExpiresAt: safe.tempPasswordExpiresAt,
          passwordNotSet: safe.passwordNotSet,
          facultyVerified: safe.facultyVerified,
          isBasicFaculty: safe.isBasicFaculty,
          needsBranchAssignment: (() => {
            const rawPrefs = row.preferences as Record<string, unknown> | null;
            const pending = rawPrefs?.pendingOnboarding as Record<string, unknown> | null;
            return Boolean(safe.role === 'STUDENT' && !safe.departmentId && pending?.needsBranchAssignment);
          })(),
          active: row.active,
          accountStatus: safe.accountStatus,
          disabledReason: safe.disabledReason,
          disabledEffectiveDate: safe.disabledEffectiveDate,
          lastLoginAt: safe.lastLoginAt,
          isDemo: safe.isDemo,
          googleLinked: Boolean(safe.uid),
          joiningYear: (() => {
            if (row.joiningYear != null) return row.joiningYear;
            const rawPrefs = row.preferences as Record<string, unknown> | null;
            const direct = rawPrefs?.joiningYear;
            if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
            const pending = rawPrefs?.pendingOnboarding as Record<string, unknown> | null;
            const fromPending = pending?.joiningYear;
            return typeof fromPending === 'number' && Number.isFinite(fromPending) ? fromPending : null;
          })(),
          yearOfStudy: row.yearOfStudy ?? null,
          academicReviewStatus: row.academicReviewStatus ?? null,
          academicAssignment:
            ((row.preferences as Record<string, unknown> | null)?.academicAssignment as Record<string, unknown> | null) || null,
          pendingOnboarding:
            ((row.preferences as Record<string, unknown> | null)?.pendingOnboarding as Record<string, unknown> | null) || null,
          createdAt: row.createdAt,
        };
      })
    );
  } catch (err) {
    console.error('Load users error:', err);
    res.status(500).json({ error: 'Unable to load users.' });
  }
});

// Read-only duplicate report (case-insensitive email, normalized PRN, normalized Employee ID). Never merges or deletes.
router.get('/users/duplicates', requireAuth, requireRoles(...ADMIN_ROLES), async (_req: AuthRequest, res: Response) => {
  try {
    const report = await findDuplicateIdentifiers();
    res.json(report);
  } catch (err) {
    console.error('Duplicate identifier report error:', err);
    res.status(500).json({ error: 'Unable to generate duplicate report.' });
  }
});

// Approve a pending Google Sign-In account and assign official PRN/ID, department, section, semester, and role
router.post('/users/:id/approve', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const {
      fullName,
      role,
      prn,
      employeeId,
      departmentId,
      semester,
      sectionId,
      labBatch,
      academicYear,
      issuePassword,
    } = req.body || {};

    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });
    if (existing.accountStatus !== 'PENDING_APPROVAL') {
      return res.status(400).json({ error: 'Only pending-approval accounts can be approved here.' });
    }

    const rawRequestedRole = typeof role === 'string' && role.trim() ? role.trim().toUpperCase() : '';
    if (existing.role === 'UNASSIGNED' && !rawRequestedRole) {
      return res.status(400).json({ error: 'Please select a verified role before approving this account.' });
    }
    const targetRole = (rawRequestedRole || (existing.role === 'UNASSIGNED' ? '' : existing.role) || 'STUDENT').toUpperCase() as UserRole;
    if (!ALL_USER_ROLES.includes(targetRole)) {
      return res.status(400).json({ error: 'Invalid role selected.' });
    }
    if (ADMIN_ROLES.includes(targetRole) && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'Only the Super Admin (Principal, VVCE) can approve accounts with an administrator role.',
      });
    }

    const isStudentRole = targetRole === 'STUDENT' || targetRole === 'CR';
    const rawPrnInput = typeof prn === 'string' && prn.trim() ? prn : existing.prn;
    const cleanPrn = isStudentRole && rawPrnInput ? formatPrnForStorage(rawPrnInput) : null;
    const cleanPrnKey = cleanPrn ? normalizeIdentifierKey(cleanPrn) : null;
    const cleanEmpId = typeof employeeId === 'string' && employeeId.trim() ? normalizeIdentifierKey(employeeId) : null;
    if (isStudentRole && !cleanPrn) {
      return res.status(400).json({ error: 'Official PRN / USN is required before approving a student account.' });
    }
    if (!isStudentRole && !ADMIN_ROLES.includes(targetRole) && !cleanEmpId) {
      return res.status(400).json({ error: 'Employee ID is required before approving a faculty/staff account.' });
    }

    const conflictConds = [];
    if (cleanPrnKey) conflictConds.push(sql`UPPER(REPLACE(COALESCE(${users.prn}, ''), ' ', '')) = ${cleanPrnKey}`);
    if (cleanEmpId) conflictConds.push(sql`UPPER(REPLACE(COALESCE(${users.employeeId}, ''), ' ', '')) = ${cleanEmpId}`);
    if (conflictConds.length > 0) {
      const conflicts = await db
        .select({ id: users.id, prn: users.prn, employeeId: users.employeeId })
        .from(users)
        .where(and(or(...conflictConds), sql`${users.id} <> ${id}`))
        .limit(1);
      if (conflicts[0]) {
        return res.status(409).json({
          error: cleanPrn && conflicts[0].prn
            ? 'Another account already uses this PRN / USN. Review duplicates before approving.'
            : 'Another account already uses this Employee ID. Review duplicates before approving.',
        });
      }
    }

    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const resolvedDeptId =
      !isTopAdmin && actor.departmentId
        ? actor.departmentId
        : departmentId
        ? Number(departmentId)
        : existing.departmentId ?? null;

    const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
    const prevPending = (existingPrefs.pendingOnboarding as Record<string, unknown>) || {};
    const nextPrefs: Record<string, unknown> = {
      ...existingPrefs,
      adminEdited: true,
      ...(targetRole === 'FACULTY'
        ? { facultyVerified: true, accessTier: 'VERIFIED' }
        : {}),
      pendingOnboarding: {
        ...prevPending,
        needsAdminReview: false,
        needsBranchAssignment: false,
        adminEdited: true,
        verified: true,
        approved: true,
        approvedAt: new Date().toISOString(),
        approvedBy: actor.id,
      },
    };

    const updateSet: Record<string, unknown> = {
      fullName: typeof fullName === 'string' && fullName.trim().length >= 2 ? fullName.trim() : existing.fullName,
      role: targetRole,
      prn: isStudentRole ? cleanPrn : null,
      employeeId: !isStudentRole ? cleanEmpId : null,
      departmentId: resolvedDeptId,
      semester: isStudentRole && semester ? Number(semester) : existing.semester,
      sectionId: isStudentRole && sectionId ? Number(sectionId) : existing.sectionId,
      labBatch: isStudentRole && labBatch ? String(labBatch).trim() : existing.labBatch,
      academicYear: typeof academicYear === 'string' && academicYear.trim() ? academicYear.trim() : existing.academicYear || '2026-27',
      accountStatus: 'ACTIVE',
      active: true,
      disabledReason: null,
      disabledEffectiveDate: null,
      preferences: nextPrefs,
    };

    let deliveryStatus: string | undefined;
    let tempPasswordExpiresAt: string | undefined;
    let temporaryPassword: string | undefined;
    let usedDefaultPassword = false;

    if (issuePassword === true && !existing.passwordHash) {
      const passSpec = resolveInitialAccountPassword({ role: targetRole });
      updateSet.passwordHash = hashPassword(passSpec.password);
      updateSet.tempPasswordExpiresAt = passSpec.expiresAt;
      updateSet.mustResetPassword = passSpec.mustResetPassword;
      if (passSpec.expiresAt) {
        tempPasswordExpiresAt = passSpec.expiresAt.toISOString();
      }
      usedDefaultPassword = passSpec.usedDefaultPassword;
      if (passSpec.usedDefaultPassword) {
        nextPrefs.usingDefaultPassword = true;
      } else {
        delete nextPrefs.usingDefaultPassword;
      }

      const loginIdDisplay = (isStudentRole ? cleanPrn : cleanEmpId) || existing.email;
      const delivery = passSpec.usedDefaultPassword
        ? await deliverDefaultPasswordNoticeEmail({
            to: existing.email,
            recipientName: String(updateSet.fullName),
            loginId: loginIdDisplay,
            expiresAt: passSpec.expiresAt,
            heading: 'Your VVCE SmartCampus Account Is Approved',
            subject: '[VVCE SmartCampus] Account Approved',
            intro: `Your pending ${targetRole.replace(/_/g, ' ')} account has been approved by ${actor.fullName}. Sign in with Google or use the institutional default password (no expiry). You can change it anytime from My Profile > Security.`,
          })
        : await deliverOneTimePasswordEmail({
            to: existing.email,
            recipientName: String(updateSet.fullName),
            loginId: loginIdDisplay,
            temporaryPassword: passSpec.password,
            expiresAt: passSpec.expiresAt!,
            heading: 'Your VVCE SmartCampus Account Is Approved',
            subject: '[VVCE SmartCampus] Account Approved — One-Time Password',
            intro: `Your pending ${targetRole.replace(/_/g, ' ')} account has been approved by ${actor.fullName}. Sign in with Google or use the one-time password below within ${ONE_TIME_PASSWORD_TTL_HOURS} hours.`,
          });
      deliveryStatus = passSpec.usedDefaultPassword ? 'DEFAULT_POLICY' : delivery.deliveryStatus;
      if (!passSpec.usedDefaultPassword && delivery.deliveryStatus === 'SHOW_ONCE') {
        temporaryPassword = passSpec.password;
      }
    }

    const [updated] = await db.update(users).set(updateSet).where(eq(users.id, id)).returning();

    await db.insert(notifications).values({
      userId: updated.id,
      category: 'OFFICIAL_NOTICE',
      priority: 'NORMAL',
      title: 'Account Approved',
      message: `Your VVCE SmartCampus account has been approved as ${targetRole.replace(/_/g, ' ')} by ${actor.fullName}.`,
      metadata: { actionView: 'dashboard' },
      createdBy: actor.id,
    });

    await writeAudit({
      actor,
      action: 'APPROVE_PENDING_USER',
      entityType: 'user',
      entityId: updated.id,
      summary: `Approved pending account ${updated.email} as ${targetRole} (${isStudentRole ? cleanPrn : cleanEmpId}). Preserved Google link: ${Boolean(updated.uid)}.`,
    });

    res.json({
      approved: true,
      user: toAuthenticatedUser(updated),
      usedDefaultPassword,
      ...(deliveryStatus ? { deliveryStatus } : {}),
      ...(tempPasswordExpiresAt ? { tempPasswordExpiresAt } : {}),
      ...(temporaryPassword ? { temporaryPassword } : {}),
    });
  } catch (err) {
    console.error('Approve pending user error:', err);
    res.status(500).json({ error: 'Unable to approve pending account.' });
  }
});

router.post('/users/:id/reject', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 300)
      : 'Pending registration rejected by administrator.';

    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });
    if (existing.accountStatus !== 'PENDING_APPROVAL') {
      return res.status(400).json({ error: 'Only pending-approval accounts can be rejected here.' });
    }

    const [updated] = await db
      .update(users)
      .set({
        active: false,
        accountStatus: 'DISABLED',
        disabledReason: reason,
        disabledEffectiveDate: new Date().toISOString().slice(0, 10),
        tokenVersion: (existing.tokenVersion || 1) + 1,
      })
      .where(eq(users.id, id))
      .returning();

    await writeAudit({
      actor,
      action: 'REJECT_PENDING_USER',
      entityType: 'user',
      entityId: updated.id,
      summary: `Rejected pending account ${updated.email} — ${reason}`,
    });

    res.json({ rejected: true, user: toAuthenticatedUser(updated) });
  } catch (err) {
    console.error('Reject pending user error:', err);
    res.status(500).json({ error: 'Unable to reject pending account.' });
  }
});

router.post('/users', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const {
      fullName,
      email,
      prn,
      employeeId,
      dob,
      fatherName,
      role,
      password,
      departmentId,
      semester,
      sectionId,
      labBatch,
      academicYear,
      phone,
      designation,
      facultyCode,
      maxWeeklyHours,
      active,
      preferredRoomId,
      skipAutoRoomAllocation,
    } = req.body || {};

    const cleanName = typeof fullName === 'string' ? fullName.trim() : '';
    const targetRole = String(role || 'STUDENT').toUpperCase() as UserRole;
    const isStudentRole = targetRole === 'STUDENT' || targetRole === 'CR';
    const isAdminTarget = ADMIN_ROLES.includes(targetRole);
    const cleanPrn = typeof prn === 'string' && prn.trim() ? formatPrnForStorage(prn) : null;
    const cleanEmpId =
      typeof employeeId === 'string' && employeeId.trim()
        ? employeeId.trim().replace(/\s+/g, '').toUpperCase()
        : typeof facultyCode === 'string' && facultyCode.trim()
        ? facultyCode.trim().replace(/\s+/g, '').toUpperCase()
        : null;

    if (!cleanName || cleanName.length < 2) {
      return res.status(400).json({ error: 'Full name is required.' });
    }
    if (!ALL_USER_ROLES.includes(targetRole)) {
      return res.status(400).json({ error: 'Invalid account role selected.' });
    }

    // Strict Super Admin exclusivity: ONLY SUPER_ADMIN can create any admin role (COLLEGE_ADMIN, DEAN, HOD, DEPT_ADMIN, SUPER_ADMIN)
    if (isAdminTarget && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'Only the Super Admin (Principal, VVCE) can add administrator accounts (College Admin, Dean, HOD, Dept Admin).',
      });
    }

    if (isStudentRole && !cleanPrn) {
      return res.status(400).json({ error: 'PRN / USN is required for Student and CR accounts.' });
    }
    if (!isStudentRole && !isAdminTarget && !cleanEmpId) {
      return res.status(400).json({ error: 'Employee / College ID is required for Faculty and Non-faculty accounts.' });
    }

    const dobCheck = normalizeDobString(dob);
    if (!dobCheck.valid) {
      return res.status(400).json({ error: 'Invalid DOB format. Use YYYY-MM-DD or DD/MM/YYYY.' });
    }

    // Official email rules: must end with @vvce.ac.in if provided; if blank, auto-set to <prn/employeeId>@vvce.ac.in (lowercase)
    const rawEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (rawEmail && !isAllowedCollegeEmail(rawEmail)) {
      return res.status(400).json({
        error: 'Only official @vvce.ac.in college emails are allowed. Personal email domains are not accepted.',
      });
    }
    if (isAdminTarget && !rawEmail) {
      return res.status(400).json({ error: 'An official @vvce.ac.in email address is required for Admin accounts.' });
    }
    const loginIdBase = (isStudentRole ? cleanPrn : cleanEmpId) || `usr${Date.now()}`;
    const cleanEmail = rawEmail || `${loginIdBase.toLowerCase().replace(/[^a-z0-9._-]/g, '')}@vvce.ac.in`;

    // Security policy: DEFAULT_USER_PASSWORD applies ONLY to STUDENT, CR, and FACULTY when configured
    // (never expires, no forced change). All other roles (and whenever unset) receive a cryptographically
    // random 72-hour one-time password with forced change.
    // Date of Birth (DOB) is strictly optional profile metadata and is NEVER used as a password.
    const suppliedPass = typeof password === 'string' ? password.trim() : '';
    if (isAdminTarget && suppliedPass) {
      const strengthErr = validateStrongPassword(suppliedPass);
      if (strengthErr) {
        return res.status(400).json({ error: strengthErr });
      }
    }
    const passSpec = resolveInitialAccountPassword({
      role: targetRole,
      suppliedAdminPassword: isAdminTarget && suppliedPass ? suppliedPass : null,
    });
    const initialPassword = passSpec.password;
    const passwordMode = passSpec.passwordMode;
    const tempPasswordExpiresAt = passSpec.expiresAt;

    const prefs: Record<string, unknown> = {};
    if (typeof phone === 'string' && phone.trim()) {
      prefs.phone = phone.trim().slice(0, 20);
    }
    if (typeof designation === 'string' && designation.trim()) {
      prefs.designation = designation.trim().slice(0, 80);
    }
    if (passSpec.usedDefaultPassword) {
      prefs.usingDefaultPassword = true;
    }

    // Check duplicate email, PRN, or Employee ID
    const dupConditions = [sql`LOWER(${users.email}) = ${cleanEmail}`];
    if (cleanPrn) dupConditions.push(sql`UPPER(REPLACE(COALESCE(${users.prn}, ''), ' ', '')) = ${normalizeIdentifierKey(cleanPrn)}`);
    if (cleanEmpId) dupConditions.push(sql`UPPER(REPLACE(COALESCE(${users.employeeId}, ''), ' ', '')) = ${cleanEmpId}`);

    const dupUser = await db
      .select({ id: users.id, email: users.email, prn: users.prn, employeeId: users.employeeId })
      .from(users)
      .where(or(...dupConditions))
      .limit(1);
    if (dupUser[0]) {
      return res.status(409).json({
        error:
          cleanPrn && dupUser[0].prn?.toUpperCase() === cleanPrn
            ? 'An account with this PRN / USN already exists.'
            : cleanEmpId && dupUser[0].employeeId?.toUpperCase() === cleanEmpId
            ? 'An account with this Employee ID already exists.'
            : 'An account with this email address already exists.',
      });
    }

    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const resolvedDeptId =
      !isTopAdmin && actor.departmentId
        ? actor.departmentId
        : departmentId
        ? Number(departmentId)
        : null;

    const isActive = active !== undefined ? Boolean(active) : true;
    const [created] = await db
      .insert(users)
      .values({
        prn: isStudentRole ? cleanPrn : null,
        employeeId: !isStudentRole ? cleanEmpId : null,
        email: cleanEmail,
        fullName: cleanName,
        dob: dobCheck.value,
        fatherName: typeof fatherName === 'string' && fatherName.trim() ? fatherName.trim().slice(0, 100) : null,
        role: targetRole,
        passwordHash: hashPassword(initialPassword),
        tempPasswordExpiresAt,
        mustResetPassword: passSpec.mustResetPassword,
        departmentId: resolvedDeptId,
        semester: isStudentRole && semester ? Number(semester) : null,
        sectionId: isStudentRole && sectionId ? Number(sectionId) : null,
        labBatch: isStudentRole && labBatch ? String(labBatch).trim() : null,
        academicYear: typeof academicYear === 'string' && academicYear.trim() ? academicYear.trim() : '2026-27',
        accountStatus: isActive ? 'ACTIVE' : 'DISABLED',
        tokenVersion: 1,
        preferences: prefs,
        active: isActive,
        isDemo: false,
      })
      .returning();

    let createdFacultyCode: string | null = cleanEmpId;
    let createdFacultyId: number | null = null;
    let roomAllocation = null;
    if (['FACULTY', 'HOD', 'DEAN'].includes(targetRole) && resolvedDeptId) {
      const existingFac = await db
        .select({ id: facultyProfiles.id, facultyCode: facultyProfiles.facultyCode, designation: facultyProfiles.designation })
        .from(facultyProfiles)
        .where(eq(facultyProfiles.email, cleanEmail))
        .limit(1);
      const schedSettings = await getSchedulingBuildingSettings();
      let resolvedDesignation = typeof designation === 'string' && designation.trim() ? designation.trim() : '';
      if (!existingFac[0]) {
        const defaultDesig =
          targetRole === 'DEAN'
            ? 'Dean & Professor'
            : targetRole === 'HOD'
            ? 'Professor & HOD'
            : 'Assistant Professor';
        resolvedDesignation = resolvedDesignation || defaultDesig;
        createdFacultyCode = cleanEmpId || `VVCE-${targetRole.slice(0, 3)}-${created.id}`;
        const [insertedFac] = await db
          .insert(facultyProfiles)
          .values({
            userId: created.id,
            facultyCode: createdFacultyCode,
            fullName: cleanName,
            email: cleanEmail,
            departmentId: resolvedDeptId,
            designation: resolvedDesignation,
            qualification: targetRole === 'FACULTY' ? 'M.Tech / Ph.D.' : 'Ph.D.',
            maxWeeklyHours: maxWeeklyHours ? Number(maxWeeklyHours) : targetRole === 'FACULTY' ? 16 : 12,
            maxDailyHours: 4,
            maxSubjects: schedSettings.defaultMaxSubjects,
            crossDepartmentAllowed: true,
            status: isActive ? 'ACTIVE' : 'INACTIVE',
            isDemo: false,
          })
          .onConflictDoNothing()
          .returning();
        createdFacultyId = insertedFac?.id ?? null;
      } else {
        createdFacultyId = existingFac[0].id;
        createdFacultyCode = existingFac[0].facultyCode;
        resolvedDesignation = resolvedDesignation || existingFac[0].designation;
        // Link userId if not already linked
        await db.update(facultyProfiles).set({ userId: created.id }).where(eq(facultyProfiles.id, existingFac[0].id));
      }

      if (createdFacultyId) {
        roomAllocation = await autoAllocateFacultyRoom({
          facultyId: createdFacultyId,
          departmentId: resolvedDeptId,
          designation: resolvedDesignation,
          preferredRoomId: preferredRoomId ? Number(preferredRoomId) : null,
          skipAutoAllocation: Boolean(skipAutoRoomAllocation),
          actor: { id: actor.id, email: actor.email, role: actor.role, fullName: actor.fullName },
        }).catch((allocErr) => {
          console.error('Auto room allocation warning on POST /users:', allocErr);
          return null;
        });
      }
    }

    await db.insert(notifications).values({
      userId: created.id,
      category: 'OFFICIAL_NOTICE',
      priority: 'NORMAL',
      title: 'Welcome to VVCE SmartCampus',
      message: passSpec.usedDefaultPassword
        ? `Your ${targetRole.replace(/_/g, ' ')} account (${isStudentRole ? cleanPrn : cleanEmpId || cleanEmail}) has been provisioned by ${actor.fullName}. You can change your password anytime from My Profile > Security.`
        : `Your ${targetRole.replace(/_/g, ' ')} account (${isStudentRole ? cleanPrn : cleanEmpId || cleanEmail}) has been provisioned by ${actor.fullName}. You will be prompted to set a strong private password at first sign-in.`,
      metadata: { actionView: 'profile' },
      createdBy: actor.id,
    });

    const loginIdDisplay = created.prn || created.employeeId || created.email;
    const delivery =
      passwordMode === 'DEFAULT'
        ? await deliverDefaultPasswordNoticeEmail({
            to: created.email,
            recipientName: created.fullName,
            loginId: loginIdDisplay,
            expiresAt: tempPasswordExpiresAt,
            heading: 'Your VVCE SmartCampus Account Is Ready',
            subject: '[VVCE SmartCampus] Account Created',
            intro: `Your ${targetRole.replace(/_/g, ' ')} account has been created by ${actor.fullName}. Sign in using the institutional default password (no expiry). You can change it anytime from My Profile > Security.`,
          })
        : passwordMode === 'GENERATED'
        ? await deliverOneTimePasswordEmail({
            to: created.email,
            recipientName: created.fullName,
            loginId: loginIdDisplay,
            temporaryPassword: initialPassword,
            expiresAt: tempPasswordExpiresAt!,
            heading: 'Your VVCE SmartCampus Account Is Ready',
            subject: '[VVCE SmartCampus] Account Created — One-Time Password',
            intro: `Your ${targetRole.replace(/_/g, ' ')} account has been created by ${actor.fullName}. Use the one-time password below within ${ONE_TIME_PASSWORD_TTL_HOURS} hours to sign in and choose your personal password.`,
          })
        : { deliveryStatus: 'SHOW_ONCE' as const, emailed: false };

    const reportedDelivery = passwordMode === 'DEFAULT' ? 'DEFAULT_POLICY' : delivery.deliveryStatus;

    await writeAudit({
      actor,
      action: isAdminTarget ? 'ADMIN_CREATED' : 'CREATE_USER_ACCOUNT',
      entityType: 'user',
      entityId: created.id,
      summary:
        passwordMode === 'DEFAULT'
          ? `Created ${targetRole} account for ${created.fullName} (${created.email}, Login ID: ${loginIdDisplay}) with default password (no expiry, mode: ${passwordMode}, delivery: ${reportedDelivery}).`
          : `Created ${targetRole} account for ${created.fullName} (${created.email}, Login ID: ${loginIdDisplay}) with 72-hour initial expiry (mode: ${passwordMode}, delivery: ${reportedDelivery}).`,
    });

    const safe = toAuthenticatedUser(created);
    const shouldShowOnce = passwordMode === 'GENERATED' && delivery.deliveryStatus === 'SHOW_ONCE';
    res.status(201).json({
      ...safe,
      facultyId: createdFacultyId,
      facultyCode: createdFacultyCode,
      maxWeeklyHours: maxWeeklyHours ? Number(maxWeeklyHours) : null,
      active: created.active,
      createdAt: created.createdAt,
      passwordMode,
      usedDefaultPassword: passSpec.usedDefaultPassword,
      deliveryStatus: reportedDelivery,
      tempPasswordExpiresAt: tempPasswordExpiresAt ? tempPasswordExpiresAt.toISOString() : null,
      roomAllocation,
      ...(shouldShowOnce ? { temporaryPassword: initialPassword, oneTimeTempPassword: initialPassword } : {}),
    });
  } catch (err) {
    console.error('Create user error:', err);
    res.status(500).json({ error: 'Unable to create account right now.' });
  }
});

router.patch('/users/:id', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });

    const targetIsPrincipal = isPrincipalAccount(existing);
    const targetIsDean = isDeanAccount(existing);
    const targetIsPermanent = isPermanentAccount(existing);
    const targetIsAdmin = ADMIN_ROLES.includes(existing.role as UserRole);
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);

    if (targetIsAdmin && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'Only the Super Admin (Principal, VVCE) can modify administrator accounts.',
      });
    }
    if (!isTopAdmin && actor.departmentId && existing.departmentId !== actor.departmentId) {
      return res.status(403).json({ error: 'You can only manage accounts within your own department.' });
    }

    const b = req.body || {};
    const updates: Partial<typeof users.$inferInsert> = {};
    const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
    const nextPrefs: Record<string, unknown> = { ...existingPrefs };

    if (typeof b.fullName === 'string' && b.fullName.trim().length >= 2) {
      updates.fullName = b.fullName.trim();
    }
    if (typeof b.email === 'string' && b.email.trim()) {
      const cleanEmail = b.email.trim().toLowerCase();
      if (targetIsPrincipal && cleanEmail !== PRINCIPAL_EMAIL) {
        return res.status(403).json({ error: 'The Principal Super Admin email address cannot be changed.' });
      }
      if (targetIsDean && cleanEmail !== DEAN_EMAIL) {
        return res.status(403).json({ error: 'The permanent Dean email address cannot be changed.' });
      }
      if (!isAllowedCollegeEmail(cleanEmail) && b.adminApprovedPersonalEmail !== true) {
        return res.status(400).json({ error: 'Only official @vvce.ac.in college emails are allowed unless explicitly approved by an administrator.' });
      }
      if (cleanEmail !== existing.email) {
        const dup = await db.select({ id: users.id }).from(users).where(sql`LOWER(${users.email}) = ${cleanEmail}`).limit(1);
        if (dup[0] && dup[0].id !== id) {
          return res.status(409).json({ error: 'Another account already uses this email address.' });
        }
        updates.email = cleanEmail;
      }
    }
    if (b.prn !== undefined) {
      const cleanPrn = typeof b.prn === 'string' && b.prn.trim() ? formatPrnForStorage(b.prn) : null;
      const cleanPrnKey = cleanPrn ? normalizeIdentifierKey(cleanPrn) : null;
      if (cleanPrnKey && cleanPrnKey !== normalizeIdentifierKey(existing.prn)) {
        const dup = await db
          .select({ id: users.id })
          .from(users)
          .where(sql`UPPER(REPLACE(COALESCE(${users.prn}, ''), ' ', '')) = ${cleanPrnKey}`)
          .limit(1);
        if (dup[0] && dup[0].id !== id) {
          return res.status(409).json({ error: 'Another account already uses this PRN.' });
        }
      }
      updates.prn = cleanPrn;
    }

    if (b.employeeId !== undefined) {
      const cleanEmpId =
        typeof b.employeeId === 'string' && b.employeeId.trim()
          ? b.employeeId.trim().replace(/\s+/g, '').toUpperCase()
          : null;
      if (cleanEmpId && cleanEmpId !== existing.employeeId) {
        const dup = await db
          .select({ id: users.id })
          .from(users)
          .where(sql`UPPER(COALESCE(${users.employeeId}, '')) = ${cleanEmpId}`)
          .limit(1);
        if (dup[0] && dup[0].id !== id) {
          return res.status(409).json({ error: 'Another account already uses this Employee ID.' });
        }
      }
      updates.employeeId = cleanEmpId;
    }
    if (b.dob !== undefined) {
      const dobCheck = normalizeDobString(b.dob);
      if (!dobCheck.valid) {
        return res.status(400).json({ error: 'Invalid DOB format. Use YYYY-MM-DD or DD/MM/YYYY.' });
      }
      updates.dob = dobCheck.value;
    }
    if (b.fatherName !== undefined) {
      updates.fatherName = typeof b.fatherName === 'string' && b.fatherName.trim() ? b.fatherName.trim().slice(0, 120) : null;
    }

    if (b.role !== undefined) {
      const nextRole = String(b.role).toUpperCase() as UserRole;
      if (!ALL_USER_ROLES.includes(nextRole)) {
        return res.status(400).json({ error: 'Invalid role.' });
      }
      if (targetIsPrincipal && nextRole !== 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'The Principal Super Admin role cannot be changed.' });
      }
      if (targetIsDean && nextRole !== 'DEAN') {
        return res.status(403).json({ error: 'The permanent Dean role cannot be changed.' });
      }
      if (ADMIN_ROLES.includes(nextRole) && actor.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'Only the Super Admin can assign administrator roles.' });
      }
      updates.role = nextRole;
    }

    if (b.departmentId !== undefined) {
      updates.departmentId = b.departmentId ? Number(b.departmentId) : null;
    }
    if (b.semester !== undefined) {
      updates.semester = b.semester ? Number(b.semester) : null;
    }
    if (b.sectionId !== undefined) {
      updates.sectionId = b.sectionId ? Number(b.sectionId) : null;
    }
    if (b.labBatch !== undefined) {
      updates.labBatch = b.labBatch ? String(b.labBatch).trim() : null;
    }
    if (b.academicYear !== undefined && typeof b.academicYear === 'string' && b.academicYear.trim()) {
      updates.academicYear = b.academicYear.trim();
    }
    if (b.mustResetPassword !== undefined) {
      updates.mustResetPassword = Boolean(b.mustResetPassword);
    }
    if (b.active !== undefined) {
      if (targetIsPermanent && !b.active) {
        return res.status(403).json({
          error: targetIsPrincipal
            ? 'The Principal Super Admin account is permanent and cannot be disabled.'
            : 'The Dean account is permanent and cannot be disabled.',
        });
      }
      if (id === actor.id && !b.active) {
        return res.status(400).json({ error: 'You cannot deactivate your own currently signed-in account.' });
      }
      updates.active = Boolean(b.active);
      updates.accountStatus = b.active ? 'ACTIVE' : 'DISABLED';
      if (!b.active) {
        updates.tokenVersion = (existing.tokenVersion ?? 1) + 1;
      }
    }
    if (b.phone !== undefined) {
      nextPrefs.phone = typeof b.phone === 'string' && b.phone.trim() ? b.phone.trim().slice(0, 20) : null;
      updates.preferences = nextPrefs;
    }
    if (b.designation !== undefined) {
      nextPrefs.designation =
        typeof b.designation === 'string' && b.designation.trim() ? b.designation.trim().slice(0, 80) : null;
      updates.preferences = nextPrefs;
    }

    if (b.facultyVerified !== undefined && (existing.role === 'FACULTY' || updates.role === 'FACULTY')) {
      const nextVerified = Boolean(b.facultyVerified);
      nextPrefs.facultyVerified = nextVerified;
      nextPrefs.accessTier = nextVerified ? 'VERIFIED' : 'BASIC_UNVERIFIED';
      if (nextPrefs.pendingOnboarding && typeof nextPrefs.pendingOnboarding === 'object') {
        nextPrefs.pendingOnboarding = {
          ...(nextPrefs.pendingOnboarding as Record<string, unknown>),
          needsAdminReview: !nextVerified,
          verified: nextVerified,
          ...(nextVerified ? { verifiedAt: new Date().toISOString(), verifiedBy: actor.id } : {}),
        };
      }
      updates.preferences = nextPrefs;
    }

    if (b.adminApprovedPersonalEmail !== undefined && TOP_ADMIN_ROLES.includes(actor.role)) {
      nextPrefs.adminApprovedPersonalEmail = Boolean(b.adminApprovedPersonalEmail);
      updates.preferences = nextPrefs;
    }

    // Mark admin-corrected records so subsequent Google Sign-Ins never overwrite admin corrections
    if (
      updates.fullName !== undefined ||
      updates.prn !== undefined ||
      updates.employeeId !== undefined ||
      updates.role !== undefined ||
      updates.departmentId !== undefined ||
      updates.academicYear !== undefined ||
      b.facultyVerified !== undefined
    ) {
      nextPrefs.adminEdited = true;
      if (nextPrefs.pendingOnboarding && typeof nextPrefs.pendingOnboarding === 'object') {
        nextPrefs.pendingOnboarding = {
          ...(nextPrefs.pendingOnboarding as Record<string, unknown>),
          adminEdited: true,
          ...(updates.departmentId ? { needsBranchAssignment: false, needsAdminReview: false } : {}),
        };
      }
      updates.preferences = nextPrefs;
    }

    const [updated] = await db.update(users).set(updates).where(eq(users.id, id)).returning();

    // Sync linked faculty profile if applicable
    const [existingFac] = await db
      .select()
      .from(facultyProfiles)
      .where(or(eq(facultyProfiles.userId, id), eq(facultyProfiles.email, existing.email)))
      .limit(1);
    if (existingFac) {
      await db
        .update(facultyProfiles)
        .set({
          fullName: updated.fullName,
          email: updated.email,
          ...(updated.departmentId ? { departmentId: updated.departmentId } : {}),
          ...(typeof b.designation === 'string' && b.designation.trim() ? { designation: b.designation.trim() } : {}),
          ...(typeof b.facultyCode === 'string' && b.facultyCode.trim()
            ? { facultyCode: b.facultyCode.trim().toUpperCase() }
            : {}),
          ...(b.maxWeeklyHours ? { maxWeeklyHours: Number(b.maxWeeklyHours) } : {}),
          status: updated.active ? 'ACTIVE' : 'INACTIVE',
        })
        .where(eq(facultyProfiles.id, existingFac.id));
    }

    const updatedIsAdmin = ADMIN_ROLES.includes(updated.role as UserRole) || targetIsAdmin;
    let action = updatedIsAdmin ? 'ADMIN_UPDATED' : 'UPDATE_USER_ACCOUNT';
    if (b.active === false && existing.active) action = updatedIsAdmin ? 'ADMIN_DISABLED' : 'DEACTIVATE_USER';
    else if (b.active === true && !existing.active) action = updatedIsAdmin ? 'ADMIN_REACTIVATED' : 'REACTIVATE_USER';
    else if (b.role && b.role !== existing.role) action = updatedIsAdmin ? 'ADMIN_UPDATED' : 'UPDATE_USER_ROLE';

    await writeAudit({
      actor,
      action,
      entityType: 'user',
      entityId: updated.id,
      summary: `${action.replace(/_/g, ' ')} for ${updated.fullName} (${updated.email}) — role: ${updated.role}, active: ${updated.active}.`,
    });

    res.json({ ...toAuthenticatedUser(updated), active: updated.active });
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Unable to update user account.' });
  }
});

// Verify a basic auto-provisioned @vvce.ac.in Faculty account for full Faculty access
router.post('/users/:id/verify-faculty', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });
    if (existing.role !== 'FACULTY') {
      return res.status(400).json({ error: 'Only Faculty accounts can be verified here.' });
    }
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    if (!isTopAdmin && actor.departmentId && existing.departmentId && existing.departmentId !== actor.departmentId) {
      return res.status(403).json({ error: 'You can only verify faculty accounts within your own department.' });
    }

    const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
    const prevPending = (existingPrefs.pendingOnboarding as Record<string, unknown>) || {};
    const nowIso = new Date().toISOString();
    const nextPrefs: Record<string, unknown> = {
      ...existingPrefs,
      facultyVerified: true,
      accessTier: 'VERIFIED',
      adminEdited: true,
      pendingOnboarding: {
        ...prevPending,
        needsAdminReview: false,
        verified: true,
        verifiedAt: nowIso,
        verifiedBy: actor.id,
      },
    };

    const [updated] = await db
      .update(users)
      .set({
        preferences: nextPrefs as typeof users.$inferInsert['preferences'],
      })
      .where(eq(users.id, id))
      .returning();

    await db.insert(notifications).values({
      userId: updated.id,
      category: 'OFFICIAL_NOTICE',
      priority: 'NORMAL',
      title: 'Faculty Account Verified',
      message: `Your VVCE Faculty account has been verified by ${actor.fullName}. Full faculty access is now enabled.`,
      metadata: { actionView: 'dashboard' },
      createdBy: actor.id,
    });

    await writeAudit({
      actor,
      action: 'FACULTY_VERIFIED',
      entityType: 'user',
      entityId: updated.id,
      summary: `Verified Faculty account ${updated.email} for full faculty access.`,
    });

    res.json({ verified: true, user: toAuthenticatedUser(updated) });
  } catch (err) {
    console.error('Verify faculty error:', err);
    res.status(500).json({ error: 'Unable to verify faculty account.' });
  }
});

// Delete a user account (Principal Super Admin can NEVER be deleted; only SUPER_ADMIN can remove admin accounts)
router.delete('/users/:id', requireAuth, requireRoles(...TOP_ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }
    if (id === actor.id) {
      return res.status(400).json({ error: 'You cannot delete your own active account.' });
    }

    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });

    if (isPermanentAccount(existing)) {
      return res.status(403).json({
        error: isPrincipalAccount(existing)
          ? 'The Principal Super Admin account (principal@vvce.ac.in) is permanent and cannot be deleted.'
          : 'The Dean account (dean@vvce.ac.in) is permanent and cannot be deleted.',
      });
    }

    const targetIsAdmin = ADMIN_ROLES.includes(existing.role as UserRole);
    if (targetIsAdmin && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'Only the Super Admin (Principal, VVCE) can remove administrator accounts.',
      });
    }

    // Cleanly release any active faculty room allocation and remove linked faculty profile when deleting a user
    const linkedFac = await db
      .select({ id: facultyProfiles.id })
      .from(facultyProfiles)
      .where(or(eq(facultyProfiles.userId, id), sql`LOWER(${facultyProfiles.email}) = ${existing.email.toLowerCase()}`));
    for (const lf of linkedFac) {
      await db
        .update(facultyRoomAllocations)
        .set({ status: 'RELEASED', releasedAt: new Date(), reason: 'User account removed by Administration' })
        .where(and(eq(facultyRoomAllocations.facultyId, lf.id), eq(facultyRoomAllocations.status, 'ACTIVE')));
      await db.delete(facultyProfiles).where(eq(facultyProfiles.id, lf.id));
    }

    await db.delete(users).where(eq(users.id, id));

    await writeAudit({
      actor,
      action: targetIsAdmin ? 'ADMIN_REMOVED' : 'DELETE_USER_ACCOUNT',
      entityType: 'user',
      entityId: id,
      summary: `Removed ${existing.role} account for ${existing.fullName} (${existing.email}).`,
    });

    res.json({ deleted: true, id });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ error: 'Unable to remove account right now.' });
  }
});

router.post('/users/:id/reset-password', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const { newPassword, forceResetOnly } = req.body || {};
    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });

    const targetIsAdmin = ADMIN_ROLES.includes(existing.role as UserRole);
    if (isPrincipalAccount(existing) && actor.id !== existing.id) {
      return res.status(403).json({
        error: 'Only the Principal can change the Principal Super Admin password (or use Forgot password).',
      });
    }
    if (targetIsAdmin && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'Only the Super Admin (Principal, VVCE) can reset administrator passwords.',
      });
    }
    if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && existing.departmentId !== actor.departmentId) {
      return res.status(403).json({ error: 'You can only reset passwords for accounts in your department.' });
    }

    if (forceResetOnly) {
      await db
        .update(users)
        .set({ mustResetPassword: true, tokenVersion: (existing.tokenVersion || 1) + 1 })
        .where(eq(users.id, id));
      await db.insert(notifications).values({
        userId: id,
        category: 'OFFICIAL_NOTICE',
        priority: 'HIGH',
        title: 'Password Reset Required',
        message: 'An administrator has required a password update on your account. Please update your password at next sign-in.',
        metadata: { actionView: 'profile' },
        createdBy: actor.id,
      });
      await writeAudit({
        actor,
        action: targetIsAdmin ? 'ADMIN_PASSWORD_RESET' : 'FORCE_PASSWORD_RESET',
        entityType: 'user',
        entityId: id,
        summary: `Flagged ${existing.email} (${existing.role}) for mandatory password reset on next sign-in.`,
      });
      return res.json({ updated: true, mustResetPassword: true });
    }

    const cleanPass = typeof newPassword === 'string' ? newPassword.trim() : '';
    if (cleanPass) {
      const strengthErr = validateStrongPassword(cleanPass);
      if (strengthErr) {
        return res.status(400).json({ error: strengthErr });
      }
    }
    const passSpec = resolveInitialAccountPassword({
      role: existing.role,
      suppliedAdminPassword: cleanPass || null,
    });
    const finalTempPassword = passSpec.password;
    const expiresAt = passSpec.expiresAt;
    const existingPrefs =
      existing.preferences && typeof existing.preferences === 'object'
        ? { ...(existing.preferences as Record<string, unknown>) }
        : {};
    if (passSpec.usedDefaultPassword) {
      existingPrefs.usingDefaultPassword = true;
    } else {
      delete existingPrefs.usingDefaultPassword;
    }

    await db
      .update(users)
      .set({
        passwordHash: hashPassword(finalTempPassword),
        tempPasswordExpiresAt: expiresAt,
        mustResetPassword: passSpec.mustResetPassword,
        failedLoginAttempts: 0,
        lockedUntil: null,
        tokenVersion: (existing.tokenVersion || 1) + 1,
        preferences: existingPrefs,
      })
      .where(eq(users.id, id));

    const loginIdDisplay = existing.prn || existing.employeeId || existing.email;
    const delivery = passSpec.usedDefaultPassword
      ? await deliverDefaultPasswordNoticeEmail({
          to: existing.email,
          recipientName: existing.fullName,
          loginId: loginIdDisplay,
          expiresAt,
          heading: 'Account Password Reset',
          subject: '[VVCE SmartCampus] Password Reset',
          intro: `Your password was reset by VVCE Administration. Sign in using the institutional default password (no expiry). You can change it anytime from My Profile > Security.`,
        })
      : await deliverOneTimePasswordEmail({
          to: existing.email,
          recipientName: existing.fullName,
          loginId: loginIdDisplay,
          temporaryPassword: finalTempPassword,
          expiresAt: expiresAt!,
          heading: 'One-Time Password Reset',
          subject: '[VVCE SmartCampus] Password Reset — One-Time Password',
          intro: `Your password was reset by VVCE Administration. Use the one-time password below within ${ONE_TIME_PASSWORD_TTL_HOURS} hours to sign in and choose a new personal password.`,
        });

    await db.insert(notifications).values({
      userId: id,
      category: 'OFFICIAL_NOTICE',
      priority: 'HIGH',
      title: 'Account Password Reset by Administration',
      message: passSpec.usedDefaultPassword
        ? 'Your password was reset to the institutional default password by an administrator. You can change it anytime in My Profile > Security.'
        : 'Your password was securely reset by an administrator. Please change it immediately after signing in.',
      metadata: { actionView: 'profile' },
      createdBy: actor.id,
    });

    const reportedDelivery = passSpec.usedDefaultPassword ? 'DEFAULT_POLICY' : delivery.deliveryStatus;

    // NEVER log finalTempPassword or DEFAULT_USER_PASSWORD in audit logs
    await writeAudit({
      actor,
      action: targetIsAdmin ? 'ADMIN_PASSWORD_RESET' : 'RESET_USER_PASSWORD',
      entityType: 'user',
      entityId: id,
      summary: passSpec.usedDefaultPassword
        ? `Reset password for ${existing.email} (${existing.role}) to default password (no expiry, mode: ${passSpec.passwordMode}, delivery: ${reportedDelivery}).`
        : `Reset password for ${existing.email} (${existing.role}) with 72-hour expiry (mode: ${passSpec.passwordMode}, delivery: ${reportedDelivery}).`,
    });

    const shouldShowOnce = !cleanPass && !passSpec.usedDefaultPassword && delivery.deliveryStatus === 'SHOW_ONCE';
    res.json({
      updated: true,
      mustResetPassword: passSpec.mustResetPassword,
      usedDefaultPassword: passSpec.usedDefaultPassword,
      deliveryStatus: reportedDelivery,
      tempPasswordExpiresAt: expiresAt ? expiresAt.toISOString() : null,
      ...(shouldShowOnce ? { temporaryPassword: finalTempPassword } : {}),
    });
  } catch (err) {
    console.error('Admin reset password error:', err);
    res.status(500).json({ error: 'Unable to reset user password.' });
  }
});

// Soft-disable / Reactivate account with reason, effective date & immediate session revocation
router.patch('/users/:id/access-status', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const { accountStatus, reason, effectiveDate } = req.body || {};
    const nextStatus = String(accountStatus || '').toUpperCase() as AccountStatus;

    if (!VALID_ACCOUNT_STATUSES.includes(nextStatus)) {
      return res.status(400).json({
        error: `Account status must be one of: ${VALID_ACCOUNT_STATUSES.join(', ')}.`,
      });
    }
    if (id === actor.id && nextStatus !== 'ACTIVE') {
      return res.status(400).json({ error: 'You cannot disable your own active administrator session.' });
    }

    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User account not found.' });

    if (isPermanentAccount(existing) && nextStatus !== 'ACTIVE') {
      return res.status(403).json({
        error: isPrincipalAccount(existing)
          ? 'The Principal Super Admin account (principal@vvce.ac.in) is permanent and cannot be disabled.'
          : 'The Dean account (dean@vvce.ac.in) is permanent and cannot be disabled.',
      });
    }

    const targetIsAdmin = ADMIN_ROLES.includes(existing.role as UserRole);
    if (targetIsAdmin && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'Only the Super Admin (Principal, VVCE) can disable or reactivate administrator accounts.',
      });
    }

    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    if (!isTopAdmin && actor.departmentId && existing.departmentId !== actor.departmentId) {
      return res.status(403).json({ error: 'Department Admin / HOD can only manage users within their department.' });
    }

    const isDisabling = nextStatus !== 'ACTIVE';
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    const cleanDate =
      typeof effectiveDate === 'string' && effectiveDate.trim()
        ? effectiveDate.trim()
        : new Date().toISOString().slice(0, 10);

    if (isDisabling && cleanReason.length < 3) {
      return res.status(400).json({ error: 'A reason is required when disabling, transferring, passing out, or suspending an account.' });
    }

    const nextTokenVersion = (existing.tokenVersion || 1) + 1;
    const [updated] = await db
      .update(users)
      .set({
        active: !isDisabling,
        accountStatus: nextStatus,
        disabledReason: isDisabling ? cleanReason.slice(0, 300) : null,
        disabledEffectiveDate: isDisabling ? cleanDate : null,
        tokenVersion: nextTokenVersion,
        failedLoginAttempts: isDisabling ? existing.failedLoginAttempts : 0,
        lockedUntil: isDisabling ? existing.lockedUntil : null,
      })
      .where(eq(users.id, id))
      .returning();

    // Sync faculty_profiles status so disabled faculty are excluded from new timetables
    await db
      .update(facultyProfiles)
      .set({ status: isDisabling ? 'INACTIVE' : 'ACTIVE' })
      .where(eq(facultyProfiles.userId, id))
      .catch(() => {});

    await writeAudit({
      actor,
      action: targetIsAdmin
        ? isDisabling
          ? 'ADMIN_DISABLED'
          : 'ADMIN_REACTIVATED'
        : isDisabling
        ? 'DISABLE_USER_ACCOUNT'
        : 'REACTIVATE_USER_ACCOUNT',
      entityType: 'user',
      entityId: id,
      beforeState: { active: existing.active, accountStatus: existing.accountStatus },
      afterState: { active: updated.active, accountStatus: updated.accountStatus, reason: cleanReason || null, effectiveDate: cleanDate },
      summary: isDisabling
        ? `Set ${existing.fullName} (${existing.prn || existing.employeeId || existing.email}) to ${nextStatus} effective ${cleanDate} — Reason: ${cleanReason}. Active sessions revoked.`
        : `Reactivated ${existing.fullName} (${existing.prn || existing.employeeId || existing.email}) to ACTIVE status.`,
    });

    res.json({ updated: true, user: toAuthenticatedUser(updated) });
  } catch (err) {
    console.error('Update access status error:', err);
    res.status(500).json({ error: 'Unable to update user login status.' });
  }
});

// Bulk soft-disable via uploaded/pasted list of PRNs or Employee IDs
router.post('/users/bulk-disable-prn', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { prns, identifiers, accountStatus, reason, effectiveDate } = req.body || {};
    const rawList = Array.isArray(prns) ? prns : Array.isArray(identifiers) ? identifiers : [];
    if (rawList.length === 0) {
      return res.status(400).json({ error: 'Provide at least one PRN / USN or Employee ID.' });
    }
    const nextStatus = String(accountStatus || 'DISABLED').toUpperCase() as AccountStatus;
    if (!['DISABLED', 'TRANSFERRED_OUT', 'PASSED_OUT', 'SUSPENDED'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Bulk disable status must be DISABLED, TRANSFERRED_OUT, PASSED_OUT, or SUSPENDED.' });
    }
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (cleanReason.length < 3) {
      return res.status(400).json({ error: 'Provide a reason for bulk disabling these accounts.' });
    }
    const cleanDate =
      typeof effectiveDate === 'string' && effectiveDate.trim()
        ? effectiveDate.trim()
        : new Date().toISOString().slice(0, 10);

    const normalizedIds = Array.from(
      new Set(rawList.map((p) => String(p || '').trim().replace(/\s+/g, '').toUpperCase()).filter(Boolean))
    );
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const allUsers = await db.select().from(users);

    const byKey = new Map<string, typeof allUsers[number]>();
    for (const u of allUsers) {
      if (u.prn) byKey.set(u.prn.replace(/\s+/g, '').toUpperCase(), u);
      if (u.employeeId) byKey.set(u.employeeId.replace(/\s+/g, '').toUpperCase(), u);
    }

    const disabledUsers: Array<{ id: number; loginId: string; fullName: string }> = [];
    const notFoundIds: string[] = [];
    const skippedIds: string[] = [];

    for (const key of normalizedIds) {
      const target = byKey.get(key);
      if (!target) {
        notFoundIds.push(key);
        continue;
      }
      if (target.id === actor.id || isPermanentAccount(target) || target.role === 'SUPER_ADMIN') {
        skippedIds.push(`${key} (protected account)`);
        continue;
      }
      if (ADMIN_ROLES.includes(target.role as UserRole) && actor.role !== 'SUPER_ADMIN') {
        skippedIds.push(`${key} (Super Admin required for admin accounts)`);
        continue;
      }
      if (!isTopAdmin && actor.departmentId && target.departmentId !== actor.departmentId) {
        skippedIds.push(`${key} (outside your department)`);
        continue;
      }

      await db
        .update(users)
        .set({
          active: false,
          accountStatus: nextStatus,
          disabledReason: cleanReason.slice(0, 300),
          disabledEffectiveDate: cleanDate,
          tokenVersion: (target.tokenVersion || 1) + 1,
        })
        .where(eq(users.id, target.id));

      await db
        .update(facultyProfiles)
        .set({ status: 'INACTIVE' })
        .where(eq(facultyProfiles.userId, target.id))
        .catch(() => {});

      const targetIsAdmin = ADMIN_ROLES.includes(target.role as UserRole);
      await writeAudit({
        actor,
        action: targetIsAdmin ? 'ADMIN_DISABLED' : 'BULK_DISABLE_USER',
        entityType: 'user',
        entityId: target.id,
        afterState: { accountStatus: nextStatus, reason: cleanReason, effectiveDate: cleanDate },
        summary: `Bulk disabled ${target.fullName} (${key}) as ${nextStatus} effective ${cleanDate} — ${cleanReason}.`,
      });

      disabledUsers.push({ id: target.id, loginId: key, fullName: target.fullName });
    }

    res.json({
      disabledCount: disabledUsers.length,
      disabledUsers,
      notFoundIds,
      skippedIds,
      notFound: notFoundIds,
      skippedSelf: skippedIds,
    });
  } catch (err) {
    console.error('Bulk disable PRN error:', err);
    res.status(500).json({ error: 'Unable to complete bulk disable.' });
  }
});

// Shared row validator for Students, Faculty & Non-faculty bulk onboarding (supports email-matched updates & overwrite preview)
async function validateOnboardingRows(params: {
  accountType: string;
  headers?: string[];
  rows: Record<string, unknown>[];
  actor: AuthenticatedUser;
}) {
  const { accountType, headers, rows, actor } = params;
  const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
  const [allDepts, allSections, existingUsers] = await Promise.all([
    db.select().from(departments),
    db.select().from(sections),
    db.select().from(users),
  ]);

  const deptByCode = new Map(allDepts.map((d) => [d.code.toUpperCase(), d]));
  const deptById = new Map(allDepts.map((d) => [d.id, d]));
  const sectionById = new Map(allSections.map((s) => [s.id, s]));
  const existingByEmail = new Map<string, typeof existingUsers[number]>();
  const existingByIdKey = new Map<string, typeof existingUsers[number]>();
  for (const u of existingUsers) {
    existingByEmail.set(normalizeEmailKey(u.email), u);
    if (u.prn) existingByIdKey.set(normalizeIdentifierKey(u.prn), u);
    if (u.employeeId) existingByIdKey.set(normalizeIdentifierKey(u.employeeId), u);
  }

  const warnings: string[] = [];
  const blockedColumns: string[] = [];
  let aadhaarSkippedNotice: string | null = null;
  const allCandidateCols = Array.from(
    new Set([...(Array.isArray(headers) ? headers.map((h) => String(h)) : []), ...Object.keys(rows[0] || {})])
  );
  for (const k of allCandidateCols) {
    const kl = k.toLowerCase();
    if (kl.includes('aadhaar') || kl.includes('aadhar')) {
      blockedColumns.push(k);
      aadhaarSkippedNotice = `Column "${k}" was automatically ignored and not stored for privacy compliance (VVCE SmartCampus never stores Aadhaar numbers).`;
      warnings.push(aadhaarSkippedNotice);
    } else if (BLOCKED_IMPORT_FIELDS.some((b) => kl.includes(b))) {
      blockedColumns.push(k);
      warnings.push(`Blocked restricted privacy column "${k}" during import.`);
    }
  }

  const seenIdsInFile = new Set<string>();
  const seenEmailsInFile = new Set<string>();

  type OverwriteDiff = { field: string; existingValue: string; incomingValue: string };
  const validRows: Array<{
    rowNum: number;
    action: 'CREATE' | 'UPDATE_PENDING' | 'UPDATE_EXISTING';
    matchedUserId: number | null;
    matchedAccountStatus: string | null;
    overwriteFields: OverwriteDiff[];
    fillEmptyFields: string[];
    targetRole: UserRole;
    fullName: string;
    loginId: string;
    isStudent: boolean;
    dob: string | null;
    fatherName: string | null;
    departmentId: number | null;
    departmentCode: string;
    semester: number | null;
    sectionId: number | null;
    sectionName: string | null;
    phone: string | null;
    email: string;
    designation: string | null;
    labBatch: string | null;
    academicYear: string;
    joiningYear: number | null;
    maxWeeklyHours: number;
  }> = [];

  const rowErrors: Array<{
    row: number;
    loginId: string;
    name: string;
    reason: string;
    category: 'DUPLICATE' | 'MISSING' | 'INVALID';
  }> = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const rowNum = i + 1;
    const mode = String(accountType || r.role || 'STUDENT').toUpperCase();
    const targetRole: UserRole =
      mode === 'NON_FACULTY' || mode === 'NON-FACULTY' || mode === 'STAFF'
        ? 'NON_FACULTY'
        : mode === 'FACULTY'
        ? 'FACULTY'
        : mode === 'HOD' && actor.role === 'SUPER_ADMIN'
        ? 'HOD'
        : mode === 'CR'
        ? 'CR'
        : 'STUDENT';
    const isStudent = targetRole === 'STUDENT' || targetRole === 'CR';

    const fullName = String(r.fullName || r.name || r['Name'] || '').trim();
    const rawEmail = normalizeEmailKey(String(r.email || r['Official Email'] || r['Official Email (optional)'] || ''));
    const rawDob = r.dob || r.DOB || r['Date of Birth'] || '';
    const dobCheck = normalizeDobString(rawDob);
    const fatherName = String(r.fatherName || r["Father's Name"] || r['Fathers Name'] || '').trim() || null;
    const deptCode = String(r.department || r.departmentCode || r['Department'] || '').trim().toUpperCase();
    const phone = String(r.phone || r['Phone'] || '').trim().slice(0, 20) || null;

    if (rawEmail && !isAllowedCollegeEmail(rawEmail)) {
      rowErrors.push({
        row: rowNum,
        loginId: String(r.prn || r.PRN || r['PRN/USN'] || r.employeeId || '—').trim() || '—',
        name: fullName || '—',
        reason: `Invalid email domain "${rawEmail}". Only @vvce.ac.in college emails are allowed.`,
        category: 'INVALID',
      });
      continue;
    }

    // Parse student email strictly (<2-digit year>vvce<branch><4 digits>@vvce.ac.in)
    const parsedStudentEmail = isStudent && rawEmail ? parseStudentInstitutionalEmail(rawEmail) : null;
    const suppliedLoginId = String(
      isStudent
        ? r.prn || r.PRN || r['PRN/USN'] || r.usn || r.USN || ''
        : r.employeeId || r['Employee ID'] || r.facultyCode || r.facultyId || r.prn || r.ID || ''
    ).trim();

    // Fill PRN from verified student email ONLY when PRN is blank in the import row
    const rawLoginId = isStudent
      ? formatPrnForStorage(suppliedLoginId || (parsedStudentEmail?.matched ? parsedStudentEmail.prn : ''))
      : normalizeIdentifierKey(suppliedLoginId);
    const loginIdKey = normalizeIdentifierKey(rawLoginId);

    if (
      isStudent &&
      parsedStudentEmail?.status === 'UNKNOWN_BRANCH' &&
      !deptCode
    ) {
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId || rawEmail,
        name: fullName || '—',
        reason: `Unknown branch code "${parsedStudentEmail.branchCode}" in email "${rawEmail}" — requires admin review. Do not guess.`,
        category: 'INVALID',
      });
      continue;
    }

    if (!fullName || !rawLoginId) {
      const formatNote =
        isStudent && !rawLoginId && parsedStudentEmail?.status === 'NON_STUDENT_FORMAT'
          ? ' Email does not match student format (<yy>vvce<branch><4 digits>@vvce.ac.in); requires admin review.'
          : '';
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId || '—',
        name: fullName || '—',
        reason: `Missing required ${!fullName ? 'Name' : ''}${!fullName && !rawLoginId ? ' & ' : ''}${!rawLoginId ? (isStudent ? 'PRN/USN' : 'Employee ID') : ''}.${formatNote}`,
        category: 'MISSING',
      });
      continue;
    }

    if (!dobCheck.valid) {
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId,
        name: fullName,
        reason: `Invalid DOB format "${String(rawDob)}". Use YYYY-MM-DD or DD/MM/YYYY.`,
        category: 'INVALID',
      });
      continue;
    }

    // Auto-set blank official email to <prn/employeeId>@vvce.ac.in (lowercase)
    const emailToUse = rawEmail || `${rawLoginId.toLowerCase().replace(/[^a-z0-9._-]/g, '')}@vvce.ac.in`;

    if (seenIdsInFile.has(loginIdKey) || seenEmailsInFile.has(emailToUse)) {
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId,
        name: fullName,
        reason: `Duplicate ${isStudent ? 'PRN/USN' : 'Employee ID'} or email appears multiple times in this upload.`,
        category: 'DUPLICATE',
      });
      continue;
    }

    const derivedDeptCode =
      !deptCode && parsedStudentEmail?.matched && parsedStudentEmail.departmentCode
        ? parsedStudentEmail.departmentCode.toUpperCase()
        : '';
    const effectiveDeptCode = deptCode || derivedDeptCode;
    const matchedDept = effectiveDeptCode ? deptByCode.get(effectiveDeptCode) : undefined;
    if (effectiveDeptCode && !matchedDept) {
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId,
        name: fullName,
        reason: `Unknown department code "${effectiveDeptCode}".`,
        category: 'INVALID',
      });
      continue;
    }
    const resolvedDept = !isTopAdmin && actor.departmentId
      ? allDepts.find((d) => d.id === actor.departmentId)
      : matchedDept || allDepts[0];

    let semNum: number | null = null;
    let matchedSec: typeof allSections[number] | null = null;
    if (isStudent) {
      const rawSem = r.semester ?? r['Semester'];
      semNum = rawSem !== undefined && String(rawSem).trim() !== '' ? Number(rawSem) : 3;
      if (Number.isNaN(semNum) || semNum < 1 || semNum > 8) {
        rowErrors.push({
          row: rowNum,
          loginId: rawLoginId,
          name: fullName,
          reason: `Invalid semester "${String(rawSem)}" (must be 1–8).`,
          category: 'INVALID',
        });
        continue;
      }
      const secName = String(r.section || r['Section'] || '').trim().toUpperCase();
      if (resolvedDept) {
        matchedSec =
          allSections.find(
            (s) =>
              s.departmentId === resolvedDept.id &&
              s.semester === semNum &&
              (!secName || s.name.toUpperCase() === secName)
          ) || null;
        if (secName && !matchedSec) {
          rowErrors.push({
            row: rowNum,
            loginId: rawLoginId,
            name: fullName,
            reason: `Section "${secName}" not found for ${resolvedDept.code} Sem ${semNum}.`,
            category: 'INVALID',
          });
          continue;
        }
      }
    }

    // Match existing account by email OR normalized PRN/Employee ID (case-insensitive); never create duplicates
    const emailMatch = existingByEmail.get(emailToUse) || null;
    const idMatch = existingByIdKey.get(loginIdKey) || null;

    if (emailMatch && idMatch && idMatch.id !== emailMatch.id) {
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId,
        name: fullName,
        reason: `Conflict: ${isStudent ? 'PRN/USN' : 'Employee ID'} "${rawLoginId}" is already assigned to another account (${idMatch.email}). Records are never merged automatically.`,
        category: 'DUPLICATE',
      });
      continue;
    }

    const matchedExisting = emailMatch || idMatch;

    if (matchedExisting && isPermanentAccount(matchedExisting)) {
      rowErrors.push({
        row: rowNum,
        loginId: rawLoginId,
        name: fullName,
        reason: `Permanent leadership account (${matchedExisting.email}) cannot be modified via bulk import.`,
        category: 'INVALID',
      });
      continue;
    }

    let action: 'CREATE' | 'UPDATE_PENDING' | 'UPDATE_EXISTING' = 'CREATE';
    const overwriteFields: OverwriteDiff[] = [];
    const fillEmptyFields: string[] = [];
    const incomingDesignation =
      String(r.designation || r['Designation'] || '').trim() ||
      (targetRole === 'NON_FACULTY' ? 'Lab Assistant / Office Staff' : targetRole === 'FACULTY' ? 'Assistant Professor' : null);

    const derivedJoiningYear = parsedStudentEmail?.matched ? parsedStudentEmail.joiningYear : null;
    const incomingAcademicYear =
      String(r.academicYear || '').trim() ||
      (parsedStudentEmail?.matched && parsedStudentEmail.academicYear ? parsedStudentEmail.academicYear : '2026-27');

    if (matchedExisting) {
      action = matchedExisting.accountStatus === 'PENDING_APPROVAL' ? 'UPDATE_PENDING' : 'UPDATE_EXISTING';
      const existingPrefs = ((matchedExisting.preferences as Record<string, unknown>) || {});
      const compareField = (label: string, existingVal: unknown, incomingVal: unknown) => {
        const ex = existingVal === null || existingVal === undefined ? '' : String(existingVal).trim();
        const inc = incomingVal === null || incomingVal === undefined ? '' : String(incomingVal).trim();
        if (!inc) return;
        if (!ex) {
          fillEmptyFields.push(label);
        } else if (ex.toLowerCase() !== inc.toLowerCase()) {
          overwriteFields.push({ field: label, existingValue: ex, incomingValue: inc });
        }
      };

      compareField('Name', matchedExisting.fullName, fullName);
      compareField(isStudent ? 'PRN/USN' : 'Employee ID', isStudent ? matchedExisting.prn : matchedExisting.employeeId, rawLoginId);
      compareField('DOB', matchedExisting.dob, dobCheck.value);
      compareField("Father's Name", matchedExisting.fatherName, fatherName);
      compareField('Phone', existingPrefs.phone, phone);
      compareField(
        'Department',
        matchedExisting.departmentId ? deptById.get(matchedExisting.departmentId)?.code || '' : '',
        resolvedDept?.code || ''
      );
      if (isStudent) {
        compareField('Semester', matchedExisting.semester, semNum);
        compareField(
          'Section',
          matchedExisting.sectionId ? sectionById.get(matchedExisting.sectionId)?.name || '' : '',
          matchedSec?.name || ''
        );
      } else {
        compareField('Designation', existingPrefs.designation, incomingDesignation);
      }
    }

    seenIdsInFile.add(loginIdKey);
    seenEmailsInFile.add(emailToUse);
    validRows.push({
      rowNum,
      action,
      matchedUserId: matchedExisting?.id ?? null,
      matchedAccountStatus: matchedExisting?.accountStatus ?? null,
      overwriteFields,
      fillEmptyFields,
      targetRole,
      fullName,
      loginId: rawLoginId,
      isStudent,
      dob: dobCheck.value,
      fatherName,
      departmentId: resolvedDept?.id ?? null,
      departmentCode: resolvedDept?.code || '',
      semester: semNum,
      sectionId: matchedSec?.id ?? null,
      sectionName: matchedSec?.name ?? null,
      phone,
      email: emailToUse,
      designation: incomingDesignation,
      labBatch: isStudent ? String(r.labBatch || 'B1').trim() : null,
      academicYear: incomingAcademicYear,
      joiningYear: derivedJoiningYear,
      maxWeeklyHours: Number(r.maxWeeklyHours || r.workload) || 16,
    });
  }

  return { validRows, rowErrors, warnings, aadhaarSkippedNotice, blockedColumns };
}

router.post('/users/validate-import', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { accountType, headers, rows } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No rows supplied for validation.' });
    }
    const result = await validateOnboardingRows({
      accountType: String(accountType || 'STUDENT'),
      headers: Array.isArray(headers) ? headers : undefined,
      rows,
      actor: req.authUser!,
    });
    const duplicateCount = result.rowErrors.filter((e) => e.category === 'DUPLICATE').length;
    const missingFieldsCount = result.rowErrors.filter((e) => e.category === 'MISSING').length;
    const invalidCount = result.rowErrors.filter((e) => e.category === 'INVALID').length;
    const createCount = result.validRows.filter((v) => v.action === 'CREATE').length;
    const updatePendingCount = result.validRows.filter((v) => v.action === 'UPDATE_PENDING').length;
    const updateExistingCount = result.validRows.filter((v) => v.action === 'UPDATE_EXISTING').length;
    const overwriteCount = result.validRows.filter((v) => v.overwriteFields.length > 0).length;

    res.json({
      totalRows: rows.length,
      validCount: result.validRows.length,
      createCount,
      updatePendingCount,
      updateExistingCount,
      overwriteCount,
      errorCount: result.rowErrors.length,
      duplicateCount,
      invalidCount,
      missingFieldsCount,
      aadhaarSkipped: Boolean(result.aadhaarSkippedNotice),
      blockedColumns: result.blockedColumns,
      privacyNote: result.aadhaarSkippedNotice || (result.blockedColumns.length > 0 ? result.warnings[0] || null : null),
      aadhaarSkippedNotice: result.aadhaarSkippedNotice,
      warnings: result.warnings,
      rowErrors: result.rowErrors.map((e) => ({
        ...e,
        identifier: e.loginId,
        field: e.category,
      })),
      matchedPreview: result.validRows
        .filter((v) => v.action !== 'CREATE')
        .slice(0, 30)
        .map((v) => ({
          row: v.rowNum,
          email: v.email,
          loginId: v.loginId,
          fullName: v.fullName,
          action: v.action,
          accountStatus: v.matchedAccountStatus,
          fillEmptyFields: v.fillEmptyFields,
          overwriteFields: v.overwriteFields,
        })),
      validPreview: result.validRows.slice(0, 20),
    });
  } catch (err) {
    console.error('Validate user import error:', err);
    res.status(500).json({ error: 'Unable to validate upload.' });
  }
});

router.post('/users/import', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const { accountType, fileName, headers, rows, importValidOnly, confirmOverwrite, approvePending } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No account rows supplied for import.' });
    }

    const validation = await validateOnboardingRows({
      accountType: String(accountType || 'STUDENT'),
      headers: Array.isArray(headers) ? headers : undefined,
      rows,
      actor,
    });

    if (validation.rowErrors.length > 0 && importValidOnly === false) {
      return res.status(400).json({
        error: `Validation found ${validation.rowErrors.length} error row(s). Fix errors or enable "Import valid rows only".`,
        rowErrors: validation.rowErrors.map((e) => ({ ...e, identifier: e.loginId, field: e.category })),
        warnings: validation.warnings,
        aadhaarSkipped: Boolean(validation.aadhaarSkippedNotice),
        privacyNote: validation.aadhaarSkippedNotice,
        aadhaarSkippedNotice: validation.aadhaarSkippedNotice,
      });
    }

    const allowOverwrite = confirmOverwrite === true;
    const allDepts = await db.select().from(departments);
    let importedCount = 0;
    let updatedExistingCount = 0;
    let linkedPendingCount = 0;
    let skippedOverwriteCount = 0;
    const oneTimeCredentials: Array<{
      name: string;
      fullName: string;
      role: string;
      loginId: string;
      email: string;
      department: string;
      semesterSection: string;
      temporaryPassword: string;
      tempPassword: string;
    }> = [];

    const extraErrors: Array<{ row: number; loginId: string; name: string; reason: string; category: 'DUPLICATE' | 'MISSING' | 'INVALID' }> = [];

    for (const v of validation.validRows) {
      try {
        if (v.action !== 'CREATE' && v.matchedUserId) {
          const [existing] = await db.select().from(users).where(eq(users.id, v.matchedUserId)).limit(1);
          if (!existing) continue;

          if (v.overwriteFields.length > 0 && !allowOverwrite) {
            skippedOverwriteCount += 1;
          }

          const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
          const nextPrefs: Record<string, unknown> = { ...existingPrefs };
          const canOverwrite = allowOverwrite;
          const updateSet: Record<string, unknown> = {};

          const applyField = (col: string, existingVal: unknown, incomingVal: unknown) => {
            if (incomingVal === null || incomingVal === undefined || String(incomingVal).trim() === '') return;
            const hasExisting = existingVal !== null && existingVal !== undefined && String(existingVal).trim() !== '';
            if (!hasExisting || canOverwrite) {
              updateSet[col] = incomingVal;
            }
          };

          // Always preserve Google uid, existing passwordHash, role (unless explicitly approved below), and email!
          applyField('fullName', existing.fullName, v.fullName);
          if (v.isStudent) {
            applyField('prn', existing.prn, v.loginId);
            applyField('semester', existing.semester, v.semester);
            applyField('sectionId', existing.sectionId, v.sectionId);
            applyField('labBatch', existing.labBatch, v.labBatch);
          } else {
            applyField('employeeId', existing.employeeId, v.loginId);
          }
          applyField('dob', existing.dob, v.dob);
          applyField('fatherName', existing.fatherName, v.fatherName);
          applyField('departmentId', existing.departmentId, v.departmentId);
          applyField('academicYear', existing.academicYear, v.academicYear);

          if (v.phone && (!existingPrefs.phone || canOverwrite)) nextPrefs.phone = v.phone;
          if (v.designation && (!existingPrefs.designation || canOverwrite)) nextPrefs.designation = v.designation;
          if (v.joiningYear != null && (existingPrefs.joiningYear == null || canOverwrite)) {
            nextPrefs.joiningYear = v.joiningYear;
          }
          if (allowOverwrite && v.overwriteFields.length > 0) {
            nextPrefs.adminEdited = true;
          }

          if (v.action === 'UPDATE_PENDING') {
            const prevPending = (existingPrefs.pendingOnboarding as Record<string, unknown>) || {};
            nextPrefs.pendingOnboarding = {
              ...prevPending,
              needsAdminReview: approvePending ? false : Boolean(prevPending.needsAdminReview),
              verified: Boolean(approvePending),
              ...(approvePending
                ? { approved: true, adminEdited: true, approvedAt: new Date().toISOString(), approvedBy: actor.id }
                : {}),
            };
            if (approvePending === true) {
              if (existing.role === 'UNASSIGNED') {
                updateSet.role = v.targetRole;
              }
              nextPrefs.adminEdited = true;
              updateSet.accountStatus = 'ACTIVE';
              updateSet.active = true;
            }
            linkedPendingCount += 1;
          } else {
            updatedExistingCount += 1;
          }
          updateSet.preferences = nextPrefs;

          // Safely backfill DEFAULT_USER_PASSWORD (no expiry, no forced change) for matched
          // passwordless STUDENT/CR/FACULTY rows. NEVER overwrites an existing password.
          const effectiveMatchedRole = String(updateSet.role || existing.role);
          const defaultPwdPatch = resolveDefaultPasswordPatchForRole({
            role: effectiveMatchedRole,
            existingPasswordHash: existing.passwordHash,
          });
          if (defaultPwdPatch) {
            updateSet.passwordHash = defaultPwdPatch.passwordHash;
            updateSet.tempPasswordExpiresAt = null;
            updateSet.mustResetPassword = false;
            nextPrefs.usingDefaultPassword = true;
          }

          if (Object.keys(updateSet).length > 0) {
            await db.update(users).set(updateSet).where(eq(users.id, existing.id));
          }
          importedCount += 1;
          continue;
        }

        // CREATE new account using DEFAULT_USER_PASSWORD (Student/CR/Faculty only, no expiry) or random 72h OTP
        const passSpec = resolveInitialAccountPassword({ role: v.targetRole });
        const oneTimePassword = passSpec.password;
        const expiresAt = passSpec.expiresAt;
        const prefs: Record<string, unknown> = {};
        if (v.phone) prefs.phone = v.phone;
        if (v.designation) prefs.designation = v.designation;
        if (v.joiningYear != null) prefs.joiningYear = v.joiningYear;
        if (passSpec.usedDefaultPassword) prefs.usingDefaultPassword = true;

        const [created] = await db
          .insert(users)
          .values({
            prn: v.isStudent ? v.loginId : null,
            employeeId: !v.isStudent ? v.loginId : null,
            email: v.email,
            fullName: v.fullName,
            dob: v.dob,
            fatherName: v.fatherName,
            role: v.targetRole,
            passwordHash: hashPassword(oneTimePassword),
            tempPasswordExpiresAt: expiresAt,
            mustResetPassword: passSpec.mustResetPassword,
            departmentId: v.departmentId,
            semester: v.semester,
            sectionId: v.sectionId,
            labBatch: v.labBatch,
            academicYear: v.academicYear,
            accountStatus: 'ACTIVE',
            tokenVersion: 1,
            preferences: prefs,
            active: true,
            isDemo: false,
          })
          .returning();

        if (v.targetRole === 'FACULTY' || v.targetRole === 'HOD') {
          await db
            .insert(facultyProfiles)
            .values({
              userId: created.id,
              facultyCode: v.loginId,
              fullName: v.fullName,
              email: v.email,
              departmentId: v.departmentId || allDepts[0]?.id,
              designation: v.designation || 'Assistant Professor',
              maxWeeklyHours: v.maxWeeklyHours,
              maxDailyHours: 4,
              maxSubjects: 3,
              status: 'ACTIVE',
              isDemo: false,
            })
            .onConflictDoNothing();
        }

        const delivery = passSpec.usedDefaultPassword
          ? await deliverDefaultPasswordNoticeEmail({
              to: v.email,
              recipientName: v.fullName,
              loginId: v.loginId,
              expiresAt,
              heading: 'Your VVCE SmartCampus Account Is Ready',
              subject: '[VVCE SmartCampus] Account Created',
              intro: `Your ${v.targetRole.replace(/_/g, ' ')} account has been created. Sign in using the institutional default password (no expiry). You can change it anytime from My Profile > Security.`,
            })
          : await deliverOneTimePasswordEmail({
              to: v.email,
              recipientName: v.fullName,
              loginId: v.loginId,
              temporaryPassword: oneTimePassword,
              expiresAt: expiresAt!,
              heading: 'Your VVCE SmartCampus Account Is Ready',
              subject: '[VVCE SmartCampus] Account Created — One-Time Password',
              intro: `Your ${v.targetRole.replace(/_/g, ' ')} account has been created. Use the one-time password below within ${ONE_TIME_PASSWORD_TTL_HOURS} hours to sign in and choose your personal password.`,
            });

        const showOnce = !passSpec.usedDefaultPassword && delivery.deliveryStatus === 'SHOW_ONCE';
        const displaySecret = passSpec.usedDefaultPassword
          ? '(Institutional default password — no expiry)'
          : showOnce
          ? oneTimePassword
          : '(Emailed to college address)';
        oneTimeCredentials.push({
          name: v.fullName,
          fullName: v.fullName,
          role: v.targetRole,
          loginId: v.loginId,
          email: v.email,
          department: v.departmentCode,
          semesterSection: v.isStudent && v.semester ? `Sem ${v.semester}${v.sectionName ? `-${v.sectionName}` : ''}` : '—',
          temporaryPassword: displaySecret,
          tempPassword: displaySecret,
        });
        importedCount += 1;
      } catch {
        extraErrors.push({
          row: v.rowNum,
          loginId: v.loginId,
          name: v.fullName,
          reason: 'Database constraint prevented inserting or updating this record.',
          category: 'INVALID',
        });
      }
    }

    const allRowErrors = [...validation.rowErrors, ...extraErrors];
    const duplicateCount = allRowErrors.filter((e) => e.category === 'DUPLICATE').length;
    const missingFieldsCount = allRowErrors.filter((e) => e.category === 'MISSING').length;
    const invalidCount = allRowErrors.filter((e) => e.category === 'INVALID').length;
    const failedCount = allRowErrors.length;
    const errorStrings = allRowErrors.map((e) => `Row ${e.row} (${e.loginId}): ${e.reason}`);
    const extraWarnings = [...validation.warnings];
    if (skippedOverwriteCount > 0) {
      extraWarnings.push(
        `Preserved existing non-empty fields on ${skippedOverwriteCount} matched account(s) because overwrite confirmation was not enabled.`
      );
    }

    const [job] = await db
      .insert(importJobs)
      .values({
        moduleType: String(accountType || 'ACCOUNTS').toUpperCase(),
        fileName: String(fileName || 'accounts-import.csv'),
        totalRows: rows.length,
        importedRows: importedCount,
        skippedRows: failedCount,
        warnings: extraWarnings,
        errors: errorStrings.slice(0, 100),
        status: importedCount === 0 && failedCount > 0 ? 'FAILED' : 'COMPLETED',
        importedBy: actor.id,
      })
      .returning();

    await writeAudit({
      actor,
      action: 'IMPORT_USER_ACCOUNTS',
      entityType: 'import_job',
      entityId: job.id,
      summary: `Imported/synced ${importedCount}/${rows.length} ${String(accountType || 'USER')} accounts (${linkedPendingCount} pending matched, ${updatedExistingCount} existing matched, overwriteConfirmed=${allowOverwrite}, ${duplicateCount} conflicts, ${invalidCount} invalid, ${missingFieldsCount} missing).`,
    });

    res.json({
      jobId: job.id,
      totalRows: rows.length,
      importedCount,
      linkedPendingCount,
      updatedExistingCount,
      skippedOverwriteCount,
      failedCount,
      duplicateCount,
      invalidCount,
      missingFieldsCount,
      aadhaarSkipped: Boolean(validation.aadhaarSkippedNotice),
      privacyNote: validation.aadhaarSkippedNotice || (validation.blockedColumns.length > 0 ? extraWarnings[0] || null : null),
      aadhaarSkippedNotice: validation.aadhaarSkippedNotice,
      warnings: extraWarnings,
      errors: errorStrings.slice(0, 100),
      rowErrors: allRowErrors.map((e) => ({ ...e, identifier: e.loginId, field: e.category })),
      oneTimeCredentials,
    });
  } catch (err) {
    console.error('User bulk import error:', err);
    res.status(500).json({ error: 'Account import failed.' });
  }
});

router.patch('/users/:id/role', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params.id);
    const { role, active } = req.body || {};
    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) return res.status(404).json({ error: 'User not found.' });

    if (isPermanentAccount(existing)) {
      return res.status(403).json({
        error: isPrincipalAccount(existing)
          ? 'The Principal Super Admin account is permanent and cannot be modified or disabled.'
          : 'The Dean account is permanent and cannot be modified or disabled.',
      });
    }

    if (role && !ALL_USER_ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role.' });
    }
    const targetInvolvesAdmin =
      ADMIN_ROLES.includes(existing.role as UserRole) || (role && ADMIN_ROLES.includes(role as UserRole));
    if (targetInvolvesAdmin && actor.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Only the Super Admin (Principal, VVCE) can manage administrator roles.' });
    }
    if (id === actor.id && active === false) {
      return res.status(400).json({ error: 'You cannot deactivate your own account.' });
    }

    const [updated] = await db
      .update(users)
      .set({
        ...(role ? { role } : {}),
        ...(active !== undefined
          ? {
              active: Boolean(active),
              accountStatus: active ? 'ACTIVE' : 'DISABLED',
              ...(!active ? { tokenVersion: (existing.tokenVersion || 1) + 1 } : {}),
            }
          : {}),
      })
      .where(eq(users.id, id))
      .returning();

    if (!updated) return res.status(404).json({ error: 'User not found.' });

    await writeAudit({
      actor,
      action: targetInvolvesAdmin
        ? active === false
          ? 'ADMIN_DISABLED'
          : active === true
          ? 'ADMIN_REACTIVATED'
          : 'ADMIN_UPDATED'
        : active === false
        ? 'DEACTIVATE_USER'
        : active === true
        ? 'REACTIVATE_USER'
        : 'UPDATE_USER_ROLE',
      entityType: 'user',
      entityId: updated.id,
      summary: `Updated ${updated.email} role to ${updated.role} (active: ${updated.active}).`,
    });
    res.json({ ...toAuthenticatedUser(updated), active: updated.active });
  } catch {
    res.status(500).json({ error: 'Unable to update user role.' });
  }
});

router.get('/analytics/overview', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const [allUsers, allDepts, allSections, allSubjects, allFaculty, allRooms, allEntries, allEvents, pendingReqs] =
      await Promise.all([
        db.select().from(users),
        db.select().from(departments),
        db.select().from(sections),
        db.select().from(subjects),
        db.select().from(facultyProfiles),
        db.select().from(rooms),
        db.select().from(timetableEntries).where(eq(timetableEntries.isCancelled, false)),
        db.select().from(events),
        db
          .select()
          .from(changeRequests)
          .where(
            or(
              eq(changeRequests.status, 'PENDING'),
              eq(changeRequests.status, 'PENDING_REVIEW'),
              eq(changeRequests.status, 'SUBMITTED')
            )
          ),
      ]);

    const [maps, schedSettings] = await Promise.all([loadSchedulingMaps(), getSchedulingBuildingSettings()]);
    const conflicts = detectConflicts(
      allEntries,
      maps.slotsByGroup,
      maps.sectionGroupMap,
      maps.facultyMap,
      maps.roomMap,
      maps.sectionSizeMap,
      schedSettings.buildingTravelTimeMinutes
    );

    const totalStudents = allSections.reduce((sum, s) => sum + s.studentCount, 0);
    const assignedSubjectIds = new Set(allEntries.map((e) => e.subjectId).filter(Boolean));
    const unassignedSubjects = allSubjects.filter((s) => !assignedSubjectIds.has(s.id));

    const facultyWorkloadChart = allFaculty.map((f) => {
      const hrs = allEntries.filter((e) => e.facultyId === f.id).reduce((s, e) => s + e.durationSlots, 0);
      return {
        name: f.fullName.replace(' (DEMO)', ''),
        allocated: hrs,
        max: f.maxWeeklyHours,
      };
    });

    const departmentChart = allDepts
      .filter((d) => d.active)
      .slice(0, 7)
      .map((d) => ({
        dept: d.code,
        sections: allSections.filter((s) => s.departmentId === d.id).length,
        subjects: allSubjects.filter((s) => s.departmentId === d.id).length,
        classes: allEntries.filter((e) => e.departmentId === d.id).length,
      }));

    const roomUtilizationChart = allRooms.slice(0, 8).map((r) => {
      const usedSlots = allEntries.filter((e) => e.roomId === r.id).reduce((s, e) => s + e.durationSlots, 0);
      const pct = Math.min(100, Math.round((usedSlots / 36) * 100));
      return { room: r.roomNumber, utilization: pct, hours: usedSlots };
    });

    const overloadedCount = facultyWorkloadChart.filter((f) => f.allocated > f.max).length;
    const roomsInUse = new Set(allEntries.map((e) => e.roomId).filter(Boolean)).size;

    res.json({
      kpis: {
        totalStudents,
        registeredAccounts: allUsers.length,
        totalFaculty: allFaculty.length,
        departments: allDepts.filter((d) => d.active).length,
        activeSemesters: new Set(allSections.map((s) => s.semester)).size,
        sections: allSections.length,
        scheduledClasses: allEntries.length,
        upcomingEvents: allEvents.filter((e) => e.status === 'UPCOMING').length,
        unassignedSubjects: unassignedSubjects.length,
        workloadWarnings: overloadedCount,
        timetableConflicts: conflicts.length,
        roomsInUse,
        pendingChangeRequests: pendingReqs.length,
      },
      facultyWorkloadChart,
      departmentChart,
      roomUtilizationChart,
      conflicts,
    });
  } catch (err) {
    console.error('Analytics error:', err);
    res.status(500).json({ error: 'Unable to compute campus analytics.' });
  }
});

// ============================================================================
// 8. DATA IMPORT CENTER (FACULTY, STUDENTS, SUBJECTS, ROOMS, EVENTS)
// ============================================================================

// Sensitive HR/Financial/Aadhaar fields strictly rejected during any import
const BLOCKED_IMPORT_FIELDS = ['salary', 'ctc', 'bank', 'ifsc', 'account_no', 'pan', 'aadhaar', 'aadhar', 'pf_number'];

router.get('/import/history', requireAuth, requireRoles(...ADMIN_ROLES), async (_req, res: Response) => {
  try {
    const rows = await db.select().from(importJobs).orderBy(desc(importJobs.createdAt)).limit(25);
    res.json(rows);
  } catch {
    res.status(500).json({ error: 'Unable to load import history.' });
  }
});

router.post('/import/commit', requireAuth, requireRoles(...ADMIN_ROLES), async (req: AuthRequest, res: Response) => {
  try {
    const { moduleType, fileName, rows } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No rows selected for import.' });
    }

    const [allDepts, schedSettings] = await Promise.all([
      db.select().from(departments),
      getSchedulingBuildingSettings(),
    ]);
    const deptByCode = new Map(allDepts.map((d) => [d.code.toUpperCase(), d.id]));
    const warnings: string[] = [];
    const errors: string[] = [];
    let importedRows = 0;
    let skippedRows = 0;

    // Preload scheduling maps & existing entries if importing TIMETABLE rows
    const isTimetableImport = String(moduleType || '').toUpperCase() === 'TIMETABLE';
    const ttMaps = isTimetableImport ? await loadSchedulingMaps() : null;
    const ttLiveEntries: SchedulerEntry[] = isTimetableImport ? await db.select().from(timetableEntries) : [];
    const ttFacSubjs = new Map<number, Set<number>>();
    if (isTimetableImport) {
      const assigns = await db.select().from(facultyAssignments);
      for (const a of assigns) {
        if (!ttFacSubjs.has(a.facultyId)) ttFacSubjs.set(a.facultyId, new Set());
        ttFacSubjs.get(a.facultyId)!.add(a.subjectId);
      }
    }

    // Warn & strip any disallowed HR/Aadhaar columns
    const firstKeys = Object.keys(rows[0] || {});
    for (const k of firstKeys) {
      if (BLOCKED_IMPORT_FIELDS.some((b) => k.toLowerCase().includes(b))) {
        warnings.push(`Blocked and discarded restricted column "${k}" to protect staff/student privacy.`);
      }
    }

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] as Record<string, unknown>;
      try {
        if (moduleType === 'FACULTY') {
          const code = String(r.facultyCode || r.faculty_code || r.code || `VVCE-IMP-${Date.now()}-${i}`).trim().toUpperCase();
          const name = String(r.fullName || r.name || '').trim();
          const email = String(r.email || '').trim().toLowerCase();
          const deptCode = String(r.department || r.departmentCode || 'CSE').trim().toUpperCase();
          const deptId = deptByCode.get(deptCode) || allDepts[0]?.id;
          if (!name || !email.includes('@')) {
            errors.push(`Row ${i + 1}: Missing valid faculty name or institutional email.`);
            skippedRows += 1;
            continue;
          }
          await db
            .insert(facultyProfiles)
            .values({
              facultyCode: code,
              fullName: name,
              email,
              departmentId: deptId,
              designation: String(r.designation || 'Assistant Professor').trim(),
              qualification: String(r.qualification || 'M.Tech').trim(),
              maxWeeklyHours: Number(r.maxWeeklyHours || r.max_weekly_hours) || 16,
              maxDailyHours: Number(r.maxDailyHours || r.max_daily_hours) || 4,
              maxSubjects: Number(r.maxSubjects) || schedSettings.defaultMaxSubjects,
              crossDepartmentAllowed: String(r.crossDepartment || '').toLowerCase() === 'true',
              isDemo: false,
            })
            .onConflictDoNothing();
          importedRows += 1;
        } else if (moduleType === 'STUDENTS' || moduleType === 'NON_FACULTY') {
          const isNonFac = moduleType === 'NON_FACULTY';
          const loginId = String(
            isNonFac
              ? r.employeeId || r['Employee ID'] || r.id || ''
              : r.prn || r.PRN || r['PRN/USN'] || ''
          )
            .trim()
            .replace(/\s+/g, '')
            .toUpperCase();
          const name = String(r.fullName || r.name || r['Name'] || '').trim();
          const rawEmail = String(r.email || r['Official Email'] || '').trim().toLowerCase();
          if (rawEmail && !isAllowedCollegeEmail(rawEmail)) {
            errors.push(`Row ${i + 1}: Only @vvce.ac.in college emails are allowed ("${rawEmail}" rejected).`);
            skippedRows += 1;
            continue;
          }
          const email = rawEmail || (loginId ? `${loginId.toLowerCase()}@vvce.ac.in` : '');
          const dobNorm = normalizeDobString(r.dob || r.DOB);
          const fatherName = String(r.fatherName || r["Father's Name"] || '').trim() || null;
          const deptCode = String(r.department || r['Department'] || 'CSE-AIML').trim().toUpperCase();
          if (!loginId || !name) {
            errors.push(`Row ${i + 1}: ${isNonFac ? 'Employee ID' : 'PRN'} and name are required.`);
            skippedRows += 1;
            continue;
          }
          if (!dobNorm.valid) {
            errors.push(`Row ${i + 1}: Invalid DOB format. Use YYYY-MM-DD or DD/MM/YYYY.`);
            skippedRows += 1;
            continue;
          }
          const targetRole = isNonFac ? 'NON_FACULTY' : 'STUDENT';
          const passSpec = resolveInitialAccountPassword({ role: targetRole });
          const oneTimePassword = passSpec.password;
          const expiresAt = passSpec.expiresAt;
          const inserted = await db
            .insert(users)
            .values({
              prn: isNonFac ? null : loginId,
              employeeId: isNonFac ? loginId : null,
              email,
              fullName: name,
              dob: dobNorm.value,
              fatherName,
              role: targetRole,
              passwordHash: hashPassword(oneTimePassword),
              tempPasswordExpiresAt: expiresAt,
              mustResetPassword: passSpec.mustResetPassword,
              departmentId: deptByCode.get(deptCode) || allDepts[0]?.id,
              semester: isNonFac ? null : Number(r.semester) || 3,
              labBatch: isNonFac ? null : String(r.labBatch || 'B1').trim(),
              academicYear: String(r.academicYear || '2026-27'),
              accountStatus: 'ACTIVE',
              tokenVersion: 1,
              preferences: {
                phone: String(r.phone || r['Phone'] || '').trim() || null,
                designation: isNonFac ? String(r.designation || 'Lab Assistant / Office Staff').trim() : null,
                ...(passSpec.usedDefaultPassword ? { usingDefaultPassword: true } : {}),
              },
              isDemo: false,
            })
            .onConflictDoNothing()
            .returning({ id: users.id });
          if (inserted.length > 0) {
            if (passSpec.usedDefaultPassword) {
              await deliverDefaultPasswordNoticeEmail({
                to: email,
                recipientName: name,
                loginId,
                expiresAt,
                heading: 'Your VVCE SmartCampus Account Is Ready',
                subject: '[VVCE SmartCampus] Account Created',
                intro: `Your VVCE SmartCampus account has been created. Sign in using the institutional default password (no expiry). You can change it anytime from My Profile > Security.`,
              });
            } else {
              await deliverOneTimePasswordEmail({
                to: email,
                recipientName: name,
                loginId,
                temporaryPassword: oneTimePassword,
                expiresAt: expiresAt!,
                heading: 'Your VVCE SmartCampus Account Is Ready',
                subject: '[VVCE SmartCampus] Account Created — One-Time Password',
                intro: `Your VVCE SmartCampus account has been created. Use the one-time password below within ${ONE_TIME_PASSWORD_TTL_HOURS} hours to sign in and choose your personal password.`,
              });
            }
            importedRows += 1;
          } else {
            skippedRows += 1;
          }
        } else if (moduleType === 'SUBJECTS') {
          const code = String(r.code || r.subjectCode || '').trim().toUpperCase();
          const name = String(r.name || r.subjectName || '').trim();
          const deptCode = String(r.department || 'CSE').trim().toUpperCase();
          if (!code || !name) {
            errors.push(`Row ${i + 1}: Subject code and name are required.`);
            skippedRows += 1;
            continue;
          }
          await db.insert(subjects).values({
            code,
            name,
            departmentId: deptByCode.get(deptCode) || allDepts[0]?.id,
            semester: Number(r.semester) || 3,
            credits: Number(r.credits) || 3,
            weeklyTheoryHours: Number(r.weeklyTheoryHours || r.theoryHours) || 3,
            weeklyLabHours: Number(r.weeklyLabHours || r.labHours) || 0,
            weeklyTutorialHours: Number(r.weeklyTutorialHours || r.tutorialHours) || 0,
            requiredRoomType: String(r.requiredRoomType || 'CLASSROOM').toUpperCase(),
            consecutivePeriods: Number(r.consecutivePeriods) || 1,
            isDemo: false,
          });
          importedRows += 1;
        } else if (moduleType === 'ROOMS') {
          const roomNumber = String(r.roomNumber || r.room || '').trim().toUpperCase();
          if (!roomNumber) {
            errors.push(`Row ${i + 1}: Room number is required.`);
            skippedRows += 1;
            continue;
          }
          await db
            .insert(rooms)
            .values({
              roomNumber,
              building: String(r.building || 'Main Academic Block').trim(),
              floor: String(r.floor || '1st Floor').trim(),
              roomType: String(r.roomType || 'CLASSROOM').toUpperCase(),
              capacity: Number(r.capacity) || 60,
              isDemo: false,
            })
            .onConflictDoNothing();
          importedRows += 1;
        } else if (isTimetableImport && ttMaps) {
          const secId = Number(r.sectionId) ||
            ttMaps.allSections.find(
              (s) =>
                s.semester === Number(r.semester) &&
                s.name.toUpperCase() === String(r.section || r.sectionName || 'A').trim().toUpperCase() &&
                (!r.department || deptByCode.get(String(r.department).trim().toUpperCase()) === s.departmentId)
            )?.id;
          const sec = secId ? ttMaps.allSections.find((s) => s.id === secId) : undefined;
          if (!sec) {
            errors.push(`Row ${i + 1}: Could not match valid section.`);
            skippedRows += 1;
            continue;
          }
          const slots = ttMaps.slotsByGroup.get(sec.timingGroup) || [];
          const slotIdx = Number(r.slotIndex);
          const slot = slots.find((s) => s.index === slotIdx || s.startTime === String(r.startTime || '').trim());
          if (!slot || slot.isBreak) {
            errors.push(`Row ${i + 1}: Invalid or break timing slot.`);
            skippedRows += 1;
            continue;
          }
          const dur = Math.max(1, Number(r.durationSlots) || 1);
          const endSlot = slots.find((s) => s.index === slot.index + dur - 1) || slot;
          const fac =
            (r.facultyId ? ttMaps.facultyMap.get(Number(r.facultyId)) : undefined) ||
            ttMaps.allFaculty.find(
              (f) =>
                f.facultyCode.toUpperCase() === String(r.facultyCode || '').trim().toUpperCase() ||
                f.email.toLowerCase() === String(r.facultyEmail || '').trim().toLowerCase()
            );
          const room =
            (r.roomId ? ttMaps.roomMap.get(Number(r.roomId)) : undefined) ||
            ttMaps.allRooms.find((rm) => rm.roomNumber.toUpperCase() === String(r.roomNumber || r.room || '').trim().toUpperCase());
          const subj =
            (r.subjectId ? ttMaps.subjectMap.get(Number(r.subjectId)) : undefined) ||
            ttMaps.allSubjects.find((sb) => sb.code.toUpperCase() === String(r.subjectCode || '').trim().toUpperCase());

          const candidate: SchedulerEntry = {
            departmentId: sec.departmentId,
            semester: sec.semester,
            sectionId: sec.id,
            labBatch: r.labBatch ? String(r.labBatch).trim() : null,
            dayOfWeek: String(r.dayOfWeek || r.day || 'MON').trim().toUpperCase(),
            slotIndex: slot.index,
            startTime: slot.startTime,
            endTime: endSlot.endTime,
            durationSlots: dur,
            entryType: String(r.entryType || 'LECTURE').trim().toUpperCase(),
            subjectId: subj?.id ?? null,
            facultyId: fac?.id ?? null,
            roomId: room?.id ?? null,
            title: String(r.title || subj?.name || 'Imported Class').trim(),
            isLocked: false,
            isCancelled: false,
          };

          const validation = validateTimetablePlacement({
            candidate,
            allEntries: ttLiveEntries,
            slotsByGroup: ttMaps.slotsByGroup,
            sectionGroupMap: ttMaps.sectionGroupMap,
            facultyMap: ttMaps.facultyMap,
            roomMap: ttMaps.roomMap,
            sectionSizeMap: ttMaps.sectionSizeMap,
            sectionBatchCountMap: ttMaps.sectionBatchCountMap,
            sectionLabelMap: ttMaps.sectionLabelMap,
            subjectMap: ttMaps.subjectMap,
            existingFacultyAssignmentSubjects: ttFacSubjs,
            defaultMaxSubjects: schedSettings.defaultMaxSubjects,
            buildingTravelTimeMinutes: schedSettings.buildingTravelTimeMinutes,
          });
          const blocking = [...validation.hardConflicts, ...validation.workloadViolations];
          if (blocking.length > 0) {
            errors.push(`Row ${i + 1}: Blocked — ${blocking[0].message}`);
            skippedRows += 1;
            continue;
          }

          const [created] = await db
            .insert(timetableEntries)
            .values({
              departmentId: candidate.departmentId,
              semester: candidate.semester,
              sectionId: candidate.sectionId,
              labBatch: candidate.labBatch ?? null,
              dayOfWeek: candidate.dayOfWeek,
              slotIndex: candidate.slotIndex,
              startTime: candidate.startTime,
              endTime: candidate.endTime,
              durationSlots: candidate.durationSlots,
              entryType: candidate.entryType,
              subjectId: candidate.subjectId ?? null,
              facultyId: candidate.facultyId ?? null,
              roomId: candidate.roomId ?? null,
              title: candidate.title,
              isLocked: false,
              isCancelled: false,
              updatedBy: req.authUser!.id,
            })
            .returning();
          ttLiveEntries.push(created);
          importedRows += 1;
        } else {
          errors.push(`Unsupported import module: ${moduleType}`);
          skippedRows += 1;
        }
      } catch (rowErr) {
        errors.push(`Row ${i + 1}: ${rowErr instanceof Error ? rowErr.message : 'Validation failed'}`);
        skippedRows += 1;
      }
    }

    const [job] = await db
      .insert(importJobs)
      .values({
        moduleType: String(moduleType || 'FACULTY'),
        fileName: String(fileName || 'upload.csv'),
        totalRows: rows.length,
        importedRows,
        skippedRows,
        warnings,
        errors,
        status: errors.length > 0 && importedRows === 0 ? 'FAILED' : 'COMPLETED',
        importedBy: req.authUser!.id,
      })
      .returning();

    await writeAudit({
      actor: req.authUser,
      action: 'DATA_IMPORT',
      entityType: 'import_job',
      entityId: job.id,
      summary: `Imported ${importedRows}/${rows.length} ${moduleType} records from ${job.fileName}.`,
    });

    res.json(job);
  } catch (err) {
    console.error('Import commit error:', err);
    res.status(500).json({ error: 'Data import failed.' });
  }
});

// ============================================================================
// 8. AI CAMPUS ASSISTANT (PERMISSION-FILTERED GEMINI 4 HYDROGEN)
// ============================================================================

router.get('/chat/sessions', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.userId, req.authUser!.id))
      .orderBy(desc(chatSessions.updatedAt))
      .limit(10);
    res.json(rows);
  } catch {
    res.status(500).json({ error: 'Unable to load chat history.' });
  }
});

router.post('/chat', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { message, sessionId } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Please enter a question.' });
    }

    const u = req.authUser!;
    const maps = await loadSchedulingMaps();
    const [allEntries, allEvents, allNotices, pendingReqs] = await Promise.all([
      db.select().from(timetableEntries),
      db.select().from(events).orderBy(events.eventDate).limit(20),
      db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(12),
      ADMIN_ROLES.includes(u.role)
        ? db.select().from(changeRequests).where(eq(changeRequests.status, 'PENDING'))
        : Promise.resolve([]),
    ]);

    // Strictly permission-filtered timetable slice
    let scopedEntries = allEntries;
    if (u.role === 'STUDENT' || u.role === 'CR') {
      const secId = u.sectionId || maps.allSections[0]?.id;
      scopedEntries = allEntries.filter(
        (e) => e.sectionId === secId && (!e.labBatch || !u.labBatch || e.labBatch === u.labBatch)
      );
    } else if (u.role === 'FACULTY') {
      const fac = maps.allFaculty.find((f) => f.userId === u.id || f.email === u.email);
      scopedEntries = fac ? allEntries.filter((e) => e.facultyId === fac.id) : [];
    }

    // Compute free slots summary for assistant context
    const sec = u.sectionId ? maps.allSections.find((s) => s.id === u.sectionId) : maps.allSections[0];
    const timing = maps.allTimings.find((t) => t.groupName === (sec?.timingGroup || 'B')) || maps.allTimings[0];
    const slots = ((timing?.slots as TimingSlotDef[]) || []).filter((s) => !s.isBreak);
    const freeSlotsByDay: Record<string, string[]> = {};
    for (const day of ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']) {
      const busy = new Set<number>();
      for (const e of scopedEntries.filter((x) => x.dayOfWeek === day && !x.isCancelled)) {
        for (let k = 0; k < e.durationSlots; k++) busy.add(e.slotIndex + k);
      }
      freeSlotsByDay[day] = slots
        .filter((s) => !busy.has(s.index) && !(day === 'SAT' && s.endTime > (timing?.saturdayEndTime || '13:30')))
        .map((s) => `${s.startTime}–${s.endTime}`);
    }

    const ctx: AssistantContext = {
      userName: u.fullName,
      role: u.role,
      prn: u.prn,
      departmentName: u.departmentId ? maps.deptMap.get(u.departmentId)?.name ?? null : null,
      semester: u.semester,
      sectionName: sec?.name ?? null,
      labBatch: u.labBatch,
      todayDayOfWeek: getTodayDayCode(),
      currentTime: new Date().toTimeString().slice(0, 5),
      timetable: scopedEntries.slice(0, 40).map((e) => ({
        dayOfWeek: e.dayOfWeek,
        startTime: e.startTime,
        endTime: e.endTime,
        title: e.title,
        entryType: e.entryType,
        room: e.roomId ? maps.roomMap.get(e.roomId)?.roomNumber ?? 'TBA' : 'TBA',
        faculty: e.facultyId ? maps.facultyMap.get(e.facultyId)?.fullName ?? 'TBA' : 'TBA',
        labBatch: e.labBatch,
        isCancelled: e.isCancelled,
        substitutionReason: e.substitutionReason,
      })),
      freeSlotsByDay,
      upcomingEvents: allEvents.map((e) => ({
        title: e.title,
        category: e.category,
        eventDate: e.eventDate,
        startTime: e.startTime,
        venue: e.venue,
        organizer: e.organizer,
      })),
      recentNotifications: allNotices.slice(0, 8).map((n) => ({
        category: n.category,
        title: n.title,
        message: n.message,
      })),
      adminDiagnostics: ADMIN_ROLES.includes(u.role)
        ? (() => {
            const conflicts = detectConflicts(
              allEntries,
              maps.slotsByGroup,
              maps.sectionGroupMap,
              maps.facultyMap,
              maps.roomMap,
              maps.sectionSizeMap
            );
            const overloadedFaculty = maps.allFaculty
              .filter((f) => allEntries.filter((e) => e.facultyId === f.id && !e.isCancelled).reduce((s, e) => s + e.durationSlots, 0) > f.maxWeeklyHours)
              .map((f) => f.fullName);
            const today = getTodayDayCode();
            const busyRoomsToday = new Set(allEntries.filter((e) => e.dayOfWeek === today && e.slotIndex === 1 && e.roomId).map((e) => e.roomId!));
            const freeRoomsRightNow = maps.allRooms.filter((r) => r.active && !busyRoomsToday.has(r.id)).map((r) => r.roomNumber);
            const assignedSubj = new Set(allEntries.map((e) => e.subjectId).filter(Boolean));
            const unassignedCount = maps.allSubjects.filter((s) => !assignedSubj.has(s.id)).length;
            return {
              totalConflicts: conflicts.length,
              unassignedCount,
              overloadedFaculty,
              freeRoomsRightNow,
              pendingChangeRequests: pendingReqs.length,
            };
          })()
        : undefined,
    };

    // Load or create chat session
    let session = sessionId
      ? (await db.select().from(chatSessions).where(and(eq(chatSessions.id, Number(sessionId)), eq(chatSessions.userId, u.id))).limit(1))[0]
      : null;

    const history = (session?.messages || []).map((m) => ({ role: m.role, content: m.content }));
    const aiResult = await askCampusAssistant(message.trim(), ctx, history);

    const nowIso = new Date().toISOString();
    const updatedMessages = [
      ...(session?.messages || []),
      { role: 'user' as const, content: message.trim(), timestamp: nowIso },
      { role: 'assistant' as const, content: aiResult.reply, sources: aiResult.sources, timestamp: nowIso },
    ];

    if (session) {
      await db
        .update(chatSessions)
        .set({ messages: updatedMessages, updatedAt: new Date() })
        .where(eq(chatSessions.id, session.id));
    } else {
      const [created] = await db
        .insert(chatSessions)
        .values({
          userId: u.id,
          title: message.trim().slice(0, 60),
          messages: updatedMessages,
        })
        .returning();
      session = created;
    }

    res.json({
      sessionId: session.id,
      reply: aiResult.reply,
      sources: aiResult.sources,
      usedFallback: aiResult.usedFallback,
      warning: aiResult.warning,
    });
  } catch (err) {
    console.error('Chat endpoint error:', err);
    res.status(500).json({ error: 'Unable to process assistant request right now.' });
  }
});

router.use(extendedRoutes);
router.use(adminUpgradeRoutes);
router.use(builderRoutes);
router.use(aiTimetableRoutes);
router.use(improvementsRoutes);
router.use(facultyRoomRoutes);
router.use(campusDirectoryRoutes);
router.use(timetableExportRoutes);
router.use(calendarAndBlocksRoutes);
router.use(mentoringAndIssuesRoutes);
router.use(examUpgradeRoutes);
router.use(saturdayAndLabRoutes);
router.use(studentAcademicRoutes);

export default router;
