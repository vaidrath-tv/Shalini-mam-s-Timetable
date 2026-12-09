// Strict in-memory auth token storage (never localStorage/sessionStorage for security)
let memorySessionToken: string | null = null;

export function setSessionToken(token: string | null) {
  memorySessionToken = token;
}

export function getSessionToken(): string | null {
  return memorySessionToken;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const { headers: customHeaders, ...rest } = options;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((customHeaders as Record<string, string>) || {}),
  };

  if (memorySessionToken) {
    headers.Authorization = `Bearer ${memorySessionToken}`;
  }

  const res = await fetch(path, {
    ...rest,
    headers,
  });

  if (res.headers.get('content-type')?.includes('text/calendar')) {
    return (await res.text()) as unknown as T;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fallbackByStatus: Record<number, string> = {
      401: 'Invalid credentials.',
      403: 'Account does not have the required permission.',
      404: 'Account not found.',
      500: 'Internal server error. Please try again later.',
    };
    const errMsg =
      (data as { error?: string }).error ||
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
