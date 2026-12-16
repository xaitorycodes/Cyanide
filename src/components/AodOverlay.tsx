import React, { useEffect, useState } from 'react';
import { Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { formatDuration } from '../utils/format';
import { ArtworkTile } from './ArtworkTile';

export const AodOverlay: React.FC = () => {
  const {
    aodMode,
    setAodMode,
    currentTrack,
    isPlaying,
    positionSec,
    togglePlayPause,
    nextTrack,
    prevTrack,
    activeAccentColor,
  } = useYuma();

  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!aodMode) return;
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [aodMode]);

  if (!aodMode) return null;

  const hours = now.getHours().toString().padStart(2, '0');
  const mins = now.getMinutes().toString().padStart(2, '0');
  const dateStr = now.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const progressPct = currentTrack
    ? Math.min(100, (positionSec / Math.max(1, currentTrack.durationSec)) * 100)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#03050a] text-white flex flex-col items-center justify-between p-8 sm:p-12 select-none animate-modal-enter"
      role="dialog"
      aria-label="Always-On Display Mode"
    >
      {/* Subtle ambient glow */}
      <div
        className="pointer-events-none absolute inset-0 opacity-20"
        style={{
          background: `radial-gradient(circle at 50% 45%, ${activeAccentColor}55 0%, transparent 58%)`,
        }}
      />

      <div className="relative w-full flex items-center justify-between">
        <span className="text-xs tracking-widest uppercase text-white/35 font-mono-tech">
          Cyanide · Ambient OLED
        </span>
        <button
          type="button"
          onClick={() => setAodMode(false)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-white/70 hover:text-white transition"
        >
          <X className="w-3.5 h-3.5" />
          Exit AOD (Esc)
        </button>
      </div>

      {/* Center Clock + Now Playing */}
      <div className="relative flex flex-col items-center text-center gap-8 max-w-md w-full">
        <div>
          <div className="font-display text-7xl sm:text-8xl font-extralight tracking-tight text-white/90 font-mono-tech">
            {hours}:{mins}
          </div>
          <p className="text-sm text-white/45 mt-2">{dateStr}</p>
        </div>

        {currentTrack && (
          <div className="w-full liquid-glass-subtle rounded-2xl p-4 flex flex-col gap-4">
            <div className="flex items-center gap-4 text-left">
              <ArtworkTile track={currentTrack} size="md" />
              <div className="min-w-0 flex-1">
                <p className="font-display font-semibold text-base text-white truncate">
                  {currentTrack.title}
                </p>
                <p className="text-xs text-white/55 truncate mt-0.5">
                  {currentTrack.artist} · {currentTrack.codecLabel}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${progressPct}%`, backgroundColor: activeAccentColor }}
                />
              </div>
              <div className="flex justify-between text-[11px] text-white/40 font-mono-tech">
                <span>{formatDuration(positionSec)}</span>
                <span>{formatDuration(currentTrack.durationSec)}</span>
              </div>
            </div>

            <div className="flex items-center justify-center gap-5">
              <button
                type="button"
                onClick={prevTrack}
                className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center text-white/75 hover:text-white transition"
                aria-label="Previous track"
              >
                <SkipBack className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={togglePlayPause}
                className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 transition"
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={nextTrack}
                className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center text-white/75 hover:text-white transition"
                aria-label="Next track"
              >
                <SkipForward className="w-5 h-5" />
              </button>
            </div>
          </div>
        )}
      </div>

      <p className="relative text-xs text-white/30">
        Space to play or pause · Ctrl+Left / Ctrl+Right to skip
      </p>
    </div>
  );
};
