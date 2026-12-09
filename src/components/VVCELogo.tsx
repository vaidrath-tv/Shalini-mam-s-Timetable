import React, { useEffect, useState } from 'react';

export const DEFAULT_VVCE_LOGO = '/assets/aistudio/image_8a9db344.png';

interface VVCELogoProps {
  logoUrl?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_MAP = {
  sm: 'w-9 h-9',
  md: 'w-11 h-11',
  lg: 'w-14 h-14',
  xl: 'w-20 h-20',
};

/**
 * Official VVCE Mysuru Institutional Logo component.
 * Displays the official VVCE emblem by default, and supports custom
 * replacement uploads by Admins in Branding Settings.
 */
export const VVCELogo: React.FC<VVCELogoProps> = ({ logoUrl, size = 'md', className = '' }) => {
  const effectiveSrc = logoUrl && logoUrl.trim() ? logoUrl.trim() : DEFAULT_VVCE_LOGO;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [effectiveSrc]);

  if (!imgFailed) {
    return (
      <img
        src={effectiveSrc}
        alt="Vidyavardhaka College of Engineering (VVCE), Mysuru Official Logo"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`${SIZE_MAP[size]} rounded-xl object-contain bg-white p-1 border border-slate-200/90 dark:border-amber-400/40 shadow-xs shrink-0 ${className}`}
      />
    );
  }

  return (
    <div
      title="VVCE Mysuru Institutional Crest"
      className={`${SIZE_MAP[size]} shrink-0 rounded-xl overflow-hidden border border-amber-500/40 ${className}`}
    >
      <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
        <rect width="64" height="64" rx="32" fill="#0F294A" />
        <path
          d="M32 9L52 16V32C52 43.4 43.4 52 32 55.2C20.6 52 12 43.4 12 32V16L32 9Z"
          fill="#163A66"
          stroke="#C88A1E"
          strokeWidth="2.2"
        />
        <path d="M21 23L28 40H31.5L38.5 23H34L29.8 34L25.5 23H21Z" fill="#FFFFFF" />
        <path d="M36 23L43 40H39L34 27.8L36 23Z" fill="#EAB308" />
        <rect x="21.5" y="43" width="21" height="2" rx="1" fill="#C88A1E" />
      </svg>
    </div>
  );
};
