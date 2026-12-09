import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { MapPin } from 'lucide-react';
import type { BrandingConfig } from '../types';
import { VVCELogo } from './VVCELogo';
import { EASE_OUT_EXPO } from './MotionPrimitives';

export const OFFICIAL_VVCE_ADDRESS =
  'P.B. No.206, Kannada Sahithya Parishath Rd, III Stage Gokulam, Mysuru, Karnataka 570017';

const VVCE_CAMPUS_VIDEO_SRC = '/assets/aistudio/gemini_generated_video_06997b63_cccbaf9a.mp4';
const VVCE_CAMPUS_POSTER_SRC = '/src/assets/images/campus_login_hero_1795715625874.jpg';

interface VVCECampusDroneTourProps {
  branding: BrandingConfig;
  variant: 'desktop' | 'mobile';
}

export const VVCECampusDroneTour: React.FC<VVCECampusDroneTourProps> = ({
  branding,
  variant,
}) => {
  const prefersReduced = useReducedMotion();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (prefersReduced) {
      el.pause();
    } else {
      el.play().catch(() => {
        // Ignore browser autoplay rejection; poster/first frame remains visible
      });
    }
  }, [prefersReduced]);

  const renderVideoBackdrop = () => (
    <div className="absolute inset-0 overflow-hidden bg-[#091B33]">
      {!videoFailed ? (
        <video
          ref={videoRef}
          src={VVCE_CAMPUS_VIDEO_SRC}
          poster={VVCE_CAMPUS_POSTER_SRC}
          autoPlay={!prefersReduced}
          loop
          muted
          playsInline
          preload="auto"
          onError={() => setVideoFailed(true)}
          aria-label="Aerial drone tour of Vidyavardhaka College of Engineering (VVCE), Mysuru"
          className="w-full h-full object-cover object-center select-none"
        />
      ) : (
        <div className="w-full h-full bg-gradient-to-br from-[#0F294A] via-[#153661] to-[#08172C]" />
      )}

      {/* Measured institutional navy contrast scrim for crisp WCAG AA legibility over bright sky & facade */}
      <div className="absolute inset-0 bg-gradient-to-t from-[#061326]/92 via-[#0F294A]/52 to-[#08172C]/45" />
      <div className="absolute inset-0 bg-gradient-to-r from-[#061326]/45 via-transparent to-[#061326]/15" />
    </div>
  );

  // =========================================================================
  // MOBILE & TABLET COMPACT CAMPUS VIDEO HERO BANNER
  // =========================================================================
  if (variant === 'mobile') {
    return (
      <div className="relative lg:hidden w-full h-56 sm:h-64 md:h-72 bg-[#0F294A] overflow-hidden shrink-0">
        {renderVideoBackdrop()}

        <div className="relative z-10 h-full max-w-2xl mx-auto px-5 sm:px-8 py-5 flex flex-col justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <VVCELogo logoUrl={branding.logoUrl} size="md" />
            <div className="min-w-0">
              <p className="text-base sm:text-lg font-bold text-white tracking-tight truncate">
                {branding.productName}
              </p>
              <p className="text-xs text-slate-200 truncate">
                {branding.institutionName}, Mysuru
              </p>
            </div>
          </div>

          <div className="max-w-lg">
            <h1 className="text-lg sm:text-xl font-bold text-white leading-snug tracking-tight">
              Official Academic &amp; Campus Portal
            </h1>
            <p className="mt-1.5 inline-flex items-start gap-1.5 text-xs text-slate-200/95 leading-relaxed">
              <MapPin className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
              <span>{OFFICIAL_VVCE_ADDRESS}</span>
            </p>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // DESKTOP LEFT COLUMN — REAL VVCE CAMPUS AERIAL DRONE VIDEO
  // =========================================================================
  return (
    <div className="relative hidden lg:flex lg:col-span-6 xl:col-span-7 flex-col justify-between p-10 xl:p-14 bg-[#0F294A] overflow-hidden">
      {renderVideoBackdrop()}

      {/* Top Institutional Brand Lockup */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: EASE_OUT_EXPO }}
        className="relative z-10 flex items-center gap-3.5 min-w-0"
      >
        <VVCELogo logoUrl={branding.logoUrl} size="lg" />
        <div className="min-w-0">
          <p className="text-lg font-bold text-white tracking-tight truncate">
            {branding.productName}
          </p>
          <p className="text-xs text-slate-200/95 truncate">
            {branding.institutionName} · {branding.city}
          </p>
        </div>
      </motion.div>

      {/* Center Institutional Identity */}
      <div className="relative z-10 max-w-xl my-auto py-8">
        <motion.p
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.06, ease: EASE_OUT_EXPO }}
          className="text-xs font-semibold text-amber-300 tracking-wide"
        >
          Vidyavardhaka College of Engineering (VVCE), Mysuru
        </motion.p>
        <motion.h1
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.1, ease: EASE_OUT_EXPO }}
          className="mt-3 text-3xl xl:text-4xl font-bold text-white leading-tight tracking-tight [text-wrap:balance]"
        >
          Official Digital Campus &amp; Academic Scheduling Platform
        </motion.h1>
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.16, ease: EASE_OUT_EXPO }}
          className="mt-4 text-sm text-slate-200 leading-relaxed max-w-lg"
        >
          Centralized access to department timetables, faculty availability, room bookings, personal calendars, and verified college announcements.
        </motion.p>
      </div>

      {/* Footer — Official VVCE Address */}
      <div className="relative z-10 text-xs text-slate-100/95 flex items-center gap-2 pt-5 border-t border-white/15">
        <MapPin className="w-4 h-4 text-amber-300 shrink-0" />
        <span className="leading-relaxed">{OFFICIAL_VVCE_ADDRESS}</span>
      </div>
    </div>
  );
};
