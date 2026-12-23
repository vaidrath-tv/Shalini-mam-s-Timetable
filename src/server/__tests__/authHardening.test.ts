import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertProductionDatabaseConfig,
  evaluateDatabaseConfig,
} from '../../db/config.ts';
import {
  DEAN_EMAIL,
  PRINCIPAL_EMAIL,
  generateSecureTempPassword,
  isDeanAccount,
  isPermanentAccount,
  validateStrongPassword,
  verifyPassword,
} from '../auth.ts';
import { sendMail } from '../mailer.ts';
import {
  ONE_TIME_PASSWORD_TTL_MS,
  deliverOneTimePasswordEmail,
  isOneTimePasswordExpired,
  issueOneTimePasswordExpiry,
  resolveLeadershipPasswordPatch,
  resolvePrincipalPasswordPatch,
} from '../passwordService.ts';

describe('Backend deployment — production PostgreSQL enforcement', () => {
  it('throws a clear error in production when no DB env vars are configured', () => {
    expect(() =>
      assertProductionDatabaseConfig({ NODE_ENV: 'production' }, () => false)
    ).toThrow(/Refusing to fall back to local PGlite in production/);
  });

  it('lists missing SQL_* variables in production when partially configured', () => {
    expect(() =>
      assertProductionDatabaseConfig(
        {
          NODE_ENV: 'production',
          SQL_HOST: '/cloudsql/project:region:instance',
          SQL_USER: 'postgres',
        },
        () => true
      )
    ).toThrow(/SQL_PASSWORD.*SQL_DB_NAME/);
  });

  it('fails in production when Cloud SQL Unix socket does not exist', () => {
    expect(() =>
      assertProductionDatabaseConfig(
        {
          NODE_ENV: 'production',
          SQL_HOST: '/cloudsql/project:region:instance',
          SQL_USER: 'postgres',
          SQL_PASSWORD: 'secret',
          SQL_DB_NAME: 'smartcampus',
        },
        () => false
      )
    ).toThrow(/socket not found/i);
  });

  it('accepts DATABASE_URL in production without falling back to PGlite', () => {
    const res = evaluateDatabaseConfig(
      {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/smartcampus',
      },
      () => false
    );
    expect(res.mode).toBe('postgres');
    expect(res.useDatabaseUrl).toBe(true);
    expect(res.error).toBeUndefined();
  });

  it('accepts complete SQL_* settings with an available socket in production', () => {
    const res = assertProductionDatabaseConfig(
      {
        NODE_ENV: 'production',
        SQL_HOST: '/cloudsql/project:region:instance',
        SQL_USER: 'postgres',
        SQL_PASSWORD: 'secret',
        SQL_DB_NAME: 'smartcampus',
      },
      (p) => p === '/cloudsql/project:region:instance/.s.PGSQL.5432'
    );
    expect(res.mode).toBe('postgres');
    expect(res.useDatabaseUrl).toBe(false);
  });

  it('allows PGlite fallback only outside production', () => {
    const res = evaluateDatabaseConfig({ NODE_ENV: 'development' }, () => false);
    expect(res.mode).toBe('pglite');
    expect(res.error).toBeUndefined();
  });
});

describe('Random 72-hour one-time passwords (no DOB passwords)', () => {
  it('generates unique, strong CSPRNG passwords never matching DOB', () => {
    const dob = '15062005';
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const otp = generateSecureTempPassword(14);
      expect(otp.length).toBe(14);
      expect(otp).not.toBe(dob);
      expect(validateStrongPassword(otp)).toBeNull();
      seen.add(otp);
    }
    expect(seen.size).toBe(50);
  });

  it('enforces a strict 72-hour expiry window', () => {
    const start = Date.UTC(2026, 11, 23, 10, 0, 0);
    const expiresAt = issueOneTimePasswordExpiry(start);
    expect(expiresAt.getTime() - start).toBe(ONE_TIME_PASSWORD_TTL_MS);
    expect(ONE_TIME_PASSWORD_TTL_MS).toBe(72 * 60 * 60 * 1000);

    expect(isOneTimePasswordExpired(expiresAt, start + ONE_TIME_PASSWORD_TTL_MS - 60_000)).toBe(false);
    expect(isOneTimePasswordExpired(expiresAt, start + ONE_TIME_PASSWORD_TTL_MS + 60_000)).toBe(true);
    expect(isOneTimePasswordExpired(null, start)).toBe(false);
  });
});

