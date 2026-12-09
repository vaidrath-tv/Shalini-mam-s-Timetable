import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { VVCELogo } from './VVCELogo';
import { EASE_OUT_EXPO } from './MotionPrimitives';

const LOADING_MESSAGES = [
  'Preparing your campus workspace',
  'Syncing academic schedules',
  'Loading campus updates',
];

export const SplashLoader: React.FC<{ logoUrl?: string; productName?: string }> = ({
  logoUrl,
  productName = 'VVCE SmartCampus',
}) => {
  const [msgIndex, setMsgIndex] = useState(0);
  const [progress, setProgress] = useState(28);

  useEffect(() => {
    const t1 = setInterval(() => {
      setMsgIndex((i) => (i + 1) % LOADING_MESSAGES.length);
    }, 450);
    const t2 = setInterval(() => {
      setProgress((p) => (p >= 94 ? 94 : p + 18));
    }, 200);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
    };
  }, []);

  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0B1220] px-6">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.36, ease: EASE_OUT_EXPO }}
        className="flex flex-col items-center max-w-xs w-full text-center"
      >
        <motion.div
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.4, ease: EASE_OUT_EXPO }}
        >
          <VVCELogo logoUrl={logoUrl} size="xl" />
        </motion.div>
        <h1 className="mt-5 text-xl font-bold tracking-tight text-[#0F294A] dark:text-white">
          {productName}
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Vidyavardhaka College of Engineering (VVCE), Mysuru
        </p>

        <div className="mt-6 w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <motion.div
            initial={{ scaleX: 0.15 }}
            animate={{ scaleX: progress / 100 }}
            transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
            style={{ transformOrigin: 'left center' }}
            className="h-full w-full bg-[#0F294A] dark:bg-amber-400"
          />
        </div>

        <div className="mt-3 h-4 overflow-hidden">
          <AnimatePresence mode="wait">
            <motion.p
              key={msgIndex}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              className="text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              {LOADING_MESSAGES[msgIndex]}
            </motion.p>
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
};

export const SkeletonCards: React.FC<{ count?: number }> = ({ count = 4 }) => (
  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
    {Array.from({ length: count }).map((_, i) => (
      <div
        key={i}
        className="vvce-shimmer h-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5"
      >
        <div className="h-3 w-24 rounded bg-slate-200 dark:bg-slate-800" />
        <div className="mt-4 h-7 w-16 rounded bg-slate-200 dark:bg-slate-800" />
        <div className="mt-3 h-2.5 w-32 rounded bg-slate-100 dark:bg-slate-800/70" />
      </div>
    ))}
  </div>
);

export const SkeletonTable: React.FC<{ rows?: number }> = ({ rows = 5 }) => (
  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
    <div className="h-11 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50" />
    {Array.from({ length: rows }).map((_, i) => (
      <div
        key={i}
        className="vvce-shimmer h-12 px-4 flex items-center gap-4 border-b last:border-b-0 border-slate-100 dark:border-slate-800/80"
      >
        <div className="h-3 w-20 rounded bg-slate-200 dark:bg-slate-800" />
        <div className="h-3 flex-1 rounded bg-slate-100 dark:bg-slate-800/70" />
        <div className="h-3 w-24 rounded bg-slate-200 dark:bg-slate-800" />
      </div>
    ))}
  </div>
);
