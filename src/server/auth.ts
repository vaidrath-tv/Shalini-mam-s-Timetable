import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { can, type Capability } from '../lib/permissions.ts';

export type UserRole =
  | 'SUPER_ADMIN'
  | 'COLLEGE_ADMIN'
  | 'DEAN'
  | 'DEPT_ADMIN'
  | 'HOD'
  | 'FACULTY'
  | 'NON_FACULTY'
  | 'CR'
  | 'STUDENT';

export type AccountStatus =
  | 'ACTIVE'
  | 'PENDING_APPROVAL'
  | 'DISABLED'
  | 'TRANSFERRED_OUT'
  | 'PASSED_OUT'
  | 'SUSPENDED';

export const TOP_ADMIN_ROLES: UserRole[] = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'];
export const ADMIN_ROLES: UserRole[] = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'];
export const MANAGED_ADMIN_ROLES: UserRole[] = ['COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'];
export const STAFF_ROLES: UserRole[] = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD', 'FACULTY'];

export const PRINCIPAL_EMAIL = 'principal@vvce.ac.in';
export const DEAN_EMAIL = 'dean@vvce.ac.in';
export const PRINCIPAL_LOGIN_ALIASES = new Set([
  'principal@vvce.ac.in',
  'principle@vvce.ac.in',
  'principle@vvce.acin',
]);
export const ALLOWED_EMAIL_DOMAIN = '@vvce.ac.in';
export const BLOCKED_PERSONAL_EMAIL_MESSAGE =
  'You are not a student/faculty of VVCE. Please use your VVCE PRN or college email.';

export function normalizeLoginIdentifier(raw: string): string {
  const clean = String(raw || '').trim();
  if (PRINCIPAL_LOGIN_ALIASES.has(clean.toLowerCase())) {
    return PRINCIPAL_EMAIL;
  }
  return clean;
}

export function isPrincipalAccount(user: { email?: string | null } | null | undefined): boolean {
  return Boolean(user?.email && user.email.trim().toLowerCase() === PRINCIPAL_EMAIL);
}

export function isDeanAccount(user: { email?: string | null } | null | undefined): boolean {
  return Boolean(user?.email && user.email.trim().toLowerCase() === DEAN_EMAIL);
}

export function isPermanentAccount(user: { email?: string | null } | null | undefined): boolean {
  return isPrincipalAccount(user) || isDeanAccount(user);
}

export function isAllowedCollegeEmail(email: string | null | undefined): boolean {
  if (!email || typeof email !== 'string') return false;
  const clean = email.trim().toLowerCase();
  if (PRINCIPAL_LOGIN_ALIASES.has(clean)) return true;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return false;
  return clean.endsWith(ALLOWED_EMAIL_DOMAIN);
}

export function validateStrongPassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long and include uppercase, lowercase, a number, and a symbol.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter (A–Z).';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter (a–z).';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must include at least one number (0–9).';
  }
  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return 'Password must include at least one symbol (e.g., @, #, $, %, &, *).';
  }
  return null;
}

export function normalizeDob(raw: unknown): { iso: string | null; ddmmyyyy: string | null; valid: boolean } {
  const s = String(raw ?? '').trim();
  if (!s) return { iso: null, ddmmyyyy: null, valid: true };

  let year = 0;
  let month = 0;
  let day = 0;

  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const dmyMatch = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const compactMatch = s.match(/^(\d{2})(\d{2})(\d{4})$/);

  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else if (dmyMatch) {
    day = Number(dmyMatch[1]);
    month = Number(dmyMatch[2]);
    year = Number(dmyMatch[3]);
  } else if (compactMatch) {
    day = Number(compactMatch[1]);
    month = Number(compactMatch[2]);
    year = Number(compactMatch[3]);
  } else {
    return { iso: null, ddmmyyyy: null, valid: false };
  }

  if (year < 1920 || year > 2025 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { iso: null, ddmmyyyy: null, valid: false };
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return { iso: null, ddmmyyyy: null, valid: false };
  }

  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  const yyyy = String(year);
  return {
    iso: `${yyyy}-${mm}-${dd}`,
    ddmmyyyy: `${dd}${mm}${yyyy}`,
    valid: true,
  };
}

