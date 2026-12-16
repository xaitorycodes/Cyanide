import React from 'react';
import { Ban } from 'lucide-react';

export const SPOTIFY_BLOCKED_NOTE =
  'Big corpos being greedy again: Your application is blocked from accessing the Web API since you do not have a Spotify Premium subscription.';

export const isSpotifyUrl = (url: string) => /(^|\/\/|\.)spotify\.com|^spotify:/i.test(url.trim());

/** Small amber note shown wherever Spotify controls are greyed out. */
export const SpotifyBlockedNote: React.FC<{ className?: string }> = ({ className = '' }) => (
  <p
    role="note"
    className={`flex items-start gap-2 rounded-xl px-3 py-2 bg-amber-400/10 border border-amber-400/25 text-[11px] leading-relaxed text-amber-200 ${className}`}
  >
    <Ban className="w-3.5 h-3.5 mt-0.5 shrink-0" />
    <span>{SPOTIFY_BLOCKED_NOTE}</span>
  </p>
);
