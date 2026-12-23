// Strict in-memory auth token storage (never localStorage/sessionStorage for security)
let memorySessionToken: string | null = null;

export function setSessionToken(token: string | null) {
  memorySessionToken = token;
}

export function getSessionToken(): string | null {
  return memorySessionToken;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const { headers: customHeaders, signal: externalSignal, ...rest } = options;
  const isFormData = typeof FormData !== 'undefined' && rest.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...((customHeaders as Record<string, string>) || {}),
  };

  if (memorySessionToken) {
    headers.Authorization = `Bearer ${memorySessionToken}`;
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

  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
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

  if (res.headers.get('content-type')?.includes('text/calendar')) {
    return (await res.text()) as unknown as T;
  }

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const data = await res.json().catch(() => ({}));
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
