// Strict cookie-based auth: session token lives ONLY in an HttpOnly server-set cookie.
// Never store session tokens in localStorage, sessionStorage, or JS memory.
let memoryCsrfToken: string | null = null;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_COOKIE_NAME = 'vvce_csrf';

function readCookieValue(name: string): string | null {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return null;
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export function setCsrfToken(token: string | null) {
  memoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  return readCookieValue(CSRF_COOKIE_NAME) || memoryCsrfToken;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export async function apiFetchRaw(
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  const { headers: customHeaders, signal: externalSignal, credentials: _ignoredCreds, ...rest } = options;
  const method = String(rest.method || 'GET').toUpperCase();
  const isFormData = typeof FormData !== 'undefined' && rest.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : rest.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...((customHeaders as Record<string, string>) || {}),
  };

  if (!SAFE_METHODS.has(method)) {
    const csrf = getCsrfToken();
    if (csrf && !headers['X-CSRF-Token'] && !headers['x-csrf-token']) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DEFAULT_REQUEST_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    return await fetch(path, {
      ...rest,
      credentials: 'same-origin',
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error('Request timed out. Please check your connection and try again.') as Error & {
        status?: number;
      };
      timeoutErr.status = 408;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await apiFetchRaw(path, options);

  if (res.headers.get('content-type')?.includes('text/calendar')) {
    return (await res.text()) as unknown as T;
  }

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const data = await res.json().catch(() => ({}));

  if (res.ok && data && typeof data === 'object' && 'csrfToken' in data) {
    const incomingCsrf = (data as { csrfToken?: unknown }).csrfToken;
    if (typeof incomingCsrf === 'string' && incomingCsrf.trim()) {
      setCsrfToken(incomingCsrf.trim());
    }
  }

  if (!res.ok) {
    const apiError = (data as { error?: string }).error;
    if (!apiError && res.status === 404 && !isJson && path.startsWith('/api/')) {
      const unreachableErr = new Error(
        'Cannot reach the backend API (/api returned HTTP 404). Make sure the Express server (server.ts) is running and handling /api routes on this host.'
      ) as Error & { status?: number; payload?: unknown };
      unreachableErr.status = 404;
      unreachableErr.payload = data;
      throw unreachableErr;
    }
    const fallbackByStatus: Record<number, string> = {
      401: 'Invalid credentials.',
      403: 'Account does not have the required permission.',
      404: 'Resource not found.',
      500: 'Internal server error. Please try again later.',
    };
    const errMsg =
      apiError ||
      fallbackByStatus[res.status] ||
      `Request failed (${res.status})`;
    const err = new Error(errMsg) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data as T;
}

// Offline read-only cache for non-sensitive timetable & saved events (PWA offline viewing)
const OFFLINE_TIMETABLE_KEY = 'vvce_offline_timetable_v1';
const OFFLINE_EVENTS_KEY = 'vvce_offline_events_v1';

export function clearOfflineCaches() {
  try {
    window.localStorage.removeItem(OFFLINE_TIMETABLE_KEY);
    window.localStorage.removeItem(OFFLINE_EVENTS_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function cacheOfflineTimetable(data: unknown) {
  try {
    window.localStorage.setItem(
      OFFLINE_TIMETABLE_KEY,
      JSON.stringify({ cachedAt: new Date().toISOString(), data })
    );
  } catch {
    // Ignore quota errors
  }
}

export function readOfflineTimetable<T>(): { cachedAt: string; data: T } | null {
  try {
    const raw = window.localStorage.getItem(OFFLINE_TIMETABLE_KEY);
    return raw ? (JSON.parse(raw) as { cachedAt: string; data: T }) : null;
  } catch {
    return null;
  }
}

export function cacheOfflineEvents(data: unknown) {
  try {
    window.localStorage.setItem(
      OFFLINE_EVENTS_KEY,
      JSON.stringify({ cachedAt: new Date().toISOString(), data })
    );
  } catch {
    // Ignore quota errors
  }
}

export function readOfflineEvents<T>(): { cachedAt: string; data: T } | null {
  try {
    const raw = window.localStorage.getItem(OFFLINE_EVENTS_KEY);
    return raw ? (JSON.parse(raw) as { cachedAt: string; data: T }) : null;
  } catch {
    return null;
  }
}
