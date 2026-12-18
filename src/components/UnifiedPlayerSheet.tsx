import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Clock,
  Download,
  Gauge,
  Globe,
  Headphones,
  Heart,
  Info,
  Languages,
  ListMusic,
  Loader2,
  MicVocal,
  MonitorSpeaker,
  MoonStar,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useSocial } from '../context/SocialContext';
import { computeLiveRemotePositionSec, remoteDeviceToTrack } from '../utils/connectDevices';
import { parseLrc } from '../utils/lrcParser';
import { formatDuration } from '../utils/format';
import { sanitizeAlbumName } from '../utils/albumSanitizer';
import { isNativeApp } from '../platform/native';
import { ArtworkTile } from './ArtworkTile';
import { ConnectDevicesPopover } from './ConnectDevicesPopover';
import { QualityBadge } from './QualityBadge';
import { AppleLyricsView } from './AppleLyricsView';
import { AiSimilarTracksPanel } from './AiSimilarTracksPanel';
import { LyricShareCardModal } from './LyricShareCardModal';
import { PlaybackScrubber } from './PlaybackScrubber';

const TRANSLATION_LANGUAGES = ['English', 'Japanese', 'Korean', 'Spanish', 'French', 'German', 'Portuguese'];

interface TrackMetaInfo {
  source: string;
  headline?: string;
  subline?: string;
  summary?: string;
  tags?: string[];
}