// Prefer explicit SESSION_SECRET; if unset in hosted environments, derive a 256-bit key from runtime secrets or generate an ephemeral key rather than crashing startup.
function resolveSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) return configured;
  const runtimeSecret =
    process.env.DATABASE_URL?.trim() ||
    process.env.SQL_PASSWORD?.trim() ||
    process.env.FIREBASE_PRIVATE_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim();
  if (runtimeSecret) {
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[auth] SESSION_SECRET is not set; deriving a session signing key from runtime credentials. Configure SESSION_SECRET (min 16 chars) for explicit key management.'
      );
    }
    return crypto
      .createHmac('sha256', runtimeSecret)
      .update(`vvce-smartcampus-session-v1:${process.env.SQL_DB_NAME || process.env.K_SERVICE || 'default'}`)
      .digest('hex');
  }
  if (process.env.NODE_ENV === 'production') {
    console.warn(
      '[auth] SESSION_SECRET is not set; using an ephemeral signing key for this instance. Configure SESSION_SECRET (min 16 chars) to persist sessions across restarts.'
    );
  }
  return crypto.randomBytes(32).toString('hex');
}

// Note: VVCE SmartCampus does not collect or store Aadhaar numbers in standard workflows.
// Use configured AADHAAR_HASH_PEPPER if provided; otherwise generate a cryptographically random runtime pepper without crashing startup.
function resolveAadhaarPepper(): string {
  const configured = process.env.AADHAAR_HASH_PEPPER?.trim();
  if (configured && configured.length >= 16) return configured;
  if (process.env.NODE_ENV === 'production') {
    console.warn('[auth] AADHAAR_HASH_PEPPER is not set; using an ephemeral runtime pepper.');
  }
  return crypto.randomBytes(32).toString('hex');
}

const SIGNING_KEY = resolveSessionSecret();
const AADHAAR_PEPPER = resolveAadhaarPepper();
export const SESSION_COOKIE_NAME = 'vvce_session';
export const CSRF_COOKIE_NAME = 'vvce_csrf';
export const SESSION_TOKEN_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours (browser session cookie when unchecked)
export const REMEMBER_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days (limited expiry when checked)
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface AuthenticatedUser {
  id: number;
  uid: string | null;
  prn: string | null;
  employeeId: string | null;
  email: string;
  fullName: string;
  dob: string | null;
  fatherName: string | null;
  role: UserRole;
  authorizedRoles: UserRole[];
  departmentId: number | null;
  joiningYear?: number | null;
  yearOfStudy?: number | null;
  academicReviewStatus?: string | null;
  semester: number | null;
  sectionId: number | null;
  labBatch: string | null;
  academicYear: string | null;
  mustResetPassword: boolean;
  tempPasswordExpiresAt: string | null;
  usingDefaultPassword?: boolean;
  passwordNotSet: boolean;
  facultyVerified: boolean;
  isBasicFaculty: boolean;
  active: boolean;
  accountStatus: AccountStatus;
  disabledReason: string | null;
  disabledEffectiveDate: string | null;
  lastLoginAt: string | null;
  isDemo: boolean;
  phone: string | null;
  guardianName: string | null;
  guardianPhone: string | null;
  designation: string | null;
  preferences: Record<string, unknown>;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  authTokenSource?: 'bearer' | 'cookie';
  authSessionToken?: string;
  authRememberSession?: boolean;
}

export function normalizeAadhaar(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') return null;
  const digits = input.replace(/[\s-]+/g, '').trim();
  if (!/^\d{12}$/.test(digits)) return null;
  return digits;
}

export function hashAadhaar(digits12: string): string {
  return crypto.createHmac('sha256', AADHAAR_PEPPER).update(digits12).digest('hex');
}

