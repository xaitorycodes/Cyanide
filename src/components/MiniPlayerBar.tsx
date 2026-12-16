import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronUp,
  Heart,
  ListMusic,
  Maximize2,
  MicVocal,
  PanelRight,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { formatDuration } from '../utils/format';
import { ArtworkTile } from './ArtworkTile';
import { PlaybackScrubber } from './PlaybackScrubber';

/** Scrolls text back and forth only when it overflows its container. */
const Marquee: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [shift, setShift] = useState(0);

  useLayoutEffect(() => {
    const measure = () => {
      const box = boxRef.current;
      const inner = textRef.current;
      if (!box || !inner) return;
      const overflow = inner.scrollWidth - box.clientWidth;
      setShift(overflow > 4 ? overflow + 16 : 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (boxRef.current) ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, [text]);

  return (
    <div
      ref={boxRef}
      className={`marquee ${shift > 0 ? 'is-scrolling' : ''} ${className}`}
      style={shift > 0 ? ({ ['--marquee-shift' as string]: `-${shift}px` } as React.CSSProperties) : { maskImage: 'none', WebkitMaskImage: 'none' }}
    >
      <span ref={textRef}>{text}</span>
    </div>
  );
};

interface MiniPlayerBarProps {
  sidePanelOpen?: boolean;
  onToggleSidePanel?: () => void;
}

export const MiniPlayerBar: React.FC<MiniPlayerBarProps> = ({ sidePanelOpen = false, onToggleSidePanel }) => {
  const {
    currentTrack,
    isPlaying,
    positionSec,
    volume,
    muted,
    shuffle,
    repeatMode,
    likedTrackIds,
    activeAccentColor,
    activeSecondaryColor,
    playerSheetTab,
    playerExpanded,
    lyricsPanelOpen,
    setLyricsPanelOpen,
    toggleLyricsPanel,
    togglePlayPause,
    nextTrack,
    prevTrack,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    setPlayerExpanded,
    setPlayerSheetTab,
  } = useYuma();

  if (!currentTrack) return null;

  const isLiked = likedTrackIds.includes(currentTrack.id);
  const openSheet = (tab: 'player' | 'lyrics' | 'queue' | 'similar') => {
    if (tab === 'lyrics') {
      if (playerExpanded && playerSheetTab === 'player') {
        toggleLyricsPanel();
        return;
      }
      setPlayerSheetTab('player');
      setLyricsPanelOpen(true);
      setPlayerExpanded(true);
      return;
    }
    if (playerExpanded && playerSheetTab === tab) {
      setPlayerExpanded(false);
      return;
    }
    setPlayerSheetTab(tab);
    setPlayerExpanded(true);
  };
  const sheetActive = (tab: string) => playerExpanded && playerSheetTab === tab;

  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  const sideBtn = (active: boolean) =>
    `relative w-8 h-8 rounded-full flex items-center justify-center transition active:scale-90 ${
      active ? 'text-cyan-300' : 'text-white/60 hover:text-white'
    }`;

  return (
    <div className="relative z-30 shrink-0 h-[84px] md:h-[88px] liquid-glass-dock overflow-hidden">
      {/* Artwork-tinted glow */}
      <div
        className="pointer-events-none absolute -left-20 -top-24 w-[420px] h-[220px] rounded-full blur-[70px] animate-glow transition-colors duration-1000"
        style={{ background: `radial-gradient(circle, ${activeAccentColor}88, transparent 70%)` }}
      />
      <div
        className="pointer-events-none absolute left-1/3 -bottom-24 w-[520px] h-[160px] rounded-full blur-[80px] opacity-30 transition-colors duration-1000"
        style={{ background: activeSecondaryColor }}
      />

      <div className="relative h-full px-3 md:px-4 flex items-center gap-4">
        {/* Left: now playing */}
        <div className="flex items-center gap-3 min-w-0 flex-1 md:flex-none md:w-[30%]">
          <button
            type="button"
            onClick={() => openSheet('player')}
            className="group relative shrink-0 rounded-md shadow-[0_8px_24px_-6px_rgba(0,0,0,0.8)] transition-transform duration-300 hover:scale-105"
            aria-label="Open now playing"
          >
            <ArtworkTile track={currentTrack} className="w-14 h-14" roundedClass="rounded-md" />
            <span className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
              <ChevronUp className="w-4 h-4 text-white" />
            </span>
          </button>
          <div className="min-w-0 flex-1">
            <button type="button" onClick={() => openSheet('player')} className="block w-full text-left">
              <Marquee text={currentTrack.title} className="text-sm font-semibold text-white hover:underline" />
            </button>
            <p className="text-xs text-white/55 truncate">{currentTrack.artist}</p>
          </div>
          <button
            type="button"
            onClick={() => toggleLike(currentTrack.id)}
            className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition active:scale-75 ${
              isLiked ? 'text-cyan-300' : 'text-white/55 hover:text-white'
            }`}
            aria-label={isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          >
            <Heart className={`w-4 h-4 transition-transform duration-300 ${isLiked ? 'fill-current scale-110' : ''}`} />
          </button>
        </div>

        {/* Center: transport + scrubber */}
        <div className="flex flex-col items-center justify-center gap-1 md:flex-1 md:max-w-[720px]">
          <div className="flex items-center gap-2 md:gap-4">
            <button
              type="button"
              onClick={toggleShuffle}
              className={`hidden md:flex ${sideBtn(shuffle)}`}
              aria-label="Shuffle"
              title="Shuffle"
            >
              <Shuffle className="w-4 h-4" />
              {shuffle && <span className="absolute bottom-0.5 w-1 h-1 rounded-full bg-cyan-300" />}
            </button>
            <button
              type="button"
              onClick={prevTrack}
              className="hidden sm:flex w-8 h-8 rounded-full items-center justify-center text-white/70 hover:text-white transition active:scale-90"
              aria-label="Previous"
            >
              <SkipBack className="w-[18px] h-[18px] fill-current" />
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center hover:scale-110 active:scale-95 transition-transform duration-300 shadow-[0_6px_18px_-4px_rgba(255,255,255,0.35)]"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              <span className="morph-icon w-4 h-4">
                <Pause className={`w-4 h-4 fill-current ${isPlaying ? 'morph-in' : 'morph-out'}`} />
                <Play className={`w-4 h-4 fill-current ml-0.5 ${isPlaying ? 'morph-out' : 'morph-in'}`} />
              </span>
            </button>
            <button
              type="button"
              onClick={nextTrack}
              className="w-8 h-8 rounded-full flex items-center justify-center text-white/70 hover:text-white transition active:scale-90"
              aria-label="Next"
            >
              <SkipForward className="w-[18px] h-[18px] fill-current" />
            </button>
            <button
              type="button"
              onClick={cycleRepeat}
              className={`hidden md:flex ${sideBtn(repeatMode !== 'off')}`}
              aria-label="Repeat"
              title={repeatMode === 'one' ? 'Repeat one' : repeatMode === 'all' ? 'Repeat all' : 'Repeat'}
            >
              {repeatMode === 'one' ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
              {repeatMode !== 'off' && <span className="absolute bottom-0.5 w-1 h-1 rounded-full bg-cyan-300" />}
            </button>
          </div>

          <div className="hidden md:flex items-center gap-2 w-full">
            <span className="text-[11px] font-mono-tech text-white/50 w-10 text-right">
              {formatDuration(positionSec)}
            </span>
            <PlaybackScrubber
              compact
              className="flex-1"
              positionSec={positionSec}
              durationSec={currentTrack.durationSec}
              accentColor={activeAccentColor}
              secondaryColor={activeSecondaryColor}
              onSeek={seekTo}
            />
            <span className="text-[11px] font-mono-tech text-white/50 w-10">
              {formatDuration(currentTrack.durationSec)}
            </span>
          </div>
        </div>

        {/* Right: extras + volume */}
        <div className="hidden md:flex items-center justify-end gap-0.5 w-[30%]">
          <button
            type="button"
            onClick={() => openSheet('similar')}
            className={sideBtn(sheetActive('similar'))}
            title="Similar songs"
            aria-label="Similar songs"
          >
            <Sparkles className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => openSheet('lyrics')}
            className={sideBtn(playerExpanded && playerSheetTab === 'player' && lyricsPanelOpen)}
            title="Lyrics (L)"
            aria-label="Lyrics"
          >
            <MicVocal className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => openSheet('queue')}
            className={sideBtn(sheetActive('queue'))}
            title="Queue (Q)"
            aria-label="Queue"
          >
            <ListMusic className="w-4 h-4" />
          </button>
          {onToggleSidePanel && (
            <button
              type="button"
              onClick={onToggleSidePanel}
              className={`hidden xl:flex ${sideBtn(sidePanelOpen)}`}
              title={sidePanelOpen ? 'Hide Now Playing view' : 'Show Now Playing view'}
              aria-label="Toggle Now Playing view"
            >
              <PanelRight className="w-4 h-4" />
            </button>
          )}

          <div className="hidden lg:flex items-center gap-1.5 ml-1">
            <button
              type="button"
              onClick={toggleMute}
              className={sideBtn(false)}
              aria-label={muted ? 'Unmute' : 'Mute'}
            >
              <VolumeIcon className="w-4 h-4" />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="yuma-slider w-24"
              style={{ accentColor: activeAccentColor }}
              aria-label="Volume"
            />
          </div>

          <button
            type="button"
            onClick={() => openSheet('player')}
            className={`ml-1 ${sideBtn(false)}`}
            title="Full screen player"
            aria-label="Full screen player"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Mobile progress line */}
      <div className="md:hidden absolute bottom-0 inset-x-3 h-[2px] rounded-full bg-white/10 overflow-hidden">
        <div
          className="h-full rounded-full"
          style={{
            width: `${Math.min(100, (positionSec / Math.max(1, currentTrack.durationSec)) * 100)}%`,
            background: `linear-gradient(90deg, ${activeAccentColor}, ${activeSecondaryColor})`,
          }}
        />
      </div>
    </div>
  );
};