describe('Sensitive email logging protection', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('never writes sensitive one-time passwords to logs when SMTP is unset (dev)', async () => {
    delete process.env.SMTP_HOST;
    delete process.env.MAIL_FROM;
    delete process.env.SMTP_USER;
    process.env.NODE_ENV = 'development';

    const secretOtp = 'ZyX98#pQ!2mN4k';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await deliverOneTimePasswordEmail({
      to: 'student@vvce.ac.in',
      recipientName: 'Test Student',
      loginId: '26VVCECS0001',
      temporaryPassword: secretOtp,
      expiresAt: issueOneTimePasswordExpiry(),
      heading: 'Account Ready',
      subject: '[VVCE SmartCampus] Account Created',
      intro: 'Test intro',
    });

    expect(result.deliveryStatus).toBe('SHOW_ONCE');
    expect(result.emailed).toBe(false);

    const loggedText = [...logSpy.mock.calls, ...errSpy.mock.calls]
      .flat()
      .map((x) => String(x))
      .join('\n');
    expect(loggedText).not.toContain(secretOtp);
    expect(loggedText).toContain('REDACTED');
  });

  it('writes nothing at all for sensitive email when SMTP is unset in production', async () => {
    delete process.env.SMTP_HOST;
    delete process.env.MAIL_FROM;
    delete process.env.SMTP_USER;
    process.env.NODE_ENV = 'production';

    const secretOtp = 'Pr0d#Otp!77qW2';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const mailRes = await sendMail({
      to: 'faculty@vvce.ac.in',
      subject: 'One-Time Password',
      text: `Temporary Password: ${secretOtp}`,
      sensitive: true,
    });

    expect(mailRes.sent).toBe(false);
    expect(logSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });
});

describe('Principal account hardening', () => {
  it('initializes Principal ONLY from strong PRINCIPAL_INITIAL_PASSWORD with forced first-login change', () => {
    const initial = 'Pr1nc!pal@VVCE2026';
    const res = resolvePrincipalPasswordPatch(false, initial);
    expect(res.error).toBeUndefined();
    expect(res.warning).toBeUndefined();
    expect(res.patch.mustResetPassword).toBe(true);
    expect(res.patch.tempPasswordExpiresAt).toBeNull();
    expect(typeof res.patch.passwordHash).toBe('string');
    expect(verifyPassword(initial, res.patch.passwordHash)).toBe(true);
  });

  it('never overwrites an already-configured Principal password on restart', () => {
    const res = resolvePrincipalPasswordPatch(true, 'DifferentStrong!Pass99');
    expect(res.patch).toEqual({});
    expect(res.error).toBeUndefined();
    expect(res.warning).toBeUndefined();
  });

  it('warns without setting a password when PRINCIPAL_INITIAL_PASSWORD is missing', () => {
    const res = resolvePrincipalPasswordPatch(false, '');
    expect(res.patch).toEqual({});
    expect(res.warning).toMatch(/PRINCIPAL_INITIAL_PASSWORD/);
  });

  it('rejects a weak PRINCIPAL_INITIAL_PASSWORD without echoing it', () => {
    const weak = 'weakpass123';
    const res = resolvePrincipalPasswordPatch(false, weak);
    expect(res.patch).toEqual({});
    expect(res.error).toBeDefined();
    expect(res.error).not.toContain(weak);
  });

  it('removes public /auth/principal-setup and /auth/principal-status routes and UI', () => {
    const routesSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes.ts'), 'utf8');
    const loginSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/LoginView.tsx'), 'utf8');
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'src/db/migrations/003_one_time_passwords_and_principal_hardening.sql'),
      'utf8'
    );

    expect(routesSource).not.toContain('/auth/principal-setup');
    expect(routesSource).not.toContain('/auth/principal-status');
    expect(routesSource).not.toContain('dobPassword');

    expect(loginSource).not.toContain('/api/auth/principal-setup');
    expect(loginSource).not.toContain('/api/auth/principal-status');
    expect(loginSource).not.toContain('DDMMYYYY');

    expect(migrationSql).toContain('temp_password_expires_at');
    expect(migrationSql).toContain('"password_hash" = NULL');
    expect(migrationSql).toContain("principal@vvce.ac.in");
  });
});

describe('Permanent Dean account protection', () => {
  it('recognizes both principal@vvce.ac.in and dean@vvce.ac.in as permanent accounts', () => {
    expect(isPermanentAccount({ email: PRINCIPAL_EMAIL })).toBe(true);
    expect(isPermanentAccount({ email: DEAN_EMAIL })).toBe(true);
    expect(isDeanAccount({ email: 'DEAN@VVCE.AC.IN' })).toBe(true);
    expect(isPermanentAccount({ email: 'hod.aiml@vvce.ac.in' })).toBe(false);
  });

  it('initializes Dean strictly from strong DEAN_INITIAL_PASSWORD with forced first-login change', () => {
    const initial = 'D3an!Pass@VVCE2026';
    const res = resolveLeadershipPasswordPatch(false, initial, 'DEAN_INITIAL_PASSWORD', 'Permanent Dean');
    expect(res.error).toBeUndefined();
    expect(res.warning).toBeUndefined();
    expect(res.patch.mustResetPassword).toBe(true);
    expect(typeof res.patch.passwordHash).toBe('string');
    expect(verifyPassword(initial, res.patch.passwordHash)).toBe(true);
  });

  it('warns without setting a password when DEAN_INITIAL_PASSWORD is missing and never overwrites existing password', () => {
    const missing = resolveLeadershipPasswordPatch(false, '', 'DEAN_INITIAL_PASSWORD', 'Permanent Dean');
    expect(missing.patch).toEqual({});
    expect(missing.warning).toMatch(/DEAN_INITIAL_PASSWORD/);

    const existing = resolveLeadershipPasswordPatch(true, 'Other!Pass99', 'DEAN_INITIAL_PASSWORD', 'Permanent Dean');
    expect(existing.patch).toEqual({});
  });
});