export function maskAadhaar(digits12: string): string {
  return `XXXX-XXXX-${digits12.slice(-4)}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function generateSecureTempPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%&*!';
  const all = upper + lower + digits + symbols;
  const pick = (charset: string) => charset[crypto.randomInt(0, charset.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < Math.max(8, length)) {
    chars.push(pick(all));
  }
  // Fisher-Yates shuffle with crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

interface TokenPayload {
  userId: number;
  role: UserRole;
  tv?: number;
  rem?: boolean;
  exp: number;
}

export function issueSessionToken(
  userId: number,
  role: UserRole,
  tokenVersion = 1,
  rememberSession = false
): string {
  const ttlMs = rememberSession ? REMEMBER_TOKEN_TTL_MS : SESSION_TOKEN_TTL_MS;
  const payload: TokenPayload = {
    userId,
    role,
    tv: tokenVersion,
    rem: Boolean(rememberSession),
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.userId || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header || typeof header !== 'string') return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(rawVal);
    } catch {
      result[name] = rawVal;
    }
  }
  return result;
}

export function isSecureRequest(req: Request): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (req.secure) return true;
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const first = forwardedProto.split(',')[0].trim().toLowerCase();
    if (first === 'https') return true;
  }
  return false;
}

export function deriveCsrfToken(sessionToken: string): string {
  return crypto
    .createHmac('sha256', SIGNING_KEY)
    .update(`vvce-csrf-v1:${sessionToken}`)
    .digest('base64url');
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyCsrfForRequest(req: Request, sessionToken: string): boolean {
  const headerRaw = req.headers['x-csrf-token'];
  const headerToken = typeof headerRaw === 'string' ? headerRaw.trim() : '';
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[CSRF_COOKIE_NAME] || '';
  if (!headerToken || !cookieToken) return false;
  const expected = deriveCsrfToken(sessionToken);
  return timingSafeEqualStrings(headerToken, expected) && timingSafeEqualStrings(cookieToken, expected);
}

export function isAiStudioPreviewRequest(req: Request): boolean {
  const previewPattern = /^ais-(dev|pre)-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/i;
  const rawHost = req.headers['x-forwarded-host'] ?? req.headers.host;
  const firstHost = (Array.isArray(rawHost) ? rawHost[0] : String(rawHost || ''))
    .split(',')[0]
    .trim()
    .split(':')[0]
    .toLowerCase();
  if (previewPattern.test(firstHost)) return true;

  for (const headerName of ['origin', 'referer'] as const) {
    const rawVal = req.headers[headerName];
    if (typeof rawVal !== 'string' || !rawVal.trim()) continue;
    try {
      const hostname = new URL(rawVal).hostname.toLowerCase();
      if (previewPattern.test(hostname)) return true;
    } catch {
      // ignore malformed URL header
    }
  }
  return false;
}

function getBaseAuthCookieOptions(req: Request, rememberSession: boolean) {
  const secure = isSecureRequest(req);
  const partitionedPreview = secure && isAiStudioPreviewRequest(req);
  return {
    sameSite: (partitionedPreview ? 'none' : 'lax') as 'none' | 'lax',
    secure,
    path: '/',
    ...(partitionedPreview ? { partitioned: true } : {}),
    ...(rememberSession ? { maxAge: REMEMBER_TOKEN_TTL_MS } : {}),
  };
}

export function setAuthCookies(
  res: Response,
  req: Request,
  sessionToken: string,
  rememberSession: boolean
): string {
  const csrfToken = deriveCsrfToken(sessionToken);
  const common = getBaseAuthCookieOptions(req, rememberSession);
  res.cookie(SESSION_COOKIE_NAME, sessionToken, {
    ...common,
    httpOnly: true,
  });
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    ...common,
    httpOnly: false,
  });
  return csrfToken;
}

export function clearAuthCookies(res: Response, req: Request): void {
  const common = getBaseAuthCookieOptions(req, false);
  res.clearCookie(SESSION_COOKIE_NAME, {
    ...common,
    httpOnly: true,
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    ...common,
    httpOnly: false,
  });
}

export function extractRequestToken(req: Request): { token: string | null; source: 'bearer' | 'cookie' | null } {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token) return { token, source: 'bearer' };
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }
  return { token: null, source: null };
}

// DB-backed sliding/fixed window rate limiter with in-memory fallback (works across restarts & multiple instances)
const rateBucket = new Map<string, { count: number; resetAt: number }>();

export async function consumeRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number
): Promise<{ allowed: boolean; retrySec: number; count: number }> {
  const now = Date.now();
  const nextReset = now + windowMs;
  try {
    const res = await db.execute(sql`
      INSERT INTO security_rate_limits (key, count, reset_at)
      VALUES (${key}, 1, ${new Date(nextReset)})
      ON CONFLICT (key) DO UPDATE SET
        count = CASE
          WHEN security_rate_limits.reset_at <= NOW() THEN 1
          ELSE security_rate_limits.count + 1
        END,
        reset_at = CASE
          WHEN security_rate_limits.reset_at <= NOW() THEN ${new Date(nextReset)}
          ELSE security_rate_limits.reset_at
        END
      RETURNING count, reset_at
    `);
    const row = (res as unknown as { rows?: Array<{ count: number; reset_at: string | Date }> }).rows?.[0];
    if (row) {
      const count = Number(row.count) || 1;
      const resetMs = new Date(row.reset_at).getTime();
      if (count > maxAttempts) {
        return { allowed: false, retrySec: Math.max(1, Math.ceil((resetMs - now) / 1000)), count };
      }
      return { allowed: true, retrySec: 0, count };
    }
  } catch {
    // Fall back to in-memory limiter if DB table is not initialized yet
  }

  const record = rateBucket.get(key);
  if (!record || now > record.resetAt) {
    rateBucket.set(key, { count: 1, resetAt: nextReset });
    return { allowed: true, retrySec: 0, count: 1 };
  }
  if (record.count >= maxAttempts) {
    return { allowed: false, retrySec: Math.max(1, Math.ceil((record.resetAt - now) / 1000)), count: record.count };
  }
  record.count += 1;
  return { allowed: true, retrySec: 0, count: record.count };
}

export function authRateLimiter(maxAttempts = 20, windowMs = 15 * 60 * 1000) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = `auth:${req.ip || 'unknown'}:${req.path}`;
    const result = await consumeRateLimit(key, maxAttempts, windowMs);
    if (!result.allowed) {
      return res.status(429).json({
        error: `Too many authentication attempts. Please try again in ${result.retrySec} seconds.`,
      });
    }
    return next();
  };
}

export function deriveAuthorizedRoles(primaryRole: UserRole, rawSecondary?: unknown): UserRole[] {
  const set = new Set<UserRole>([primaryRole]);
  if (Array.isArray(rawSecondary)) {
    for (const r of rawSecondary) {
      if (typeof r === 'string') set.add(r as UserRole);
    }
  }
  // HODs and Deans are also authorized to use the Faculty workspace for teaching classes
  if (primaryRole === 'HOD' || primaryRole === 'DEAN') {
    set.add('FACULTY');
  }
  return Array.from(set);
}

export function toAuthenticatedUser(row: typeof users.$inferSelect): AuthenticatedUser {
  const rawPrefs = (row.preferences as Record<string, unknown>) || {};
  const phone = typeof rawPrefs.phone === 'string' && rawPrefs.phone.trim() ? rawPrefs.phone.trim() : null;
  const designation =
    typeof rawPrefs.designation === 'string' && rawPrefs.designation.trim()
      ? rawPrefs.designation.trim()
      : null;

  // Strip internal hash, Aadhaar, and private preference fields before returning to clients
  const safePrefs = { ...rawPrefs };
  delete safePrefs.aadhaarHash;
  delete safePrefs.aadhaarLast4;
  delete safePrefs.phone;
  delete safePrefs.designation;
  delete safePrefs.secondaryRoles;
  delete safePrefs.readNotificationIds;
  delete safePrefs.adminApprovedPersonalEmail;
  delete safePrefs.usingDefaultPassword;

  const primaryRole = row.role as UserRole;
  const authorizedRoles = deriveAuthorizedRoles(primaryRole, rawPrefs.secondaryRoles);
  const isBasicFaculty = primaryRole === 'FACULTY' && rawPrefs.facultyVerified === false;
  const facultyVerified = primaryRole === 'FACULTY' ? rawPrefs.facultyVerified !== false : true;
  const isEligibleDefaultRole = primaryRole === 'STUDENT' || primaryRole === 'CR' || primaryRole === 'FACULTY';
  const usingDefaultPassword = Boolean(rawPrefs.usingDefaultPassword) && isEligibleDefaultRole;

  return {
    id: row.id,
    uid: row.uid ?? null,
    prn: row.prn ?? null,
    employeeId: row.employeeId ?? null,
    email: row.email,
    fullName: row.fullName,
    dob: row.dob ?? null,
    fatherName: row.fatherName ?? null,
    role: primaryRole,
    authorizedRoles,
    departmentId: row.departmentId ?? null,
    joiningYear: row.joiningYear ?? (typeof rawPrefs.joiningYear === 'number' ? rawPrefs.joiningYear : null),
    yearOfStudy: row.yearOfStudy ?? null,
    academicReviewStatus: row.academicReviewStatus ?? null,
    semester: row.semester ?? null,
    sectionId: row.sectionId ?? null,
    labBatch: row.labBatch ?? null,
    academicYear: row.academicYear ?? '2026-27',
    mustResetPassword: row.mustResetPassword,
    tempPasswordExpiresAt: row.tempPasswordExpiresAt ? new Date(row.tempPasswordExpiresAt).toISOString() : null,
    usingDefaultPassword,
    passwordNotSet: !row.passwordHash,
    facultyVerified,
    isBasicFaculty,
    active: row.active,
    accountStatus: ((row.accountStatus as AccountStatus) || (row.active ? 'ACTIVE' : 'DISABLED')),
    disabledReason: row.disabledReason ?? null,
    disabledEffectiveDate: row.disabledEffectiveDate ?? null,
    lastLoginAt: row.lastLoginAt ? new Date(row.lastLoginAt).toISOString() : null,
    isDemo: row.isDemo,
    phone,
    guardianName: row.guardianName ?? null,
    guardianPhone: row.guardianPhone ?? null,
    designation,
    preferences: safePrefs,
  };
}

const PASSWORD_RESET_EXEMPT_PATHS = new Set([
  '/auth/me',
  '/auth/change-password',
  '/auth/set-password-google',
  '/auth/logout',
]);

export function isPasswordResetExemptPath(path: string | undefined | null): boolean {
  const clean = String(path || '/').replace(/\/+$/, '') || '/';
  return PASSWORD_RESET_EXEMPT_PATHS.has(clean);
}

/**
 * Returns true for auto-provisioned @vvce.ac.in faculty accounts that have not yet been
 * verified by an administrator. Basic faculty may only access their own profile, own timetable,
 * and public announcements/events — never student records, marks, approvals, or editing endpoints.
 */
export function isBasicUnverifiedFaculty(
  user:
    | {
        role?: string | null;
        isBasicFaculty?: boolean | null;
        facultyVerified?: boolean | null;
        preferences?: Record<string, unknown> | null;
      }
    | null
    | undefined
): boolean {
  if (!user || user.role !== 'FACULTY') return false;
  if (user.isBasicFaculty === true || user.facultyVerified === false) return true;
  if (user.preferences && user.preferences.facultyVerified === false) return true;
  return false;
}

const BASIC_FACULTY_GET_PATHS = new Set([
  '/health',
  '/auth/me',
  '/auth/profile',
  '/branding',
  '/reference',
  '/timetable',
  '/timetable/export.ics',
  '/events',
  '/notifications',
  '/calendar-blocks',
  '/calendar/day-overrides',
  '/calendar/effective-day',
]);

const BASIC_FACULTY_EVENT_ATTACHMENT_GET = /^\/events\/\d+\/attachments\/[A-Za-z0-9_-]+$/;
const BASIC_FACULTY_NOTIF_READ_PATCH = /^\/notifications\/\d+\/read$/;

export function isBasicFacultyAllowedRoute(
  method: string | undefined | null,
  path: string | undefined | null
): boolean {
  const m = String(method || 'GET').toUpperCase();
  const cleanPath = String(path || '/').split('?')[0].replace(/\/+$/, '') || '/';

  if (m === 'GET' || m === 'HEAD') {
    if (BASIC_FACULTY_GET_PATHS.has(cleanPath)) return true;
    if (BASIC_FACULTY_EVENT_ATTACHMENT_GET.test(cleanPath)) return true;
    return false;
  }

  if (m === 'POST') {
    return (
      cleanPath === '/auth/logout' ||
      cleanPath === '/auth/change-password' ||
      cleanPath === '/auth/set-password-google' ||
      cleanPath === '/notifications/read-all'
    );
  }

  if (m === 'PATCH') {
    return (
      cleanPath === '/auth/profile' ||
      cleanPath === '/auth/preferences' ||
      BASIC_FACULTY_NOTIF_READ_PATCH.test(cleanPath)
    );
  }

  return false;
}

export function enforceBasicFacultyGate(req: AuthRequest, res: Response, next: NextFunction): void {
  if (isBasicUnverifiedFaculty(req.authUser) && !isBasicFacultyAllowedRoute(req.method, req.path)) {
    res.status(403).json({
      error:
        'Your Faculty account has basic access only (own profile, own timetable, and public announcements) until an administrator verifies your account.',
      code: 'BASIC_FACULTY_RESTRICTED',
    });
    return;
  }
  next();
}

function enforcePasswordResetGate(req: AuthRequest, res: Response, next: NextFunction): void {
  if (req.authUser?.mustResetPassword && !isPasswordResetExemptPath(req.path)) {
    res.status(403).json({
      error: 'Password change required before accessing SmartCampus. Please update your password to continue.',
      code: 'PASSWORD_RESET_REQUIRED',
    });
    return;
  }
  enforceBasicFacultyGate(req, res, next);
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const { token, source } = extractRequestToken(req);
  if (!token || !source) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  // Enforce session-bound CSRF double-submit protection for cookie-authenticated mutations
  if (source === 'cookie' && !SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
    if (!verifyCsrfForRequest(req, token)) {
      return res.status(403).json({
        error: 'Invalid or missing security token. Please refresh the page and try again.',
      });
    }
  }

  // 1. Check SmartCampus signed session token first
  const sessionPayload = verifySessionToken(token);
  if (sessionPayload) {
    try {
      const rows = await db.select().from(users).where(eq(users.id, sessionPayload.userId)).limit(1);
      const user = rows[0];
      if (!user || !user.active || (user.accountStatus && user.accountStatus !== 'ACTIVE')) {
        if (source === 'cookie') clearAuthCookies(res, req);
        return res.status(401).json({
          error: 'This account has been disabled or deactivated. Your session has been terminated.',
        });
      }
      const currentTv = user.tokenVersion ?? 1;
      if (typeof sessionPayload.tv === 'number' && sessionPayload.tv !== currentTv) {
        if (source === 'cookie') clearAuthCookies(res, req);
        return res.status(401).json({
          error: 'Your session has been revoked. Please sign in again.',
        });
      }
      req.authUser = toAuthenticatedUser(user);
      req.authTokenSource = source;
      req.authSessionToken = token;
      req.authRememberSession = Boolean(sessionPayload.rem);
      return enforcePasswordResetGate(req, res, next);
    } catch (err) {
      console.error('Session user lookup error:', err);
      return res.status(500).json({ error: 'Unable to verify session right now.' });
    }
  }

  // 2. Fallback: verify Firebase ID Token directly (Bearer header only)
  if (source === 'bearer') {
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      const rows = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
      if (rows[0] && rows[0].active && (!rows[0].accountStatus || rows[0].accountStatus === 'ACTIVE')) {
        req.authUser = toAuthenticatedUser(rows[0]);
        req.authTokenSource = 'bearer';
        return enforcePasswordResetGate(req, res, next);
      }
      return res.status(401).json({ error: 'Authenticated Google account is inactive or not yet linked.' });
    } catch {
      return res.status(401).json({ error: 'Invalid or expired session token. Please sign in again.' });
    }
  }

  if (source === 'cookie') clearAuthCookies(res, req);
  return res.status(401).json({ error: 'Invalid or expired session token. Please sign in again.' });
}

export function requireRoles(...allowed: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowed.includes(req.authUser.role)) {
      return res.status(403).json({
        error: 'Account does not have the required permission to access this resource.',
      });
    }
    return next();
  };
}

export function requireCapability(capability: Capability) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (ADMIN_ROLES.includes(req.authUser.role) && capability !== 'manageBackup' && capability !== 'cabin.edit') {
      return next();
    }
    if (!can(req.authUser, capability)) {
      return res.status(403).json({
        error: 'Account does not have the required permission to perform this action.',
      });
    }
    return next();
  };
}
