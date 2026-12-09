import type { NavSection, UserRole } from '../types';

export type Capability =
  | 'viewDashboard'
  | 'viewTimetable'
  | 'manageTimetable'
  | 'useAutoScheduler'
  | 'useTimetableBuilder'
  | 'generateAllDepartments'
  | 'viewEvents'
  | 'manageEvents'
  | 'reviewEventClaims'
  | 'submitEventClaims'
  | 'viewFacultyRoomDirectory'
  | 'manageFacultyRooms'
  | 'cabin.edit'
  | 'viewAcademics'
  | 'manageAcademics'
  | 'viewFacultyDirectory'
  | 'manageFaculty'
  | 'viewRooms'
  | 'manageRooms'
  | 'manageBuildings'
  | 'manageUsers'
  | 'manageAcademicSetup'
  | 'managePromotion'
  | 'viewCompliance'
  | 'viewVersions'
  | 'viewConflicts'
  | 'manageLeaves'
  | 'viewReports'
  | 'managePermissions'
  | 'manageBackup'
  | 'manageImport'
  | 'viewAuditLogs'
  | 'viewMeetings'
  | 'viewDoubts'
  | 'viewStudyRooms'
  | 'viewExams'
  | 'mentor.assign'
  | 'class.view_students'
  | 'issues.manage_own'
  | 'issues.view_dept'
  | 'viewSaturdayPlanner'
  | 'manageSaturdayPlanner'
  | 'manageLabBatches'
  | 'useAssistant';

export interface UserCapabilityGrants {
  canManageEvents?: boolean;
}

export interface PermissionSubject {
  role: UserRole;
  preferences?: {
    capabilities?: UserCapabilityGrants;
    [key: string]: unknown;
  } | null;
}

export const ADMIN_ROLE_SET: ReadonlySet<UserRole> = new Set<UserRole>([
  'SUPER_ADMIN',
  'COLLEGE_ADMIN',
  'DEAN',
  'DEPT_ADMIN',
  'HOD',
]);

export const TOP_ADMIN_ROLE_SET: ReadonlySet<UserRole> = new Set<UserRole>([
  'SUPER_ADMIN',
  'COLLEGE_ADMIN',
  'DEAN',
]);

const BASE_STUDENT_CAPS: Capability[] = [
  'viewDashboard',
  'viewTimetable',
  'viewEvents',
  'submitEventClaims',
  'viewFacultyRoomDirectory',
  'viewAcademics',
  'viewDoubts',
  'viewStudyRooms',
  'viewExams',
  'issues.manage_own',
  'useAssistant',
];

const BASE_FACULTY_CAPS: Capability[] = [
  'viewDashboard',
  'viewTimetable',
  'viewEvents',
  'viewFacultyRoomDirectory',
  'viewAcademics',
  'viewMeetings',
  'viewDoubts',
  'viewStudyRooms',
  'viewExams',
  'class.view_students',
  'useAssistant',
];

const BASE_DEPT_ADMIN_CAPS: Capability[] = [
  ...BASE_FACULTY_CAPS,
  'manageTimetable',
  'useAutoScheduler',
  'useTimetableBuilder',
  'manageEvents',
  'reviewEventClaims',
  'manageAcademics',
  'viewFacultyDirectory',
  'manageFaculty',
  'viewRooms',
  'manageRooms',
  'manageUsers',
  'managePromotion',
  'viewCompliance',
  'viewVersions',
  'viewConflicts',
  'manageLeaves',
  'viewReports',
  'managePermissions',
  'viewAuditLogs',
  'mentor.assign',
  'issues.view_dept',
  'viewSaturdayPlanner',
  'manageLabBatches',
];

const BASE_HOD_CAPS: Capability[] = [
  ...BASE_DEPT_ADMIN_CAPS,
  'manageFacultyRooms',
  'cabin.edit',
];

const BASE_DEAN_CAPS: Capability[] = [
  ...BASE_DEPT_ADMIN_CAPS,
  'generateAllDepartments',
  'manageBuildings',
  'manageAcademicSetup',
  'manageSaturdayPlanner',
];

const BASE_COLLEGE_ADMIN_CAPS: Capability[] = [
  ...BASE_DEAN_CAPS,
  'manageFacultyRooms',
  'cabin.edit',
  'manageImport',
];

const BASE_SUPER_ADMIN_CAPS: Capability[] = [
  ...BASE_COLLEGE_ADMIN_CAPS,
  'manageBackup',
];

