import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertTriangle, Check, CheckCircle2, Info, Loader2, X } from 'lucide-react';

export const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const PAGE_TRANSITION = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.18, ease: EASE_OUT_EXPO },
};

/**
 * Smooth tabular count-up animation for dashboard metrics & counters.
 * Respects prefers-reduced-motion and renders immediately with tabular-nums.
 */
export const AnimatedNumber: React.FC<{
  value: number;
  suffix?: string;
  prefix?: string;
  decimals?: number;
  durationMs?: number;
  className?: string;
}> = ({ value, suffix = '', prefix = '', decimals = 0, durationMs = 520, className = '' }) => {
  const prefersReduced = useReducedMotion();
  const [display, setDisplay] = useState(prefersReduced ? value : 0);
  const prevRef = useRef(prefersReduced ? value : 0);

  useEffect(() => {
    if (prefersReduced || !Number.isFinite(value)) {
      setDisplay(value);
      prevRef.current = value;
      return;
    }

    const from = prevRef.current;
    const to = value;
    if (from === to) return;

    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 4);
      const current = from + (to - from) * eased;
      setDisplay(current);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setDisplay(to);
        prevRef.current = to;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value, durationMs, prefersReduced]);

  const formatted =
    decimals > 0 ? display.toFixed(decimals) : Math.round(display).toLocaleString('en-IN');

  return (
    <span className={`tabular-nums ${className}`}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
};

/**
 * Staggered grid wrapper for dashboard KPI cards, quick actions, and event cards.
 */
export const StaggerGrid: React.FC<{
  children: React.ReactNode;
  className?: string;
  staggerDelay?: number;
}> = ({ children, className = '', staggerDelay = 0.04 }) => (
  <motion.div
    initial="hidden"
    animate="visible"
    variants={{
      hidden: {},
      visible: {
        transition: {
          staggerChildren: staggerDelay,
        },
      },
    }}
    className={className}
  >
    {children}
  </motion.div>
);

/**
 * Interactive card item inside a StaggerGrid (or standalone) with crisp compositor-only lift.
 */
export const MotionCard: React.FC<{
  children: React.ReactNode;
  className?: string;
  interactive?: boolean;
  onClick?: () => void;
}> = ({ children, className = '', interactive = false, onClick }) => (
  <motion.div
    variants={{
      hidden: { opacity: 0, y: 10 },
      visible: {
        opacity: 1,
        y: 0,
        transition: { duration: 0.2, ease: EASE_OUT_EXPO },
      },
    }}
    whileHover={interactive ? { y: -2, transition: { duration: 0.15, ease: EASE_OUT_EXPO } } : undefined}
    whileTap={interactive ? { scale: 0.985 } : undefined}
    onClick={onClick}
    className={className}
  >
    {children}
  </motion.div>
);

/**
 * Subtle fade-and-slide wrapper for section panels and cards.
 */
export const FadeSlideIn: React.FC<{
  children: React.ReactNode;
  delay?: number;
  className?: string;
}> = ({ children, delay = 0, className = '' }) => (
  <motion.div
    initial={{ opacity: 0, y: 8 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.2, delay, ease: EASE_OUT_EXPO }}
    className={className}
  >
    {children}
  </motion.div>
);

/**
 * Async-aware PressableButton: shows inline spinner while pending, crisp animated checkmark on completion.
 */
export interface PressableButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'gold';
  loading?: boolean;
  success?: boolean;
  loadingLabel?: string;
  successLabel?: string;
}

