import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Share2 } from 'lucide-react';
import type { LyricsLine } from '../types/music';
import { buildLineWords, findCurrentLineIndex } from '../utils/lrcParser';
import { romanizeLine } from '../utils/romanizer';

interface AppleLyricsViewProps {
  lines: LyricsLine[];
  positionSec: number;
  durationSec: number;
  isPlaying: boolean;
  isActuallyPlaying?: boolean;
  syncOffsetMs: number;
  showRomanization: boolean;
  showTranslation: boolean;
  accentColor: string;
  onSeek: (sec: number) => void;
  onSelectQuote: (line: string) => void;
  onSnapLineToNow?: (lineTimeMs: number) => void;
}

/**
 * Word-by-word synced lyrics. Interpolation pauses while audio is buffering.
 */
export const AppleLyricsView: React.FC<AppleLyricsViewProps> = ({
  lines,
  positionSec,
  durationSec,
  isPlaying,
  isActuallyPlaying,
  syncOffsetMs,
  showRomanization,
  showTranslation,
  accentColor,
  onSeek,
  onSelectQuote,
  onSnapLineToNow,
}) => {
  const activelyPlaying = isActuallyPlaying ?? isPlaying;
  const [smoothMs, setSmoothMs] = useState(() => Math.max(0, positionSec * 1000 + syncOffsetMs));
  const anchorPosMsRef = useRef(positionSec * 1000);
  const anchorPerfRef = useRef(performance.now());
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const userScrollingUntilRef = useRef(0);

  // Re-anchor high-precision clock whenever upstream playback position ticks
  useEffect(() => {
    anchorPosMsRef.current = positionSec * 1000;
    anchorPerfRef.current = performance.now();
    setSmoothMs(Math.max(0, positionSec * 1000 + syncOffsetMs));
  }, [positionSec, syncOffsetMs]);

  // 60fps smooth interpolation ONLY while audio is truly advancing (not buffering)
  useEffect(() => {
    if (!activelyPlaying) return;
    let rafId = 0;
    const tick = () => {
      const sinceAnchor = performance.now() - anchorPerfRef.current;
      // Cap extrapolation at 320ms so buffering stalls never drift lyrics forward
      const elapsed = Math.min(320, sinceAnchor);
      const nextMs = Math.max(0, anchorPosMsRef.current + elapsed + syncOffsetMs);
      setSmoothMs(nextMs);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [activelyPlaying, syncOffsetMs]);

  // Precompute word timing spans & offline romanization for every line once per track
  const preparedLines = useMemo(() => {
    const durationMs = Math.max(1000, durationSec * 1000);
    return lines.map((line, idx) => {
      const nextMs = lines[idx + 1]?.timeMs;
      const words = buildLineWords(line, nextMs, durationMs);
      const romanized = line.romanized || (line.text ? romanizeLine(line.text) : undefined);
      return {
        line,
        words,
        romanized,
        endMs:
          line.endMs ??
          (words.length > 0 ? words[words.length - 1].endMs : nextMs ? nextMs - 100 : line.timeMs + 3200),
      };
    });
  }, [lines, durationSec]);

  // Exact 0ms lead so lines transition precisely on their LRC timestamp
  const activeIdx = useMemo(() => {
    return findCurrentLineIndex(lines, smoothMs, 0);
  }, [lines, smoothMs]);

  // Auto-center active line smoothly unless user recently scrolled manually
  useEffect(() => {
    if (activeIdx < 0 || !activeLineRef.current) return;
    if (Date.now() < userScrollingUntilRef.current) return;
    activeLineRef.current.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  }, [activeIdx]);

  const pauseAutoScrollBriefly = () => {
    userScrollingUntilRef.current = Date.now() + 4000;
  };

  const isBeforeFirstLine = preparedLines.length > 0 && smoothMs < preparedLines[0].line.timeMs - 250;

  return (
    <div
      className="relative py-16 sm:py-24 space-y-4 sm:space-y-6 select-none"
      onWheel={pauseAutoScrollBriefly}
      onTouchStart={pauseAutoScrollBriefly}
    >
      {isBeforeFirstLine && (
        <div className="flex items-center gap-2.5 px-3 py-2" aria-label="Instrumental intro">
          {[0, 1, 2].map((dot) => (
            <span
              key={dot}
              className="w-2.5 h-2.5 rounded-full apple-interlude-dot"
              style={{
                backgroundColor: accentColor,
                animationDelay: `${dot * 240}ms`,
              }}
            />
          ))}
        </div>
      )}

      {preparedLines.map(({ line, words, romanized }, idx) => {
        const isActive = idx === activeIdx;
        const isPast = activeIdx >= 0 && idx < activeIdx;
        const distance = activeIdx >= 0 ? Math.abs(idx - activeIdx) : Math.min(idx, 3);

        const blurClass = isActive
          ? 'blur-0'
          : distance === 1
            ? 'lg:blur-[0.5px] group-hover:blur-0'
            : distance === 2
              ? 'lg:blur-[1px] group-hover:blur-0'
              : 'lg:blur-[1.5px] group-hover:blur-0';

        const opacityClass = isActive
          ? 'opacity-100'
          : isPast
            ? 'opacity-35 hover:opacity-85'
            : distance === 1
              ? 'opacity-50 hover:opacity-90'
              : 'opacity-30 hover:opacity-80';

        return (
          <div
            key={`${line.timeMs}-${idx}`}
            ref={isActive ? activeLineRef : null}
            role="button"
            tabIndex={0}
            onClick={() => {
              userScrollingUntilRef.current = 0;
              onSeek(Math.max(0, (line.timeMs - syncOffsetMs) / 1000));
            }}
            onDoubleClick={() => line.text && onSelectQuote(line.text)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSeek(Math.max(0, (line.timeMs - syncOffsetMs) / 1000));
              }
            }}
            className={`group relative cursor-pointer rounded-3xl px-3 sm:px-5 py-3 transition-all duration-700 ease-out origin-left ${opacityClass} ${blurClass} ${
              isActive ? 'scale-100' : 'scale-[0.97] hover:bg-white/[0.05]'
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2 flex-1 min-w-0">
                {line.isInstrumental || !line.text ? (
                  <div className="flex items-center gap-2 py-2">
                    {[0, 1, 2].map((dot) => (
                      <span
                        key={dot}
                        className={`w-2.5 h-2.5 rounded-full ${isActive ? 'apple-interlude-dot' : 'opacity-40'}`}
                        style={{
                          backgroundColor: isActive ? '#ffffff' : 'rgba(255,255,255,0.45)',
                          animationDelay: `${dot * 220}ms`,
                        }}
                      />
                    ))}
                  </div>
                ) : isActive && words.length > 0 ? (
                  <p className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold leading-[1.2] tracking-tight flex flex-wrap gap-x-[0.26em] gap-y-1">
                    {words.map((w, wIdx) => {
                      const span = Math.max(80, w.endMs - w.startMs);
                      const rawProgress = (smoothMs - w.startMs) / span;
                      const progress = Math.max(0, Math.min(1, rawProgress));
                      const isSingingWord = rawProgress > 0 && rawProgress < 1.08;
                      const fillPct = (progress * 100).toFixed(1);
                      const edgePct = Math.min(100, progress * 100 + 14).toFixed(1);
                      const liftPx = isSingingWord
                        ? (-2.5 * Math.sin(Math.min(1, progress) * Math.PI)).toFixed(2)
                        : progress >= 1
                          ? '-0.5'
                          : '0';

                      return (
                        <span
                          key={`${w.startMs}-${wIdx}`}
                          className="apple-lyric-word"
                          style={{
                            backgroundImage:
                              progress >= 0.99
                                ? 'linear-gradient(90deg, #ffffff 0%, #ffffff 100%)'
                                : progress <= 0.005
                                  ? 'linear-gradient(90deg, rgba(255,255,255,0.34) 0%, rgba(255,255,255,0.34) 100%)'
                                  : `linear-gradient(90deg, #ffffff 0%, #ffffff ${fillPct}%, rgba(255,255,255,0.34) ${edgePct}%, rgba(255,255,255,0.34) 100%)`,
                            transform: `translate3d(0, ${liftPx}px, 0)`,
                            filter: isSingingWord
                              ? `drop-shadow(0 0 14px ${accentColor}99)`
                              : progress >= 0.99
                                ? 'drop-shadow(0 0 8px rgba(255,255,255,0.22))'
                                : 'none',
                          }}
                        >
                          {w.text}
                        </span>
                      );
                    })}
                  </p>
                ) : (
                  <p className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold leading-[1.2] tracking-tight text-white">
                    {line.text}
                  </p>
                )}

                {showRomanization && romanized && (
                  <p
                    className={`text-base sm:text-lg font-semibold transition-colors duration-300 ${
                      isActive ? 'text-white/85' : 'text-white/45'
                    }`}
                  >
                    {romanized}
                  </p>
                )}

                {showTranslation && line.translation && (
                  <p
                    className={`text-base sm:text-lg font-medium transition-colors duration-300 ${
                      isActive ? 'text-white/75' : 'text-white/40'
                    }`}
                  >
                    {line.translation}
                  </p>
                )}
              </div>

              {line.text && (
                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition shrink-0 mt-1">
                  {onSnapLineToNow && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSnapLineToNow(line.timeMs);
                      }}
                      className="p-2 rounded-xl hover:bg-white/10 text-white/50 hover:text-cyan-300 transition"
                      title="Sync lyrics so this line is playing right now"
                      aria-label="Sync lyrics to this line"
                    >
                      <Crosshair className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectQuote(line.text);
                    }}
                    className="p-2 rounded-xl hover:bg-white/10 text-white/50 hover:text-white transition"
                    title="Share lyric"
                    aria-label="Share lyric quote"
                  >
                    <Share2 className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