export const UnifiedPlayerSheet: React.FC = () => {
  const {
    playerExpanded,
    setPlayerExpanded,
    playerSheetTab,
    setPlayerSheetTab,
    lyricsPanelOpen,
    toggleLyricsPanel,
    lyricsAutoStatus,
    lyricsCandidates,
    activeLyricsProvider,
    selectLyricsCandidate,
    effectiveLyricsOffsetMs,
    setCurrentTrackLyricsOffset,
    nudgeCurrentTrackLyricsOffset,
    snapLyricLineToNow,
    currentTrack,
    queue,
    currentIndex,
    playlists,
    isPlaying,
    isActuallyPlaying,
    positionSec,
    volume,
    muted,
    shuffle,
    repeatMode,
    sleepTimerEndsAt,
    sleepTimerEndOfTrack,
    likedTrackIds,
    downloadedTrackIds,
    downloadingTrackIds,
    audioLab,
    audioCapabilities,
    appearance,
    activeAccentColor,
    activeSecondaryColor,
    togglePlayPause,
    nextTrack,
    prevTrack,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    toggleDownload,
    playQueue,
    removeFromQueue,
    moveQueueItem,
    clearQueue,
    setSleepTimerMinutes,
    setSleepTimerEndOfTrack,
    updateAudioLab,
    updateAppearance,
    updateTrackLyrics,
    scrobbleTrack,
    setAodMode,
    showToast,
  } = useYuma();
  const {
    localDevice,
    connectDevices,
    activeRemoteDevice,
    selectConnectDevice,
    deselectRemoteDevice,
    sendRemoteCommand,
  } = useSocial();
  const [showDevicesPopover, setShowDevicesPopover] = useState(false);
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
  const effectiveTrack = isRemoteControlled ? (remoteTrack ?? currentTrack) : currentTrack;

  // Keep mounted briefly during close so sheet glides smoothly back down to library
  const [rendered, setRendered] = useState(playerExpanded);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (playerExpanded) {
      setRendered(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setVisible(true));
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    } else {
      setVisible(false);
      const timer = window.setTimeout(() => setRendered(false), 460);
      return () => window.clearTimeout(timer);
    }
  }, [playerExpanded]);

  const [showSleepMenu, setShowSleepMenu] = useState(false);
  const [showTempoMenu, setShowTempoMenu] = useState(false);
  const [showLyricsTools, setShowLyricsTools] = useState(false);
  const [sleepNowMs, setSleepNowMs] = useState(() => Date.now());
  const [selectedQuoteLine, setSelectedQuoteLine] = useState<string | null>(null);
  const [targetLang, setTargetLang] = useState('English');
  const [translating, setTranslating] = useState(false);
  const [fetchingLrc, setFetchingLrc] = useState(false);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const [trackMeta, setTrackMeta] = useState<TrackMetaInfo | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  useEffect(() => {
    if (!sleepTimerEndsAt) return;
    setSleepNowMs(Date.now());
    const id = window.setInterval(() => setSleepNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [sleepTimerEndsAt]);

  const lyricsLines = useMemo(() => {
    if (!effectiveTrack) return [];
    if (effectiveTrack.lyrics && effectiveTrack.lyrics.length > 0) return effectiveTrack.lyrics;
    if (effectiveTrack.lrcLyrics) return parseLrc(effectiveTrack.lrcLyrics);
    return [];
  }, [effectiveTrack]);

  useEffect(() => {
    setTrackMeta(null);
    setMetaError(null);
    setLyricsError(null);
  }, [effectiveTrack?.id]);

  if (!rendered || !effectiveTrack) return null;

  const displayPlaying = isRemoteControlled ? Boolean(activeRemoteDevice?.isPlaying) : isPlaying;
  const displayPos = isRemoteControlled ? remoteLivePosSec : positionSec;
  const displayVolume = isRemoteControlled ? (activeRemoteDevice?.volume ?? 0.8) : volume;
  const displayShuffle = isRemoteControlled ? Boolean(activeRemoteDevice?.shuffle) : shuffle;
  const displayRepeat = isRemoteControlled ? (activeRemoteDevice?.repeatMode ?? 'off') : repeatMode;
  const onlineOtherDevices = connectDevices.filter((d) => d.deviceId !== localDevice.deviceId).length;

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

  const isLiked = likedTrackIds.includes(effectiveTrack.id);
  const isDownloaded = downloadedTrackIds.includes(effectiveTrack.id);
  const isDownloading = downloadingTrackIds.includes(effectiveTrack.id);
  const sleepRemainingSec = sleepTimerEndsAt
    ? Math.max(0, Math.ceil((sleepTimerEndsAt - sleepNowMs) / 1000))
    : null;
  const sleepRemainingLabel = sleepTimerEndOfTrack
    ? 'Track end'
    : sleepRemainingSec !== null
      ? `${Math.floor(sleepRemainingSec / 60)}:${String(sleepRemainingSec % 60).padStart(2, '0')}`
      : null;

  const handleFetchLrclib = async () => {
    setFetchingLrc(true);
    setLyricsError(null);
    try {
      const params = new URLSearchParams({
        title: effectiveTrack.title,
        artist: effectiveTrack.artist,
        durationSec: String(Math.round(effectiveTrack.durationSec)),
      });
      if (effectiveTrack.youtubeVideoId) {
        params.set('videoId', effectiveTrack.youtubeVideoId);
      }
      const res = await fetch(`/api/lyrics/auto?${params.toString()}`);
      const data = (await res.json()) as {
        found?: boolean;
        syncedLyrics?: string | null;
        plainLyrics?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setLyricsError(data.error || 'Could not reach LRCLIB');
        return;
      }
      if (data.syncedLyrics) {
        const parsed = parseLrc(data.syncedLyrics);
        if (parsed.length > 0) {
          updateTrackLyrics(effectiveTrack.id, parsed);
          showToast(`Loaded ${parsed.length} synced lines`);
          return;
        }
      }
      if (data.plainLyrics) {
        const rawLines = data.plainLyrics.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const stepMs = Math.max(2400, Math.floor((effectiveTrack.durationSec * 1000) / Math.max(1, rawLines.length)));
        updateTrackLyrics(
          effectiveTrack.id,
          rawLines.map((text, idx) => ({
            timeMs: idx * stepMs,
            endMs: (idx + 1) * stepMs - 100,
            text: text.trim(),
          })),
        );
        showToast('Loaded plain lyrics');
        return;
      }
      setLyricsError('No matching lyrics found for this track.');
    } catch {
      setLyricsError('Unable to reach lyrics service right now.');
    } finally {
      setFetchingLrc(false);
    }
  };

  const handleAiTranslateLyrics = async () => {
    if (lyricsLines.length === 0) {
      setLyricsError('Wait for lyrics to load or fetch lyrics first.');
      return;
    }
    setTranslating(true);
    setLyricsError(null);
    try {
      const res = await fetch('/api/ai/translate-lyrics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: lyricsLines.map((l) => l.text || '...'),
          targetLanguage: targetLang,
          trackTitle: effectiveTrack.title,
          artist: effectiveTrack.artist,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLyricsError(data.error || 'Translation failed');
        return;
      }
      const items = (data.items ?? []) as Array<{
        index: number;
        romanized?: string;
        translation?: string;
      }>;
      const byIdx = new Map(items.map((item) => [item.index, item]));
      const updated = lyricsLines.map((line, i) => {
        const tr = byIdx.get(i);
        if (!tr) return line;
        return {
          ...line,
          romanized: tr.romanized?.trim() || line.romanized,
          translation: tr.translation?.trim() || line.translation,
        };
      });
      updateTrackLyrics(effectiveTrack.id, updated);
      updateAppearance({ showLyricsTranslation: true, showLyricsRomanization: true });
      showToast(`Translated lyrics to ${targetLang}`);
    } catch {
      setLyricsError('Could not reach the translation service.');
    } finally {
      setTranslating(false);
    }
  };

  const handleFetchTrackInsights = async () => {
    setMetaLoading(true);
    setMetaError(null);
    try {
      const params = new URLSearchParams({
        title: effectiveTrack.title,
        artist: effectiveTrack.artist,
      });
      const res = await fetch(`/api/metadata/track-info?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        setMetaError(data.error || 'Could not load track info');
        return;
      }
      if (!data.found) {
        const cleanAlbum = sanitizeAlbumName(
          effectiveTrack.album,
          playlists.map((p) => p.name),
        );
        setTrackMeta({
          source: 'Library',
          headline: `${effectiveTrack.title} - ${effectiveTrack.artist}`,
          subline: [cleanAlbum, effectiveTrack.year, `${effectiveTrack.bpm} BPM`, effectiveTrack.musicalKey]
            .filter(Boolean)
            .join(' · '),
          tags: [effectiveTrack.genre, ...effectiveTrack.moods.filter((m) => m !== 'All')],
        });
        return;
      }
      const cleanDataAlbum = sanitizeAlbumName(
        data.album,
        playlists.map((p) => p.name),
      );
      const parts = [
        cleanDataAlbum ? `Release: ${cleanDataAlbum}` : null,
        data.releaseDate ? data.releaseDate : null,
        data.country ? data.country : null,
      ].filter(Boolean);
      setTrackMeta({
        source: data.source || 'Track info',
        headline: `${data.title} - ${data.artist}`,
        subline: parts.join(' · '),
        tags: Array.isArray(data.tags) ? data.tags : [],
      });
    } catch {
      setMetaError('Could not load track info right now.');
    } finally {
      setMetaLoading(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col bg-[#06070a] text-white overflow-hidden cy-safe-top cy-safe-bottom cyanide-sheet-transition ${
        visible
          ? 'translate-y-0 opacity-100 scale-100 pointer-events-auto'
          : 'translate-y-full opacity-0 scale-[0.985] pointer-events-none'
      }`}
    >
      {/* Ambient background from the current artwork */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          key={`ambient-${effectiveTrack.id}`}
          className="animate-ambient-in absolute inset-0"
          style={{
            background: `radial-gradient(circle at 30% 30%, ${activeAccentColor} 0%, transparent 60%), radial-gradient(circle at 70% 70%, ${activeSecondaryColor} 0%, transparent 60%)`,
            opacity: 0.55,
          }}
        >
          {effectiveTrack.artworkUrl && (
            <img
              src={effectiveTrack.artworkUrl}
              alt=""
              draggable={false}
              className="animate-ambient-art absolute left-1/2 top-1/2 -ml-[60vmax] -mt-[60vmax] w-[120vmax] h-[120vmax] object-cover blur-[110px] saturate-[1.8] opacity-90"
            />
          )}
        </div>
        {appearance.canvasBackdrop && (
          <>
            <div
              className="animate-liquid-a absolute -top-32 -left-32 w-[620px] h-[620px] rounded-full blur-[140px] opacity-40 transition-colors duration-1000"
              style={{ backgroundColor: activeAccentColor }}
            />
            <div
              className="animate-liquid-b absolute -bottom-32 -right-32 w-[660px] h-[660px] rounded-full blur-[150px] opacity-35 transition-colors duration-1000"
              style={{ backgroundColor: activeSecondaryColor }}
            />
          </>
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-black/35 via-black/45 to-black/80" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,rgba(0,0,0,0.45)_100%)]" />
      </div>

      {/* Header */}
      <div className="relative z-10 px-4 sm:px-8 h-16 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setPlayerExpanded(false)}
          className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/85 hover:text-white transition active:scale-90 shrink-0"
          aria-label="Close now playing"
          title="Close"
        >
          <ChevronDown className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-1 p-1 rounded-full liquid-glass overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'player', label: 'Player', icon: Play },
              { id: 'queue', label: 'Queue', icon: ListMusic },
              { id: 'similar', label: 'Similar', icon: Sparkles },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = playerSheetTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPlayerSheetTab(tab.id)}
                className={`h-8 px-3.5 sm:px-4 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-all duration-300 whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-black shadow-md'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className={tab.id === 'player' ? '' : 'hidden sm:inline'}>{tab.label}</span>
                {tab.id === 'queue' && (
                  <span className={`font-mono-tech text-[10px] ${active ? 'text-black/55' : 'text-white/45'}`}>
                    {queue.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 relative">
          <button
            type="button"
            onClick={() => setShowDevicesPopover((v) => !v)}
            className={`relative h-10 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-all duration-300 active:scale-95 ${
              isRemoteControlled || localDevice.audioOutputName
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                : 'bg-white/10 text-white/80 hover:text-white hover:bg-white/20'
            }`}
            title="Connect to a device"
            aria-label="Connect to a device"
          >
            {(isRemoteControlled ? activeRemoteDevice?.audioOutputName : localDevice.audioOutputName) ? (
              <Headphones className="w-4 h-4" />
            ) : (
              <MonitorSpeaker className="w-4 h-4" />
            )}
            <span className="hidden md:inline max-w-[130px] truncate">
              {activeRemoteDevice
                ? activeRemoteDevice.audioOutputName || activeRemoteDevice.name
                : localDevice.audioOutputName || 'Devices'}
            </span>
            {onlineOtherDevices > 0 && !isRemoteControlled && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            )}
          </button>
          <ConnectDevicesPopover
            open={showDevicesPopover}
            onClose={() => setShowDevicesPopover(false)}
            placement="top-right"
          />
          <button
            type="button"
            onClick={() => {
              if (playerSheetTab !== 'player') {
                setPlayerSheetTab('player');
                if (!lyricsPanelOpen) toggleLyricsPanel();
              } else {
                toggleLyricsPanel();
              }
            }}
            className={`h-10 px-3.5 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-all duration-300 active:scale-95 ${
              lyricsPanelOpen && playerSheetTab === 'player'
                ? 'bg-white text-black shadow-lg'
                : 'bg-white/10 text-white/80 hover:text-white hover:bg-white/20'
            }`}
            title={lyricsPanelOpen ? 'Hide lyrics (L)' : 'Show lyrics (L)'}
            aria-label={lyricsPanelOpen ? 'Hide lyrics' : 'Show lyrics'}
            aria-pressed={lyricsPanelOpen && playerSheetTab === 'player'}
          >
            <MicVocal className="w-4 h-4" />
            <span className="hidden sm:inline">Lyrics</span>
          </button>
          <button
            type="button"
            onClick={() => setAodMode(true)}
            className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white transition active:scale-90"
            title="Always-On Display"
            aria-label="Enter Always-On Display"
          >
            <MoonStar className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setPlayerExpanded(false)}
            className="hidden sm:flex w-10 h-10 rounded-full hover:bg-white/10 items-center justify-center text-white/70 hover:text-white transition active:scale-90"
            aria-label="Close player sheet"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className={`relative z-10 flex-1 min-h-0 px-5 sm:px-10 py-4 sm:py-6 ${playerSheetTab === 'player' && lyricsPanelOpen ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        {activeRemoteDevice && (
          <div className="max-w-6xl mx-auto mb-3 px-4 py-2 rounded-2xl bg-emerald-500/15 border border-emerald-400/25 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0 text-emerald-200">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              {activeRemoteDevice.audioOutputName ? (
                <Headphones className="w-4 h-4 text-emerald-300 shrink-0" />
              ) : (
                <MonitorSpeaker className="w-4 h-4 text-emerald-300 shrink-0" />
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
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void selectConnectDevice(localDevice.deviceId)}
                className="px-2.5 py-1 rounded-lg bg-emerald-400/20 hover:bg-emerald-400/30 text-[11px] font-semibold text-emerald-100 transition"
              >
                Play on {localDevice.name}
              </button>
              <button
                type="button"
                onClick={deselectRemoteDevice}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white/85 transition"
              >
                Deselect
              </button>
            </div>
          </div>
        )}
        {playerSheetTab === 'player' && (
          <div
            key={`player-${effectiveTrack.id}`}
            className={`animate-panel-enter mx-auto h-full transition-all duration-500 ${
              lyricsPanelOpen
                ? 'max-w-7xl flex flex-col lg:flex-row gap-6 lg:gap-12 items-stretch'
                : 'max-w-6xl grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-14 items-center min-h-full'
            }`}
          >
            {/* Left column (in lyrics split: desktop side-by-side; hidden on mobile so lyrics take full height) */}
            <div
              className={
                lyricsPanelOpen
                  ? 'hidden lg:flex lg:w-[370px] xl:w-[410px] shrink-0 flex-col gap-4 overflow-y-auto no-scrollbar py-2'
                  : 'contents'
              }
            >
              {/* Artwork */}
              <div className={`flex flex-col items-center gap-3 ${lyricsPanelOpen ? 'mt-auto' : ''}`}>
                <div className={`np-artwork ${displayPlaying ? '' : 'is-paused'}`}>
                  <ArtworkTile
                    track={effectiveTrack}
                    className={
                      lyricsPanelOpen
                        ? 'w-[14.5rem] h-[14.5rem] xl:w-[17.5rem] xl:h-[17.5rem] shadow-[0_28px_60px_-18px_rgba(0,0,0,0.85)] ring-1 ring-white/10 transition-all duration-500'
                        : 'w-[min(78vw,22rem)] h-[min(78vw,22rem)] sm:w-[26rem] sm:h-[26rem] lg:w-[30rem] lg:h-[30rem] shadow-[0_40px_90px_-20px_rgba(0,0,0,0.85)] ring-1 ring-white/10 transition-all duration-500'
                    }
                    roundedClass="rounded-3xl"
                  />
                </div>
              </div>

              {/* Controls */}
              <div className={`w-full mx-auto lg:mx-0 ${lyricsPanelOpen ? 'max-w-md space-y-3.5 mb-auto' : 'max-w-xl space-y-6'}`}>
              <div className="flex items-end justify-between gap-3">
                <div className="min-w-0">
                  <h2
                    className={`font-display font-extrabold tracking-tight text-white truncate ${
                      lyricsPanelOpen ? 'text-2xl xl:text-3xl' : 'text-2xl sm:text-3xl lg:text-4xl'
                    }`}
                  >
                    {effectiveTrack.title}
                  </h2>
                  <p className="text-sm sm:text-base lg:text-lg font-semibold text-white/65 mt-0.5 truncate">
                    {effectiveTrack.artist}
                    {(() => {
                      const cleanAlbum = sanitizeAlbumName(
                        effectiveTrack.album,
                        playlists.map((p) => p.name),
                      );
                      return cleanAlbum ? <span className="text-white/35 font-medium"> · {cleanAlbum}</span> : null;
                    })()}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleDownload(effectiveTrack.id)}
                    disabled={isDownloading}
                    className={`w-11 h-11 rounded-full flex items-center justify-center transition active:scale-90 disabled:opacity-70 ${
                      isDownloaded
                        ? 'bg-emerald-400/20 text-emerald-300'
                        : 'bg-white/10 text-white/75 hover:text-white hover:bg-white/20'
                    }`}
                    title={isDownloading ? 'Caching audio offline…' : isDownloaded ? 'Saved offline (click to remove)' : 'Save audio offline'}
                  >
                    {isDownloading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : isDownloaded ? (
                      <Check className="w-4 h-4" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleLike(effectiveTrack.id)}
                    className={`w-11 h-11 rounded-full flex items-center justify-center transition active:scale-90 ${
                      isLiked
                        ? 'bg-rose-500/20 text-rose-400'
                        : 'bg-white/10 text-white/75 hover:text-white hover:bg-white/20'
                    }`}
                    aria-label={isLiked ? 'Unlike' : 'Like'}
                  >
                    <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
                  </button>
                </div>
              </div>

              <div className="pt-1">
                <PlaybackScrubber
                  positionSec={displayPos}
                  durationSec={effectiveTrack.durationSec}
                  accentColor={activeAccentColor}
                  secondaryColor={activeSecondaryColor}
                  onSeek={handleSeek}
                  showTimestamps
                />
              </div>

              {/* Transport */}
              <div className="flex items-center justify-between gap-2 max-w-md mx-auto lg:mx-0">
                <button
                  type="button"
                  onClick={handleShuffle}
                  className={`w-11 h-11 rounded-full flex items-center justify-center transition active:scale-90 ${
                    displayShuffle ? 'text-cyan-300 bg-white/10' : 'text-white/55 hover:text-white hover:bg-white/10'
                  }`}
                  aria-label="Toggle shuffle"
                >
                  <Shuffle className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={handlePrev}
                  className="w-14 h-14 rounded-full hover:bg-white/10 flex items-center justify-center text-white transition active:scale-90"
                  aria-label="Previous track"
                >
                  <SkipBack className="w-7 h-7 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={handlePlayPause}
                  className="w-[4.5rem] h-[4.5rem] rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-90 transition-transform duration-300 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.8)]"
                  aria-label={displayPlaying ? 'Pause' : 'Play'}
                >
                  <span className="morph-icon w-8 h-8">
                    <Pause className={`w-8 h-8 fill-current ${displayPlaying ? 'morph-in' : 'morph-out'}`} />
                    <Play className={`w-8 h-8 fill-current ml-1 ${displayPlaying ? 'morph-out' : 'morph-in'}`} />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleNext}
                  className="w-14 h-14 rounded-full hover:bg-white/10 flex items-center justify-center text-white transition active:scale-90"
                  aria-label="Next track"
                >
                  <SkipForward className="w-7 h-7 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={handleRepeat}
                  className={`w-11 h-11 rounded-full flex items-center justify-center transition active:scale-90 ${
                    displayRepeat !== 'off'
                      ? 'text-cyan-300 bg-white/10'
                      : 'text-white/55 hover:text-white hover:bg-white/10'
                  }`}
                  aria-label="Cycle repeat"
                >
                  {displayRepeat === 'one' ? <Repeat1 className="w-5 h-5" /> : <Repeat className="w-5 h-5" />}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-2.5">
                <QualityBadge track={effectiveTrack} />
                {isNativeApp() &&
                  appearance.lowDataMode &&
                  !isRemoteControlled &&
                  effectiveTrack.source !== 'local' &&
                  !effectiveTrack.localObjectUrl && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wider uppercase bg-amber-500/15 border border-amber-400/35 text-amber-200">
                      LOW DATA
                    </span>
                  )}
                <span className="text-[11px] font-mono-tech text-white/40">
                  {effectiveTrack.bitDepth || 16}-bit · {effectiveTrack.bpm} BPM · {effectiveTrack.musicalKey}
                </span>
              </div>

              {/* Volume & tools */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <div className="hidden md:flex items-center gap-2 liquid-glass-subtle rounded-full px-3.5 h-9">
                  <button
                    type="button"
                    onClick={() => {
                      if (isRemoteControlled) {
                        void sendRemoteCommand('volume', { volume: displayVolume > 0 ? 0 : 0.8 });
                      } else {
                        toggleMute();
                      }
                    }}
                    className="text-white/65 hover:text-white"
                  >
                    {(!isRemoteControlled && muted) || displayVolume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={!isRemoteControlled && muted ? 0 : displayVolume}
                    onChange={(e) => handleVolume(Number(e.target.value))}
                    className="yuma-slider w-24"
                    aria-label="Volume"
                  />
                </div>

                {/* Tempo/Pitch Quick Control */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowTempoMenu((v) => !v);
                      setShowSleepMenu(false);
                    }}
                    className="h-9 px-3.5 rounded-full liquid-glass-subtle text-xs text-white/80 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Gauge className="w-3.5 h-3.5" />
                    <span className="font-mono-tech">
                      {audioLab.tempo.toFixed(2)}x · {audioLab.pitchSemitones >= 0 ? `+${audioLab.pitchSemitones}` : audioLab.pitchSemitones}st
                    </span>
                  </button>
                  {showTempoMenu && (
                    <div className="animate-modal-enter absolute left-0 bottom-11 z-30 w-64 liquid-glass rounded-xl p-4 space-y-3 shadow-2xl">
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-white/70">Tempo</span>
                          <span className="font-mono-tech text-white">{audioLab.tempo.toFixed(2)}x</span>
                        </div>
                        <input
                          type="range"
                          min={0.5}
                          max={2.0}
                          step={0.05}
                          value={audioLab.tempo}
                          onChange={(e) => updateAudioLab({ tempo: Number(e.target.value) })}
                          className="yuma-slider w-full"
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-white/70">Preserve pitch</span>
                        <button
                          type="button"
                          onClick={() => updateAudioLab({ preservePitch: !(audioLab.preservePitch !== false) })}
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold transition ${
                            audioLab.preservePitch !== false
                              ? 'bg-signature text-white'
                              : 'bg-white/15 text-white/75'
                          }`}
                        >
                          {audioLab.preservePitch !== false ? 'On' : 'Varispeed'}
                        </button>
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className={audioCapabilities.independentPitch || audioCapabilities.varispeedPitch ? 'text-white/70' : 'text-white/40'}>
                            Pitch
                          </span>
                          <span className="font-mono-tech text-white">{audioLab.pitchSemitones} st</span>
                        </div>
                        <input
                          type="range"
                          min={-6}
                          max={6}
                          step={1}
                          disabled={!audioCapabilities.independentPitch && !audioCapabilities.varispeedPitch}
                          value={audioLab.pitchSemitones}
                          onChange={(e) => updateAudioLab({ pitchSemitones: Number(e.target.value) })}
                          className="yuma-slider w-full disabled:opacity-35"
                        />
                        {!audioCapabilities.independentPitch && !audioCapabilities.varispeedPitch && (
                          <p className="text-[10px] leading-snug text-white/45">
                            {audioCapabilities.reasons.pitch || 'Turn off Preserve pitch for varispeed shift.'}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => updateAudioLab({ tempo: 1.0, pitchSemitones: 0, preservePitch: true })}
                        className="w-full py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-white"
                      >
                        Reset to 1.0x / 0st
                      </button>
                    </div>
                  )}
                </div>

                {/* Sleep Timer */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowSleepMenu((v) => !v);
                      setShowTempoMenu(false);
                    }}
                    className={`h-9 px-3.5 rounded-full liquid-glass-subtle text-xs flex items-center gap-1.5 whitespace-nowrap ${
                      sleepRemainingLabel ? 'text-cyan-300 border border-cyan-300/30' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span className="font-mono-tech">
                      {sleepRemainingLabel ? `Sleep ${sleepRemainingLabel}` : 'Sleep'}
                    </span>
                  </button>
                  {showSleepMenu && (
                    <div className="animate-modal-enter absolute left-0 bottom-11 z-30 w-48 liquid-glass rounded-xl p-1.5 shadow-2xl space-y-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSleepTimerEndOfTrack(!sleepTimerEndOfTrack);
                          setShowSleepMenu(false);
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg hover:bg-white/10 text-xs flex items-center justify-between ${
                          sleepTimerEndOfTrack ? 'text-cyan-300 font-semibold' : 'text-white/85'
                        }`}
                      >
                        <span>End of track</span>
                        {sleepTimerEndOfTrack && <Check className="w-3.5 h-3.5" />}
                      </button>
                      <div className="my-1 border-t border-white/10" />
                      {[1, 5, 10, 20, 30, 60].map((min) => (
                        <button
                          key={min}
                          type="button"
                          onClick={() => {
                            setSleepTimerMinutes(min);
                            setShowSleepMenu(false);
                          }}
                          className="w-full text-left px-3 py-1.5 rounded-lg hover:bg-white/10 text-xs text-white/85"
                        >
                          {min === 1 ? '1 minute' : `${min} minutes`}
                        </button>
                      ))}
                      {(sleepTimerEndsAt || sleepTimerEndOfTrack) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSleepTimerMinutes(null);
                            setShowSleepMenu(false);
                          }}
                          className="w-full text-left px-3 py-1.5 rounded-lg hover:bg-red-500/20 text-xs text-red-300"
                        >
                          Turn Off Timer
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setPlayerSheetTab('similar')}
                  className="h-9 px-3.5 rounded-full bg-white/10 hover:bg-white/20 text-xs text-white font-semibold flex items-center gap-1.5 whitespace-nowrap transition active:scale-95"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Similar songs
                </button>

                <button
                  type="button"
                  onClick={handleFetchTrackInsights}
                  disabled={metaLoading}
                  className="h-9 px-3.5 rounded-full liquid-glass-subtle text-xs text-white/80 hover:text-white flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  {metaLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Info className="w-3.5 h-3.5" />}
                  Track info
                </button>

                <button
                  type="button"
                  onClick={() => scrobbleTrack(effectiveTrack, 'manual')}
                  className="h-9 px-3.5 rounded-full liquid-glass-subtle text-xs text-white/80 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5 text-emerald-300" />
                  Scrobble
                </button>
              </div>

              {metaError && (
                <p className="text-xs text-amber-200/90 bg-amber-500/10 border border-amber-400/20 rounded-xl px-3.5 py-2">
                  {metaError}
                </p>
              )}

              {trackMeta && (
                <div className="animate-card-enter liquid-glass-subtle rounded-2xl p-4 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between text-white/60 font-mono-tech">
                    <span>{trackMeta.source}</span>
                    {trackMeta.subline && <span className="truncate ml-2">{trackMeta.subline}</span>}
                  </div>
                  {trackMeta.headline && <p className="text-sm font-medium text-white">{trackMeta.headline}</p>}
                  {trackMeta.summary && (
                    <p className="text-white/75 leading-relaxed line-clamp-3">{trackMeta.summary}</p>
                  )}
                  {trackMeta.tags && trackMeta.tags.length > 0 && (
                    <p className="text-white/50">Tags: {trackMeta.tags.join(' · ')}</p>
                  )}
                </div>
              )}
              </div>
            </div>

            {/* Right column: Apple Music side-by-side lyrics on desktop, full-screen lyrics on mobile */}
            {lyricsPanelOpen && (
              <div
                key={`lyrics-side-${effectiveTrack.id}`}
                className="animate-panel-enter flex-1 min-w-0 h-full flex flex-col overflow-hidden relative"
              >
                {/* Compact mobile header while viewing lyrics so playback stays controllable */}
                <div className="lg:hidden flex items-center gap-3 pb-3 mb-2 border-b border-white/10 shrink-0">
                  <ArtworkTile track={effectiveTrack} className="w-11 h-11 shrink-0" roundedClass="rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-white truncate">{effectiveTrack.title}</p>
                    <p className="text-xs text-white/55 truncate">{effectiveTrack.artist}</p>
                  </div>
                  <button
                    type="button"
                    onClick={handlePlayPause}
                    className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center active:scale-90 transition shrink-0"
                    aria-label={displayPlaying ? 'Pause' : 'Play'}
                  >
                    {displayPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto pr-1 sm:pr-3 space-y-4 relative">
            {/* Toggle for lyrics options */}
            <div className="sticky top-0 z-20 flex flex-col items-end gap-2 pointer-events-none">
              <div className="pointer-events-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowLyricsTools((v) => !v)}
                  className={`h-9 px-4 rounded-full text-xs font-semibold flex items-center gap-2 transition shadow-lg ${
                    showLyricsTools
                      ? 'bg-white text-black'
                      : 'liquid-glass text-white/85 hover:text-white'
                  }`}
                  aria-expanded={showLyricsTools}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Options</span>
                  {effectiveLyricsOffsetMs !== 0 && (
                    <span className={`font-mono-tech text-[11px] ${showLyricsTools ? 'text-black/70' : 'text-cyan-300'}`}>
                      {effectiveLyricsOffsetMs > 0 ? '+' : ''}
                      {(effectiveLyricsOffsetMs / 1000).toFixed(2)}s
                    </span>
                  )}
                </button>
              </div>

              {showLyricsTools && (
                <div className="pointer-events-auto animate-modal-enter w-full liquid-glass rounded-3xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3 shadow-2xl">
                  <div className="flex items-center gap-3 min-w-0">
                    <ArtworkTile track={effectiveTrack} size="xs" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate">{effectiveTrack.title}</p>
                      <p className="text-xs text-white/55 truncate">
                        {effectiveTrack.artist} ·{' '}
                        {lyricsAutoStatus === 'loading'
                          ? 'Finding lyrics…'
                          : lyricsLines.length > 0
                            ? activeLyricsProvider
                              ? `Synced · ${activeLyricsProvider}`
                              : 'Synced'
                            : 'No lyrics yet'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {lyricsCandidates.length > 1 && (
                      <select
                        value={Math.max(
                          0,
                          lyricsCandidates.findIndex((c) => c.provider === activeLyricsProvider),
                        )}
                        onChange={(e) => selectLyricsCandidate(Number(e.target.value))}
                        className="h-8 px-2.5 rounded-full bg-[#14141c] border border-white/10 text-xs text-white focus:outline-none"
                        aria-label="Lyrics source provider"
                        title="Switch lyrics provider"
                      >
                        {lyricsCandidates.map((c, idx) => (
                          <option key={c.id} value={idx}>
                            {c.provider}
                            {c.wordTimed ? ' (word)' : c.synced ? ' (synced)' : ' (plain)'}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={handleFetchLrclib}
                      disabled={fetchingLrc}
                      className="h-8 px-3 rounded-lg bg-white/[0.09] hover:bg-white/[0.16] border border-white/12 text-xs font-medium text-white flex items-center gap-1.5 transition disabled:opacity-50 whitespace-nowrap"
                    >
                      {fetchingLrc || lyricsAutoStatus === 'loading' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Globe className="w-3.5 h-3.5" />
                      )}
                      {lyricsLines.length > 0 ? 'Re-sync' : 'Find lyrics'}
                    </button>

                    <div className="flex items-center gap-1.5">
                      <select
                        value={targetLang}
                        onChange={(e) => setTargetLang(e.target.value)}
                        className="h-8 px-2.5 rounded-full bg-[#14141c] border border-white/10 text-xs text-white focus:outline-none"
                        aria-label="Translation language"
                      >
                        {TRANSLATION_LANGUAGES.map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleAiTranslateLyrics}
                        disabled={translating || lyricsLines.length === 0}
                        className="h-8 px-3.5 rounded-full bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition disabled:opacity-45 whitespace-nowrap"
                      >
                        {translating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Languages className="w-3.5 h-3.5" />
                        )}
                        Translate
                      </button>
                    </div>

                    {/* Per-track sync offset */}
                    <div className="flex items-center gap-0.5 bg-white/[0.05] rounded-lg px-2 py-1 border border-white/10 text-xs">
                      <span className="text-white/50 mr-1">Sync</span>
                      <button
                        type="button"
                        onClick={() => nudgeCurrentTrackLyricsOffset(-1000)}
                        className="px-1.5 hover:text-white text-white/65"
                        title="Shift lyrics 1 second earlier"
                      >
                        -1s
                      </button>
                      <button
                        type="button"
                        onClick={() => nudgeCurrentTrackLyricsOffset(-250)}
                        className="px-1.5 hover:text-white text-white/75"
                        title="Shift lyrics 0.25s earlier"
                      >
                        -0.25s
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentTrackLyricsOffset(0);
                          updateAudioLab({ lyricsSyncOffsetMs: 0 });
                        }}
                        className="font-mono-tech text-cyan-200 hover:text-white px-1.5 min-w-[3.2rem] text-center"
                        title="Click to reset sync offset to 0.0s"
                      >
                        {effectiveLyricsOffsetMs >= 0 ? '+' : ''}
                        {(effectiveLyricsOffsetMs / 1000).toFixed(2)}s
                      </button>
                      <button
                        type="button"
                        onClick={() => nudgeCurrentTrackLyricsOffset(250)}
                        className="px-1.5 hover:text-white text-white/75"
                        title="Shift lyrics 0.25s later"
                      >
                        +0.25s
                      </button>
                      <button
                        type="button"
                        onClick={() => nudgeCurrentTrackLyricsOffset(1000)}
                        className="px-1.5 hover:text-white text-white/65"
                        title="Shift lyrics 1 second later"
                      >
                        +1s
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        updateAppearance({ showLyricsRomanization: !appearance.showLyricsRomanization })
                      }
                      className={`h-8 px-2.5 rounded-lg border text-xs transition ${
                        appearance.showLyricsRomanization
                          ? 'bg-white/15 border-white/25 text-white'
                          : 'bg-white/[0.04] border-white/10 text-white/50'
                      }`}
                    >
                      Romaji
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateAppearance({ showLyricsTranslation: !appearance.showLyricsTranslation })
                      }
                      className={`h-8 px-2.5 rounded-lg border text-xs flex items-center gap-1 transition ${
                        appearance.showLyricsTranslation
                          ? 'bg-white/15 border-white/25 text-white'
                          : 'bg-white/[0.04] border-white/10 text-white/50'
                      }`}
                    >
                      <Languages className="w-3.5 h-3.5" />
                      Translation
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowLyricsTools(false)}
                      className="w-8 h-8 rounded-lg hover:bg-white/12 flex items-center justify-center text-white/60 hover:text-white transition"
                      aria-label="Close lyrics controls"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {lyricsError && (
              <div className="liquid-glass-subtle rounded-xl px-4 py-3 border-amber-400/30 text-xs text-amber-200">
                {lyricsError}
              </div>
            )}

            {lyricsAutoStatus === 'loading' && lyricsLines.length === 0 ? (
              <div className="py-24 flex flex-col items-center justify-center gap-3 text-center">
                <Loader2 className="w-7 h-7 text-cyan-300 animate-spin" />
                <p className="text-base font-medium text-white">Finding lyrics…</p>
                <p className="text-xs text-white/50">Matching exact timestamps for &ldquo;{effectiveTrack.title}&rdquo;</p>
              </div>
            ) : lyricsLines.length === 0 ? (
              <div className="liquid-glass rounded-3xl p-8 sm:p-12 text-center space-y-4">
                <p className="font-display text-xl font-bold text-white">No lyrics found yet</p>
                <p className="text-sm text-white/55">
                  We couldn&rsquo;t match synced lyrics automatically for this track.
                </p>
                <button
                  type="button"
                  onClick={handleFetchLrclib}
                  disabled={fetchingLrc}
                  className="btn-primary h-10 px-5 text-xs sm:text-sm mx-auto"
                >
                  {fetchingLrc ? <Loader2 className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4" />}
                  Search lyrics again
                </button>
              </div>
            ) : (
              <>
                <AppleLyricsView
                  lines={lyricsLines}
                  positionSec={displayPos}
                  durationSec={effectiveTrack.durationSec}
                  isPlaying={displayPlaying}
                  isActuallyPlaying={isRemoteControlled ? displayPlaying : isActuallyPlaying}
                  syncOffsetMs={effectiveLyricsOffsetMs}
                  showRomanization={appearance.showLyricsRomanization}
                  showTranslation={appearance.showLyricsTranslation}
                  accentColor={activeAccentColor}
                  onSeek={handleSeek}
                  onSelectQuote={(line) => setSelectedQuoteLine(line)}
                  onSnapLineToNow={snapLyricLineToNow}
                />
              </>
            )}
                </div>
              </div>
            )}
          </div>
        )}

        {playerSheetTab === 'similar' && (
          <div key={`similar-${effectiveTrack.id}`} className="animate-panel-enter max-w-5xl mx-auto pb-8">
            <AiSimilarTracksPanel />
          </div>
        )}

        {playerSheetTab === 'queue' && (
          <div key="queue-panel" className="animate-panel-enter max-w-3xl mx-auto space-y-3">
            <div className="flex items-center justify-between px-1 gap-3">
              <div className="flex items-baseline gap-2.5">
                <h3 className="section-title">Up Next</h3>
                <span className="text-xs text-white/50 font-medium">
                  {queue.length} {queue.length === 1 ? 'song' : 'songs'}
                </span>
              </div>
              {queue.length > 1 && (
                <button
                  type="button"
                  onClick={clearQueue}
                  className="h-8 px-3 rounded-full bg-white/[0.07] hover:bg-white/[0.14] text-xs font-semibold text-white/75 hover:text-white transition active:scale-95"
                >
                  Clear queue
                </button>
              )}
            </div>
            <div className="liquid-glass rounded-3xl p-2 space-y-0.5 stagger">
              {queue.map((track, idx) => {
                const isCur = idx === currentIndex;
                return (
                  <div
                    key={`${track.id}-${idx}`}
                    style={{ ['--i' as string]: Math.min(idx, 20) } as React.CSSProperties}
                    className={`group flex items-center gap-3 px-3 py-2.5 rounded-2xl transition ${
                      isCur ? 'bg-white/[0.12]' : 'hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="w-6 flex justify-end text-xs font-mono-tech text-white/40">
                      {isCur ? (
                        <span className={`eq-bars text-cyan-300 ${isPlaying ? '' : 'is-paused'}`}>
                          <span />
                          <span />
                          <span />
                          <span />
                        </span>
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => playQueue(queue, idx)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left"
                    >
                      <ArtworkTile track={track} size="xs" />
                      <div className="min-w-0">
                        <p className={`text-sm font-semibold truncate ${isCur ? 'text-cyan-300' : 'text-white'}`}>
                          {track.title}
                        </p>
                        <p className="text-xs text-white/50 truncate">
                          {track.artist} · {formatDuration(track.durationSec)}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveQueueItem(idx, idx - 1)}
                        disabled={idx === 0}
                        className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/50 hover:text-white disabled:opacity-25"
                        aria-label="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveQueueItem(idx, idx + 1)}
                        disabled={idx === queue.length - 1}
                        className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/50 hover:text-white disabled:opacity-25"
                        aria-label="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromQueue(idx)}
                        disabled={queue.length <= 1}
                        className="w-7 h-7 rounded-lg hover:bg-red-500/20 flex items-center justify-center text-white/45 hover:text-red-300 disabled:opacity-25"
                        aria-label="Remove from queue"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Shareable PNG Lyric Card */}
      {selectedQuoteLine && (
        <LyricShareCardModal
          track={effectiveTrack}
          lines={lyricsLines}
          initialLineText={selectedQuoteLine}
          accentColor={activeAccentColor}
          secondaryColor={activeSecondaryColor}
          onClose={() => setSelectedQuoteLine(null)}
          onToast={showToast}
        />
      )}
    </div>
  );
};
