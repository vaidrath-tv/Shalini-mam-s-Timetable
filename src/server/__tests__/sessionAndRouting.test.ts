import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  CSRF_COOKIE_NAME,
  REMEMBER_TOKEN_TTL_MS,
  SESSION_COOKIE_NAME,
  SESSION_TOKEN_TTL_MS,
  clearAuthCookies,
  deriveCsrfToken,
  extractRequestToken,
  isAiStudioPreviewRequest,
  isSecureRequest,
  issueSessionToken,
  parseCookieHeader,
  setAuthCookies,
  verifyCsrfForRequest,
  verifySessionToken,
} from '../auth.ts';
import { apiFetch, setCsrfToken } from '../../lib/api.ts';
import {
  buildRouteHash,
  parseRouteHash,
  resolveAuthorizedRoute,
} from '../../lib/routeHistory.ts';
import type { NavSection } from '../../types.ts';

function makeMockRes() {
  const cookies: Array<{ name: string; value?: string; options: Record<string, unknown>; cleared?: boolean }> = [];
  const res = {
    cookie: vi.fn((name: string, value: string, options: Record<string, unknown>) => {
      cookies.push({ name, value, options });
    }),
    clearCookie: vi.fn((name: string, options: Record<string, unknown>) => {
      cookies.push({ name, options, cleared: true });
    }),
  } as unknown as Response;
  return { res, cookies };
}

function makeMockReq(overrides: Partial<Request> = {}): Request {
  return {
    headers: {},
    secure: false,
    method: 'GET',
    ...overrides,
  } as unknown as Request;
}

