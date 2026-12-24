import crypto from 'node:crypto';
import { generateSecureTempPassword, validateStrongPassword, hashPassword } from './auth.ts';
import { sendMail, buildAccountEmailHtml } from './mailer.ts';

export const ONE_TIME_PASSWORD_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours
export const ONE_TIME_PASSWORD_TTL_HOURS = 72;

export function issueOneTimePasswordExpiry(nowMs: number = Date.now()): Date {
  return new Date(nowMs + ONE_TIME_PASSWORD_TTL_MS);
}

export function isOneTimePasswordExpired(
  expiresAt: Date | string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!expiresAt) return false;
  const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (Number.isNaN(ms)) return false;
  return nowMs > ms;
}

export {
  evaluateDatabaseConfig,
  assertProductionDatabaseConfig,
  type DatabaseConfigCheckResult,
} from '../db/config.ts';

export interface OneTimeDeliveryResult {
  deliveryStatus: 'EMAILED' | 'SHOW_ONCE';
  emailed: boolean;
  reason?: string;
}

/**
 * Emails a one-time temporary password to the user's institutional address without ever
 * writing plaintext credentials to server logs.
 */
export async function deliverOneTimePasswordEmail(params: {
  to: string;
  recipientName: string;
  loginId: string;
  temporaryPassword: string;
  expiresAt: Date;
  heading: string;
  subject: string;
  intro: string;
  footerNote?: string;
}): Promise<OneTimeDeliveryResult> {
  const expiryLabel = params.expiresAt.toUTCString();
  const textBody = [
    `Dear ${params.recipientName},`,
    '',
    params.intro,
    '',
    `Login ID: ${params.loginId}`,
    `College Email: ${params.to}`,
    `One-Time Temporary Password: ${params.temporaryPassword}`,
    `Expires At: ${expiryLabel} (${ONE_TIME_PASSWORD_TTL_HOURS} hours from issue)`,
    '',
    params.footerNote ||
      'You must change this one-time password immediately at first sign-in. If you did not expect this message, contact VVCE Administration.',
  ].join('\n');

  const htmlBody = buildAccountEmailHtml({
    heading: params.heading,
    recipientName: params.recipientName,
    intro: params.intro,
    details: [
      { label: 'Login ID', value: params.loginId },
      { label: 'College Email', value: params.to },
      { label: 'One-Time Temporary Password', value: params.temporaryPassword },
      { label: 'Expires At', value: `${expiryLabel} (${ONE_TIME_PASSWORD_TTL_HOURS}h)` },
    ],
    footerNote:
      params.footerNote ||
      'You must change this one-time password immediately at first sign-in. If you did not expect this message, contact VVCE Administration.',
  });

  const mailRes = await sendMail({
    to: params.to,
    subject: params.subject,
    text: textBody,
    html: htmlBody,
    sensitive: true,
  });

  if (mailRes.sent) {
    return { deliveryStatus: 'EMAILED', emailed: true };
  }
  return {
    deliveryStatus: 'SHOW_ONCE',
    emailed: false,
    reason: mailRes.reason || 'SMTP unavailable',
  };
}

export interface PrincipalPasswordResolution {
  patch: {
    passwordHash?: string;
    mustResetPassword?: boolean;
    tempPasswordExpiresAt?: null;
    failedLoginAttempts?: number;
    lockedUntil?: null;
  };
  warning?: string;
  error?: string;
}

/**
 * Resolves permanent leadership account (Principal / Dean) password provisioning
 * purely from a server environment variable.
 * - Never exposes a public setup flow or hardcoded default password.
 * - Sets passwordHash ONLY when the account has no password yet (never overwrites a password
 *   the account holder has already changed on subsequent restarts).
 * - Always forces password change at first login (mustResetPassword: true).
 */
export function resolveLeadershipPasswordPatch(
  existingHasPassword: boolean,
  envPassword: string | undefined,
  envVarName: string,
  accountLabel: string
): PrincipalPasswordResolution {
  if (existingHasPassword) {
    return { patch: {} };
  }

  const trimmed = envPassword?.trim() || '';
  if (!trimmed) {
    return {
      patch: {},
      warning: `${envVarName} is not set. ${accountLabel} sign-in remains disabled until ${envVarName} is configured in the server environment.`,
    };
  }

  const strengthErr = validateStrongPassword(trimmed);
  if (strengthErr) {
    return {
      patch: {},
      error: `${envVarName} does not meet strong password requirements (${strengthErr}). ${accountLabel} sign-in remains disabled.`,
    };
  }

  return {
    patch: {
      passwordHash: hashPassword(trimmed),
      mustResetPassword: true,
      tempPasswordExpiresAt: null,
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
  };
}

/**
 * Resolves Principal Super Admin password provisioning purely from PRINCIPAL_INITIAL_PASSWORD.
 */
export function resolvePrincipalPasswordPatch(
  existingHasPassword: boolean,
  envPassword: string | undefined
): PrincipalPasswordResolution {
  return resolveLeadershipPasswordPatch(
    existingHasPassword,
    envPassword,
    'PRINCIPAL_INITIAL_PASSWORD',
    'Principal Super Admin'
  );
}

/**
 * Only Student, CR, and Faculty accounts may ever use DEFAULT_USER_PASSWORD.
 * Principal, Dean, HOD, College Admin, Dept Admin, and other staff/admin roles are strictly excluded.
 */
export const DEFAULT_PASSWORD_ELIGIBLE_ROLES = new Set(['STUDENT', 'CR', 'FACULTY']);

export function isDefaultPasswordEligibleRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return DEFAULT_PASSWORD_ELIGIBLE_ROLES.has(String(role).trim().toUpperCase());
}

