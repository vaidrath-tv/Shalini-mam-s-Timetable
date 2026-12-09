import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Briefcase,
  Check,
  Copy,
  Eye,
  EyeOff,
  GraduationCap,
  IdCard,
  KeyRound,
  Lock,
  Mail,
  Shield,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { AuthUser, BrandingConfig, LoginPortal } from '../types';
import { apiFetch } from '../lib/api';
import { isGoogleAuthConfigured, signInWithGoogleIdentity } from '../lib/firebase';
import {
  checkStrongPassword,
  generateStrongPassword,
  PRINCIPAL_EMAIL,
} from '../lib/passwordPolicy';
import { VVCECampusDroneTour } from './VVCECampusDroneTour';
import { EASE_OUT_EXPO } from './MotionPrimitives';

interface LoginViewProps {
  branding: BrandingConfig;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTINUOUS_ID_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;

const ROLE_PORTALS: Array<{
  id: LoginPortal;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  identifierLabel: string;
  identifierPlaceholder: string;
  helperText: string;
  ctaLabel: string;
  allowEmail: boolean;
}> = [
  {
    id: 'STUDENT_CR',
    label: 'Student / CR',
    shortLabel: 'Student',
    icon: GraduationCap,
    identifierLabel: 'PRN / USN or College Email',
    identifierPlaceholder: 'PRN / USN or prn@vvce.ac.in',
    helperText:
      'Sign in with your PRN / USN or @vvce.ac.in college email. First-time default password is your DOB (DDMMYYYY).',
    ctaLabel: 'Sign In as Student / CR',
    allowEmail: true,
  },
  {
    id: 'FACULTY',
    label: 'Faculty',
    shortLabel: 'Faculty',
    icon: Briefcase,
    identifierLabel: 'Employee ID or College Email',
    identifierPlaceholder: 'Employee ID or id@vvce.ac.in',
    helperText:
      'Sign in with your VVCE Employee ID or @vvce.ac.in college email to manage classes, mentoring, and event claims.',
    ctaLabel: 'Sign In as Faculty',
    allowEmail: true,
  },
  {
    id: 'NON_FACULTY',
    label: 'Non-Faculty',
    shortLabel: 'Staff',
    icon: UserCheck,
    identifierLabel: 'Employee ID or College Email',
    identifierPlaceholder: 'Employee ID or id@vvce.ac.in',
    helperText:
      'For lab assistants and office staff — sign in with Employee ID or @vvce.ac.in email for profile, notices, calendar, and requests.',
    ctaLabel: 'Sign In as Non-Faculty',
    allowEmail: true,
  },
  {
    id: 'ADMIN',
    label: 'Admin',
    shortLabel: 'Admin',
    icon: Shield,
    identifierLabel: 'Admin Email (@vvce.ac.in) or Employee ID',
    identifierPlaceholder: 'principal@vvce.ac.in or Employee ID',
    helperText:
      'Authorized VVCE administration, HODs, Deans, and Principal — user onboarding, scheduling, rooms, and oversight.',
    ctaLabel: 'Sign In as Administrator',
    allowEmail: true,
  },
];

function validateLoginIdentifier(raw: string): { value?: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      error: 'Enter your VVCE PRN / Employee ID or @vvce.ac.in college email.',
    };
  }

  if (trimmed.includes('@')) {
    if (!EMAIL_PATTERN.test(trimmed)) {
      return { error: 'Enter a valid @vvce.ac.in college email address.' };
    }
    return { value: trimmed.toLowerCase() };
  }

  const compact = trimmed.replace(/\s+/g, '');
  if (!CONTINUOUS_ID_PATTERN.test(compact)) {
    return {
      error: 'Enter a valid VVCE PRN / Employee ID or @vvce.ac.in college email.',
    };
  }

  return { value: compact };
}