describe('HttpOnly Session Cookies & Expiry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setCsrfToken(null);
  });

  it('sets a browser session cookie (no maxAge) when rememberSession is unchecked', () => {
    const token = issueSessionToken(42, 'STUDENT', 3, false);
    const payload = verifySessionToken(token);
    expect(payload).not.toBeNull();
    expect(payload?.rem).toBe(false);
    expect(payload!.exp - Date.now()).toBeLessThanOrEqual(SESSION_TOKEN_TTL_MS + 1000);

    const { res, cookies } = makeMockRes();
    const csrf = setAuthCookies(res, makeMockReq(), token, false);
    const sessionCookie = cookies.find((c) => c.name === SESSION_COOKIE_NAME);
    const csrfCookie = cookies.find((c) => c.name === CSRF_COOKIE_NAME);

    expect(sessionCookie?.options.httpOnly).toBe(true);
    expect(sessionCookie?.options.sameSite).toBe('lax');
    expect(sessionCookie?.options.maxAge).toBeUndefined();
    expect(csrfCookie?.options.httpOnly).toBe(false);
    expect(csrfCookie?.options.sameSite).toBe('lax');
    expect(csrfCookie?.value).toBe(csrf);
  });

  it('sets a limited-expiry cookie (7 days) when rememberSession is checked', () => {
    const token = issueSessionToken(7, 'SUPER_ADMIN', 1, true);
    const payload = verifySessionToken(token);
    expect(payload?.rem).toBe(true);
    expect(payload!.exp - Date.now()).toBeGreaterThan(SESSION_TOKEN_TTL_MS);
    expect(payload!.exp - Date.now()).toBeLessThanOrEqual(REMEMBER_TOKEN_TTL_MS + 1000);

    const { res, cookies } = makeMockRes();
    setAuthCookies(res, makeMockReq(), token, true);
    const sessionCookie = cookies.find((c) => c.name === SESSION_COOKIE_NAME);
    expect(sessionCookie?.options.maxAge).toBe(REMEMBER_TOKEN_TTL_MS);
  });

  it('marks cookies Secure when behind HTTPS proxy (Render / Vercel)', () => {
    const req = makeMockReq({ headers: { 'x-forwarded-proto': 'https' } });
    expect(isSecureRequest(req)).toBe(true);

    const token = issueSessionToken(1, 'SUPER_ADMIN', 1, false);
    const { res, cookies } = makeMockRes();
    setAuthCookies(res, req, token, false);
    expect(cookies.every((c) => c.options.secure === true)).toBe(true);
  });

  it('keeps SameSite=Lax on Render and Vercel hosts and uses Partitioned SameSite=None only on AI Studio preview hosts', () => {
    const renderReq = makeMockReq({
      headers: { host: 'vvcetimetable.onrender.com', 'x-forwarded-proto': 'https' },
    });
    const vercelReq = makeMockReq({
      headers: { host: 'vvcetimetable.vercel.app', 'x-forwarded-proto': 'https' },
    });
    const previewReq = makeMockReq({
      headers: {
        host: 'ais-dev-boszer6l7vrtxlc7atuofy-1019542918836.asia-east1.run.app',
        'x-forwarded-proto': 'https',
      },
    });

    const previewOriginReq = makeMockReq({
      headers: {
        host: '127.0.0.1:3000',
        origin: 'https://ais-dev-boszer6l7vrtxlc7atuofy-1019542918836.asia-east1.run.app',
        'x-forwarded-proto': 'https',
      },
    });

    expect(isAiStudioPreviewRequest(renderReq)).toBe(false);
    expect(isAiStudioPreviewRequest(vercelReq)).toBe(false);
    expect(isAiStudioPreviewRequest(previewReq)).toBe(true);
    expect(isAiStudioPreviewRequest(previewOriginReq)).toBe(true);

    const token = issueSessionToken(1, 'SUPER_ADMIN', 1, false);
    const renderRes = makeMockRes();
    setAuthCookies(renderRes.res, renderReq, token, false);
    expect(renderRes.cookies.every((c) => c.options.sameSite === 'lax' && c.options.partitioned === undefined)).toBe(true);

    const previewRes = makeMockRes();
    setAuthCookies(previewRes.res, previewReq, token, false);
    expect(
      previewRes.cookies.every(
        (c) => c.options.sameSite === 'none' && c.options.secure === true && c.options.partitioned === true
      )
    ).toBe(true);

    const previewClear = makeMockRes();
    clearAuthCookies(previewClear.res, previewReq);
    expect(
      previewClear.cookies.every(
        (c) =>
          c.cleared === true &&
          c.options.sameSite === 'none' &&
          c.options.secure === true &&
          c.options.partitioned === true
      )
    ).toBe(true);
  });

  it('clears both session and CSRF cookies with matching attributes on logout', () => {
    const req = makeMockReq({ headers: { 'x-forwarded-proto': 'https' } });
    const { res, cookies } = makeMockRes();
    clearAuthCookies(res, req);

    expect(cookies).toHaveLength(2);
    expect(cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.cleared).toBe(true);
    expect(cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.options.httpOnly).toBe(true);
    expect(cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.options.secure).toBe(true);
    expect(cookies.find((c) => c.name === CSRF_COOKIE_NAME)?.cleared).toBe(true);
    expect(cookies.find((c) => c.name === CSRF_COOKIE_NAME)?.options.sameSite).toBe('lax');
  });

  it('parses cookies safely and extracts session token from cookie when Bearer is absent', () => {
    const token = issueSessionToken(9, 'FACULTY', 2, false);
    const header = `foo=bar; ${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; other=1`;
    const parsed = parseCookieHeader(header);
    expect(parsed.foo).toBe('bar');
    expect(parsed[SESSION_COOKIE_NAME]).toBe(token);

    const extracted = extractRequestToken(makeMockReq({ headers: { cookie: header } }));
    expect(extracted).toEqual({ token, source: 'cookie' });
  });
});

