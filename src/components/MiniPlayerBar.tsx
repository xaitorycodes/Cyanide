import React from 'react';
import {
  ChevronUp,
  Heart,
  ListMusic,
  MicVocal,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { formatDuration } from '../utils/format';
import { ArtworkTile } from './ArtworkTile';
import { PlaybackScrubber } from './PlaybackScrubber';

export const MiniPlayerBar: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    positionSec,
    volume,
    muted,
    likedTrackIds,
    activeAccentColor,
    activeSecondaryColor,
    playerExpanded,
    sidebarCollapsed,
    togglePlayPause,
    nextTrack,
    prevTrack,
    seekTo,
    setVolume,
    toggleMute,
    toggleLike,
    setPlayerExpanded,
    setPlayerSheetTab,
  } = useYuma();

  if (!currentTrack) return null;

  const isLiked = likedTrackIds.includes(currentTrack.id);

  return (
    <div
      className={`fixed bottom-16 md:bottom-4 left-3 right-3 md:right-5 z-30 transition-all duration-300 ease-out ${
        sidebarCollapsed ? 'md:left-5' : 'md:left-[260px]'
      } ${
        playerExpanded
          ? 'translate-y-8 opacity-0 pointer-events-none scale-[0.98]'
          : 'translate-y-0 opacity-100 scale-100'
      }`}
    >
      <div className="liquid-glass-dock rounded-2xl overflow-visible">
        {/* Top Interactive Click & Drag Progress Scrubber */}
        <div className="px-3.5 pt-2">
          <PlaybackScrubber
            compact
            positionSec={positionSec}
            durationSec={currentTrack.durationSec}
            accentColor={activeAccentColor}
            secondaryColor={activeSecondaryColor}
            onSeek={seekTo}
          />
        </div>

        <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
          {/* Left: Track Metadata (opens gliding full sheet) */}
          <button
            type="button"
            onClick={() => {
              setPlayerSheetTab('player');
              setPlayerExpanded(true);
            }}
            className="flex items-center gap-3 min-w-0 flex-1 md:flex-initial md:w-72 text-left group"
          >
            <div className="transition-transform duration-300 group-hover:scale-105">
              <ArtworkTile track={currentTrack} size="sm" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white truncate group-hover:text-cyan-200 transition">
                {currentTrack.title}
              </p>
              <p className="text-xs text-white/55 truncate">
                {currentTrack.artist} · {currentTrack.codecLabel}
              </p>
            </div>
          </button>

          {/* Center: Transport Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <span className="hidden lg:inline-block text-[11px] font-mono-tech text-white/45 w-10 text-right">
              {formatDuration(positionSec)}
            </span>
            <button
              type="button"
              onClick={prevTrack}
              className="hidden sm:flex w-8 h-8 rounded-full hover:bg-white/10 items-center justify-center text-white/75 hover:text-white transition active:scale-90"
              aria-label="Previous track"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 transition shadow-md"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={nextTrack}
              className="w-8 h-8 rounded-full hover:bg-white/10 items-center justify-center text-white/75 hover:text-white transition active:scale-90"
              aria-label="Next track"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <span className="hidden lg:inline-block text-[11px] font-mono-tech text-white/45 w-10">
              {formatDuration(currentTrack.durationSec)}
            </span>
          </div>

          {/* Right: Desktop Volume + Similar AI / Lyrics / Queue / Expand */}
          <div className="hidden sm:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => toggleLike(currentTrack.id)}
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition active:scale-90 ${
                isLiked ? 'text-rose-400' : 'text-white/55 hover:text-white hover:bg-white/10'
              }`}
              aria-label={isLiked ? 'Unlike' : 'Like'}
            >
              <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => {
                setPlayerSheetTab('similar');
                setPlayerExpanded(true);
              }}
              className="w-8 h-8 rounded-lg hover:bg-cyan-400/15 flex items-center justify-center text-cyan-300/80 hover:text-cyan-200 transition active:scale-90"
              title="Find Similar Songs with AI"
              aria-label="Open Similar AI"
            >
              <Sparkles className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setPlayerSheetTab('lyrics');
                setPlayerExpanded(true);
              }}
              className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition active:scale-90"
              title="Apple-Style Synced Lyrics (L)"
              aria-label="Open Lyrics"
            >
              <MicVocal className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setPlayerSheetTab('queue');
                setPlayerExpanded(true);
              }}
              className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition active:scale-90"
              title="Up Next Queue (Q)"
              aria-label="Open Queue"
            >
              <ListMusic className="w-4 h-4" />
            </button>

            <div className="hidden xl:flex items-center gap-2 pl-1">
              <button
                type="button"
                onClick={toggleMute}
                className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white"
                aria-label={muted ? 'Unmute' : 'Mute'}
              >
                {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={muted ? 0 : volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="yuma-slider w-20"
                aria-label="Volume"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setPlayerSheetTab('player');
                setPlayerExpanded(true);
              }}
              className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition active:scale-90"
              title="Expand Player Sheet"
              aria-label="Expand Player"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
