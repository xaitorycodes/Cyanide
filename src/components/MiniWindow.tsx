import React from 'react';
import { Maximize2, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { formatDuration } from '../utils/format';

/**
 * Compact always-on-top player. On desktop the main process shrinks the
 * window to fit this view; in a browser it simply fills the tab.
 */
export const MiniWindow: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    positionSec,
    activeAccentColor,
    activeSecondaryColor,
    togglePlayPause,
    nextTrack,
    prevTrack,
    seekTo,
    setMiniWindowMode,
  } = useYuma();

  const duration = currentTrack?.durationSec || 0;
  const progress = duration > 0 ? Math.min(1, positionSec / duration) : 0;

  return (
    <div className="mini-window win-drag h-screen w-screen overflow-hidden relative text-white select-none bg-black">
      {/* Blurred artwork backdrop */}
      {currentTrack?.artworkUrl ? (
        <img
          src={currentTrack.artworkUrl}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover scale-150 blur-2xl opacity-60 animate-artwork-drift"
        />
      ) : (
        <div
          className="absolute inset-0 opacity-60"
          style={{ background: `linear-gradient(135deg, ${activeAccentColor}, ${activeSecondaryColor})` }}
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/45 to-black/70" />

      <div className="relative h-full flex items-center gap-3 px-3">
        <div className="relative shrink-0 w-[88px] h-[88px] rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/15">
          {currentTrack?.artworkUrl ? (
            <img
              src={currentTrack.artworkUrl}
              alt=""
              className={`w-full h-full object-cover transition-transform duration-700 ${isPlaying ? 'scale-100' : 'scale-90'}`}
            />
          ) : (
            <div
              className="w-full h-full"
              style={{ background: `linear-gradient(135deg, ${activeAccentColor}, ${activeSecondaryColor})` }}
            />
          )}
        </div>

        <div className="min-w-0 flex-1 flex flex-col justify-center gap-1.5">
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate leading-tight">{currentTrack?.title ?? 'Nothing playing'}</p>
            <p className="text-xs text-white/65 truncate">{currentTrack?.artist ?? 'Pick a song to start'}</p>
          </div>

          <div
            className="win-no-drag group h-3 flex items-center cursor-pointer"
            onClick={(e) => {
              if (!duration) return;
              const rect = e.currentTarget.getBoundingClientRect();
              seekTo(((e.clientX - rect.left) / rect.width) * duration);
            }}
          >
            <div className="w-full h-1 group-hover:h-1.5 transition-all rounded-full bg-white/20 overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${progress * 100}%`,
                  background: `linear-gradient(90deg, ${activeAccentColor}, ${activeSecondaryColor})`,
                }}
              />
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-[10px] tabular-nums text-white/50 w-8">{formatDuration(positionSec)}</span>
            <div className="win-no-drag flex items-center gap-1">
              <button
                type="button"
                onClick={prevTrack}
                className="w-7 h-7 rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 active:scale-90 transition"
                aria-label="Previous"
              >
                <SkipBack className="w-3.5 h-3.5 fill-current" />
              </button>
              <button
                type="button"
                onClick={togglePlayPause}
                className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-90 transition shadow-lg"
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={nextTrack}
                className="w-7 h-7 rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 active:scale-90 transition"
                aria-label="Next"
              >
                <SkipForward className="w-3.5 h-3.5 fill-current" />
              </button>
            </div>
            <span className="text-[10px] tabular-nums text-white/50 w-8 text-right">{formatDuration(duration)}</span>
          </div>
        </div>

        <div className="win-no-drag absolute top-1.5 right-1.5 flex gap-1 opacity-0 hover:opacity-100 focus-within:opacity-100 mini-window-actions transition-opacity">
          <button
            type="button"
            onClick={() => setMiniWindowMode(false)}
            className="w-6 h-6 rounded-md bg-black/40 hover:bg-white/20 flex items-center justify-center"
            title="Back to full player"
            aria-label="Back to full player"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
          {window.yumaDesktop && (
            <button
              type="button"
              onClick={() => window.yumaDesktop?.close()}
              className="w-6 h-6 rounded-md bg-black/40 hover:bg-red-500/90 flex items-center justify-center"
              title="Close"
              aria-label="Close"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