describe('CSRF Double-Submit Protection', () => {
  it('accepts matching session-bound CSRF cookie and X-CSRF-Token header', () => {
    const token = issueSessionToken(10, 'SUPER_ADMIN', 1, false);
    const csrf = deriveCsrfToken(token);
    const req = makeMockReq({
      method: 'PATCH',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}; ${CSRF_COOKIE_NAME}=${csrf}`,
        'x-csrf-token': csrf,
      },
    });
    expect(verifyCsrfForRequest(req, token)).toBe(true);
  });

  it('rejects missing header, missing cookie, mismatched token, or token bound to a different session', () => {
    const tokenA = issueSessionToken(10, 'SUPER_ADMIN', 1, false);
    const tokenB = issueSessionToken(11, 'STUDENT', 1, false);
    const csrfA = deriveCsrfToken(tokenA);
    const csrfB = deriveCsrfToken(tokenB);

    expect(
      verifyCsrfForRequest(
        makeMockReq({ method: 'POST', headers: { cookie: `${CSRF_COOKIE_NAME}=${csrfA}` } }),
        tokenA
      )
    ).toBe(false);

    expect(
      verifyCsrfForRequest(
        makeMockReq({ method: 'POST', headers: { 'x-csrf-token': csrfA } }),
        tokenA
      )
    ).toBe(false);

    expect(
      verifyCsrfForRequest(
        makeMockReq({
          method: 'DELETE',
          headers: { cookie: `${CSRF_COOKIE_NAME}=${csrfA}`, 'x-csrf-token': 'forged-token' },
        }),
        tokenA
      )
    ).toBe(false);

    // Token derived from session B cannot authorize session A
    expect(
      verifyCsrfForRequest(
        makeMockReq({
          method: 'PATCH',
          headers: { cookie: `${CSRF_COOKIE_NAME}=${csrfB}`, 'x-csrf-token': csrfB },
        }),
        tokenA
      )
    ).toBe(false);
  });

  it('sends credentials: same-origin and X-CSRF-Token on mutating apiFetch calls (no Bearer token)', async () => {
    setCsrfToken('csrf-test-value');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await apiFetch('/api/auth/profile', { method: 'PATCH', body: JSON.stringify({ phone: '+91 9876543210' }) });

    const callInit = fetchSpy.mock.calls[0]?.[1];
    const headers = (callInit?.headers || {}) as Record<string, string>;
    expect(callInit?.credentials).toBe('same-origin');
    expect(headers['X-CSRF-Token']).toBe('csrf-test-value');
    expect(headers.Authorization).toBeUndefined();
    setCsrfToken(null);
  });
});

describe('Browser History Route Parsing & Role Guards', () => {
  it('round-trips standard pages, department details, and faculty profiles', () => {
    const cases = [
      { route: { nav: 'dashboard' as NavSection, deptId: null, facultyId: null }, hash: '#/dashboard' },
      { route: { nav: 'timetable' as NavSection, deptId: null, facultyId: null }, hash: '#/timetable' },
      { route: { nav: 'academics' as NavSection, deptId: 3, facultyId: null }, hash: '#/academics/department/3' },
      { route: { nav: 'academics' as NavSection, deptId: null, facultyId: 12 }, hash: '#/academics/faculty/12' },
      { route: { nav: 'academics' as NavSection, deptId: 3, facultyId: 12 }, hash: '#/academics/department/3/faculty/12' },
      { route: { nav: 'faculty' as NavSection, deptId: null, facultyId: 19 }, hash: '#/faculty/19' },
    ];

    for (const c of cases) {
      expect(buildRouteHash(c.route)).toBe(c.hash);
      expect(parseRouteHash(c.hash)).toEqual(c.route);
    }
  });

  it('rejects unknown hashes, empty hashes, and invalid IDs', () => {
    expect(parseRouteHash('')).toBeNull();
    expect(parseRouteHash('#/')).toBeNull();
    expect(parseRouteHash('#/nonexistent_page')).toBeNull();
    expect(parseRouteHash('#/academics/department/abc')).toBeNull();
    expect(parseRouteHash('#/academics/department/0')).toBeNull();
    expect(parseRouteHash('#/academics/department/-5')).toBeNull();
  });

  it('redirects unauthorized routes back to role default and strips stray IDs', () => {
    const studentAllowed = new Set<NavSection>(['dashboard', 'timetable', 'academics', 'profile']);
    expect(
      resolveAuthorizedRoute({ nav: 'users', deptId: null, facultyId: null }, studentAllowed, 'dashboard')
    ).toEqual({ nav: 'dashboard', deptId: null, facultyId: null });

    expect(
      resolveAuthorizedRoute({ nav: 'academics', deptId: 4, facultyId: null }, studentAllowed, 'dashboard')
    ).toEqual({ nav: 'academics', deptId: 4, facultyId: null });

    expect(
      resolveAuthorizedRoute({ nav: 'timetable', deptId: 4, facultyId: 9 }, studentAllowed, 'dashboard')
    ).toEqual({ nav: 'timetable', deptId: null, facultyId: null });

    const nonFacultyAllowed = new Set<NavSection>(['profile', 'notifications', 'calendar']);
    expect(
      resolveAuthorizedRoute({ nav: 'academics', deptId: 2, facultyId: 5 }, nonFacultyAllowed, 'profile')
    ).toEqual({ nav: 'profile', deptId: null, facultyId: null });
  });
});
