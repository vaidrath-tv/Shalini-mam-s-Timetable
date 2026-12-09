import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  BookOpen,
  Building2,
  Calendar,
  Command,
  Compass,
  GraduationCap,
  Search,
  Users,
  X,
} from 'lucide-react';
import type { NavSection } from '../types';
import { apiFetch } from '../lib/api';
import { EASE_OUT_EXPO } from './MotionPrimitives';

export interface PaletteNavItem {
  id: NavSection;
  label: string;
  group: string;
}

interface CommandSearchHit {
  type: string;
  id: number | string;
  title: string;
  subtitle: string;
  targetView: NavSection;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  navItems: PaletteNavItem[];
  allowedNavIds: Set<NavSection>;
  onNavigate: (sec: NavSection) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  navItems,
  allowedNavIds,
  onNavigate,
}) => {
  const [query, setQuery] = useState('');
  const [remoteHits, setRemoteHits] = useState<CommandSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setRemoteHits([]);
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemoteHits([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ results: CommandSearchHit[] }>(
          `/api/command-search?q=${encodeURIComponent(trimmed)}`
        );
        setRemoteHits((res.results || []).filter((r) => allowedNavIds.has(r.targetView)));
      } catch {
        setRemoteHits([]);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query, open, allowedNavIds]);

  const pageHits = useMemo<CommandSearchHit[]>(() => {
    const q = query.trim().toLowerCase();
    return navItems
      .filter((n) => !q || n.label.toLowerCase().includes(q) || n.group.toLowerCase().includes(q))
      .slice(0, q ? 6 : 8)
      .map((n) => ({
        type: 'PAGE',
        id: `page-${n.id}`,
        title: n.label,
        subtitle: n.group,
        targetView: n.id,
      }));
  }, [navItems, query]);

  const combined = useMemo(() => [...pageHits, ...remoteHits], [pageHits, remoteHits]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [combined.length, query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIdx((i) => (combined.length > 0 ? (i + 1) % combined.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIdx((i) => (combined.length > 0 ? (i - 1 + combined.length) % combined.length : 0));
      } else if (e.key === 'Enter' && combined[selectedIdx]) {
        e.preventDefault();
        onNavigate(combined[selectedIdx].targetView);
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, combined, selectedIdx, onNavigate, onClose]);

  const renderIcon = (type: string) => {
    switch (type) {
      case 'FACULTY':
        return <Users className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />;
      case 'STUDENT':
        return <GraduationCap className="w-4 h-4 text-sky-600 dark:text-sky-400" />;
      case 'SUBJECT':
        return <BookOpen className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />;
      case 'ROOM':
        return <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
      case 'EVENT':
        return <Calendar className="w-4 h-4 text-amber-600 dark:text-amber-400" />;
      default:
        return <Compass className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] px-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]"
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Global Command Search"
            initial={{ opacity: 0, scale: 0.96, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -6 }}
            transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
            className="relative z-10 w-full max-w-xl rounded-2xl bg-white dark:bg-[#111C2E] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search pages, faculty, students, subjects, rooms, sections..."
                className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-700 text-slate-500">
                ESC
              </kbd>
            </div>

            <div className="max-h-[58vh] overflow-y-auto p-2 space-y-1">
              {loading && (
                <div className="px-3 py-2 text-xs text-slate-500">Searching VVCE SmartCampus records...</div>
              )}
              {!loading && combined.length === 0 && (
                <div className="px-4 py-8 text-center text-xs text-slate-500">
                  No matching pages, faculty, students, rooms, or subjects found for &ldquo;{query}&rdquo;.
                </div>
              )}
              {combined.map((item, idx) => {
                const selected = idx === selectedIdx;
                return (
                  <button
                    key={`${item.type}-${item.id}`}
                    type="button"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => {
                      onNavigate(item.targetView);
                      onClose();
                    }}
                    className={`no-lift w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800/80 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          selected
                            ? 'bg-white/15 dark:bg-slate-950/15'
                            : 'bg-slate-100 dark:bg-slate-800'
                        }`}
                      >
                        {renderIcon(item.type)}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{item.title}</div>
                        <div
                          className={`text-[11px] truncate ${
                            selected ? 'text-white/80 dark:text-slate-950/75' : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {item.type} · {item.subtitle}
                        </div>
                      </div>
                    </div>
                    <ArrowRight
                      className={`w-3.5 h-3.5 shrink-0 ${
                        selected ? 'opacity-100' : 'opacity-30'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 flex items-center justify-between text-[11px] text-slate-500">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <Command className="w-3 h-3" /> Quick Jump
                </span>
                <span>↑↓ Navigate</span>
                <span>↵ Open</span>
              </div>
              <span className="tabular-nums">{combined.length} result{combined.length === 1 ? '' : 's'}</span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
