import { validateStrongPassword, hashPassword } from './auth.ts';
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
