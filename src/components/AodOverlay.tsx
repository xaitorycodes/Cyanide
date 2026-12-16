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
      className="fixed inset-0 z-50 bg-black text-white flex flex-col items-center justify-between p-8 sm:p-12 select-none animate-backdrop-enter overflow-hidden"
      role="dialog"
      aria-label="Always-On Display"
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        {currentTrack?.artworkUrl && (
          <img
            key={currentTrack.id}
            src={currentTrack.artworkUrl}
            alt=""
            className="animate-ambient-in absolute inset-0 w-full h-full object-cover blur-[120px] saturate-150 opacity-25 scale-125"
          />
        )}
        <div
          className="absolute inset-0 opacity-30"
          style={{
            background: `radial-gradient(circle at 50% 45%, ${activeAccentColor}55 0%, transparent 58%)`,
          }}
        />
        <div className="absolute inset-0 bg-black/40" />
      </div>

      <div className="relative w-full flex items-center justify-end">
        <button
          type="button"
          onClick={() => setAodMode(false)}
          className="btn-ghost !h-9 !text-xs"
        >
          <X className="w-3.5 h-3.5" />
          Exit
        </button>
      </div>

      <div className="relative flex flex-col items-center text-center gap-10 max-w-md w-full">
        <div className="animate-fade-up">
          <div className="font-display text-8xl sm:text-9xl font-extrabold tracking-tighter text-white/90 tabular-nums">
            {hours}:{mins}
          </div>
          <p className="text-base font-semibold text-white/50 mt-2">{dateStr}</p>
        </div>

        {currentTrack && (
          <div className="w-full liquid-glass rounded-3xl p-5 flex flex-col gap-4 animate-card-enter">
            <div className="flex items-center gap-4 text-left">
              <div className={`np-artwork ${isPlaying ? '' : 'is-paused'}`}>
                <ArtworkTile track={currentTrack} size="lg" roundedClass="rounded-2xl" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-display font-extrabold text-xl text-white truncate">
                  {currentTrack.title}
                </p>
                <p className="text-sm font-medium text-white/55 truncate mt-0.5">
                  {currentTrack.artist}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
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
                className="w-14 h-14 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-90 transition"
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                <span className="morph-icon w-6 h-6">
                  <Pause className={`w-6 h-6 fill-current ${isPlaying ? 'morph-in' : 'morph-out'}`} />
                  <Play className={`w-6 h-6 fill-current ml-0.5 ${isPlaying ? 'morph-out' : 'morph-in'}`} />
                </span>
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

      <p className="relative text-xs font-medium text-white/30">
        Space to play/pause · Ctrl+← / Ctrl+→ to skip · Esc to exit
      </p>
    </div>
  );
};
