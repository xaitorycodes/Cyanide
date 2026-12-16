import React, { useCallback, useRef, useState } from 'react';
import { formatDuration as formatTime } from '../utils/format';

interface PlaybackScrubberProps {
  positionSec: number;
  durationSec: number;
  accentColor: string;
  secondaryColor?: string;
  onSeek: (sec: number) => void;
  compact?: boolean;
  showTimestamps?: boolean;
  className?: string;
}

/**
 * Seek bar with click/drag seeking, a hover time tooltip and arrow-key stepping.
 * Keeps a local position while dragging so playback ticks don't cause jitter.
 */
export const PlaybackScrubber: React.FC<PlaybackScrubberProps> = ({
  positionSec,
  durationSec,
  accentColor,
  secondaryColor,
  onSeek,
  compact = false,
  showTimestamps = false,
  className = '',
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [draggingSec, setDraggingSec] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ sec: number; pct: number } | null>(null);

  const safeDuration = Math.max(1, durationSec || 1);
  const activeSec = draggingSec !== null ? draggingSec : Math.min(safeDuration, Math.max(0, positionSec));
  const progressPct = Math.max(0, Math.min(100, (activeSec / safeDuration) * 100));

  const calcFromClientX = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return { sec: 0, pct: 0 };
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return { sec: ratio * safeDuration, pct: ratio * 100 };
    },
    [safeDuration],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const next = calcFromClientX(e.clientX);
    setDraggingSec(next.sec);
    setHoverInfo(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const next = calcFromClientX(e.clientX);
    setHoverInfo(next);
    if (draggingSec !== null) {
      e.stopPropagation();
      setDraggingSec(next.sec);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSec === null) return;
    e.stopPropagation();
    const next = calcFromClientX(e.clientX);
    setDraggingSec(null);
    onSeek(next.sec);
  };

  const handlePointerCancel = () => {
    setDraggingSec(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 15 : 5;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSeek(Math.min(safeDuration, activeSec + step));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSeek(Math.max(0, activeSec - step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onSeek(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onSeek(safeDuration);
    }
  };

  const gradient = `linear-gradient(90deg, ${accentColor}, ${secondaryColor ?? accentColor})`;
  const isInteracting = draggingSec !== null || hoverInfo !== null;

  return (
    <div className={`w-full select-none ${className}`}>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Seek playback position"
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration)}
        aria-valuenow={Math.round(activeSec)}
        aria-valuetext={`${formatTime(activeSec)} of ${formatTime(safeDuration)}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={() => {
          if (draggingSec === null) setHoverInfo(null);
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className={`group relative w-full cursor-pointer touch-none flex items-center outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 rounded-full ${
          compact ? 'h-4 -my-1.5' : 'h-6'
        }`}
      >
        {/* Floating time tooltip on hover or drag */}
        {hoverInfo && (
          <div
            className="pointer-events-none absolute -top-8 -translate-x-1/2 px-2 py-0.5 rounded-full bg-white text-black text-[10px] font-mono font-bold shadow-lg whitespace-nowrap z-20"
            style={{ left: `${Math.max(4, Math.min(96, hoverInfo.pct))}%` }}
          >
            {formatTime(hoverInfo.sec)}
          </div>
        )}

        {/* Base Rail */}
        <div
          className={`relative w-full rounded-full bg-white/15 overflow-hidden transition-all duration-200 ease-out ${
            compact
              ? isInteracting
                ? 'h-2'
                : 'h-1'
              : isInteracting
                ? 'h-2.5'
                : 'h-1.5'
          }`}
        >
          {/* Hover preview fill */}
          {hoverInfo && draggingSec === null && (
            <div
              className="absolute inset-y-0 left-0 bg-white/18 pointer-events-none"
              style={{ width: `${hoverInfo.pct}%` }}
            />
          )}

          {/* Active progress fill */}
          <div
            className="absolute inset-y-0 left-0 rounded-full pointer-events-none"
            style={{
              width: `${progressPct}%`,
              background: isInteracting ? gradient : 'rgba(255,255,255,0.92)',
              boxShadow: isInteracting ? `0 0 14px ${accentColor}88` : undefined,
              transition: 'background 200ms ease',
            }}
          />
        </div>

        {/* Interactive Scrub Knob */}
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white shadow-lg transition-[opacity,transform,width,height] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
            compact
              ? isInteracting
                ? 'w-3.5 h-3.5 opacity-100 scale-100'
                : 'w-2.5 h-2.5 opacity-0 group-hover:opacity-100 scale-75'
              : draggingSec !== null
                ? 'w-4 h-4 opacity-100 scale-110'
                : 'w-3.5 h-3.5 opacity-100 group-hover:scale-110'
          }`}
          style={{
            left: `${progressPct}%`,
            boxShadow: `0 0 12px ${accentColor}, 0 2px 6px rgba(0,0,0,0.45)`,
          }}
        />
      </div>

      {showTimestamps && (
        <div className="flex items-center justify-between text-xs font-mono text-white/55 mt-0.5">
          <span>{formatTime(activeSec)}</span>
          <span>{formatTime(safeDuration)}</span>
        </div>
      )}
    </div>
  );
};
