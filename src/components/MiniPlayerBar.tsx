import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronUp,
  Headphones,
  Heart,
  ListMusic,
  Maximize2,
  MicVocal,
  MonitorSpeaker,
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
import { useSocial } from '../context/SocialContext';
import { computeLiveRemotePositionSec, remoteDeviceToTrack } from '../utils/connectDevices';
import { formatDuration } from '../utils/format';
import { ArtworkTile } from './ArtworkTile';
import { ConnectDevicesPopover } from './ConnectDevicesPopover';
import { PlaybackScrubber } from './PlaybackScrubber';
import { QualityBadge } from './QualityBadge';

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
      style={
        shift > 0
          ? ({ ['--marquee-shift' as string]: `-${shift}px` } as React.CSSProperties)
          : { maskImage: 'none', WebkitMaskImage: 'none' }
      }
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
  const {
    localDevice,
    connectDevices,
    activeRemoteDevice,
    selectConnectDevice,
    deselectRemoteDevice,
    sendRemoteCommand,
  } = useSocial();
  const [devicesOpen, setDevicesOpen] = useState(false);

  // Smooth local progress ticker while controlling an actively playing remote device
  const [remoteLivePosSec, setRemoteLivePosSec] = useState(0);
  useEffect(() => {
    if (!activeRemoteDevice) {
      setRemoteLivePosSec(0);
      return;
    }
    const update = () => setRemoteLivePosSec(computeLiveRemotePositionSec(activeRemoteDevice));
    update();
    if (!activeRemoteDevice.isPlaying) return;
    const id = window.setInterval(update, 500);
    return () => window.clearInterval(id);
  }, [activeRemoteDevice]);

  const isRemoteControlled = Boolean(activeRemoteDevice);
  const remoteTrack = remoteDeviceToTrack(activeRemoteDevice);
  const displayTrack = isRemoteControlled ? (remoteTrack ?? currentTrack) : currentTrack;

  if (!displayTrack) return null;

  const displayPlaying = isRemoteControlled ? Boolean(activeRemoteDevice?.isPlaying) : isPlaying;
  const displayPos = isRemoteControlled ? remoteLivePosSec : positionSec;
  const displayDur = Math.max(1, displayTrack.durationSec);
  const displayVolume = isRemoteControlled ? (activeRemoteDevice?.volume ?? 0.8) : volume;
  const displayShuffle = isRemoteControlled ? Boolean(activeRemoteDevice?.shuffle) : shuffle;
  const displayRepeat = isRemoteControlled ? (activeRemoteDevice?.repeatMode ?? 'off') : repeatMode;

  const handlePlayPause = () => {
    if (isRemoteControlled) void sendRemoteCommand(displayPlaying ? 'pause' : 'play');
    else togglePlayPause();
  };
  const handleNext = () => {
    if (isRemoteControlled) void sendRemoteCommand('next');
    else nextTrack();
  };
  const handlePrev = () => {
    if (isRemoteControlled) void sendRemoteCommand('prev');
    else prevTrack();
  };
  const handleSeek = (sec: number) => {
    if (isRemoteControlled) {
      setRemoteLivePosSec(sec);
      void sendRemoteCommand('seek', { positionSec: sec });
    } else {
      seekTo(sec);
    }
  };
  const handleVolume = (v: number) => {
    if (isRemoteControlled) void sendRemoteCommand('volume', { volume: v });
    else setVolume(v);
  };
  const handleShuffle = () => {
    if (isRemoteControlled) void sendRemoteCommand('shuffle', { shuffle: !displayShuffle });
    else toggleShuffle();
  };
  const handleRepeat = () => {
    if (isRemoteControlled) void sendRemoteCommand('repeat');
    else cycleRepeat();
  };

  const onlineOtherDevices = connectDevices.filter((d) => d.deviceId !== localDevice.deviceId).length;
  const isLiked = likedTrackIds.includes(displayTrack.id);
  const progressPct = Math.min(100, (displayPos / displayDur) * 100);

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
  const VolumeIcon = (!isRemoteControlled && muted) || displayVolume === 0 ? VolumeX : displayVolume < 0.5 ? Volume1 : Volume2;

  const sideBtn = (active: boolean) =>
    `relative w-8 h-8 rounded-full flex items-center justify-center transition active:scale-90 shrink-0 ${
      active ? 'text-cyan-300 bg-cyan-400/10' : 'text-white/55 hover:text-white hover:bg-white/[0.07]'
    }`;

  return (
    <>
      {/* Mobile mini-player */}
      <div className="md:hidden relative z-30 shrink-0 px-2.5 pb-1.5 pt-1 bg-transparent">
        {activeRemoteDevice && (
          <div className="mb-1 px-2.5 py-1 rounded-xl bg-emerald-500/20 border border-emerald-400/30 backdrop-blur-xl flex items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setDevicesOpen((v) => !v)}
              className="flex items-center gap-1.5 min-w-0 text-emerald-200 font-semibold"
            >
              {activeRemoteDevice.audioOutputName ? (
                <Headphones className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              ) : (
                <MonitorSpeaker className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              )}
              <span className="truncate">
                {activeRemoteDevice.isPlaying ? 'Playing on ' : 'Controlling '}
                {activeRemoteDevice.audioOutputName
                  ? `${activeRemoteDevice.audioOutputName} (${activeRemoteDevice.name})`
                  : activeRemoteDevice.name}
              </span>
            </button>
            <button
              type="button"
              onClick={deselectRemoteDevice}
              className="text-[10.5px] font-semibold text-white/80 hover:text-white px-1.5 py-0.5 rounded bg-white/10 shrink-0"
            >
              Deselect
            </button>
          </div>
        )}
        <div
          role="button"
          tabIndex={0}
          onClick={() => openSheet('player')}
          onKeyDown={(e) => e.key === 'Enter' && openSheet('player')}
          className="relative h-[60px] rounded-2xl bg-[#111520]/96 backdrop-blur-2xl border border-white/[0.1] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.85)] overflow-hidden flex items-center gap-3 px-2.5 cursor-pointer active:scale-[0.99] transition-transform"
        >
          <div
            className="pointer-events-none absolute -left-8 -top-10 w-36 h-24 rounded-full blur-[40px] opacity-35"
            style={{ backgroundColor: activeAccentColor }}
          />
          <ArtworkTile track={displayTrack} className="w-11 h-11 shrink-0 shadow-md" roundedClass="rounded-xl" />
          <div className="min-w-0 flex-1">
            <Marquee text={displayTrack.title} className="text-[13.5px] font-semibold text-white leading-snug" />
            <p className="text-[11.5px] text-white/55 truncate">{displayTrack.artist}</p>
          </div>
          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setDevicesOpen((v) => !v)}
              className={`relative w-8 h-8 rounded-full flex items-center justify-center active:scale-90 transition ${
                isRemoteControlled || localDevice.audioOutputName ? 'text-emerald-300 bg-emerald-400/15' : 'text-white/60'
              }`}
              aria-label="Devices"
              title="Connect to a device"
            >
              {localDevice.audioOutputName && !isRemoteControlled ? (
                <Headphones className="w-4 h-4" />
              ) : (
                <MonitorSpeaker className="w-4 h-4" />
              )}
              {onlineOtherDevices > 0 && !isRemoteControlled && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
            <button
              type="button"
              onClick={() => toggleLike(displayTrack.id)}
              className={`w-8 h-8 rounded-full flex items-center justify-center active:scale-75 transition ${
                isLiked ? 'text-cyan-300' : 'text-white/55'
              }`}
              aria-label={isLiked ? 'Unlike' : 'Like'}
            >
              <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handlePlayPause}
              className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center active:scale-90 transition"
              aria-label={displayPlaying ? 'Pause' : 'Play'}
            >
              {displayPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={handleNext}
              className="w-9 h-9 rounded-full flex items-center justify-center text-white/80 active:scale-90 transition"
              aria-label="Next track"
            >
              <SkipForward className="w-4 h-4 fill-current" />
            </button>
          </div>
          {/* Hairline progress bar */}
          <div className="pointer-events-none absolute bottom-0 inset-x-3 h-[2px] rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full transition-[width] duration-150"
              style={{
                width: `${progressPct}%`,
                background: `linear-gradient(90deg, ${activeAccentColor}, ${activeSecondaryColor})`,
              }}
            />
          </div>
        </div>
        <ConnectDevicesPopover
          open={devicesOpen}
          onClose={() => setDevicesOpen(false)}
          placement="bottom-right"
          className="md:hidden"
        />
      </div>

      {/* DESKTOP PLAYBACK BAR (Balanced 3-column grid, never overflows at 920px+) */}
      <div className="hidden md:block relative z-30 shrink-0 bg-[#090b11]/95 backdrop-blur-2xl border-t border-white/[0.07]">
        {/* Restrained artwork-derived glow */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div
            className="absolute -left-24 -top-24 w-[380px] h-[200px] rounded-full blur-[80px] opacity-25 transition-colors duration-1000"
            style={{ background: `radial-gradient(circle, ${activeAccentColor}, transparent 70%)` }}
          />
        </div>

        <div className="relative h-[82px] px-4 grid grid-cols-[minmax(200px,1fr)_minmax(320px,1.45fr)_minmax(200px,1fr)] items-center gap-4">
          {/* Left: Track info */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => openSheet('player')}
              className="group relative shrink-0 rounded-lg shadow-[0_8px_20px_-6px_rgba(0,0,0,0.8)] transition-transform duration-300 hover:scale-105"
              aria-label="Open now playing"
            >
              <ArtworkTile track={displayTrack} className="w-13 h-13" roundedClass="rounded-lg" />
              <span className="absolute inset-0 rounded-lg bg-black/50 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                <ChevronUp className="w-5 h-5 text-white" />
              </span>
            </button>
            <div className="min-w-0 flex-1">
              <button type="button" onClick={() => openSheet('player')} className="block w-full text-left">
                <Marquee text={displayTrack.title} className="text-[13.5px] font-semibold text-white hover:underline" />
              </button>
              <p className="text-xs text-white/50 truncate mt-0.5">{displayTrack.artist}</p>
            </div>
            <button
              type="button"
              onClick={() => toggleLike(displayTrack.id)}
              className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition active:scale-75 ${
                isLiked ? 'text-cyan-300' : 'text-white/50 hover:text-white'
              }`}
              aria-label={isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
            >
              <Heart className={`w-4 h-4 transition-transform duration-300 ${isLiked ? 'fill-current scale-110' : ''}`} />
            </button>
          </div>

          {/* Center: Transport + Scrubber */}
          <div className="flex flex-col items-center justify-center gap-1 min-w-0 w-full max-w-[640px] mx-auto">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleShuffle}
                className={sideBtn(displayShuffle)}
                aria-label="Shuffle"
                title="Shuffle"
              >
                <Shuffle className="w-3.5 h-3.5" />
                {displayShuffle && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-cyan-300" />}
              </button>
              <button
                type="button"
                onClick={handlePrev}
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/75 hover:text-white transition active:scale-90"
                aria-label="Previous"
              >
                <SkipBack className="w-4 h-4 fill-current" />
              </button>
              <button
                type="button"
                onClick={handlePlayPause}
                className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-transform duration-200 shadow-[0_6px_16px_-4px_rgba(255,255,255,0.3)]"
                aria-label={displayPlaying ? 'Pause' : 'Play'}
              >
                <span className="morph-icon w-4 h-4">
                  <Pause className={`w-4 h-4 fill-current ${displayPlaying ? 'morph-in' : 'morph-out'}`} />
                  <Play className={`w-4 h-4 fill-current ml-0.5 ${displayPlaying ? 'morph-out' : 'morph-in'}`} />
                </span>
              </button>
              <button
                type="button"
                onClick={handleNext}
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/75 hover:text-white transition active:scale-90"
                aria-label="Next"
              >
                <SkipForward className="w-4 h-4 fill-current" />
              </button>
              <button
                type="button"
                onClick={handleRepeat}
                className={sideBtn(displayRepeat !== 'off')}
                aria-label="Repeat"
                title={displayRepeat === 'one' ? 'Repeat one' : displayRepeat === 'all' ? 'Repeat all' : 'Repeat'}
              >
                {displayRepeat === 'one' ? <Repeat1 className="w-3.5 h-3.5" /> : <Repeat className="w-3.5 h-3.5" />}
                {displayRepeat !== 'off' && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-cyan-300" />}
              </button>
            </div>

            <div className="flex items-center gap-2 w-full">
              <span className="text-[11px] font-mono-tech text-white/45 w-9 text-right shrink-0">
                {formatDuration(displayPos)}
              </span>
              <PlaybackScrubber
                compact
                className="flex-1 min-w-0"
                positionSec={displayPos}
                durationSec={displayTrack.durationSec}
                accentColor={activeAccentColor}
                secondaryColor={activeSecondaryColor}
                onSeek={handleSeek}
              />
              <span className="text-[11px] font-mono-tech text-white/45 w-9 shrink-0">
                {formatDuration(displayTrack.durationSec)}
              </span>
            </div>
          </div>

          {/* Right: Quality / Lyrics / Queue / Devices / Volume / Expand */}
          <div className="flex items-center justify-end gap-1 min-w-0 relative">
            <div className="hidden lg:flex items-center mr-1">
              <QualityBadge track={displayTrack} compact />
            </div>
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
            <div className="relative">
              <button
                type="button"
                onClick={() => setDevicesOpen((v) => !v)}
                className={`relative w-8 h-8 rounded-full flex items-center justify-center transition active:scale-90 shrink-0 ${
                  isRemoteControlled || devicesOpen || localDevice.audioOutputName
                    ? 'text-emerald-300 bg-emerald-400/15'
                    : 'text-white/55 hover:text-white hover:bg-white/[0.07]'
                }`}
                title="Connect to a device"
                aria-label="Connect to a device"
              >
                {(isRemoteControlled ? activeRemoteDevice?.audioOutputName : localDevice.audioOutputName) ? (
                  <Headphones className="w-4 h-4" />
                ) : (
                  <MonitorSpeaker className="w-4 h-4" />
                )}
                {onlineOtherDevices > 0 && !isRemoteControlled && (
                  <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400" />
                )}
              </button>
              <ConnectDevicesPopover
                open={devicesOpen}
                onClose={() => setDevicesOpen(false)}
                placement="bottom-right"
                className="hidden md:block"
              />
            </div>
            {onToggleSidePanel && (
              <button
                type="button"
                onClick={onToggleSidePanel}
                className={`hidden xl:flex ${sideBtn(sidePanelOpen)}`}
                title={sidePanelOpen ? 'Hide side panel' : 'Show side panel'}
                aria-label="Toggle side panel"
              >
                <PanelRight className="w-4 h-4" />
              </button>
            )}

            <div className="hidden lg:flex items-center gap-1.5 ml-1">
              <button
                type="button"
                onClick={() => {
                  if (isRemoteControlled) {
                    void sendRemoteCommand('volume', { volume: displayVolume > 0 ? 0 : 0.8 });
                  } else {
                    toggleMute();
                  }
                }}
                className={sideBtn(false)}
                aria-label={displayVolume === 0 || (!isRemoteControlled && muted) ? 'Unmute' : 'Mute'}
              >
                <VolumeIcon className="w-4 h-4" />
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={!isRemoteControlled && muted ? 0 : displayVolume}
                onChange={(e) => handleVolume(Number(e.target.value))}
                className="yuma-slider w-20 xl:w-24"
                style={{ accentColor: activeAccentColor }}
                aria-label="Volume"
              />
            </div>

            <button
              type="button"
              onClick={() => openSheet('player')}
              className={`ml-0.5 ${sideBtn(false)}`}
              title="Full screen player"
              aria-label="Full screen player"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Spotify-style "Playing on <Device>" remote playback banner */}
        {activeRemoteDevice && (
          <div className="relative h-7 px-4 bg-emerald-500/18 border-t border-emerald-400/25 flex items-center justify-between text-xs text-emerald-200">
            <button
              type="button"
              onClick={() => setDevicesOpen((v) => !v)}
              className="flex items-center gap-2 min-w-0 hover:text-white transition"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              {activeRemoteDevice.audioOutputName ? (
                <Headphones className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              ) : (
                <MonitorSpeaker className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              )}
              <span className="truncate">
                {activeRemoteDevice.isPlaying ? 'Playing from ' : 'Controlling '}
                <strong className="font-semibold text-white">
                  {activeRemoteDevice.audioOutputName || activeRemoteDevice.name}
                </strong>
                {activeRemoteDevice.audioOutputName && (
                  <span className="text-emerald-100/75 ml-1">({activeRemoteDevice.name})</span>
                )}
              </span>
            </button>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => void selectConnectDevice(localDevice.deviceId)}
                className="text-[11px] font-semibold text-emerald-100 hover:text-white underline underline-offset-2"
              >
                Play on {localDevice.name}
              </button>
              <button
                type="button"
                onClick={deselectRemoteDevice}
                className="text-[11px] font-semibold text-white/75 hover:text-white"
              >
                Deselect
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
};