export const LoginView: React.FC<LoginViewProps> = ({ branding, onAuthenticated }) => {
  const [selectedPortal, setSelectedPortal] = useState<LoginPortal>('STUDENT_CR');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberSession, setRememberSession] = useState(true);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Forgot password modal state
  const [showReset, setShowReset] = useState(false);
  const [resetId, setResetId] = useState('');
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [resetErr, setResetErr] = useState<string | null>(null);
  const [resetLoading, setResetLoading] = useState(false);

  // First-time Principal setup (only shown when PRINCIPAL_INITIAL_PASSWORD is not set in env and Principal has no password yet)
  const [needsPrincipalSetup, setNeedsPrincipalSetup] = useState(false);
  const [showPrincipalSetup, setShowPrincipalSetup] = useState(false);
  const [setupPass, setSetupPass] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupShowPass, setSetupShowPass] = useState(false);
  const [setupCopied, setSetupCopied] = useState(false);
  const [setupSaving, setSetupSaving] = useState(false);
  const [setupErr, setSetupErr] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    apiFetch<{ needsInitialSetup: boolean }>('/api/auth/principal-status')
      .then((res) => {
        if (mounted && res?.needsInitialSetup) {
          setNeedsPrincipalSetup(true);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const activePortal = ROLE_PORTALS.find((p) => p.id === selectedPortal) || ROLE_PORTALS[0];
  const setupStrength = checkStrongPassword(setupPass);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const validated = validateLoginIdentifier(identifier);
    if (validated.error || !validated.value) {
      setError(validated.error || 'Enter your institutional login identifier.');
      return;
    }

    if (!password) {
      setError('Enter your password to continue.');
      return;
    }

    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier: validated.value,
          password,
          portal: selectedPortal,
          rememberSession,
        }),
      });
      onAuthenticated(data.token, data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Verify your credentials and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    if (!isGoogleAuthConfigured) {
      setError('Google Sign-In is currently unavailable. Please sign in with your institutional credentials.');
      return;
    }

    setGoogleLoading(true);
    try {
      const { idToken } = await signInWithGoogleIdentity();
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken, portal: selectedPortal }),
      });
      onAuthenticated(data.token, data.user);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      if (rawMsg.includes('popup-closed-by-user')) {
        setError('Google Sign-In window was closed before completion.');
      } else if (rawMsg.includes('unauthorized-domain') || rawMsg.includes('operation-not-allowed')) {
        setError('Google Sign-In is not enabled for this domain. Sign in with your institutional credentials.');
      } else {
        setError(rawMsg || 'Google Sign-In could not be completed. Please try again.');
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handlePasswordResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetErr(null);
    setResetMsg(null);

    const trimmed = resetId.trim();
    if (!trimmed) {
      setResetErr('Enter your PRN / USN, Employee ID, or @vvce.ac.in college email.');
      return;
    }
    if (!trimmed.includes('@') && /\s/.test(trimmed)) {
      setResetErr('Enter your PRN or Employee ID without spaces.');
      return;
    }

    setResetLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier: trimmed }),
      });
      setResetMsg(res.message || 'If the account exists, an email has been sent.');
    } catch (err) {
      setResetErr(err instanceof Error ? err.message : 'Unable to process password reset request.');
    } finally {
      setResetLoading(false);
    }
  };

  const handlePrincipalInitialSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setSetupErr(null);
    if (!setupStrength.valid) {
      setSetupErr(setupStrength.error || 'Choose a strong password.');
      return;
    }
    if (setupPass !== setupConfirm) {
      setSetupErr('Password and confirmation do not match.');
      return;
    }
    setSetupSaving(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/principal-setup', {
        method: 'POST',
        body: JSON.stringify({ password: setupPass }),
      });
      setNeedsPrincipalSetup(false);
      setShowPrincipalSetup(false);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setSetupErr(err instanceof Error ? err.message : 'Unable to initialize Principal account.');
    } finally {
      setSetupSaving(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-white dark:bg-[#0B1220] flex flex-col lg:grid lg:grid-cols-12 overflow-x-hidden">
      {/* Mobile / Tablet Compact Campus Video Banner */}
      <VVCECampusDroneTour branding={branding} variant="mobile" />

      {/* Desktop Left Panel — VVCE Campus Aerial Video Hero */}
      <VVCECampusDroneTour branding={branding} variant="desktop" />

      {/* Right Panel — Institutional Sign In */}
      <main className="flex-1 lg:col-span-6 xl:col-span-5 flex items-center justify-center px-6 sm:px-10 py-10 bg-white dark:bg-[#0B1220]">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
          className="w-full max-w-[440px] mx-auto"
        >
          <div>
            <h1 className="text-2xl sm:text-[26px] font-bold text-slate-900 dark:text-white tracking-tight">
              Institutional Sign In
            </h1>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              Select your VVCE role category and sign in with your PRN / Employee ID or @vvce.ac.in college email.
            </p>
          </div>

          {/* 4-Role Animated Category Selector (Server-Verified on Sign-In) */}
          <div className="mt-5">
            <div
              role="tablist"
              aria-label="Select login role category"
              className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100/95 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-800"
            >
              {ROLE_PORTALS.map((portal) => {
                const Icon = portal.icon;
                const isSelected = selectedPortal === portal.id;
                return (
                  <button
                    key={portal.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => {
                      setSelectedPortal(portal.id);
                      setError(null);
                    }}
                    className={`no-lift relative min-h-[40px] px-1.5 py-2 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1 ${
                      isSelected
                        ? 'text-white dark:text-slate-950'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="vvce-login-role"
                        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                        className="absolute inset-0 rounded-lg bg-[#0F294A] dark:bg-amber-500 shadow-xs"
                      />
                    )}
                    <Icon className="relative z-10 w-3.5 h-3.5 shrink-0" />
                    <span className="relative z-10 truncate">{portal.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            <AnimatePresence mode="wait">
              <motion.p
                key={activePortal.id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
                className="mt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed min-h-[32px]"
              >
                {activePortal.helperText}
              </motion.p>
            </AnimatePresence>
          </div>

          {/* Institutional Google Sign-In (@vvce.ac.in accounts only) */}
          {isGoogleAuthConfigured && (
            <>
              <div className="mt-3.5">
                <button
                  type="button"
                  disabled={googleLoading || loading}
                  onClick={handleGoogleSignIn}
                  className="w-full min-h-[42px] flex items-center justify-center gap-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111C2E] px-4 py-2 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/90 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  <span>{googleLoading ? 'Signing in with Google...' : `Continue with VVCE Google (${activePortal.shortLabel})`}</span>
                </button>
              </div>

              <div className="my-3.5 flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
                <span>or sign in with credentials</span>
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
              </div>
            </>
          )}

          {/* Adaptive Institutional Credentials Form */}
          <form onSubmit={handleSubmit} className={`${isGoogleAuthConfigured ? '' : 'mt-4 '}space-y-3.5`}>
            <div>
              <label
                htmlFor="vvce-login-identifier"
                className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
              >
                {activePortal.identifierLabel}
              </label>
              <div className="relative">
                {identifier.includes('@') || selectedPortal === 'ADMIN' ? (
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                ) : (
                  <IdCard className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                )}
                <input
                  id="vvce-login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={activePortal.identifierPlaceholder}
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] pl-10 pr-3.5 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0F294A] dark:focus:ring-amber-400 transition-shadow"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="vvce-login-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setShowReset(true);
                    setResetId(identifier.trim());
                    setResetErr(null);
                    setResetMsg(null);
                  }}
                  className="no-lift text-xs font-medium text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="vvce-login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] pl-10 pr-11 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0F294A] dark:focus:ring-amber-400 transition-shadow"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="no-lift absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberSession}
                  onChange={(e) => setRememberSession(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-[#0F294A] focus:ring-[#0F294A]"
                />
                Keep session active on this device
              </label>
            </div>

            <AnimatePresence>
              {error && (
                <motion.div
                  key={error}
                  initial={{ opacity: 0, y: -4, x: -4 }}
                  animate={{ opacity: 1, y: 0, x: [0, -5, 4, -2, 0] }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.24 }}
                  role="alert"
                  className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
                >
                  {error}
                </motion.div>
              )}
            </AnimatePresence>

            <motion.button
              type="submit"
              disabled={loading || googleLoading}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.985 }}
              transition={{ duration: 0.14 }}
              className="vvce-primary-btn w-full min-h-[44px] rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 font-semibold py-2.5 px-4 text-sm shadow-sm hover:shadow-md transition-colors cursor-pointer disabled:opacity-60"
            >
              {loading ? 'Verifying Credentials...' : activePortal.ctaLabel}
            </motion.button>
          </form>

          {/* One-Time First-Run Principal Setup (only when PRINCIPAL_INITIAL_PASSWORD is not set in env) */}
          {needsPrincipalSetup && (
            <div className="mt-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-amber-950 dark:text-amber-200">
                    First-Time Principal Account Setup
                  </p>
                  <p className="mt-0.5 text-amber-900/90 dark:text-amber-300/90 leading-relaxed">
                    Set the initial password for <span className="font-mono">{PRINCIPAL_EMAIL}</span> (or configure <span className="font-mono">PRINCIPAL_INITIAL_PASSWORD</span> in your server environment).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowPrincipalSetup(true);
                  setSetupPass('');
                  setSetupConfirm('');
                  setSetupErr(null);
                  setSetupCopied(false);
                }}
                className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 font-semibold cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5" />
                Set Principal Password
              </button>
            </div>
          )}

          {/* Official Institutional Access Notice */}
          <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 flex items-start gap-2.5 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Restricted to verified students, faculty, non-faculty staff, and administrators of Vidyavardhaka College of Engineering (VVCE), Mysuru. Only official @vvce.ac.in accounts and registered PRN / Employee IDs are permitted.
            </p>
          </div>
        </motion.div>
      </main>

      {/* Self-Service Forgot Password Modal (Emails a temporary strong password to @vvce.ac.in) */}
      <AnimatePresence>
        {showReset && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="vvce-reset-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl"
            >
              <div className="flex items-center gap-2.5">
                <KeyRound className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                <h3 id="vvce-reset-title" className="text-base font-bold text-slate-900 dark:text-white">
                  Forgot Password
                </h3>
              </div>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Enter your PRN / USN, Employee ID, or @vvce.ac.in college email. A temporary strong password will be emailed to your institutional address and you will be prompted to set a new password at login.
              </p>

              <form onSubmit={handlePasswordResetRequest} className="mt-4 space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    PRN / Employee ID / College Email (@vvce.ac.in)
                  </label>
                  <input
                    type="text"
                    required
                    value={resetId}
                    onChange={(e) => setResetId(e.target.value)}
                    placeholder="PRN, Employee ID, or name@vvce.ac.in"
                    spellCheck={false}
                    autoCapitalize="none"
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                {resetMsg && (
                  <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
                    {resetMsg}
                  </div>
                )}
                {resetErr && (
                  <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                    {resetErr}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowReset(false);
                      setResetErr(null);
                      setResetMsg(null);
                    }}
                    className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={resetLoading}
                    className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {resetLoading ? 'Sending...' : 'Send Temporary Password'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* One-Time Principal Initial Setup Modal */}
      <AnimatePresence>
        {showPrincipalSetup && needsPrincipalSetup && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="vvce-principal-setup-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-6 shadow-2xl"
            >
              <div className="flex items-center gap-2.5">
                <Shield className="w-5 h-5 text-[#0F294A] dark:text-amber-400" />
                <h3 id="vvce-principal-setup-title" className="text-base font-bold text-slate-900 dark:text-white">
                  Initialize Permanent Super Admin
                </h3>
              </div>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Account: <strong className="font-mono text-slate-900 dark:text-white">{PRINCIPAL_EMAIL}</strong> (Principal, VVCE). This one-time setup locks permanently once completed.
              </p>

              <form onSubmit={handlePrincipalInitialSetup} className="mt-4 space-y-3.5">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      New Strong Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const pwd = generateStrongPassword(12);
                        setSetupPass(pwd);
                        setSetupConfirm(pwd);
                        setSetupShowPass(true);
                        setSetupCopied(false);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      Generate strong password
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={setupShowPass ? 'text' : 'password'}
                      required
                      value={setupPass}
                      onChange={(e) => setSetupPass(e.target.value)}
                      autoComplete="new-password"
                      placeholder="At least 8 chars with A-Z, a-z, 0-9, symbol"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] pl-3 pr-16 py-2 text-sm text-slate-900 dark:text-white font-mono"
                    />
                    <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                      {setupPass && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(setupPass);
                            setSetupCopied(true);
                          }}
                          className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          title="Copy password"
                        >
                          {setupCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSetupShowPass((v) => !v)}
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {setupShowPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
                    {[
                      ['8+ characters', setupStrength.checks.length],
                      ['Uppercase (A-Z)', setupStrength.checks.upper],
                      ['Lowercase (a-z)', setupStrength.checks.lower],
                      ['Number (0-9)', setupStrength.checks.number],
                      ['Symbol (@#$!)', setupStrength.checks.symbol],
                    ].map(([label, ok]) => (
                      <span
                        key={String(label)}
                        className={ok ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-400'}
                      >
                        {ok ? '✓' : '○'} {label}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Confirm Password
                  </label>
                  <input
                    type={setupShowPass ? 'text' : 'password'}
                    required
                    value={setupConfirm}
                    onChange={(e) => setSetupConfirm(e.target.value)}
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1220] px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
                  />
                </div>

                {setupErr && (
                  <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                    {setupErr}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowPrincipalSetup(false)}
                    className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={setupSaving || !setupStrength.valid}
                    className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-600 dark:hover:bg-amber-500 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {setupSaving ? 'Setting Password...' : 'Initialize & Sign In'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

