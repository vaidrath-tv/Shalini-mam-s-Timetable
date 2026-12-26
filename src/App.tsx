import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Award,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Building2,
  Calendar,
  CalendarClock,
  CalendarOff,
  CalendarRange,
  Check,
  ClipboardCheck,
  Clock,
  Copy,
  Database,
  DoorOpen,
  Eye,
  EyeOff,
  FileSpreadsheet,
  GitCompare,
  GitPullRequest,
  GraduationCap,
  HelpCircle,
  History,
  Home,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  UserCheck,
  UserCircle,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import type {
  AcademicCalendarBlock,
  AuthUser,
  BrandingConfig,
  CalendarDayOverride,
  CampusEvent,
  ConflictItem,
  NavSection,
  NotificationItem,
  ReferenceData,
  RoomBookingItem,
  TimetableEntry,
  UserRole,
} from './types';
import {
  apiFetch,
  cacheOfflineEvents,
  cacheOfflineTimetable,
  clearOfflineCaches,
  readOfflineEvents,
  readOfflineTimetable,
  setCsrfToken,
} from './lib/api';
import {
  buildRouteHash,
  parseRouteHash,
  resolveAuthorizedRoute,
  type AppRouteState,
} from './lib/routeHistory';
import { checkStrongPassword, generateStrongPassword } from './lib/passwordPolicy';
import { isGoogleAuthConfigured, signInWithGoogleIdentity, signOutGoogle } from './lib/firebase';
import { DEFAULT_VVCE_LOGO, VVCELogo } from './components/VVCELogo';
import { SplashLoader } from './components/SplashLoader';
import { OfflineIndicator, PWAInstallButton, useOnlineStatus } from './components/PWAControls';
import { LoginView } from './components/LoginView';
import { RoleDashboards } from './components/RoleDashboards';
import { TimetableModule } from './components/TimetableModule';
import { SchedulerWorkspace } from './components/SchedulerWorkspace';
import { EventsAndCalendar } from './components/EventsAndCalendar';
import { AcademicsAndFaculty } from './components/AcademicsAndFaculty';
import { ImportExportCenter } from './components/ImportExportCenter';
import { CommunicationsHub } from './components/CommunicationsHub';
import { CampusAssistant } from './components/CampusAssistant';
import { ProfileView } from './components/ProfileView';
import { SettingsAndProfile, type SettingsTab } from './components/SettingsAndProfile';
import { UserManagementModule } from './components/UserManagementModule';
import { EventClaimsModule } from './components/EventClaimsModule';
import { AdminSchedulingTools } from './components/AdminSchedulingTools';
import { AdminGovernanceTools } from './components/AdminGovernanceTools';
import { TimetableBuilderModule } from './components/TimetableBuilderModule';
import { FreeStudyRoomsPage } from './components/FreeStudyRoomsPage';
import { SemesterPromotionWizard } from './components/SemesterPromotionWizard';
import { MyExamsView } from './components/MyExamsView';
import { ComplianceCheckView } from './components/ComplianceCheckView';
import { FacultyRoomAllocationModule } from './components/FacultyRoomAllocationModule';
import { AcademicDoubtsView } from './components/AcademicDoubtsView';
import { FacultyMeetingsView } from './components/FacultyMeetingsView';
import { MentorManagementModule } from './components/MentorManagementModule';
import { FacultyMyStudentsView } from './components/FacultyMyStudentsView';
import { StudentIssuesAndMeetingsView } from './components/StudentIssuesAndMeetingsView';
import { can } from './lib/permissions';
import { CommandPalette } from './components/CommandPalette';
import { EASE_OUT_EXPO, PAGE_TRANSITION, ToastProvider } from './components/MotionPrimitives';

const DEFAULT_BRANDING: BrandingConfig = {
  institutionName: 'Vidyavardhaka College of Engineering',
  shortName: 'VVCE',
  city: 'Mysuru, Karnataka',
  productName: 'VVCE SmartCampus',
  logoUrl: DEFAULT_VVCE_LOGO,
};

const EMPTY_REFERENCE: ReferenceData = {
  departments: [],
  academicYears: [],
  sections: [],
  subjects: [],
  rooms: [],
  timings: [],
  faculty: [],
};

const ROLE_DISPLAY: Record<UserRole, string> = {
  SUPER_ADMIN: 'Admin',
  COLLEGE_ADMIN: 'College Admin',
  DEAN: 'Dean',
  DEPT_ADMIN: 'Dept Admin',
  HOD: 'HOD',
  FACULTY: 'Faculty',
  NON_FACULTY: 'Non-Faculty Staff',
  CR: 'Class Representative',
  STUDENT: 'Student',
};

interface SearchResultItem {
  type: string;
  id: number;
  title: string;
  subtitle: string;
  targetView: NavSection;
}

type NavItem = {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
};

type NavGroup = {
  heading: string;
  items: NavItem[];
};

