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
  Heart,
  Info,
  Languages,
  ListMusic,
  Loader2,
  MicVocal,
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
import { parseLrc } from '../utils/lrcParser';
import { formatDuration } from '../utils/format';
import { ArtworkTile } from './ArtworkTile';
import { AppleLyricsView } from './AppleLyricsView';
import { AiSimilarTracksPanel } from './AiSimilarTracksPanel';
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
    lyricsAutoStatus,
    effectiveLyricsOffsetMs,
    setCurrentTrackLyricsOffset,
    nudgeCurrentTrackLyricsOffset,
    snapLyricLineToNow,
    currentTrack,
    queue,
    currentIndex,
    isPlaying,
    isActuallyPlaying,
    positionSec,
    volume,
    muted,
    shuffle,
    repeatMode,
    sleepTimerEndsAt,
    likedTrackIds,
    downloadedTrackIds,
    audioLab,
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
    setSleepTimerMinutes,
    updateAudioLab,
    updateAppearance,
    updateTrackLyrics,
    scrobbleTrack,
    setAodMode,
    showToast,
  } = useYuma();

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
    if (!currentTrack) return [];
    if (currentTrack.lyrics && currentTrack.lyrics.length > 0) return currentTrack.lyrics;
    if (currentTrack.lrcLyrics) return parseLrc(currentTrack.lrcLyrics);
    return [];
  }, [currentTrack]);

  useEffect(() => {
    setTrackMeta(null);
    setMetaError(null);
    setLyricsError(null);
  }, [currentTrack?.id]);

  if (!rendered || !currentTrack) return null;

  const isLiked = likedTrackIds.includes(currentTrack.id);
  const isDownloaded = downloadedTrackIds.includes(currentTrack.id);
  const sleepRemainingSec = sleepTimerEndsAt
    ? Math.max(0, Math.ceil((sleepTimerEndsAt - sleepNowMs) / 1000))
    : null;
  const sleepRemainingLabel =
    sleepRemainingSec !== null
      ? `${Math.floor(sleepRemainingSec / 60)}:${String(sleepRemainingSec % 60).padStart(2, '0')}`
      : null;

  const handleFetchLrclib = async () => {
    setFetchingLrc(true);
    setLyricsError(null);
    try {
      const params = new URLSearchParams({
        title: currentTrack.title,
        artist: currentTrack.artist,
        durationSec: String(Math.round(currentTrack.durationSec)),
      });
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
          updateTrackLyrics(currentTrack.id, parsed);
          showToast(`Loaded ${parsed.length} synced lines`);
          return;
        }
      }
      if (data.plainLyrics) {
        const rawLines = data.plainLyrics.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const stepMs = Math.max(2400, Math.floor((currentTrack.durationSec * 1000) / Math.max(1, rawLines.length)));
        updateTrackLyrics(
          currentTrack.id,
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
          trackTitle: currentTrack.title,
          artist: currentTrack.artist,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLyricsError(data.error || 'AI translation failed');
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
      updateTrackLyrics(currentTrack.id, updated);
      updateAppearance({ showLyricsTranslation: true, showLyricsRomanization: true });
      showToast(`Translated lyrics to ${targetLang}`);
    } catch {
      setLyricsError('Could not connect to AI translation endpoint.');
    } finally {
      setTranslating(false);
    }
  };

  const handleFetchTrackInsights = async () => {
    setMetaLoading(true);
    setMetaError(null);
    try {
      const params = new URLSearchParams({
        title: currentTrack.title,
        artist: currentTrack.artist,
      });
      const res = await fetch(`/api/metadata/track-info?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        setMetaError(data.error || 'Track insights lookup failed');
        return;
      }
      if (!data.found) {
        setTrackMeta({
          source: 'Cyanide Local Catalog',
          headline: `${currentTrack.title} — ${currentTrack.artist}`,
          subline: `${currentTrack.album} · ${currentTrack.year} · ${currentTrack.bpm} BPM · ${currentTrack.musicalKey}`,
          tags: [currentTrack.genre, ...currentTrack.moods.filter((m) => m !== 'All')],
        });
        return;
      }
      const parts = [
        data.album ? `Release: ${data.album}` : null,
        data.releaseDate ? data.releaseDate : null,
        data.country ? data.country : null,
      ].filter(Boolean);
      setTrackMeta({
        source: data.source || 'Track Insights',
        headline: `${data.title} — ${data.artist}`,
        subline: parts.join(' · '),
        tags: Array.isArray(data.tags) ? data.tags : [],
      });
    } catch {
      setMetaError('Unable to reach Track Insights service.');
    } finally {
      setMetaLoading(false);
    }
  };

  const copyQuoteCard = async (line: string) => {
    const payload = `"${line}" — ${currentTrack.title} (${currentTrack.artist})`;
    try {
      await navigator.clipboard.writeText(payload);
      showToast('Copied lyric quote to clipboard');
    } catch {
      showToast(payload);
    }
    setSelectedQuoteLine(null);
  };

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-[#050a12]/95 backdrop-blur-3xl text-white overflow-hidden cyanide-sheet-transition ${
        visible
          ? 'translate-y-0 opacity-100 scale-100 pointer-events-auto'
          : 'translate-y-full opacity-0 scale-[0.985] pointer-events-none'
      }`}
    >
      {/* Fluid Canvas Backdrop Aura */}
      {appearance.canvasBackdrop && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div
            className="animate-liquid-a absolute -top-24 -left-24 w-[560px] h-[560px] rounded-full blur-[135px] opacity-35 transition-colors duration-1000"
            style={{ backgroundColor: activeAccentColor }}
          />
          <div
            className="animate-liquid-b absolute -bottom-24 -right-24 w-[600px] h-[600px] rounded-full blur-[145px] opacity-30 transition-colors duration-1000"
            style={{ backgroundColor: activeSecondaryColor }}
          />
        </div>
      )}

      {/* Top Header */}
      <div className="relative z-10 px-4 sm:px-8 h-16 flex items-center justify-between gap-2 border-b border-white/[0.08]">
        <button
          type="button"
          onClick={() => setPlayerExpanded(false)}
          className="h-9 px-3 rounded-xl hover:bg-white/10 flex items-center gap-2 text-xs text-white/75 hover:text-white transition active:scale-95 whitespace-nowrap shrink-0"
        >
          <ChevronDown className="w-4 h-4" />
          <span className="hidden sm:inline">Back to Library</span>
        </button>

        {/* Unified 4-Tab Switcher */}
        <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.06] border border-white/10 overflow-x-auto">
          {(
            [
              { id: 'player', label: 'Player', icon: Play },
              { id: 'lyrics', label: 'Lyrics', icon: MicVocal },
              { id: 'similar', label: 'Similar AI', icon: Sparkles },
              { id: 'queue', label: `Queue (${queue.length})`, icon: ListMusic },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = playerSheetTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPlayerSheetTab(tab.id)}
                className={`h-8 px-3 sm:px-3.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all duration-200 whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-black shadow-sm scale-[1.01]'
                    : 'text-white/65 hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setAodMode(true)}
            className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-white/65 hover:text-white transition active:scale-95"
            title="Always-On Display"
            aria-label="Enter Always-On Display"
          >
            <MoonStar className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setPlayerExpanded(false)}
            className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-white/65 hover:text-white transition active:scale-95"
            aria-label="Close player sheet"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 overflow-y-auto px-5 sm:px-10 py-6">
        {playerSheetTab === 'player' && (
          <div
            key={`player-${currentTrack.id}`}
            className="animate-panel-enter max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-center min-h-full"
          >
            {/* Left Artwork (Clean, Zero Wave Overlay) */}
            <div className="lg:col-span-5 flex flex-col items-center gap-4">
              <div
                className={`p-2.5 rounded-3xl liquid-glass transition-transform duration-500 ${
                  isPlaying ? 'scale-100 animate-artwork-breathe' : 'scale-[0.96]'
                }`}
              >
                <ArtworkTile
                  track={currentTrack}
                  className="w-64 h-64 sm:w-80 sm:h-80 shadow-2xl"
                  roundedClass="rounded-2xl"
                />
              </div>
              <p className="text-xs font-mono-tech text-white/50 text-center">
                {currentTrack.codecLabel} · {(currentTrack.sampleRateHz / 1000).toFixed(1)} kHz / {currentTrack.bitDepth}-bit · {currentTrack.bpm} BPM · Key {currentTrack.musicalKey}
              </p>
            </div>

            {/* Right Controls */}
            <div className="lg:col-span-7 space-y-6">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h2 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-white truncate">
                    {currentTrack.title}
                  </h2>
                  <p className="text-base text-white/65 mt-1 truncate">
                    {currentTrack.artist} · {currentTrack.album}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleDownload(currentTrack.id)}
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center transition active:scale-95 ${
                      isDownloaded
                        ? 'bg-emerald-500/20 border-emerald-400/30 text-emerald-300'
                        : 'bg-white/[0.06] border-white/10 text-white/70 hover:text-white'
                    }`}
                    title={isDownloaded ? 'Cached Offline' : 'Save Offline'}
                  >
                    {isDownloaded ? <Check className="w-4 h-4" /> : <Download className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleLike(currentTrack.id)}
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center transition active:scale-95 ${
                      isLiked
                        ? 'bg-rose-500/20 border-rose-400/30 text-rose-400'
                        : 'bg-white/[0.06] border-white/10 text-white/70 hover:text-white'
                    }`}
                    aria-label={isLiked ? 'Unlike' : 'Like'}
                  >
                    <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Interactive Click & Drag Progress Scrubber */}
              <div className="pt-1">
                <PlaybackScrubber
                  positionSec={positionSec}
                  durationSec={currentTrack.durationSec}
                  accentColor={activeAccentColor}
                  secondaryColor={activeSecondaryColor}
                  onSeek={seekTo}
                  showTimestamps
                />
              </div>

              {/* Transport */}
              <div className="flex items-center justify-between gap-2 max-w-md mx-auto lg:mx-0">
                <button
                  type="button"
                  onClick={toggleShuffle}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition active:scale-95 ${
                    shuffle ? 'text-cyan-300 bg-white/10' : 'text-white/55 hover:text-white hover:bg-white/10'
                  }`}
                  aria-label="Toggle shuffle"
                >
                  <Shuffle className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={prevTrack}
                  className="w-11 h-11 rounded-full hover:bg-white/10 flex items-center justify-center text-white/85 hover:text-white transition active:scale-90"
                  aria-label="Previous track"
                >
                  <SkipBack className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={togglePlayPause}
                  className="w-14 h-14 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 transition shadow-xl"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? (
                    <Pause className="w-6 h-6 fill-current" />
                  ) : (
                    <Play className="w-6 h-6 fill-current ml-0.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={nextTrack}
                  className="w-11 h-11 rounded-full hover:bg-white/10 flex items-center justify-center text-white/85 hover:text-white transition active:scale-90"
                  aria-label="Next track"
                >
                  <SkipForward className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={cycleRepeat}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition active:scale-95 ${
                    repeatMode !== 'off'
                      ? 'text-cyan-300 bg-white/10'
                      : 'text-white/55 hover:text-white hover:bg-white/10'
                  }`}
                  aria-label="Cycle repeat"
                >
                  {repeatMode === 'one' ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
                </button>
              </div>

              {/* Volume & Utility Actions */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <div className="flex items-center gap-2 liquid-glass-subtle rounded-xl px-3 py-2">
                  <button type="button" onClick={toggleMute} className="text-white/65 hover:text-white">
                    {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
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
                    className="h-9 px-3 rounded-xl liquid-glass-subtle text-xs text-white/80 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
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
                          max={1.75}
                          step={0.05}
                          value={audioLab.tempo}
                          onChange={(e) => updateAudioLab({ tempo: Number(e.target.value) })}
                          className="yuma-slider w-full"
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-white/70">Pitch</span>
                          <span className="font-mono-tech text-white">{audioLab.pitchSemitones} st</span>
                        </div>
                        <input
                          type="range"
                          min={-6}
                          max={6}
                          step={1}
                          value={audioLab.pitchSemitones}
                          onChange={(e) => updateAudioLab({ pitchSemitones: Number(e.target.value) })}
                          className="yuma-slider w-full"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => updateAudioLab({ tempo: 1.0, pitchSemitones: 0 })}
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
                    className={`h-9 px-3 rounded-xl liquid-glass-subtle text-xs flex items-center gap-1.5 whitespace-nowrap ${
                      sleepRemainingLabel ? 'text-cyan-300 border border-cyan-300/30' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span className="font-mono-tech">
                      {sleepRemainingLabel ? `Sleep ${sleepRemainingLabel}` : 'Sleep Timer'}
                    </span>
                  </button>
                  {showSleepMenu && (
                    <div className="animate-modal-enter absolute left-0 bottom-11 z-30 w-44 liquid-glass rounded-xl p-1.5 shadow-2xl space-y-0.5">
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
                      {sleepTimerEndsAt && (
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

                {/* Jump to AI Similar */}
                <button
                  type="button"
                  onClick={() => setPlayerSheetTab('similar')}
                  className="h-9 px-3 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-300/25 text-xs text-cyan-200 font-medium flex items-center gap-1.5 whitespace-nowrap transition"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Find Similar AI
                </button>

                {/* Zero-Key Track Insights */}
                <button
                  type="button"
                  onClick={handleFetchTrackInsights}
                  disabled={metaLoading}
                  className="h-9 px-3 rounded-xl liquid-glass-subtle text-xs text-white/80 hover:text-white flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  {metaLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Info className="w-3.5 h-3.5" />}
                  Track Insights
                </button>

                {/* Built-in Cyanide Scrobbler */}
                <button
                  type="button"
                  onClick={() => scrobbleTrack(currentTrack, 'manual')}
                  className="h-9 px-3 rounded-xl liquid-glass-subtle text-xs text-white/80 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5 text-emerald-300" />
                  Scrobble Now
                </button>
              </div>

              {metaError && (
                <p className="text-xs text-amber-200/90 bg-amber-500/10 border border-amber-400/20 rounded-xl px-3.5 py-2">
                  {metaError}
                </p>
              )}

              {trackMeta && (
                <div className="animate-card-enter liquid-glass-subtle rounded-xl p-4 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between text-white/60 font-mono-tech">
                    <span>{trackMeta.source} Metadata</span>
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
        )}

        {playerSheetTab === 'lyrics' && (
          <div key={`lyrics-${currentTrack.id}`} className="animate-panel-enter max-w-4xl mx-auto space-y-4 relative">
            {/* Compact Separate Button to Toggle Lyrics Controls Bar */}
            <div className="sticky top-0 z-20 flex flex-col items-end gap-2 pointer-events-none">
              <div className="pointer-events-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowLyricsTools((v) => !v)}
                  className={`h-9 px-3.5 rounded-xl border text-xs font-medium flex items-center gap-2 transition shadow-lg backdrop-blur-xl ${
                    showLyricsTools
                      ? 'bg-white text-black border-white font-semibold'
                      : 'liquid-glass text-white/85 hover:text-white border-white/15'
                  }`}
                  aria-expanded={showLyricsTools}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Lyrics Controls</span>
                  {effectiveLyricsOffsetMs !== 0 && (
                    <span className={`font-mono-tech text-[11px] ${showLyricsTools ? 'text-black/70' : 'text-cyan-300'}`}>
                      {effectiveLyricsOffsetMs > 0 ? '+' : ''}
                      {(effectiveLyricsOffsetMs / 1000).toFixed(2)}s
                    </span>
                  )}
                </button>
              </div>

              {showLyricsTools && (
                <div className="pointer-events-auto animate-modal-enter w-full liquid-glass rounded-2xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3 shadow-2xl border border-white/15">
                  <div className="flex items-center gap-3 min-w-0">
                    <ArtworkTile track={currentTrack} size="xs" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate">{currentTrack.title}</p>
                      <p className="text-xs text-white/55 truncate">
                        {currentTrack.artist} ·{' '}
                        {lyricsAutoStatus === 'loading'
                          ? 'Auto-fetching synced lyrics...'
                          : lyricsLines.length > 0
                            ? 'Synced word glide active'
                            : 'Tap Fetch Lyrics'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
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
                      {lyricsLines.length > 0 ? 'Re-sync' : 'Fetch Lyrics'}
                    </button>

                    <div className="flex items-center gap-1.5">
                      <select
                        value={targetLang}
                        onChange={(e) => setTargetLang(e.target.value)}
                        className="h-8 px-2.5 rounded-lg bg-[#0d1626] border border-white/12 text-xs text-white focus:outline-none"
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
                        className="h-8 px-3 rounded-lg bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition disabled:opacity-45 whitespace-nowrap"
                      >
                        {translating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        AI Translate
                      </button>
                    </div>

                    {/* Per-Track Sync Offset Fine-Tuner */}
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
                <p className="text-base font-medium text-white">Auto-fetching synced lyrics...</p>
                <p className="text-xs text-white/50">Matching exact timestamps for &ldquo;{currentTrack.title}&rdquo;</p>
              </div>
            ) : lyricsLines.length === 0 ? (
              <div className="liquid-glass rounded-2xl p-12 text-center space-y-3">
                <p className="text-base font-medium text-white">No synced lyrics found for this track</p>
                <p className="text-xs text-white/55">
                  Try tapping &ldquo;Fetch Lyrics&rdquo; above or play a track with registered LRC timestamps.
                </p>
              </div>
            ) : (
              <>
                <AppleLyricsView
                  lines={lyricsLines}
                  positionSec={positionSec}
                  durationSec={currentTrack.durationSec}
                  isPlaying={isPlaying}
                  isActuallyPlaying={isActuallyPlaying}
                  syncOffsetMs={effectiveLyricsOffsetMs}
                  showRomanization={appearance.showLyricsRomanization}
                  showTranslation={appearance.showLyricsTranslation}
                  accentColor={activeAccentColor}
                  onSeek={seekTo}
                  onSelectQuote={(line) => setSelectedQuoteLine(line)}
                  onSnapLineToNow={snapLyricLineToNow}
                />

                {/* Sticky Interactive Playback Scrubber inside Lyrics View */}
                <div className="sticky bottom-3 z-20 liquid-glass rounded-2xl px-4 py-3 flex items-center gap-3.5 shadow-2xl">
                  <button
                    type="button"
                    onClick={prevTrack}
                    className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-white/80 hover:text-white transition shrink-0"
                    aria-label="Previous or rewind"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={togglePlayPause}
                    className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 transition shrink-0"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={nextTrack}
                    className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-white/80 hover:text-white transition shrink-0"
                    aria-label="Next track"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                  <div className="flex-1 min-w-0">
                    <PlaybackScrubber
                      compact
                      positionSec={positionSec}
                      durationSec={currentTrack.durationSec}
                      accentColor={activeAccentColor}
                      secondaryColor={activeSecondaryColor}
                      onSeek={seekTo}
                      showTimestamps
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {playerSheetTab === 'similar' && (
          <div key={`similar-${currentTrack.id}`} className="max-w-3xl mx-auto pb-8">
            <AiSimilarTracksPanel />
          </div>
        )}

        {playerSheetTab === 'queue' && (
          <div key="queue-panel" className="animate-panel-enter max-w-3xl mx-auto space-y-3">
            <div className="flex items-center justify-between px-1">
              <p className="text-xs uppercase tracking-widest text-white/45 font-medium">
                Active Playback Queue · {queue.length} Tracks
              </p>
              <span className="text-xs text-white/45">Crossmix transitions active</span>
            </div>
            <div className="liquid-glass rounded-2xl p-2 divide-y divide-white/[0.06]">
              {queue.map((track, idx) => {
                const isCur = idx === currentIndex;
                return (
                  <div
                    key={`${track.id}-${idx}`}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-xl transition ${
                      isCur ? 'bg-white/[0.1]' : 'hover:bg-white/[0.05]'
                    }`}
                  >
                    <span className="w-6 text-xs font-mono-tech text-white/40 text-right">
                      {idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => playQueue(queue, idx)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left"
                    >
                      <ArtworkTile track={track} size="xs" />
                      <div className="min-w-0">
                        <p className={`text-sm font-medium truncate ${isCur ? 'text-cyan-300' : 'text-white'}`}>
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

      {/* Lyric Quote Card Modal */}
      {selectedQuoteLine && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 animate-backdrop-enter"
          onClick={() => setSelectedQuoteLine(null)}
        >
          <div
            className="animate-modal-enter max-w-md w-full rounded-3xl p-6 space-y-5 shadow-2xl border border-white/20"
            style={{
              background: `linear-gradient(145deg, ${activeAccentColor}dd 0%, ${activeSecondaryColor}aa 100%)`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <ArtworkTile track={currentTrack} size="sm" />
              <div className="min-w-0">
                <p className="font-display font-semibold text-sm text-white truncate">{currentTrack.title}</p>
                <p className="text-xs text-white/80 truncate">{currentTrack.artist}</p>
              </div>
            </div>
            <blockquote className="font-display text-2xl font-bold text-white leading-snug">
              &ldquo;{selectedQuoteLine}&rdquo;
            </blockquote>
            <div className="flex items-center justify-between pt-2">
              <span className="text-[11px] font-mono-tech text-white/75">Cyanide Lyrics</span>
              <button
                type="button"
                onClick={() => copyQuoteCard(selectedQuoteLine)}
                className="px-4 py-2 rounded-xl bg-black/80 hover:bg-black text-white text-xs font-semibold transition active:scale-95"
              >
                Copy Quote
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