/**
 * Constant-time check comparing a candidate password against DEFAULT_USER_PASSWORD.
 * Uses SHA-256 digests so buffer lengths always match and the secret value is never exposed.
 */
export function isPasswordMatchingDefault(
  candidate: string | null | undefined,
  envPassword: string | undefined = process.env.DEFAULT_USER_PASSWORD
): boolean {
  const configured = typeof envPassword === 'string' ? envPassword.trim() : '';
  if (!configured || typeof candidate !== 'string' || !candidate) return false;
  const candDigest = crypto.createHash('sha256').update(candidate).digest();
  const envDigest = crypto.createHash('sha256').update(configured).digest();
  return crypto.timingSafeEqual(candDigest, envDigest);
}

export interface InitialAccountPasswordResolution {
  password: string;
  passwordMode: 'CUSTOM' | 'DEFAULT' | 'GENERATED';
  usedDefaultPassword: boolean;
  expiresAt: Date;
  mustResetPassword: true;
}

/**
 * Resolves the temporary initial/reset password for newly created or admin-reset accounts:
 * - Never returns or logs DEFAULT_USER_PASSWORD.
 * - Uses DEFAULT_USER_PASSWORD ONLY for STUDENT, CR, and FACULTY when configured in the server environment.
 * - Always excludes Principal, Dean, HOD, College Admin, Dept Admin, Non-Faculty, and other roles.
 * - Falls back to a unique random 14-char one-time password when DEFAULT_USER_PASSWORD is unset.
 * - Always enforces mustResetPassword: true and a 72-hour expiry.
 */
export function resolveInitialAccountPassword(params: {
  role: string;
  suppliedAdminPassword?: string | null;
  envPassword?: string | undefined;
  nowMs?: number;
}): InitialAccountPasswordResolution {
  const expiresAt = issueOneTimePasswordExpiry(params.nowMs);
  const supplied = typeof params.suppliedAdminPassword === 'string' ? params.suppliedAdminPassword.trim() : '';
  if (supplied) {
    return {
      password: supplied,
      passwordMode: 'CUSTOM',
      usedDefaultPassword: false,
      expiresAt,
      mustResetPassword: true,
    };
  }

  const envValue =
    params.envPassword !== undefined ? params.envPassword : process.env.DEFAULT_USER_PASSWORD;
  const trimmedDefault = typeof envValue === 'string' ? envValue.trim() : '';
  if (trimmedDefault && isDefaultPasswordEligibleRole(params.role)) {
    return {
      password: trimmedDefault,
      passwordMode: 'DEFAULT',
      usedDefaultPassword: true,
      expiresAt,
      mustResetPassword: true,
    };
  }

  return {
    password: generateSecureTempPassword(14),
    passwordMode: 'GENERATED',
    usedDefaultPassword: false,
    expiresAt,
    mustResetPassword: true,
  };
}

/**
 * Sends a notice email when an account is provisioned/reset using DEFAULT_USER_PASSWORD.
 * Deliberately NEVER includes the shared default password value in email body or logs.
 */
export async function deliverDefaultPasswordNoticeEmail(params: {
  to: string;
  recipientName: string;
  loginId: string;
  expiresAt: Date;
  heading: string;
  subject: string;
  intro: string;
}): Promise<OneTimeDeliveryResult> {
  const expiryLabel = params.expiresAt.toUTCString();
  const textBody = [
    `Dear ${params.recipientName},`,
    '',
    params.intro,
    '',
    `Login ID: ${params.loginId}`,
    `College Email: ${params.to}`,
    `Password Policy: Use the institutional initial password provided by VVCE Administration.`,
    `Expires At: ${expiryLabel} (${ONE_TIME_PASSWORD_TTL_HOURS} hours from issue)`,
    '',
    'For security, you must set a new personal password different from the default at first sign-in.',
  ].join('\n');

  const htmlBody = buildAccountEmailHtml({
    heading: params.heading,
    recipientName: params.recipientName,
    intro: params.intro,
    details: [
      { label: 'Login ID', value: params.loginId },
      { label: 'College Email', value: params.to },
      { label: 'Initial Password', value: 'Provided by VVCE Administration (not sent by email)' },
      { label: 'Expires At', value: `${expiryLabel} (${ONE_TIME_PASSWORD_TTL_HOURS}h)` },
    ],
    footerNote:
      'For security, you must choose a new personal password different from the default at first sign-in.',
  });

  const mailRes = await sendMail({
    to: params.to,
    subject: params.subject,
    text: textBody,
    html: htmlBody,
    sensitive: false,
  });

  if (mailRes.sent) {
    return { deliveryStatus: 'EMAILED', emailed: true };
  }
  return {
    deliveryStatus: 'SHOW_ONCE',
    emailed: false,
    reason: mailRes.reason || 'SMTP unavailable',
  };
}