export const ROLE_CAPABILITIES: Record<UserRole, ReadonlySet<Capability>> = {
  SUPER_ADMIN: new Set<Capability>(BASE_SUPER_ADMIN_CAPS),
  COLLEGE_ADMIN: new Set<Capability>(BASE_COLLEGE_ADMIN_CAPS),
  DEAN: new Set<Capability>(BASE_DEAN_CAPS),
  DEPT_ADMIN: new Set<Capability>(BASE_DEPT_ADMIN_CAPS),
  HOD: new Set<Capability>(BASE_HOD_CAPS),
  FACULTY: new Set<Capability>(BASE_FACULTY_CAPS),
  NON_FACULTY: new Set<Capability>(['viewFacultyRoomDirectory', 'viewEvents']),
  CR: new Set<Capability>(BASE_STUDENT_CAPS),
  STUDENT: new Set<Capability>(BASE_STUDENT_CAPS),
};

export function hasExplicitEventManagerGrant(user: PermissionSubject | null | undefined): boolean {
  if (!user) return false;
  const caps = user.preferences?.capabilities;
  return Boolean(caps && caps.canManageEvents === true);
}

export function can(user: PermissionSubject | null | undefined, capability: Capability): boolean {
  if (!user) return false;
  const roleCaps = ROLE_CAPABILITIES[user.role];
  if (roleCaps?.has(capability)) {
    return true;
  }
  if (
    (capability === 'manageEvents' || capability === 'reviewEventClaims') &&
    hasExplicitEventManagerGrant(user)
  ) {
    return true;
  }
  return false;
}

export function getUserCapabilities(user: PermissionSubject | null | undefined): Capability[] {
  if (!user) return [];
  const base = new Set<Capability>(ROLE_CAPABILITIES[user.role] || []);
  if (hasExplicitEventManagerGrant(user)) {
    base.add('manageEvents');
    base.add('reviewEventClaims');
  }
  return Array.from(base);
}

export function canAccessNav(user: PermissionSubject | null | undefined, nav: NavSection): boolean {
  if (!user) return false;
  switch (nav) {
    case 'profile':
    case 'settings':
    case 'notifications':
    case 'requests':
    case 'calendar':
      return true;
    case 'dashboard':
      return can(user, 'viewDashboard');
    case 'timetable':
    case 'freetime':
      return can(user, 'viewTimetable');
    case 'my_exams':
      return can(user, 'viewExams');
    case 'study_rooms':
      return can(user, 'viewStudyRooms');
    case 'doubts':
      return can(user, 'viewDoubts');
    case 'meetings':
      return can(user, 'viewMeetings');
    case 'my_students':
      return can(user, 'class.view_students');
    case 'mentors':
      return can(user, 'mentor.assign');
    case 'issues':
      return can(user, 'issues.manage_own') || can(user, 'issues.view_dept') || can(user, 'class.view_students');
    case 'events':
      return can(user, 'viewEvents') || can(user, 'manageEvents');
    case 'claims':
      return can(user, 'submitEventClaims') || can(user, 'reviewEventClaims') || user.role === 'FACULTY';
    case 'faculty_rooms':
      return can(user, 'viewFacultyRoomDirectory') || can(user, 'cabin.edit');
    case 'academics':
      return can(user, 'viewAcademics');
    case 'faculty':
      return can(user, 'viewFacultyDirectory');
    case 'rooms':
      return can(user, 'viewRooms');
    case 'users':
      return can(user, 'manageUsers');
    case 'promotion':
      return can(user, 'managePromotion');
    case 'scheduler':
      return can(user, 'useAutoScheduler');
    case 'builder':
      return can(user, 'useTimetableBuilder');
    case 'compliance':
      return can(user, 'viewCompliance');
    case 'versions':
      return can(user, 'viewVersions');
    case 'conflicts':
      return can(user, 'viewConflicts');
    case 'leaves':
      return can(user, 'manageLeaves');
    case 'academic_setup':
      return can(user, 'manageAcademicSetup');
    case 'reports':
      return can(user, 'viewReports');
    case 'permissions':
      return can(user, 'managePermissions');
    case 'backup':
      return can(user, 'manageBackup');
    case 'import':
      return can(user, 'manageImport');
    case 'audit':
      return can(user, 'viewAuditLogs');
    case 'assistant':
      return can(user, 'useAssistant');
    default:
      return false;
  }
}