export default function App() {
  const isOnline = useOnlineStatus();

  const [splashVisible, setSplashVisible] = useState(true);
  const [authChecked, setAuthChecked] = useState(false);
  const [branding, setBranding] = useState<BrandingConfig>(DEFAULT_BRANDING);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeRoleView, setActiveRoleView] = useState<UserRole>('STUDENT');
  const [activeNav, setActiveNav] = useState<NavSection>(() => {
    const initial = typeof window !== 'undefined' ? parseRouteHash(window.location.hash) : null;
    return initial?.nav ?? 'dashboard';
  });
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [autoOpenCreateAccount, setAutoOpenCreateAccount] = useState(false);
  const [prefillRequestType, setPrefillRequestType] = useState<string | null>(null);
  const [selectedDeptId, setSelectedDeptId] = useState<number | null>(() => {
    const initial = typeof window !== 'undefined' ? parseRouteHash(window.location.hash) : null;
    return initial?.deptId ?? null;
  });
  const [selectedFacultyId, setSelectedFacultyId] = useState<number | null>(() => {
    const initial = typeof window !== 'undefined' ? parseRouteHash(window.location.hash) : null;
    return initial?.facultyId ?? null;
  });
  const initialHashBeforeAuthRef = useRef<string>(
    typeof window !== 'undefined' ? window.location.hash : ''
  );
  const navStackRef = useRef<string[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);

  // Mandatory first-login password change state
  const [forcePassMethod, setForcePassMethod] = useState<'PASSWORD' | 'GOOGLE'>('PASSWORD');
  const [forceCurPass, setForceCurPass] = useState('');
  const [forceNewPass, setForceNewPass] = useState('');
  const [forceConfirmPass, setForceConfirmPass] = useState('');
  const [forceWasGenerated, setForceWasGenerated] = useState(false);
  const [forceShowCur, setForceShowCur] = useState(false);
  const [forceShowNew, setForceShowNew] = useState(false);
  const [forceCopied, setForceCopied] = useState(false);
  const [forcePassErr, setForcePassErr] = useState<string | null>(null);
  const [forcePassSaving, setForcePassSaving] = useState(false);
  const [profileInitialTab, setProfileInitialTab] = useState<'OVERVIEW' | 'SECURITY'>('OVERVIEW');
  const [defaultPwdReminderDismissed, setDefaultPwdReminderDismissed] = useState(false);

  // Theme state (defaults to Light; user can optionally select Dark or System)
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    try {
      const saved = window.localStorage.getItem('vvce_theme_preference');
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch {
      // ignore
    }
    return 'light';
  });

  // Campus data state
  const [reference, setReference] = useState<ReferenceData>(EMPTY_REFERENCE);
  const [entries, setEntries] = useState<TimetableEntry[]>([]);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [calendarBlocks, setCalendarBlocks] = useState<AcademicCalendarBlock[]>([]);
  const [calendarDayOverrides, setCalendarDayOverrides] = useState<CalendarDayOverride[]>([]);
  const [approvedBookings, setApprovedBookings] = useState<RoomBookingItem[]>([]);
  const [events, setEvents] = useState<CampusEvent[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [myStudentsEligible, setMyStudentsEligible] = useState(false);
  const [myStudentsChecked, setMyStudentsChecked] = useState(false);

  // Global Command Palette (Ctrl+K) & header search
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  // Ctrl+K / Cmd+K global shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Apply Tailwind v4 `.dark` class cleanly (defaulting to Light unless Dark or System-dark is selected)
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const useDark = theme === 'dark' || (theme === 'system' && mq.matches);
      root.classList.toggle('dark', useDark);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  const handleThemeChange = useCallback(
    (next: 'light' | 'dark' | 'system') => {
      setTheme(next);
      try {
        window.localStorage.setItem('vvce_theme_preference', next);
      } catch {
        // ignore
      }
      if (user) {
        setUser((prev) =>
          prev
            ? {
                ...prev,
                preferences: {
                  ...prev.preferences,
                  theme: next,
                },
              }
            : prev
        );
        void apiFetch<{ preferences: AuthUser['preferences'] }>('/api/auth/preferences', {
          method: 'PATCH',
          body: JSON.stringify({
            preferences: {
              ...user.preferences,
              theme: next,
            },
          }),
        }).catch(() => {});
      }
    },
    [user]
  );

  // Initial public branding + HttpOnly cookie session restoration (zero login page flash)
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) setSplashVisible(false);
    }, 650);

    apiFetch<BrandingConfig>('/api/branding')
      .then((b) => {
        if (active && b) setBranding(b);
      })
      .catch(() => {});

    const restoreSession = async (attempt = 0): Promise<void> => {
      try {
        const res = await apiFetch<{ user: AuthUser; csrfToken?: string | null }>('/api/auth/me');
        if (!active || !res?.user) return;
        if (res.csrfToken) setCsrfToken(res.csrfToken);
        setUser(res.user);
        setActiveRoleView(res.user.role);
        const savedTheme = res.user.preferences?.theme;
        if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system') {
          setTheme(savedTheme);
        }
        const parsed = parseRouteHash(window.location.hash);
        const nextRoute: AppRouteState = parsed
          ? parsed
          : {
              nav: res.user.role === 'NON_FACULTY' ? 'profile' : 'dashboard',
              deptId: null,
              facultyId: null,
            };
        const canonicalHash = buildRouteHash(nextRoute);
        setActiveNav(nextRoute.nav);
        setSelectedDeptId(nextRoute.deptId);
        setSelectedFacultyId(nextRoute.facultyId);
        navStackRef.current = [canonicalHash];
        window.history.replaceState(nextRoute, '', canonicalHash);
      } catch (err) {
        if (!active) return;
        const status = (err as { status?: number })?.status;
        const isTransient = status === undefined || status === 408 || status === 502 || status === 503 || status === 504;
        if (isTransient && attempt < 1) {
          await new Promise((resolve) => setTimeout(resolve, 800));
          if (active) return restoreSession(attempt + 1);
          return;
        }
        setCsrfToken(null);
        setUser(null);
        navStackRef.current = [];
        // Only strip protected hash when server explicitly rejects auth (or final attempt fails)
        if (window.location.hash) {
          initialHashBeforeAuthRef.current = window.location.hash;
          window.history.replaceState(
            { signedOut: true },
            '',
            `${window.location.pathname}${window.location.search}`
          );
        }
      } finally {
        if (active) setAuthChecked(true);
      }
    };

    void restoreSession();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  // Load workspace data when authenticated (with PWA offline fallback)
  const refreshWorkspace = useCallback(async () => {
    if (!user || user.mustResetPassword) return;
    setDataLoading(true);
    try {
      const [refData, ttData, evData, notifData] = await Promise.all([
        apiFetch<ReferenceData>('/api/reference'),
        apiFetch<{
          entries: TimetableEntry[];
          conflicts: ConflictItem[];
          calendarBlocks?: AcademicCalendarBlock[];
          calendarDayOverrides?: CalendarDayOverride[];
          approvedBookings?: RoomBookingItem[];
        }>('/api/timetable'),
        apiFetch<CampusEvent[]>('/api/events'),
        apiFetch<NotificationItem[]>('/api/notifications'),
      ]);
      setReference(refData);
      setEntries(ttData.entries || []);
      setConflicts(ttData.conflicts || []);
      setCalendarBlocks(ttData.calendarBlocks || []);
      setCalendarDayOverrides(ttData.calendarDayOverrides || []);
      setApprovedBookings(ttData.approvedBookings || []);
      setEvents(evData || []);
      setNotifications(notifData || []);

      cacheOfflineTimetable({ entries: ttData.entries || [], timings: refData.timings || [] });
      cacheOfflineEvents(evData || []);
    } catch {
      if (!navigator.onLine) {
        const cachedTt = readOfflineTimetable<{ entries: TimetableEntry[] }>();
        const cachedEv = readOfflineEvents<CampusEvent[]>();
        if (cachedTt?.data?.entries) setEntries(cachedTt.data.entries);
        if (cachedEv?.data) setEvents(cachedEv.data);
      }
    } finally {
      setDataLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user && !user.mustResetPassword) {
      refreshWorkspace();
      const isUserBasicFaculty = user.role === 'FACULTY' && Boolean(user.isBasicFaculty || user.facultyVerified === false);
      if (
        !isUserBasicFaculty &&
        ['FACULTY', 'HOD', 'DEAN', 'DEPT_ADMIN', 'COLLEGE_ADMIN', 'SUPER_ADMIN'].includes(user.role)
      ) {
        setMyStudentsChecked(false);
        apiFetch<{ hasStudents: boolean }>('/api/faculty/my-students/eligibility')
          .then((res) => setMyStudentsEligible(Boolean(res.hasStudents)))
          .catch(() => setMyStudentsEligible(false))
          .finally(() => setMyStudentsChecked(true));
      } else {
        setMyStudentsEligible(false);
        setMyStudentsChecked(true);
      }
    } else {
      setMyStudentsEligible(false);
      setMyStudentsChecked(false);
    }
  }, [user, refreshWorkspace]);

  // Close search dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Debounced global search
  useEffect(() => {
    if (!user || searchQuery.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const res = await apiFetch<{ results: SearchResultItem[] }>(
          `/api/search?q=${encodeURIComponent(searchQuery.trim())}`
        );
        setSearchResults(res.results || []);
        setSearchOpen(true);
      } catch {
        // ignore search errors
      }
    }, 240);
    return () => clearTimeout(t);
  }, [searchQuery, user]);

  const handleAuthenticated = (authUser: AuthUser, csrfToken?: string | null) => {
    if (csrfToken) setCsrfToken(csrfToken);
    setUser(authUser);
    setActiveRoleView(authUser.role);
    setForceCurPass('');
    setForceNewPass('');
    setForceConfirmPass('');
    setForceWasGenerated(false);
    setForceShowCur(false);
    setForceShowNew(false);
    setForceCopied(false);
    setForcePassErr(null);
    setProfileInitialTab('OVERVIEW');
    try {
      const dismissKey = `vvce_dismiss_default_pwd_${authUser.id}_${authUser.lastLoginAt || ''}`;
      setDefaultPwdReminderDismissed(window.sessionStorage.getItem(dismissKey) === '1');
    } catch {
      setDefaultPwdReminderDismissed(false);
    }
    const savedTheme = authUser.preferences?.theme;
    if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system') {
      setTheme(savedTheme);
    }
    const intended = parseRouteHash(initialHashBeforeAuthRef.current || window.location.hash);
    initialHashBeforeAuthRef.current = '';
    const fallbackNav: NavSection = authUser.role === 'NON_FACULTY' ? 'profile' : 'dashboard';
    const nextRoute: AppRouteState = intended
      ? intended
      : { nav: fallbackNav, deptId: null, facultyId: null };
    const nextHash = buildRouteHash(nextRoute);
    setActiveNav(nextRoute.nav);
    setSelectedDeptId(nextRoute.deptId);
    setSelectedFacultyId(nextRoute.facultyId);
    navStackRef.current = [nextHash];
    window.history.replaceState(nextRoute, '', nextHash);
  };

  const handleSignOut = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local client state even if server session was already expired
    }
    setCsrfToken(null);
    setUser(null);
    setActiveRoleView('STUDENT');
    setActiveNav('dashboard');
    setProfileInitialTab('OVERVIEW');
    setDefaultPwdReminderDismissed(false);
    setSelectedDeptId(null);
    setSelectedFacultyId(null);
    setReference(EMPTY_REFERENCE);
    setConflicts([]);
    setCalendarBlocks([]);
    setCalendarDayOverrides([]);
    setApprovedBookings([]);
    setAiDrawerOpen(false);
    setMobileMenuOpen(false);
    setEntries([]);
    setEvents([]);
    setNotifications([]);
    initialHashBeforeAuthRef.current = '';
    navStackRef.current = [];
    clearOfflineCaches();
    window.history.replaceState(
      { signedOut: true },
      '',
      `${window.location.pathname}${window.location.search}`
    );
    try {
      await signOutGoogle();
    } catch {
      // ignore if user signed in via PRN/email
    }
  };

  // Effective user view supports post-login workspace switching for multi-role accounts (e.g. HOD/Dean <-> Faculty)
  const effectiveUser = useMemo<AuthUser | null>(() => {
    if (!user) return null;
    const allowed = user.authorizedRoles && user.authorizedRoles.length > 0 ? user.authorizedRoles : [user.role];
    const safeRole = allowed.includes(activeRoleView) ? activeRoleView : user.role;
    return { ...user, role: safeRole };
  }, [user, activeRoleView]);

  const activeRole = effectiveUser?.role || 'STUDENT';
  const isTopAdmin = activeRole === 'SUPER_ADMIN' || activeRole === 'COLLEGE_ADMIN';
  const isDean = activeRole === 'DEAN';
  const isHodOrDeptAdmin = activeRole === 'HOD' || activeRole === 'DEPT_ADMIN';
  const isAdmin = isTopAdmin || isDean || isHodOrDeptAdmin;
  const isFaculty = activeRole === 'FACULTY';
  const isBasicFaculty = isFaculty && Boolean(effectiveUser?.isBasicFaculty || effectiveUser?.facultyVerified === false);
  const isNonFaculty = activeRole === 'NON_FACULTY';
  const isStudentOrCr = activeRole === 'STUDENT' || activeRole === 'CR';
  const unreadCount = useMemo(() => notifications.filter((n) => !n.isRead).length, [notifications]);

  // Distinct role-specific navigation menus
  const navGroups = useMemo<NavGroup[]>(() => {
    // 0. NON-FACULTY STAFF (Strictly limited: own profile, notices, calendar, own requests)
    if (isNonFaculty) {
      return [
        {
          heading: 'Staff Workspace',
          items: [
            { id: 'profile', label: 'My Profile', icon: UserCircle },
            { id: 'notifications', label: 'Announcements & Notices', icon: Bell, badge: unreadCount },
            { id: 'calendar', label: 'Academic Calendar', icon: Calendar },
            { id: 'faculty_rooms', label: 'Faculty Room Directory', icon: DoorOpen },
            { id: 'requests', label: 'My Requests', icon: GitPullRequest },
          ],
        },
        {
          heading: 'Preferences',
          items: [{ id: 'settings', label: 'Settings', icon: Settings }],
        },
      ];
    }

    // 1. STUDENT & CLASS REPRESENTATIVE (Clean, simplified, zero admin clutter)
    if (isStudentOrCr) {
      return [
        {
          heading: 'Academics',
          items: [
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'timetable', label: 'My Timetable', icon: CalendarClock },
            { id: 'academics', label: 'Departments & Faculty', icon: BookOpen },
            { id: 'doubts', label: 'My Academic Doubts', icon: HelpCircle },
            { id: 'my_exams', label: 'My Exams', icon: GraduationCap },
            { id: 'freetime', label: 'Campus & Faculty Finder', icon: Clock },
            { id: 'study_rooms', label: 'Free Study Rooms', icon: DoorOpen },
            { id: 'faculty_rooms', label: 'Faculty Room Directory', icon: Building2 },
            { id: 'calendar', label: 'Academic Calendar', icon: Calendar },
          ],
        },
        {
          heading: 'Campus & Requests',
          items: [
            { id: 'events', label: 'Events & Activities', icon: Sparkles },
            { id: 'claims', label: 'Event Participation Claims', icon: Award },
            { id: 'issues', label: 'Private Issues & Mentoring', icon: ShieldAlert },
            { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
            {
              id: 'requests',
              label: activeRole === 'CR' ? 'Class & Change Requests' : 'Change Requests',
              icon: GitPullRequest,
            },
            { id: 'assistant', label: 'AI Campus Assistant', icon: Bot },
          ],
        },
        {
          heading: 'Account',
          items: [
            { id: 'profile', label: 'My Profile', icon: UserCircle },
            { id: 'settings', label: 'Settings', icon: Settings },
          ],
        },
      ];
    }

    // 2. FACULTY (Basic unverified accounts see only own profile, own timetable, and public announcements)
    if (isFaculty && isBasicFaculty) {
      return [
        {
          heading: 'Basic Faculty Access',
          items: [
            { id: 'timetable', label: 'My Timetable', icon: CalendarClock },
            { id: 'events', label: 'Public Announcements & Events', icon: Sparkles },
            { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
            { id: 'profile', label: 'My Profile', icon: UserCircle },
            { id: 'settings', label: 'Settings', icon: Settings },
          ],
        },
      ];
    }

    if (isFaculty) {
      return [
        {
          heading: 'Teaching',
          items: [
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'timetable', label: 'My Timetable', icon: CalendarClock },
            ...(myStudentsEligible
              ? [
                  { id: 'my_students' as NavSection, label: 'My Students', icon: Users },
                  { id: 'issues' as NavSection, label: 'Student Issues & Meetings', icon: ShieldAlert },
                ]
              : []),
            { id: 'my_exams', label: 'Exams & Invigilation', icon: GraduationCap },
            { id: 'academics', label: 'Departments & Faculty', icon: BookOpen },
            { id: 'doubts', label: 'Academic Doubts', icon: HelpCircle },
            { id: 'meetings', label: 'Faculty Meetings', icon: CalendarRange },
            { id: 'calendar', label: 'Academic Calendar', icon: Calendar },
          ],
        },
        {
          heading: 'Events & Coordination',
          items: [
            { id: 'events', label: 'Event Management', icon: Sparkles },
            { id: 'claims', label: 'Event Claims Review', icon: Award },
            { id: 'freetime', label: 'Campus & Faculty Finder', icon: Clock },
            { id: 'study_rooms', label: 'Free Study Rooms', icon: DoorOpen },
            { id: 'faculty_rooms', label: 'Faculty Room Directory', icon: Building2 },
            { id: 'requests', label: 'Request Inbox', icon: GitPullRequest },
            { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
            { id: 'assistant', label: 'AI Campus Assistant', icon: Bot },
          ],
        },
        {
          heading: 'Account',
          items: [
            { id: 'profile', label: 'My Profile', icon: UserCircle },
            { id: 'settings', label: 'Settings', icon: Settings },
          ],
        },
      ];
    }

    // 3. HOD / DEPARTMENT ADMIN
    if (isHodOrDeptAdmin) {
      return [
        {
          heading: 'Department Control',
          items: [
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'users', label: 'User & Account Management', icon: UserCog },
            { id: 'faculty', label: 'Faculty & Workload', icon: Users },
            { id: 'mentors', label: 'Mentor-Mentee Allocation', icon: UserCheck },
            ...(myStudentsEligible ? [{ id: 'my_students' as NavSection, label: 'My Students', icon: Users }] : []),
            { id: 'issues', label: 'Student Issues & Meetings', icon: ShieldAlert },
            { id: 'academics', label: 'Departments & Faculty', icon: BookOpen },
            { id: 'rooms', label: 'Rooms & Labs', icon: Building2 },
            { id: 'faculty_rooms', label: activeRole === 'HOD' ? 'Faculty Room Allocation' : 'Faculty Room Directory', icon: DoorOpen },
            { id: 'promotion', label: 'Semester Promotion', icon: GraduationCap },
          ],
        },
        {
          heading: 'Scheduling & Events',
          items: [
            { id: 'timetable', label: 'Timetable', icon: CalendarClock },
            { id: 'freetime', label: 'Campus & Faculty Finder', icon: Clock },
            { id: 'meetings', label: 'Faculty Meetings', icon: CalendarRange },
            { id: 'doubts', label: 'Academic Doubts', icon: HelpCircle },
            { id: 'builder', label: 'Timetable Builder', icon: Layers },
            { id: 'scheduler', label: 'Auto Scheduler', icon: Sliders },
            { id: 'compliance', label: 'Compliance Check', icon: ClipboardCheck },
            { id: 'versions', label: 'Timetable Versions', icon: GitCompare },
            { id: 'conflicts', label: 'Conflict Center', icon: ShieldAlert, badge: conflicts.length || undefined },
            { id: 'leaves', label: 'Leave & Substitutes', icon: UserCheck },
            { id: 'events', label: 'Event Management', icon: Sparkles },
            { id: 'calendar', label: 'Academic Calendar', icon: Calendar },
          ],
        },
        {
          heading: 'Governance',
          items: [
            { id: 'claims', label: 'Event Claims', icon: Award },
            { id: 'requests', label: 'Request Inbox', icon: GitPullRequest },
            { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
            { id: 'reports', label: 'Reports & Analytics', icon: BarChart3 },
            { id: 'permissions', label: 'Roles & Permissions', icon: ShieldCheck },
            { id: 'audit', label: 'Audit Logs', icon: History },
            { id: 'assistant', label: 'AI Campus Assistant', icon: Bot },
            { id: 'profile', label: 'My Profile', icon: UserCircle },
            { id: 'settings', label: 'Settings', icon: Settings },
          ],
        },
      ];
    }

    // 4. DEAN
    if (isDean) {
      return [
        {
          heading: 'Academic Oversight',
          items: [
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'users', label: 'User & Account Management', icon: UserCog },
            { id: 'academics', label: 'Departments & Faculty', icon: BookOpen },
            { id: 'faculty', label: 'Faculty & Workload', icon: Users },
            { id: 'mentors', label: 'Mentor-Mentee Allocation', icon: UserCheck },
            ...(myStudentsEligible ? [{ id: 'my_students' as NavSection, label: 'My Students', icon: Users }] : []),
            { id: 'issues', label: 'Student Issues & Meetings', icon: ShieldAlert },
            { id: 'faculty_rooms', label: 'Faculty Room Directory', icon: DoorOpen },
            { id: 'timetable', label: 'Timetable', icon: CalendarClock },
            { id: 'freetime', label: 'Campus & Faculty Finder', icon: Clock },
            { id: 'meetings', label: 'Faculty Meetings', icon: CalendarRange },
            { id: 'doubts', label: 'Academic Doubts', icon: HelpCircle },
            { id: 'builder', label: 'Timetable Builder', icon: Layers },
            { id: 'compliance', label: 'Compliance Check', icon: ClipboardCheck },
            { id: 'conflicts', label: 'Conflict Center', icon: ShieldAlert, badge: conflicts.length || undefined },
            { id: 'leaves', label: 'Leave & Substitutes', icon: UserCheck },
            { id: 'promotion', label: 'Semester Promotion', icon: GraduationCap },
          ],
        },
        {
          heading: 'Campus & Approvals',
          items: [
            { id: 'events', label: 'Event Management', icon: Sparkles },
            { id: 'claims', label: 'Event Claims', icon: Award },
            { id: 'calendar', label: 'Academic Calendar', icon: Calendar },
            { id: 'requests', label: 'Request Approvals', icon: GitPullRequest },
            { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
            { id: 'reports', label: 'Reports & Analytics', icon: BarChart3 },
            { id: 'permissions', label: 'Roles & Permissions', icon: ShieldCheck },
            { id: 'audit', label: 'Audit Logs', icon: History },
          ],
        },
        {
          heading: 'Account',
          items: [
            { id: 'assistant', label: 'AI Campus Assistant', icon: Bot },
            { id: 'profile', label: 'My Profile', icon: UserCircle },
            { id: 'settings', label: 'Settings', icon: Settings },
          ],
        },
      ];
    }

    // 5. ADMIN (SUPER_ADMIN / COLLEGE_ADMIN)
    return [
      {
        heading: 'Administration',
        items: [
          { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
          { id: 'users', label: 'User & Account Management', icon: UserCog },
          { id: 'academics', label: 'Departments & Faculty', icon: BookOpen },
          { id: 'faculty', label: 'Faculty & Workload', icon: Users },
          { id: 'mentors', label: 'Mentor-Mentee Allocation', icon: UserCheck },
          ...(myStudentsEligible ? [{ id: 'my_students' as NavSection, label: 'My Students', icon: Users }] : []),
          { id: 'issues', label: 'Student Issues & Meetings', icon: ShieldAlert },
          { id: 'rooms', label: 'Rooms & Labs', icon: Building2 },
          { id: 'faculty_rooms', label: 'Faculty Room Allocation', icon: DoorOpen },
          { id: 'promotion', label: 'Semester Promotion', icon: GraduationCap },
        ],
      },
      {
        heading: 'Scheduling & Campus',
        items: [
          { id: 'timetable', label: 'Timetable', icon: CalendarClock },
          { id: 'freetime', label: 'Campus & Faculty Finder', icon: Clock },
          { id: 'meetings', label: 'Faculty Meetings', icon: CalendarRange },
          { id: 'doubts', label: 'Academic Doubts', icon: HelpCircle },
          { id: 'study_rooms', label: 'Free Study Rooms', icon: DoorOpen },
          { id: 'scheduler', label: 'Auto Scheduler', icon: Sliders },
          { id: 'builder', label: 'Timetable Builder', icon: Layers },
          { id: 'compliance', label: 'Compliance Check', icon: ClipboardCheck },
          { id: 'versions', label: 'Timetable Versions', icon: GitCompare },
          { id: 'conflicts', label: 'Conflict Center', icon: ShieldAlert, badge: conflicts.length || undefined },
          { id: 'leaves', label: 'Leave & Substitutes', icon: UserCheck },
          { id: 'academic_setup', label: 'Academic Setup', icon: CalendarOff },
          { id: 'events', label: 'Event Management', icon: Sparkles },
          { id: 'claims', label: 'Event Claims', icon: Award },
          { id: 'calendar', label: 'Academic Calendar', icon: Calendar },
        ],
      },
      {
        heading: 'Operations & Governance',
        items: [
          { id: 'requests', label: 'Request Management', icon: GitPullRequest },
          { id: 'notifications', label: 'Announcements & Notices', icon: Bell, badge: unreadCount },
          { id: 'reports', label: 'Reports & Analytics', icon: BarChart3 },
          { id: 'permissions', label: 'Roles & Permissions', icon: ShieldCheck },
          ...(activeRole === 'SUPER_ADMIN'
            ? [{ id: 'backup' as NavSection, label: 'Backup & Data Health', icon: Database }]
            : []),
          { id: 'import', label: 'Imports & Exports', icon: FileSpreadsheet },
          { id: 'audit', label: 'Audit Logs', icon: History },
          { id: 'assistant', label: 'AI Campus Assistant', icon: Bot },
          { id: 'profile', label: 'My Profile', icon: UserCircle },
          { id: 'settings', label: 'Settings', icon: Settings },
        ],
      },
    ];
  }, [isNonFaculty, isStudentOrCr, isFaculty, isBasicFaculty, isHodOrDeptAdmin, isDean, activeRole, unreadCount, conflicts.length, myStudentsEligible]);

  const defaultNavForRole: NavSection = isNonFaculty || isBasicFaculty ? 'profile' : 'dashboard';

  // Strict frontend route access guard derived directly from active role's allowed sections
  const allowedNavIds = useMemo(() => {
    const set = new Set<NavSection>();
    for (const g of navGroups) {
      for (const item of g.items) set.add(item.id);
    }
    return set;
  }, [navGroups]);

  const syncRouteToHistory = useCallback((route: AppRouteState, mode: 'push' | 'replace' = 'push') => {
    const targetHash = buildRouteHash(route);
    if (window.location.hash !== targetHash) {
      if (mode === 'replace') {
        if (navStackRef.current.length > 0) {
          navStackRef.current[navStackRef.current.length - 1] = targetHash;
        } else {
          navStackRef.current = [targetHash];
        }
        window.history.replaceState(route, '', targetHash);
      } else {
        navStackRef.current.push(targetHash);
        window.history.pushState(route, '', targetHash);
      }
    }
  }, []);

  // Redirect unauthorized routes (e.g., after role view switch or manual hash change) back to default nav
  useEffect(() => {
    if (!effectiveUser) return;
    // Wait for async mentor eligibility check before redirecting off #/my_students on refresh
    if (activeNav === 'my_students' && !myStudentsChecked) return;
    if (!allowedNavIds.has(activeNav)) {
      const safeRoute: AppRouteState = { nav: defaultNavForRole, deptId: null, facultyId: null };
      setActiveNav(safeRoute.nav);
      setSelectedDeptId(null);
      setSelectedFacultyId(null);
      syncRouteToHistory(safeRoute, 'replace');
    }
  }, [effectiveUser, activeNav, allowedNavIds, defaultNavForRole, myStudentsChecked, syncRouteToHistory]);

  // Handle browser Back/Forward (popstate + hashchange) for both signed-in and signed-out states
  useEffect(() => {
    const applyCurrentHash = () => {
      if (!effectiveUser) {
        if (window.location.hash) {
          window.history.replaceState(
            { signedOut: true },
            '',
            `${window.location.pathname}${window.location.search}`
          );
        }
        return;
      }

      const parsed = parseRouteHash(window.location.hash);
      if (parsed?.nav === 'my_students' && !myStudentsChecked) {
        setActiveNav('my_students');
        setSelectedDeptId(null);
        setSelectedFacultyId(null);
        return;
      }

      const resolved = resolveAuthorizedRoute(parsed, allowedNavIds, defaultNavForRole);
      setActiveNav(resolved.nav);
      setSelectedDeptId(resolved.deptId);
      setSelectedFacultyId(resolved.facultyId);
      setMobileMenuOpen(false);

      const canonicalHash = buildRouteHash(resolved);
      if (navStackRef.current.length >= 2 && navStackRef.current[navStackRef.current.length - 2] === canonicalHash) {
        navStackRef.current.pop();
      } else if (navStackRef.current[navStackRef.current.length - 1] !== canonicalHash) {
        navStackRef.current.push(canonicalHash);
      }
      if (window.location.hash !== canonicalHash) {
        if (navStackRef.current.length > 0) {
          navStackRef.current[navStackRef.current.length - 1] = canonicalHash;
        } else {
          navStackRef.current = [canonicalHash];
        }
        window.history.replaceState(resolved, '', canonicalHash);
      }
    };

    window.addEventListener('popstate', applyCurrentHash);
    window.addEventListener('hashchange', applyCurrentHash);
    return () => {
      window.removeEventListener('popstate', applyCurrentHash);
      window.removeEventListener('hashchange', applyCurrentHash);
    };
  }, [effectiveUser, allowedNavIds, defaultNavForRole, myStudentsChecked]);

  const activeNavTitle = useMemo(() => {
    for (const g of navGroups) {
      const found = g.items.find((i) => i.id === activeNav);
      if (found) return found.label;
    }
    return isNonFaculty ? 'My Profile' : 'Dashboard';
  }, [navGroups, activeNav, isNonFaculty]);

  const navigateTo = useCallback(
    (sec: NavSection, opts?: { deptId?: number | null; facultyId?: number | null; replace?: boolean }) => {
      if (user?.mustResetPassword) return;
      const safeRoute = resolveAuthorizedRoute(
        {
          nav: sec,
          deptId: opts?.deptId ?? null,
          facultyId: opts?.facultyId ?? null,
        },
        allowedNavIds,
        defaultNavForRole
      );
      setActiveNav(safeRoute.nav);
      setSelectedDeptId(safeRoute.deptId);
      setSelectedFacultyId(safeRoute.facultyId);
      setMobileMenuOpen(false);
      syncRouteToHistory(safeRoute, opts?.replace ? 'replace' : 'push');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [user?.mustResetPassword, allowedNavIds, defaultNavForRole, syncRouteToHistory]
  );

  const handleDepartmentChange = useCallback(
    (deptId: number | null) => {
      const route: AppRouteState = { nav: 'academics', deptId, facultyId: null };
      const targetHash = buildRouteHash(route);
      if (
        deptId === null &&
        navStackRef.current.length >= 2 &&
        navStackRef.current[navStackRef.current.length - 2] === targetHash
      ) {
        window.history.back();
        return;
      }
      setSelectedDeptId(deptId);
      setSelectedFacultyId(null);
      syncRouteToHistory(route, 'push');
    },
    [syncRouteToHistory]
  );

  const handleFacultyChange = useCallback(
    (facultyId: number | null) => {
      const navForFaculty: NavSection = activeNav === 'faculty' ? 'faculty' : 'academics';
      const route: AppRouteState = {
        nav: navForFaculty,
        deptId: navForFaculty === 'academics' ? selectedDeptId : null,
        facultyId,
      };
      const targetHash = buildRouteHash(route);
      if (
        facultyId === null &&
        navStackRef.current.length >= 2 &&
        navStackRef.current[navStackRef.current.length - 2] === targetHash
      ) {
        window.history.back();
        return;
      }
      setSelectedFacultyId(facultyId);
      syncRouteToHistory(route, 'push');
    },
    [activeNav, selectedDeptId, syncRouteToHistory]
  );

  const forcePassStrength = checkStrongPassword(forceNewPass);

  const handleMandatoryPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setForcePassErr(null);
    if (!forceCurPass) {
      setForcePassErr('Enter your current password.');
      return;
    }
    if (!forcePassStrength.valid) {
      setForcePassErr(forcePassStrength.error || 'Choose a strong password.');
      return;
    }
    if (forceNewPass !== forceConfirmPass) {
      setForcePassErr('New password and confirmation do not match.');
      return;
    }
    if (forcePassMethod === 'GOOGLE') {
      if (!isGoogleAuthConfigured) {
        setForcePassErr('Google re-verification is currently unavailable. Please use your initial password instead.');
        return;
      }
      setForcePassSaving(true);
      try {
        const { idToken } = await signInWithGoogleIdentity();
        const res = await apiFetch<{ updated: boolean; csrfToken?: string | null; user?: AuthUser }>(
          '/api/auth/set-password-google',
          {
            method: 'POST',
            body: JSON.stringify({ idToken, newPassword: forceNewPass }),
          }
        );
        if (res.csrfToken) {
          setCsrfToken(res.csrfToken);
        }
        setUser((prev) => (res.user ? res.user : prev ? { ...prev, mustResetPassword: false } : prev));
        setForceCurPass('');
        setForceNewPass('');
        setForceConfirmPass('');
        setForceWasGenerated(false);
        setForceCopied(false);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : '';
        if (rawMsg.includes('popup-closed-by-user')) {
          setForcePassErr('Google re-verification window was closed before completion.');
        } else {
          setForcePassErr(rawMsg || 'Unable to update password via Google.');
        }
      } finally {
        setForcePassSaving(false);
      }
      return;
    }

    if (forceNewPass === forceCurPass) {
      setForcePassErr('New password must differ from your current password.');
      return;
    }
    setForcePassSaving(true);
    try {
      const res = await apiFetch<{ updated: boolean; csrfToken?: string | null; user?: AuthUser }>(
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: forceCurPass,
            newPassword: forceNewPass,
            wasGenerated: forceWasGenerated,
          }),
        }
      );
      if (res.csrfToken) {
        setCsrfToken(res.csrfToken);
      }
      setUser((prev) => (res.user ? res.user : prev ? { ...prev, mustResetPassword: false } : prev));
      setForceCurPass('');
      setForceNewPass('');
      setForceConfirmPass('');
      setForceWasGenerated(false);
      setForceCopied(false);
    } catch (err) {
      setForcePassErr(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setForcePassSaving(false);
    }
  };

  const openCreateAccount = useCallback(() => {
    if (!isAdmin) return;
    setAutoOpenCreateAccount(true);
    navigateTo('users');
  }, [isAdmin, navigateTo]);

  const handleRoleViewSwitch = (nextRole: UserRole) => {
    const nextDefault: NavSection = nextRole === 'NON_FACULTY' ? 'profile' : 'dashboard';
    const nextRoute: AppRouteState = { nav: nextDefault, deptId: null, facultyId: null };
    setActiveRoleView(nextRole);
    setActiveNav(nextDefault);
    setSelectedDeptId(null);
    setSelectedFacultyId(null);
    setMobileMenuOpen(false);
    syncRouteToHistory(nextRoute, 'push');
  };

  if (splashVisible || !authChecked) {
    return <SplashLoader logoUrl={branding.logoUrl} productName={branding.productName} />;
  }

  if (!user || !effectiveUser) {
    return (
      <MotionConfig reducedMotion="user">
        <LoginView branding={branding} onAuthenticated={handleAuthenticated} />
      </MotionConfig>
    );
  }

  const authorizedRoles =
    user.authorizedRoles && user.authorizedRoles.length > 1 ? user.authorizedRoles : [];

  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          navItems={navGroups.flatMap((g) => g.items.map((i) => ({ id: i.id, label: i.label, group: g.heading })))}
          allowedNavIds={allowedNavIds}
          onNavigate={navigateTo}
        />
        <div className="min-h-screen bg-slate-50 dark:bg-[#0B1220] text-slate-900 dark:text-slate-100 flex">
        {/* DESKTOP SIDEBAR (256px) */}
        <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 z-30">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
            <VVCELogo logoUrl={branding.logoUrl} size="md" />
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#0F294A] dark:text-white truncate">
                {branding.productName}
              </div>
              <div className="text-[11px] text-slate-500 truncate">{branding.city}</div>
            </div>
          </div>

          {/* Post-login workspace switcher for multi-role accounts (e.g., HOD/Dean <-> Faculty) */}
          {authorizedRoles.length > 1 && (
            <div className="px-3 pt-3 pb-1">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5 px-1">
                  <ArrowLeftRight className="w-3 h-3 text-[#0F294A] dark:text-amber-400" />
                  Switch Workspace View
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {authorizedRoles.map((r) => {
                    const selected = activeRole === r;
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() => handleRoleViewSwitch(r)}
                        className={`px-2 py-1.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer truncate ${
                          selected
                            ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                        }`}
                      >
                        {ROLE_DISPLAY[r] || r}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
            {navGroups.map((group) => (
              <div key={group.heading}>
                <div className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {group.heading}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeNav === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigateTo(item.id)}
                        className={`relative w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                          active
                            ? 'text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="vvce-active-nav"
                            transition={{ duration: 0.16, ease: 'easeOut' }}
                            className="absolute inset-0 rounded-lg bg-[#0F294A] dark:bg-amber-600"
                          />
                        )}
                        <span className="relative z-10 flex items-center gap-2.5 truncate">
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.badge && item.badge > 0 ? (
                          <span
                            className={`relative z-10 text-[11px] font-mono tabular-nums font-semibold ${
                              active ? 'text-amber-200' : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {item.badge}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <PWAInstallButton compact />
            <div className="pt-1 space-y-2">
              <div
                role="group"
                aria-label="Theme mode"
                className="grid grid-cols-3 gap-1 p-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60"
              >
                {(
                  [
                    { id: 'light', label: 'Light', icon: Sun },
                    { id: 'dark', label: 'Dark', icon: Moon },
                    { id: 'system', label: 'System', icon: Monitor },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={theme === id}
                    title={`Switch to ${label} theme`}
                    onClick={() => handleThemeChange(id)}
                    className={`vvce-pressable inline-flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      theme === id
                        ? 'bg-[#0F294A] text-white dark:bg-amber-600 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-3 h-3 shrink-0" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="vvce-pressable w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/30 dark:hover:text-rose-300 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        </aside>

        {/* MAIN COLUMN */}
        <div className="flex-1 flex flex-col min-w-0 lg:pl-64">
          <OfflineIndicator />

          {/* TOP HEADER */}
          <header className="sticky top-0 z-20 h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-3">
            {/* Left: Mobile Logo + Contextual Breadcrumb */}
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="lg:hidden">
                <VVCELogo logoUrl={branding.logoUrl} size="sm" />
              </div>
              <div className="truncate flex items-center gap-1">
                <span className="text-xs text-slate-400 hidden sm:inline">VVCE SmartCampus /</span>
                <motion.span
                  key={activeNavTitle}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                  className="text-sm font-semibold text-slate-900 dark:text-white inline-block truncate"
                >
                  {activeNavTitle}
                </motion.span>
              </div>
            </div>

            {/* Center: Role-scoped Global Search + Ctrl+K Command Palette Trigger */}
            <div ref={searchBoxRef} className="relative flex-1 max-w-md hidden md:flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onFocus={() => searchResults.length > 0 && setSearchOpen(true)}
                  placeholder={
                    isStudentOrCr
                      ? 'Search campus events & notices...'
                      : 'Search faculty, students, subjects, rooms...'
                  }
                  className="w-full pl-9 pr-16 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0F294A]/25 dark:focus:ring-amber-500/40 transition-shadow"
                />
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  title="Open Global Command Palette (Ctrl+K)"
                  className="no-lift absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] font-mono text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Ctrl K
                </button>
              </div>
              <AnimatePresence>
                {searchOpen && searchResults.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.98 }}
                    transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                    className="absolute left-0 right-0 top-full mt-1.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 z-40"
                  >
                    {searchResults
                      .filter((item) => allowedNavIds.has(item.targetView))
                      .map((item) => (
                        <button
                          key={`${item.type}-${item.id}`}
                          type="button"
                          onClick={() => {
                            setSearchOpen(false);
                            setSearchQuery('');
                            navigateTo(item.targetView);
                          }}
                          className="no-lift w-full text-left px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                            {item.type}
                          </div>
                          <div className="text-xs font-semibold text-slate-900 dark:text-white">{item.title}</div>
                          <div className="text-[11px] text-slate-500">{item.subtitle}</div>
                        </button>
                      ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Right: Notifications & Profile */}
            <div className="flex items-center gap-2 shrink-0">
              {!isOnline && (
                <span className="text-xs font-semibold text-amber-700 dark:text-amber-400 hidden sm:inline">
                  Offline Cache
                </span>
              )}
              <button
                type="button"
                onClick={() => navigateTo('notifications')}
                className="relative p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-600 text-white text-[10px] font-mono font-bold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => navigateTo('profile')}
                title="Open My Profile"
                className="vvce-pressable flex items-center gap-2 pl-2 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <div className="w-6 h-6 rounded-md bg-[#0F294A] dark:bg-amber-600 text-white text-xs font-bold flex items-center justify-center">
                  {user.fullName.charAt(0).toUpperCase()}
                </div>
                <div className="hidden sm:block text-left leading-tight">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white max-w-[130px] truncate">
                    {user.fullName}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {ROLE_DISPLAY[activeRole] || activeRole.replace(/_/g, ' ')}
                  </div>
                </div>
              </button>
            </div>
          </header>

          {/* BASIC UNVERIFIED FACULTY NOTICE BANNER */}
          {isBasicFaculty && !user.mustResetPassword && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800 px-4 sm:px-6 py-2">
              <div className="max-w-7xl mx-auto flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                <span>
                  Basic Faculty access is active — you can view your profile, your own timetable, and public announcements. Student records, marks, approvals, and editing require admin verification.
                </span>
              </div>
            </div>
          )}

          {/* NON-BLOCKING DISMISSIBLE REMINDER FOR DEFAULT PASSWORD */}
          {user.usingDefaultPassword &&
            !user.mustResetPassword &&
            !defaultPwdReminderDismissed &&
            activeNav !== 'profile' && (
              <div className="bg-sky-50 dark:bg-sky-950/40 border-b border-sky-200 dark:border-sky-800/80 px-4 sm:px-6 py-2">
                <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 text-xs text-sky-900 dark:text-sky-200">
                  <div className="flex items-center gap-2 min-w-0">
                    <KeyRound className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400 shrink-0" />
                    <span className="truncate sm:whitespace-normal">
                      You are using the default password. You can change it anytime in{' '}
                      <strong>My Profile &rarr; Security</strong>.
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileInitialTab('SECURITY');
                        navigateTo('profile');
                      }}
                      className="px-2.5 py-1 rounded-md bg-sky-700 hover:bg-sky-800 dark:bg-sky-500 dark:hover:bg-sky-400 text-white dark:text-slate-950 font-semibold whitespace-nowrap cursor-pointer"
                    >
                      Change Password
                    </button>
                    <button
                      type="button"
                      aria-label="Dismiss reminder"
                      onClick={() => {
                        setDefaultPwdReminderDismissed(true);
                        try {
                          const dismissKey = `vvce_dismiss_default_pwd_${user.id}_${user.lastLoginAt || ''}`;
                          window.sessionStorage.setItem(dismissKey, '1');
                        } catch {
                          // ignore storage errors
                        }
                      }}
                      className="p-1 rounded-md text-sky-700 dark:text-sky-300 hover:bg-sky-200/60 dark:hover:bg-sky-900/60 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}

          {/* FIRST-LOGIN CHANGE PASSWORD BANNER */}
          {user.mustResetPassword && activeNav !== 'profile' && (
            <div className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 px-4 sm:px-6 py-2.5">
              <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                  <span>
                    You are signed in with a temporary password. Please update your password in{' '}
                    <strong>My Profile</strong> to secure your account.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => navigateTo('profile')}
                  className="self-start sm:self-auto px-3 py-1 rounded-md bg-amber-700 hover:bg-amber-800 text-white font-semibold whitespace-nowrap cursor-pointer"
                >
                  Change Password Now
                </button>
              </div>
            </div>
          )}

          {/* WORKSPACE CONTENT WITH SMOOTH COMPOSITOR PAGE TRANSITIONS */}
          <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10">
            {user.mustResetPassword ? (
              <div className="py-16 text-center text-sm text-slate-500">
                Complete the mandatory password update to access VVCE SmartCampus.
              </div>
            ) : dataLoading && reference.departments.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500">
                Syncing VVCE SmartCampus workspace...
              </div>
            ) : (
              <motion.div
                key={`${activeRole}-${activeNav}`}
                initial={PAGE_TRANSITION.initial}
                animate={PAGE_TRANSITION.animate}
                transition={PAGE_TRANSITION.transition}
              >
                {activeNav === 'dashboard' && (
                  <RoleDashboards
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    events={events}
                    notifications={notifications}
                    calendarBlocks={calendarBlocks}
                    calendarDayOverrides={calendarDayOverrides}
                    onNavigate={navigateTo}
                    onOpenCreateAccount={isAdmin ? openCreateAccount : undefined}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'timetable' && (
                  <TimetableModule
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    conflicts={conflicts}
                    events={events}
                    calendarBlocks={calendarBlocks}
                    calendarDayOverrides={calendarDayOverrides}
                    approvedBookings={approvedBookings}
                    initialViewMode="WEEKLY"
                    onRefresh={refreshWorkspace}
                    onNavigate={navigateTo}
                    onOpenDepartment={(deptId) => {
                      navigateTo('academics', { deptId, facultyId: null });
                    }}
                    onOpenFaculty={(fid) => {
                      navigateTo('academics', { deptId: null, facultyId: fid });
                    }}
                  />
                )}
                {activeNav === 'freetime' && (
                  <TimetableModule
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    conflicts={conflicts}
                    events={events}
                    calendarBlocks={calendarBlocks}
                    calendarDayOverrides={calendarDayOverrides}
                    approvedBookings={approvedBookings}
                    initialViewMode="FREE_TIME"
                    onRefresh={refreshWorkspace}
                    onNavigate={navigateTo}
                    onOpenDepartment={(deptId) => {
                      navigateTo('academics', { deptId, facultyId: null });
                    }}
                    onOpenFaculty={(fid) => {
                      navigateTo('academics', { deptId: null, facultyId: fid });
                    }}
                  />
                )}
                {activeNav === 'doubts' && !isNonFaculty && (
                  <AcademicDoubtsView
                    user={effectiveUser}
                    reference={reference}
                    onRefreshWorkspace={refreshWorkspace}
                  />
                )}
                {activeNav === 'meetings' && !isStudentOrCr && !isNonFaculty && (
                  <FacultyMeetingsView
                    user={effectiveUser}
                    reference={reference}
                    onRefreshWorkspace={refreshWorkspace}
                  />
                )}
                {activeNav === 'study_rooms' && !isNonFaculty && (
                  <FreeStudyRoomsPage
                    user={effectiveUser}
                    reference={reference}
                    onRefreshWorkspace={refreshWorkspace}
                  />
                )}
                {activeNav === 'promotion' && isAdmin && (
                  <SemesterPromotionWizard
                    user={effectiveUser}
                    reference={reference}
                    onRefreshWorkspace={refreshWorkspace}
                  />
                )}
                {(activeNav === 'versions' ||
                  activeNav === 'conflicts' ||
                  activeNav === 'leaves' ||
                  activeNav === 'academic_setup') &&
                  isAdmin && (
                    <AdminSchedulingTools
                      user={effectiveUser}
                      reference={reference}
                      view={activeNav}
                      onRefresh={refreshWorkspace}
                    />
                  )}
                {(activeNav === 'reports' || activeNav === 'permissions' || activeNav === 'backup') &&
                  isAdmin && (
                    <AdminGovernanceTools
                      user={effectiveUser}
                      reference={reference}
                      view={activeNav}
                      onNavigate={navigateTo}
                    />
                  )}
                {activeNav === 'claims' && (
                  <EventClaimsModule
                    user={effectiveUser}
                    reference={reference}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'users' && isAdmin && (
                  <UserManagementModule
                    user={effectiveUser}
                    reference={reference}
                    autoOpenCreate={autoOpenCreateAccount}
                    onCreateHandled={() => setAutoOpenCreateAccount(false)}
                    onRefreshWorkspace={refreshWorkspace}
                  />
                )}
                {activeNav === 'scheduler' && isAdmin && (
                  <SchedulerWorkspace
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'builder' && isAdmin && (
                  <TimetableBuilderModule
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'compliance' && isAdmin && (
                  <ComplianceCheckView
                    user={effectiveUser}
                    reference={reference}
                    onNavigate={navigateTo}
                  />
                )}
                {activeNav === 'my_exams' && !isNonFaculty && (
                  <MyExamsView user={effectiveUser} />
                )}
                {(activeNav === 'events' || activeNav === 'calendar') && (
                  <EventsAndCalendar
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    events={events}
                    calendarBlocks={calendarBlocks}
                    calendarDayOverrides={calendarDayOverrides}
                    approvedBookings={approvedBookings}
                    mode={activeNav}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'faculty_rooms' && (
                  <FacultyRoomAllocationModule
                    user={effectiveUser}
                    reference={reference}
                    canManage={can(effectiveUser, 'cabin.edit')}
                    onRefreshWorkspace={refreshWorkspace}
                  />
                )}
                {activeNav === 'mentors' && can(effectiveUser, 'mentor.assign') && (
                  <MentorManagementModule
                    user={effectiveUser}
                    reference={reference}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'my_students' && myStudentsEligible && (
                  <FacultyMyStudentsView user={effectiveUser} />
                )}
                {activeNav === 'issues' &&
                  (can(effectiveUser, 'issues.manage_own') ||
                    can(effectiveUser, 'issues.view_dept') ||
                    myStudentsEligible) && (
                    <StudentIssuesAndMeetingsView user={effectiveUser} />
                  )}
                {((activeNav === 'academics' && !isNonFaculty) ||
                  ((activeNav === 'faculty' || activeNav === 'rooms') && !isStudentOrCr && !isNonFaculty)) && (
                  <AcademicsAndFaculty
                    user={effectiveUser}
                    reference={reference}
                    entries={entries}
                    view={activeNav}
                    onRefresh={refreshWorkspace}
                    onNavigate={navigateTo}
                    initialDepartmentId={selectedDeptId}
                    initialFacultyId={selectedFacultyId}
                    onDepartmentChange={handleDepartmentChange}
                    onFacultyChange={handleFacultyChange}
                    onClearSelection={() => {
                      setSelectedDeptId(null);
                      setSelectedFacultyId(null);
                      syncRouteToHistory({ nav: activeNav, deptId: null, facultyId: null }, 'push');
                    }}
                  />
                )}
                {activeNav === 'import' && isTopAdmin && (
                  <ImportExportCenter onRefresh={refreshWorkspace} />
                )}
                {(activeNav === 'notifications' || activeNav === 'requests') && (
                  <CommunicationsHub
                    user={effectiveUser}
                    reference={reference}
                    notifications={notifications}
                    view={activeNav}
                    prefillRequestType={prefillRequestType}
                    onPrefillHandled={() => setPrefillRequestType(null)}
                    onNavigate={navigateTo}
                    onRefresh={refreshWorkspace}
                  />
                )}
                {activeNav === 'audit' && isAdmin && (
                  <SettingsAndProfile
                    user={effectiveUser}
                    branding={branding}
                    reference={reference}
                    theme={theme}
                    standaloneAudit
                    initialTab="AUDIT"
                    onChangeTheme={handleThemeChange}
                    onBrandingUpdated={setBranding}
                    onUserUpdated={setUser}
                  />
                )}
                {activeNav === 'assistant' && <CampusAssistant user={effectiveUser} mode="page" />}
                {activeNav === 'profile' && (
                  <ProfileView
                    user={effectiveUser}
                    branding={branding}
                    reference={reference}
                    initialTab={profileInitialTab}
                    onUserUpdated={setUser}
                    onOpenCreateAccount={isAdmin ? openCreateAccount : undefined}
                    onOpenRequests={() => navigateTo('requests')}
                  />
                )}
                {activeNav === 'settings' && (
                  <SettingsAndProfile
                    user={effectiveUser}
                    branding={branding}
                    reference={reference}
                    theme={theme}
                    initialTab={settingsTab}
                    onChangeTheme={handleThemeChange}
                    onBrandingUpdated={setBranding}
                    onUserUpdated={setUser}
                  />
                )}
              </motion.div>
            )}
          </main>
        </div>

        {/* FLOATING AI ASSISTANT TRIGGER (Desktop, hidden for Non-Faculty restricted scope) */}
        <AnimatePresence>
          {!isNonFaculty && activeNav !== 'assistant' && !aiDrawerOpen && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 16, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.92 }}
              whileHover={{ y: -2, scale: 1.02 }}
              whileTap={{ scale: 0.97 }}
              transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
              onClick={() => setAiDrawerOpen(true)}
              className="hidden lg:inline-flex fixed bottom-6 right-6 z-40 items-center gap-2 px-4 py-3 rounded-xl bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-semibold shadow-lg transition-colors cursor-pointer"
            >
              <Bot className="w-4 h-4" />
              Campus AI
            </motion.button>
          )}
        </AnimatePresence>

        {/* MANDATORY FIRST-LOGIN / RESET PASSWORD CHANGE MODAL */}
        <AnimatePresence>
          {user.mustResetPassword && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="vvce-force-pass-title"
              className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 8 }}
                transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 id="vvce-force-pass-title" className="text-base font-bold text-slate-900 dark:text-white">
                      Mandatory Password Update
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Set a strong personal password before continuing
                    </p>
                  </div>
                </div>
                <p className="mt-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  For your security, choose a new strong personal password (different from the default) with at least 8 characters, including uppercase, lowercase, a number, and a symbol.
                </p>
                {isGoogleAuthConfigured && (
                  <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        setForcePassMethod('PASSWORD');
                        setForcePassErr(null);
                      }}
                      className={`rounded-md py-1.5 transition-colors cursor-pointer ${
                        forcePassMethod === 'PASSWORD'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
                      }`}
                    >
                      Use Initial Password
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForcePassMethod('GOOGLE');
                        setForcePassErr(null);
                      }}
                      className={`rounded-md py-1.5 transition-colors cursor-pointer ${
                        forcePassMethod === 'GOOGLE'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
                      }`}
                    >
                      Verify with Google
                    </button>
                  </div>
                )}
                <form onSubmit={handleMandatoryPasswordChange} className="mt-4 space-y-3">
                  {forcePassMethod === 'PASSWORD' ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Current / Initial Password
                      </label>
                      <div className="relative">
                        <input
                          type={forceShowCur ? 'text' : 'password'}
                          required
                          value={forceCurPass}
                          onChange={(e) => setForceCurPass(e.target.value)}
                          autoComplete="current-password"
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3 pr-10 py-2 text-sm text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => setForceShowCur((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          {forceShowCur ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-sky-200 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/30 px-3 py-2 text-[11px] text-sky-900 dark:text-sky-200">
                      When you click Save below, you will be asked to re-verify your college Google account (<strong>{user.email}</strong>) to set your new password.
                    </div>
                  )}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        New Strong Password
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const pwd = generateStrongPassword(12);
                          setForceNewPass(pwd);
                          setForceConfirmPass(pwd);
                          setForceWasGenerated(true);
                          setForceShowNew(true);
                          setForceCopied(false);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        Generate strong password
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        type={forceShowNew ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={forceNewPass}
                        onChange={(e) => {
                          setForceNewPass(e.target.value);
                          setForceWasGenerated(false);
                          setForceCopied(false);
                        }}
                        autoComplete="new-password"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3 pr-16 py-2 text-sm text-slate-900 dark:text-white font-mono"
                      />
                      <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                        {forceNewPass && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(forceNewPass);
                              setForceCopied(true);
                            }}
                            title="Copy password"
                            className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            {forceCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setForceShowNew((v) => !v)}
                          className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          {forceShowNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                    <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                      {[
                        ['8+ characters', forcePassStrength.checks.length],
                        ['Uppercase (A-Z)', forcePassStrength.checks.upper],
                        ['Lowercase (a-z)', forcePassStrength.checks.lower],
                        ['Number (0-9)', forcePassStrength.checks.number],
                        ['Symbol (@#$!)', forcePassStrength.checks.symbol],
                      ].map(([label, ok]) => (
                        <span
                          key={String(label)}
                          className={ok ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-400'}
                        >
                          {ok ? '✓' : '○'} {label}
                        </span>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {forceWasGenerated
                        ? `This generated password will be emailed to ${user.email} when you save.`
                        : 'Passwords you type yourself are never emailed.'}
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Confirm New Password
                    </label>
                    <input
                      type={forceShowNew ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={forceConfirmPass}
                      onChange={(e) => setForceConfirmPass(e.target.value)}
                      autoComplete="new-password"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  {forcePassErr && (
                    <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                      {forcePassErr}
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="px-3 py-2 text-xs font-medium text-slate-500 hover:text-rose-600 cursor-pointer"
                    >
                      Sign Out
                    </button>
                    <button
                      type="submit"
                      disabled={forcePassSaving || !forcePassStrength.valid}
                      className="px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {forcePassSaving ? 'Updating...' : 'Set New Password & Continue'}
                    </button>
                  </div>
                </form>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* FLOATING AI DRAWER */}
        <AnimatePresence>
          {aiDrawerOpen && !isNonFaculty && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => setAiDrawerOpen(false)}
                className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-[2px]"
              />
              <motion.div
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
                className="fixed inset-y-0 right-0 z-50"
              >
                <CampusAssistant user={effectiveUser} mode="drawer" onCloseDrawer={() => setAiDrawerOpen(false)} />
              </motion.div>
            </>
          )}
        </AnimatePresence>

        {/* MOBILE BOTTOM NAVIGATION (Thumb-Zone, >=44px touch targets) */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 grid grid-cols-5">
          {(isNonFaculty
            ? ([
                { id: 'profile' as NavSection, label: 'Profile', icon: UserCircle },
                { id: 'notifications' as NavSection, label: 'Notices', icon: Bell },
                { id: 'calendar' as NavSection, label: 'Calendar', icon: Calendar },
                { id: 'requests' as NavSection, label: 'Requests', icon: GitPullRequest },
              ] as const)
            : ([
                { id: 'dashboard' as NavSection, label: 'Home', icon: Home },
                { id: 'timetable' as NavSection, label: 'Timetable', icon: CalendarClock },
                { id: 'events' as NavSection, label: 'Events', icon: Sparkles },
                { id: 'requests' as NavSection, label: 'Requests', icon: GitPullRequest },
              ] as const)
          ).map(({ id, label, icon: Icon }) => {
            const active = activeNav === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => navigateTo(id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'text-[#0F294A] dark:text-amber-400 font-semibold'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="vvce-mobile-tab-bar"
                    transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                    className="absolute top-0 inset-x-3 h-0.5 rounded-full bg-[#0F294A] dark:bg-amber-400"
                  />
                )}
                <Icon className="w-5 h-5" />
                <span>{label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400"
          >
            <Menu className="w-5 h-5" />
            <span>Menu</span>
          </button>
        </nav>

        {/* MOBILE FULL NAVIGATION SHEET */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex justify-end"
            >
              <motion.div
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
                onClick={(e) => e.stopPropagation()}
                className="w-80 max-w-[85vw] bg-white dark:bg-slate-900 h-full flex flex-col shadow-2xl"
              >
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <VVCELogo logoUrl={branding.logoUrl} size="sm" />
                    <span className="text-sm font-bold text-[#0F294A] dark:text-white">{branding.productName}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    className="p-2 rounded-lg text-slate-500"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                {authorizedRoles.length > 1 && (
                  <div className="px-4 pt-3">
                    <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
                      {authorizedRoles.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => handleRoleViewSwitch(r)}
                          className={`py-1.5 rounded-md text-xs font-semibold ${
                            activeRole === r
                              ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {ROLE_DISPLAY[r] || r}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex-1 overflow-y-auto p-3 space-y-4">
                  {navGroups.map((g) => (
                    <div key={g.heading}>
                      <div className="px-3 mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        {g.heading}
                      </div>
                      {g.items.map((item) => {
                        const Icon = item.icon;
                        const active = activeNav === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => navigateTo(item.id)}
                            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                              active
                                ? 'bg-[#0F294A] text-white dark:bg-amber-600'
                                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
                <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div
                    role="group"
                    aria-label="Theme mode"
                    className="grid grid-cols-3 gap-1 p-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60"
                  >
                    {(
                      [
                        { id: 'light', label: 'Light', icon: Sun },
                        { id: 'dark', label: 'Dark', icon: Moon },
                        { id: 'system', label: 'System', icon: Monitor },
                      ] as const
                    ).map(({ id, label, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={theme === id}
                        onClick={() => handleThemeChange(id)}
                        className={`inline-flex items-center justify-center gap-1 py-2 px-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          theme === id
                            ? 'bg-[#0F294A] text-white dark:bg-amber-600 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="w-full py-2.5 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
        </div>
      </ToastProvider>
    </MotionConfig>
  );
}