export const PressableButton: React.FC<PressableButtonProps> = ({
  variant = 'primary',
  loading = false,
  success = false,
  loadingLabel,
  successLabel,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}) => {
  const variantClasses: Record<string, string> = {
    primary:
      'vvce-primary-btn bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 font-semibold',
    gold:
      'vvce-primary-btn bg-[#C88A1E] hover:bg-[#b27816] text-white font-semibold',
    secondary:
      'border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111C2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium',
    danger:
      'bg-rose-600 hover:bg-rose-700 text-white font-semibold',
    ghost:
      'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium',
  };

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-xs transition-all cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${variantClasses[variant]} ${className}`}
      {...rest}
    >
      <AnimatePresence mode="wait" initial={false}>
        {loading ? (
          <motion.span
            key="loading"
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            transition={{ duration: 0.14 }}
            className="inline-flex items-center gap-1.5"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{loadingLabel || children}</span>
          </motion.span>
        ) : success ? (
          <motion.span
            key="success"
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className="inline-flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{successLabel || 'Done'}</span>
          </motion.span>
        ) : (
          <motion.span
            key="idle"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="inline-flex items-center gap-1.5"
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );
};

/**
 * AnimatedModal: backdrop fade + modal scale (0.96 -> 1) + Escape close + exit animation.
 */
export const AnimatedModal: React.FC<{
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, maxWidthClass = 'max-w-lg', children }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]"
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
            className={`relative z-10 w-full ${maxWidthClass} max-h-[90vh] flex flex-col rounded-xl bg-white dark:bg-[#111C2E] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden`}
          >
            {title && (
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <div className="text-base font-bold text-slate-900 dark:text-white">{title}</div>
                  {subtitle && <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</div>}
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close modal"
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="overflow-y-auto p-5">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

/**
 * AnimatedTabs: sliding active tab highlight using motion layoutId.
 */
export interface TabOption<T extends string> {
  id: T;
  label: string;
  badge?: number | string;
  icon?: React.ComponentType<{ className?: string }>;
}

export function AnimatedTabs<T extends string>({
  tabs,
  active,
  onChange,
  layoutId,
  variant = 'pill',
  className = '',
}: {
  tabs: TabOption<T>[];
  active: T;
  onChange: (id: T) => void;
  layoutId: string;
  variant?: 'pill' | 'underline';
  className?: string;
}) {
  if (variant === 'underline') {
    return (
      <div
        role="tablist"
        className={`flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 overflow-x-auto ${className}`}
      >
        {tabs.map((tab) => {
          const isActive = tab.id === active;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              type="button"
              onClick={() => onChange(tab.id)}
              className={`no-lift relative px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                isActive
                  ? 'text-[#0F294A] dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge !== 0 && (
                <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                  {tab.badge}
                </span>
              )}
              {isActive && (
                <motion.span
                  layoutId={layoutId}
                  transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                  className="absolute left-0 right-0 bottom-0 h-0.5 bg-[#0F294A] dark:bg-amber-400 rounded-full"
                />
              )}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      className={`inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 ${className}`}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        const Icon = tab.icon;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`no-lift relative px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              isActive
                ? 'text-white dark:text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId={layoutId}
                transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                className="absolute inset-0 rounded-lg bg-[#0F294A] dark:bg-amber-500 shadow-xs"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge !== 0 && (
                <span
                  className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded ${
                    isActive
                      ? 'bg-white/20 text-white dark:bg-slate-950/20 dark:text-slate-950'
                      : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Collapse: smooth height & opacity expand/collapse for expandable detail sections.
 */
export const Collapse: React.FC<{
  open: boolean;
  children: React.ReactNode;
  className?: string;
}> = ({ open, children, className = '' }) => (
  <AnimatePresence initial={false}>
    {open && (
      <motion.div
        initial={{ height: 0, opacity: 0 }}
        animate={{ height: 'auto', opacity: 1 }}
        exit={{ height: 0, opacity: 0 }}
        transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
        className={`overflow-hidden ${className}`}
      >
        {children}
      </motion.div>
    )}
  </AnimatePresence>
);

/**
 * Stacked Top-Right Toast Notification System
 */
export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: 'success' | 'error' | 'info';
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const useToast = (): ToastContextValue => {
  const ctx = useContext(ToastContext);
  if (ctx) return ctx;
  return {
    pushToast: () => {},
    success: () => {},
    error: () => {},
    info: () => {},
  };
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (t: Omit<ToastItem, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...t, id }]);
      setTimeout(() => dismiss(id), 4200);
    },
    [dismiss]
  );

  const success = useCallback(
    (title: string, description?: string) => pushToast({ title, description, tone: 'success' }),
    [pushToast]
  );
  const error = useCallback(
    (title: string, description?: string) => pushToast({ title, description, tone: 'error' }),
    [pushToast]
  );
  const info = useCallback(
    (title: string, description?: string) => pushToast({ title, description, tone: 'info' }),
    [pushToast]
  );

  return (
    <ToastContext.Provider value={{ pushToast, success, error, info }}>
      {children}
      <div
        aria-live="polite"
        className="no-print fixed top-4 right-4 z-[60] flex flex-col gap-2 w-[min(360px,calc(100vw-2rem))] pointer-events-none"
      >
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, x: 32, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24, scale: 0.96 }}
              transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
              className={`pointer-events-auto rounded-xl border px-4 py-3 shadow-lg backdrop-blur bg-white/95 dark:bg-[#111C2E]/95 flex items-start gap-2.5 ${
                t.tone === 'success'
                  ? 'border-emerald-300 dark:border-emerald-800'
                  : t.tone === 'error'
                  ? 'border-rose-300 dark:border-rose-800'
                  : 'border-slate-200 dark:border-slate-700'
              }`}
            >
              {t.tone === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : t.tone === 'error' ? (
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-4 h-4 text-[#0F294A] dark:text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900 dark:text-white">{t.title}</div>
                {t.description && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                    {t.description}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
};
