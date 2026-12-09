import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  History,
  Info,
  Monitor,
  Moon,
  RefreshCw,
  Search,
  Shield,
  Sliders,
  Sun,
  Upload,
} from 'lucide-react';
import type { AuthUser, BrandingConfig, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';
import { DEFAULT_VVCE_LOGO, VVCELogo } from './VVCELogo';
import { PWAInstallButton } from './PWAControls';

export type SettingsTab = 'APPEARANCE' | 'SCHEDULING' | 'BRANDING' | 'AUDIT' | 'ABOUT';

interface SettingsAndProfileProps {
  user: AuthUser;
  branding: BrandingConfig;
  reference: ReferenceData;
  theme: 'light' | 'dark' | 'system';
  initialTab?: SettingsTab;
  standaloneAudit?: boolean;
  onChangeTheme: (theme: 'light' | 'dark' | 'system') => void;
  onBrandingUpdated: (next: BrandingConfig) => void;
  onUserUpdated: (next: AuthUser) => void;
}

interface AuditItem {
  id: number;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: number | null;
  summary: string;
  createdAt: string;
}

const MODULE_FILTER_OPTIONS = [
  { value: 'all', label: 'All Modules' },
  { value: 'user', label: 'User & Accounts' },
  { value: 'timetable', label: 'Timetable' },
  { value: 'event', label: 'Events' },
  { value: 'change_request', label: 'Change Requests' },
  { value: 'notification', label: 'Notifications' },
  { value: 'mentor', label: 'Mentoring' },
  { value: 'student_issue', label: 'Student Issues' },
  { value: 'import_job', label: 'Imports' },
  { value: 'branding', label: 'Branding' },
];

export const SettingsAndProfile: React.FC<SettingsAndProfileProps> = ({
  user,
  branding,
  theme,
  initialTab,
  standaloneAudit = false,
  onChangeTheme,
  onBrandingUpdated,
  onUserUpdated,
}) => {
  const isAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN', 'DEPT_ADMIN', 'HOD'].includes(user.role);
  const isTopAdmin = ['SUPER_ADMIN', 'COLLEGE_ADMIN', 'DEAN'].includes(user.role);

  const [tab, setTab] = useState<SettingsTab>(
    standaloneAudit ? 'AUDIT' : initialTab || 'APPEARANCE'
  );
  const [prefs, setPrefs] = useState({
    timetableChanges: user.preferences?.notifications?.timetableChanges !== false,
    events: user.preferences?.notifications?.events !== false,
    announcements: user.preferences?.notifications?.announcements !== false,
    emailNotifications: user.preferences?.notifications?.emailNotifications !== false,
  });

  const [brandForm, setBrandForm] = useState<BrandingConfig>(branding);
  const [schedSettings, setSchedSettings] = useState({
    defaultMaxSubjects: 2,
    buildingTravelTimeMinutes: 10,
    preferHomeBuilding: true,
  });
  const [schedLoaded, setSchedLoaded] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditItem[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditModule, setAuditModule] = useState('all');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (standaloneAudit) {
      setTab('AUDIT');
    } else if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab, standaloneAudit]);

  useEffect(() => {
    setBrandForm(branding);
  }, [branding]);

  const loadAuditLogs = async (mod = auditModule) => {
    if (!isAdmin) return;
    setAuditLoading(true);
    try {
      const qs = mod && mod !== 'all' ? `?module=${encodeURIComponent(mod)}` : '';
      const rows = await apiFetch<AuditItem[]>(`/api/audit-logs${qs}`);
      setAuditLogs(rows);
    } catch {
      setAuditLogs([]);
    } finally {
      setAuditLoading(false);
    }
  };

  useEffect(() => {
    if ((tab === 'AUDIT' || standaloneAudit) && isAdmin) {
      loadAuditLogs(auditModule);
    }
    if (tab === 'SCHEDULING' && isAdmin && !schedLoaded) {
      apiFetch<{ defaultMaxSubjects: number; buildingTravelTimeMinutes: number; preferHomeBuilding: boolean }>(
        '/api/admin/scheduling-settings'
      )
        .then((s) => {
          setSchedSettings({
            defaultMaxSubjects: s.defaultMaxSubjects ?? 2,
            buildingTravelTimeMinutes: s.buildingTravelTimeMinutes ?? 10,
            preferHomeBuilding: s.preferHomeBuilding ?? true,
          });
          setSchedLoaded(true);
        })
        .catch(() => {});
    }
  }, [tab, standaloneAudit, isAdmin, auditModule, schedLoaded]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter(
      (log) =>
        log.action.toLowerCase().includes(q) ||
        log.summary.toLowerCase().includes(q) ||
        log.actorEmail.toLowerCase().includes(q) ||
        log.actorRole.toLowerCase().includes(q) ||
        log.entityType.toLowerCase().includes(q)
    );
  }, [auditLogs, auditSearch]);

  const handleSavePrefs = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ preferences: AuthUser['preferences'] }>('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          preferences: {
            theme,
            notifications: prefs,
          },
        }),
      });
      onUserUpdated({ ...user, preferences: res.preferences });
      setNotice('Notification and appearance preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 350_000) {
      setError('Please choose a PNG, JPEG, or WebP logo file under 350 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setBrandForm((prev) => ({ ...prev, logoUrl: reader.result as string }));
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<BrandingConfig>('/api/branding', {
        method: 'PUT',
        body: JSON.stringify(brandForm),
      });
      onBrandingUpdated(updated);
      setNotice('Official VVCE institutional branding updated across the platform.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save branding.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSchedulingSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await apiFetch<{
        defaultMaxSubjects: number;
        buildingTravelTimeMinutes: number;
        preferHomeBuilding: boolean;
      }>('/api/admin/scheduling-settings', {
        method: 'PUT',
        body: JSON.stringify(schedSettings),
      });
      setSchedSettings(saved);
      setNotice(
        `Saved global scheduling rules: Default Max Subjects = ${saved.defaultMaxSubjects}, Travel Time = ${saved.buildingTravelTimeMinutes} min.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save scheduling rules.');
    } finally {
      setSaving(false);
    }
  };

  const renderAuditTable = () => (
    <div className="space-y-4">
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={auditSearch}
            onChange={(e) => setAuditSearch(e.target.value)}
            placeholder="Search by action, user email, module, or summary..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
          />
        </div>
        <div className="flex items-center gap-2">
          <select
            value={auditModule}
            onChange={(e) => setAuditModule(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          >
            {MODULE_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => loadAuditLogs(auditModule)}
            className="vvce-pressable inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
        {auditLoading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading institutional audit trail...</div>
        ) : filteredAuditLogs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No matching audit entries found for the selected filters.
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 dark:bg-slate-950/50">
                <th className="py-3 px-4">Date &amp; Time</th>
                <th className="py-3 px-4">User &amp; Role</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Module</th>
                <th className="py-3 px-4">Record</th>
                <th className="py-3 px-4">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredAuditLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {new Date(log.createdAt).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="font-medium text-slate-900 dark:text-white">{log.actorEmail}</div>
                    <div className="text-[11px] text-slate-500">{log.actorRole.replace(/_/g, ' ')}</div>
                  </td>
                  <td className="py-3 px-4 font-mono font-semibold text-[#0F294A] dark:text-amber-400 whitespace-nowrap">
                    {log.action}
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap capitalize">
                    {log.entityType.replace(/_/g, ' ')}
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {log.entityId ? `#${log.entityId}` : '—'}
                  </td>
                  <td className="py-3 px-4 text-slate-700 dark:text-slate-300 max-w-md">
                    {log.summary}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );

  // Standalone Audit Log Workspace (Admin Navigation -> Audit Logs)
  if (standaloneAudit && isAdmin) {
    return (
      <div className="space-y-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Institutional Governance &amp; Security
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
            Activity &amp; Audit Logs
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Immutable administrative log of account provisioning, role assignments, timetable publications, event approvals, and profile change approvals.
          </p>
        </div>
        {renderAuditTable()}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
          Workspace Preferences
        </p>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
          Settings &amp; Institutional Information
        </h1>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
        <button
          type="button"
          onClick={() => setTab('APPEARANCE')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer ${
            tab === 'APPEARANCE'
              ? 'border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400'
              : 'border-transparent text-slate-500'
          }`}
        >
          Appearance &amp; Alerts
        </button>
        {isTopAdmin && (
          <button
            type="button"
            onClick={() => setTab('SCHEDULING')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'SCHEDULING'
                ? 'border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            Scheduling Rules
          </button>
        )}
        {isTopAdmin && (
          <button
            type="button"
            onClick={() => setTab('BRANDING')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer ${
              tab === 'BRANDING'
                ? 'border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            VVCE Logo &amp; Branding
          </button>
        )}
        {isAdmin && (
          <button
            type="button"
            onClick={() => setTab('AUDIT')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'AUDIT'
                ? 'border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Audit Logs
          </button>
        )}
        <button
          type="button"
          onClick={() => setTab('ABOUT')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
            tab === 'ABOUT'
              ? 'border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400'
              : 'border-transparent text-slate-500'
          }`}
        >
          <Info className="w-3.5 h-3.5" />
          About VVCE SmartCampus
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-sm text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {notice}
        </div>
      )}

      {/* TAB 1: APPEARANCE & ALERTS */}
      {tab === 'APPEARANCE' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">Theme Mode</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose Light, Dark, or automatically match your device appearance.
              </p>
              <div className="grid grid-cols-3 gap-2.5 mt-3">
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
                    onClick={() => onChangeTheme(id)}
                    className={`vvce-pressable flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      theme === id
                        ? 'border-[#0F294A] bg-[#0F294A] text-white dark:border-amber-500 dark:bg-amber-600'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                Install SmartCampus App (PWA)
              </p>
              <PWAInstallButton />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">Notification Preferences</h2>
            {(
              [
                ['timetableChanges', 'Timetable substitutions, room shifts & cancellations'],
                ['events', 'Hackathons, workshops, sports & campus fests'],
                ['announcements', 'Official VVCE circulars & examination notices'],
                ['emailNotifications', 'Email alerts for exam schedules, updates & reminders (uncheck to disable emails)'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between gap-3 text-xs text-slate-700 dark:text-slate-300">
                <span>{label}</span>
                <input
                  type="checkbox"
                  checked={prefs[key]}
                  onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })}
                  className="rounded border-slate-300"
                />
              </label>
            ))}
            <button
              type="button"
              disabled={saving}
              onClick={handleSavePrefs}
              className="vvce-pressable mt-2 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 1B: SCHEDULING HARD RULES (GLOBAL DEFAULTS) */}
      {tab === 'SCHEDULING' && isTopAdmin && (
        <form
          onSubmit={handleSaveSchedulingSettings}
          className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 max-w-2xl space-y-5"
        >
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Global Timetable &amp; Faculty Allocation Rules
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Hard rules enforced across automatic faculty allocation, timetable generation, manual editing, drag-and-drop, and leave substitutions.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Global Default Max Subjects per Faculty
              </label>
              <input
                type="number"
                min={1}
                max={6}
                value={schedSettings.defaultMaxSubjects}
                onChange={(e) =>
                  setSchedSettings((s) => ({
                    ...s,
                    defaultMaxSubjects: Math.max(1, Math.min(6, Number(e.target.value) || 2)),
                  }))
                }
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Default: 2 distinct subjects across all sections, semesters &amp; departments. Can also be customized per faculty member.
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Travel Time Between Buildings (minutes)
              </label>
              <input
                type="number"
                min={0}
                max={60}
                value={schedSettings.buildingTravelTimeMinutes}
                onChange={(e) =>
                  setSchedSettings((s) => ({
                    ...s,
                    buildingTravelTimeMinutes: Math.max(0, Math.min(60, Number(e.target.value) || 0)),
                  }))
                }
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Default: 10 minutes. Prevents back-to-back periods across different campus blocks.
              </p>
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={schedSettings.preferHomeBuilding}
              onChange={(e) => setSchedSettings((s) => ({ ...s, preferHomeBuilding: e.target.checked }))}
              className="mt-0.5 rounded border-slate-300"
            />
            <span>
              <strong className="block text-slate-900 dark:text-white">Prefer Section&apos;s Home Building</strong>
              Prioritize rooms in each department&apos;s home block before spilling over to other buildings.
            </span>
          </label>

          <button
            type="submit"
            disabled={saving}
            className="vvce-pressable px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save Scheduling Rules'}
          </button>
        </form>
      )}

      {/* TAB 2: REPLACEABLE VVCE LOGO & INSTITUTIONAL BRANDING */}
      {tab === 'BRANDING' && isTopAdmin && (
        <form
          onSubmit={handleSaveBranding}
          className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 max-w-2xl space-y-5"
        >
          <div className="flex items-center gap-4">
            <VVCELogo logoUrl={brandForm.logoUrl} size="xl" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Official VVCE Logo Asset
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                The official VVCE Mysuru emblem is active across Login, Splash, Sidebar, Profile, and Notices. Upload a custom PNG/JPG/WebP file (max 350 KB) anytime to update it.
              </p>
              <div className="flex items-center gap-2 mt-3">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                  <Upload className="w-3.5 h-3.5" />
                  Replace Official Logo
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleLogoUpload} className="hidden" />
                </label>
                {brandForm.logoUrl && brandForm.logoUrl !== DEFAULT_VVCE_LOGO && (
                  <button
                    type="button"
                    onClick={() => setBrandForm({ ...brandForm, logoUrl: DEFAULT_VVCE_LOGO })}
                    className="px-3 py-1.5 rounded-lg text-xs text-rose-600 hover:underline cursor-pointer"
                  >
                    Reset to Default VVCE Logo
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Institution Name
              </label>
              <input
                type="text"
                value={brandForm.institutionName}
                onChange={(e) => setBrandForm({ ...brandForm, institutionName: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Platform Title
              </label>
              <input
                type="text"
                value={brandForm.productName}
                onChange={(e) => setBrandForm({ ...brandForm, productName: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Campus City
              </label>
              <input
                type="text"
                value={brandForm.city}
                onChange={(e) => setBrandForm({ ...brandForm, city: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="vvce-pressable px-5 py-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-sm font-semibold cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save Institutional Branding'}
          </button>
        </form>
      )}

      {/* TAB 3: AUDIT LOGS */}
      {tab === 'AUDIT' && isAdmin && renderAuditTable()}

      {/* TAB 4: ABOUT VVCE SMARTCAMPUS */}
      {tab === 'ABOUT' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6 max-w-2xl space-y-4">
          <div className="flex items-center gap-3.5">
            <VVCELogo logoUrl={branding.logoUrl} size="lg" />
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">{branding.productName}</h2>
              <p className="text-xs text-slate-500">
                {branding.institutionName} (VVCE) · Gokulam 3rd Stage, {branding.city} – 570002
              </p>
            </div>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            The unified institutional academic scheduling, timetable automation, faculty workload intelligence,
            campus events, request approval, and AI campus assistant platform for Vidyavardhaka College of Engineering (VVCE), Gokulam 3rd Stage, Mysuru, Karnataka - 570002.
          </p>
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs text-slate-600 dark:text-slate-400">
            <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Institutional Privacy &amp; Data Governance Commitments
            </div>
            <p>• Exact institutional PRNs and faculty identifiers are verified and protected by server-side role-based access controls.</p>
            <p>• Sensitive personal identifiers (such as Aadhaar, bank details, and salary records) are never collected or displayed in campus workflows.</p>
            <p>• Verified student profile updates follow an auditable request and administrative approval lifecycle.</p>
          </div>
        </div>
      )}
    </div>
  );
};
