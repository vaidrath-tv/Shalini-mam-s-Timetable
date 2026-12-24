import type { NavSection } from '../types';

export interface AppRouteState {
  nav: NavSection;
  deptId: number | null;
  facultyId: number | null;
}

export const VALID_NAV_SECTIONS: ReadonlySet<NavSection> = new Set<NavSection>([
  'dashboard',
  'users',
  'timetable',
  'freetime',
  'doubts',
  'meetings',
  'study_rooms',
  'promotion',
  'scheduler',
  'builder',
  'compliance',
  'my_exams',
  'versions',
  'conflicts',
  'leaves',
  'academic_setup',
  'events',
  'claims',
  'calendar',
  'academics',
  'faculty',
  'mentors',
  'my_students',
  'issues',
  'rooms',
  'faculty_rooms',
  'reports',
  'permissions',
  'backup',
  'import',
  'notifications',
  'requests',
  'assistant',
  'audit',
  'profile',
  'settings',
]);

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

export function parseRouteHash(hash: string): AppRouteState | null {
  const cleaned = String(hash || '').trim().replace(/^#\/?/, '').replace(/\/+$/, '');
  if (!cleaned) return null;

  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  // #/academics/department/:deptId/faculty/:facultyId
  if (
    segments.length === 5 &&
    segments[0] === 'academics' &&
    segments[1] === 'department' &&
    segments[3] === 'faculty'
  ) {
    const deptId = parsePositiveInt(segments[2]);
    const facultyId = parsePositiveInt(segments[4]);
    if (deptId && facultyId) {
      return { nav: 'academics', deptId, facultyId };
    }
    return null;
  }

  // #/academics/department/:deptId
  if (segments.length === 3 && segments[0] === 'academics' && segments[1] === 'department') {
    const deptId = parsePositiveInt(segments[2]);
    if (deptId) {
      return { nav: 'academics', deptId, facultyId: null };
    }
    return null;
  }

  // #/academics/faculty/:facultyId
  if (segments.length === 3 && segments[0] === 'academics' && segments[1] === 'faculty') {
    const facultyId = parsePositiveInt(segments[2]);
    if (facultyId) {
      return { nav: 'academics', deptId: null, facultyId };
    }
    return null;
  }

  // #/faculty/:facultyId
  if (segments.length === 2 && segments[0] === 'faculty') {
    const facultyId = parsePositiveInt(segments[1]);
    if (facultyId) {
      return { nav: 'faculty', deptId: null, facultyId };
    }
    return null;
  }

  // #/:nav
  if (segments.length === 1) {
    const candidate = segments[0] as NavSection;
    if (VALID_NAV_SECTIONS.has(candidate)) {
      return { nav: candidate, deptId: null, facultyId: null };
    }
  }

  return null;
}

export function buildRouteHash(route: AppRouteState): string {
  if (route.nav === 'academics' && route.deptId && route.facultyId) {
    return `#/academics/department/${route.deptId}/faculty/${route.facultyId}`;
  }
  if (route.nav === 'academics' && route.deptId) {
    return `#/academics/department/${route.deptId}`;
  }
  if (route.nav === 'academics' && route.facultyId) {
    return `#/academics/faculty/${route.facultyId}`;
  }
  if (route.nav === 'faculty' && route.facultyId) {
    return `#/faculty/${route.facultyId}`;
  }
  return `#/${route.nav}`;
}

export function resolveAuthorizedRoute(
  requested: AppRouteState | null,
  allowedNavIds: ReadonlySet<NavSection>,
  defaultNav: NavSection
): AppRouteState {
  if (!requested || !allowedNavIds.has(requested.nav)) {
    return { nav: defaultNav, deptId: null, facultyId: null };
  }
  if (requested.nav === 'academics') {
    return {
      nav: 'academics',
      deptId: requested.deptId ?? null,
      facultyId: requested.facultyId ?? null,
    };
  }
  if (requested.nav === 'faculty') {
    return {
      nav: 'faculty',
      deptId: null,
      facultyId: requested.facultyId ?? null,
    };
  }
  return { nav: requested.nav, deptId: null, facultyId: null };
}
