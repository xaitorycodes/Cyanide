import React from 'react';

interface IconProps {
  className?: string;
}

/** Official Spotify 3-wave circular mark */
export const SpotifyLogo: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="12" fill="#1DB954" />
    <path
      fill="#000000"
      d="M17.34 16.92a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.55-1.15a.75.75 0 0 1-.33-1.46c4.57-1.04 8.5-.6 11.66 1.33a.75.75 0 0 1 .25 1.03zm1.47-3.27a.94.94 0 0 1-1.29.31c-3.23-1.99-8.15-2.56-11.97-1.4a.94.94 0 1 1-.54-1.8c4.36-1.32 9.79-.68 13.49 1.6a.94.94 0 0 1 .31 1.29zm.13-3.41c-3.87-2.3-10.26-2.51-13.96-1.39a1.12 1.12 0 1 1-.65-2.15c4.25-1.29 11.31-1.04 15.76 1.6a1.12 1.12 0 0 1-1.15 1.94z"
    />
  </svg>
);

/** Official YouTube rounded play mark */
export const YouTubeLogo: React.FC<IconProps> = ({ className = 'w-5 h-4' }) => (
  <svg viewBox="0 0 28 20" className={className} aria-hidden="true">
    <path
      fill="#FF0000"
      d="M27.42 3.12a3.52 3.52 0 0 0-2.48-2.49C22.75 0 14 0 14 0S5.25 0 3.06.63A3.52 3.52 0 0 0 .58 3.12C0 5.32 0 10 0 10s0 4.68.58 6.88a3.52 3.52 0 0 0 2.48 2.49C5.25 20 14 20 14 20s8.75 0 10.94-.63a3.52 3.52 0 0 0 2.48-2.49C28 14.68 28 10 28 10s0-4.68-.58-6.88z"
    />
    <path fill="#FFFFFF" d="M11.2 14.29 18.48 10 11.2 5.71v8.58z" />
  </svg>
);

/** Official YouTube Music circular mark */
export const YouTubeMusicLogo: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="12" fill="#FF0000" />
    <circle cx="12" cy="12" r="7.5" fill="none" stroke="#FFFFFF" strokeWidth="1.35" />
    <path fill="#FFFFFF" d="M10.2 15.3 15.6 12l-5.4-3.3v6.6z" />
  </svg>
);

/** Official Discord Clyde mark */
export const DiscordLogo: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.45.87-.61 1.25a18.27 18.27 0 0 0-5.49 0 12.64 12.64 0 0 0-.62-1.25.08.08 0 0 0-.08-.04A19.74 19.74 0 0 0 3.67 4.37a.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.06 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.22-2a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.9.08.08 0 0 1-.01-.13c.13-.09.25-.19.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01c.12.1.25.2.37.29a.08.08 0 0 1-.01.13c-.6.35-1.22.65-1.87.9a.08.08 0 0 0-.04.11c.36.7.77 1.37 1.22 2a.08.08 0 0 0 .08.03 19.84 19.84 0 0 0 6-3.03.08.08 0 0 0 .03-.06c.5-5.18-.84-9.68-3.55-13.66a.06.06 0 0 0-.03-.03zM8.02 15.33c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.96 2.42-2.16 2.42zm7.97 0c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.95 2.42-2.16 2.42z"
    />
  </svg>
);
