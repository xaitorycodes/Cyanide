import React, { useEffect, useRef, useState } from 'react';
import { useYuma } from '../context/YumaContext';
import { isNativeApp, LOCAL_SERVER, setNativeServiceOwnsMediaSession } from '../platform/native';
import { audioEngine } from '../audio/AudioEngine';
import { shouldPrepareNextTrack } from '../audio/transitionScheduler';
import { sanitizeAlbumName } from '../utils/albumSanitizer';
import { toLowDataArtworkUrl } from '../utils/lowData';
import type { PlaybackEngineKind } from '../types/music';

interface CyanideAndroidNativePlayer {
  playNativeAudio?: (
    url: string,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    durationSec: number,
  ) => void;
  playNativeAudioWithSeq?: (
    url: string,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    durationSec: number,
    playSeq: number,
  ) => void;
  playNativeAudioWithMeta?: (
    url: string,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    durationSec: number,
    playSeq: number,
    loudnessDb: number,
  ) => void;
  prepareNextNativeAudio?: (
    url: string,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    durationSec: number,
    playSeq: number,
    trackId: string,
    loudnessDb: number,
  ) => void;
  clearNextNativeAudio?: () => void;
  applyNativeDsp?: (
    bypassed: boolean,
    eqEnabled: boolean,
    band0: number,
    band1: number,
    band2: number,
    band3: number,
    band4: number,
    loudnessEnabled: boolean,
    targetLufs: number,
    tempo: number,
    pitchSemitones: number,
    crossfadeSec: number,
    sleepEndOfTrack: boolean,
  ) => void;
  pauseNativeAudio?: () => void;
  resumeNativeAudio?: () => void;
  seekNativeAudio?: (positionSec: number) => void;
  seekNativeAudioWithAutoPlay?: (positionSec: number, autoPlay: boolean) => void;
  setNativeAudioVolume?: (volume: number) => void;
  stopNativeAudio?: () => void;
}

function getNativePlayerBridge(): CyanideAndroidNativePlayer | null {
  if (!isNativeApp()) return null;
  const b = (window as unknown as { CyanideAndroid?: CyanideAndroidNativePlayer }).CyanideAndroid;
  return b && typeof b.playNativeAudio === 'function' ? b : null;
}

let cachedAudioCodecSupport: { aac: boolean; opus: boolean } | null = null;
function getAudioCodecSupport(): { aac: boolean; opus: boolean } {
  if (cachedAudioCodecSupport) return cachedAudioCodecSupport;
  if (typeof document === 'undefined') return { aac: true, opus: true };
  const el = document.createElement('audio');
  const aac = Boolean(el.canPlayType('audio/mp4; codecs="mp4a.40.2"'));
  const opus = Boolean(el.canPlayType('audio/webm; codecs="opus"'));
  cachedAudioCodecSupport = { aac, opus };
  return cachedAudioCodecSupport;
}

function canAudioElementPlayMime(mimeType?: string | null): boolean {
  if (!mimeType || typeof document === 'undefined') return true;
  const el = document.createElement('audio');
  const clean = mimeType.trim();
  if (el.canPlayType(clean)) return true;
  const base = clean.split(';')[0]?.trim();
  return Boolean(base && el.canPlayType(base));
}

interface YTPlayerInstance {
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (vol: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  setPlaybackRate: (suggestedRate: number) => void;
  getPlaybackRate: () => number;
  getAvailablePlaybackRates: () => number[];
  destroy: () => void;
}

interface YTGlobal {
  Player: new (
    el: HTMLElement | string,
    options: {
      height: string;
      width: string;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (evt: { target: YTPlayerInstance }) => void;
        onStateChange?: (evt: { data: number }) => void;
        onError?: (evt: { data: number }) => void;
      };
    },
  ) => YTPlayerInstance;
  PlayerState: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTGlobal> | null = null;

function loadYouTubeIframeApi(): Promise<YTGlobal> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<YTGlobal>((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (window.YT) resolve(window.YT);
    };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
  });
  return ytApiPromise;
}

/**
 * Invisible YouTube IFrame Audio Deck synchronized with YumaContext.
 * - Polls at 80ms ONLY while actively playing so lyrics never drift during buffering.
 * - Guards ENDED against stale iframe transitions so tracks never skip mid-song.
 * - Automatically recovers from embed-restricted videos (YT errors 101/150) by resolving
 *   an alternate studio audio stream.
 * - Optional SponsorBlock non-music intro skip to align music videos with studio lyrics.
 */
export const YouTubeAudioDeck: React.FC = () => {
  const {
    currentTrack,
    upcomingTrack,
    isPlaying,
    volume,
    muted,
    repeatMode,
    sleepTimerEndOfTrack,
    positionSec,
    audioLab,
    appearance,
    integrationsStatus,
    externalSeekRequest,
    syncExternalPosition,
    syncExternalDuration,
    syncExternalPlaying,
    handleExternalTrackEnded,
    handleExternalPlaybackError,
    reportActiveAudioEngine,
    adoptPreloadedNextTrack,
  } = useYuma();

  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const readyRef = useRef(false);
  const activeVideoIdRef = useRef<string | null>(null);
  const lastLoadAtRef = useRef(0);
  const lastReportedDurRef = useRef(0);
  const introEndSecRef = useRef<number | null>(null);
  const introSkippedForRef = useRef<string | null>(null);

  const isPlayingRef = useRef(isPlaying);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const playbackRateRef = useRef(1);
  const onEndedRef = useRef(handleExternalTrackEnded);
  const onErrorRef = useRef(handleExternalPlaybackError);
  const onPlayingChangeRef = useRef(syncExternalPlaying);
  const onDurationChangeRef = useRef(syncExternalDuration);
  const adoptPreloadedNextTrackRef = useRef(adoptPreloadedNextTrack);

  const computedRate = Math.max(
    0.25,
    Math.min(2.0, audioLab.tempo * (audioLab.preservePitch === false ? Math.pow(2, audioLab.pitchSemitones / 12) : 1)),
  );
  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  mutedRef.current = muted;
  playbackRateRef.current = computedRate;
  onEndedRef.current = handleExternalTrackEnded;
  onErrorRef.current = handleExternalPlaybackError;
  onPlayingChangeRef.current = syncExternalPlaying;
  onDurationChangeRef.current = syncExternalDuration;
  adoptPreloadedNextTrackRef.current = adoptPreloadedNextTrack;

  const applyRateToPlayer = (p: YTPlayerInstance, desired: number) => {
    try {
      const avail = typeof p.getAvailablePlaybackRates === 'function' ? p.getAvailablePlaybackRates() : [];
      if (Array.isArray(avail) && avail.length > 0) {
        let nearest = avail[0];
        let minDiff = Math.abs(avail[0] - desired);
        for (const r of avail) {
          const d = Math.abs(r - desired);
          if (d < minDiff) {
            minDiff = d;
            nearest = r;
          }
        }
        p.setPlaybackRate(nearest);
      } else {
        p.setPlaybackRate(desired);
      }
    } catch {
      // ignore transient iframe errors
    }
  };

  const durationSec = currentTrack?.durationSec ?? 0;
  const videoId = currentTrack?.youtubeVideoId ?? null;
  const serverDirectAudioUrl =
    currentTrack?.safUri ||
    (currentTrack?.localObjectUrl &&
    (currentTrack.localObjectUrl.startsWith('/api/local/') ||
      currentTrack.localObjectUrl.startsWith('/api/downloads/') ||
      currentTrack.localObjectUrl.startsWith('/api/lossless/'))
      ? currentTrack.localObjectUrl
      : null);
  const hasBlobLocalAudio = Boolean(currentTrack?.localObjectUrl && !serverDirectAudioUrl);
  // On Android native app, prefer native MediaPlayer foreground service (true background + One UI media card);
  // fall back to YouTube IFrame only if direct stream resolution fails for a specific video.
  const [nativeStreamMode, setNativeStreamMode] = useState<'idle' | 'resolving' | 'native' | 'iframe'>('idle');
  const nativeStreamVideoRef = useRef<string | null>(null);
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const nativePlaySeqRef = useRef(0);
  const nativeEndedSeqRef = useRef(-1);
  const pendingNativeTrackRef = useRef<{
    key: string;
    playSeq: number;
    proxyUrl: string;
    title: string;
    artist: string;
    album: string;
    artworkUrl: string;
    durationSec: number;
    loudnessDb: number | null;
  } | null>(null);
  const nativeStartedKeyRef = useRef<string | null>(null);
  const nativeRefreshRetriedRef = useRef<Set<string>>(new Set());
  const preparedNativeTrackIdRef = useRef<string | null>(null);
  const preparedNativeSeqRef = useRef<number>(-1);
  const adoptedNativeTrackIdRef = useRef<string | null>(null);
  const isAndroidLowData = isNativeApp() && Boolean(appearance.lowDataMode);
  const isAndroidLowDataRef = useRef(isAndroidLowData);
  isAndroidLowDataRef.current = isAndroidLowData;

  const loudnessCacheRef = useRef<Map<string, number | null>>(new Map());
  const [activeLoudnessDb, setActiveLoudnessDb] = useState<number | null>(null);
  const [directFallbackTick, setDirectFallbackTick] = useState(0);
  const directFailedVideosRef = useRef<Set<string>>(new Set());
  const activeDirectKeyRef = useRef<string | null>(null);
  const preparedProxyNextRef = useRef<{ trackId: string; videoId: string } | null>(null);

  const invokePlayNative = (
    bridge: CyanideAndroidNativePlayer,
    item: {
      proxyUrl: string;
      title: string;
      artist: string;
      album: string;
      artworkUrl: string;
      durationSec: number;
      playSeq: number;
      loudnessDb?: number | null;
    },
  ) => {
    if (typeof bridge.playNativeAudioWithMeta === 'function') {
      bridge.playNativeAudioWithMeta(
        item.proxyUrl,
        item.title,
        item.artist,
        item.album,
        item.artworkUrl,
        item.durationSec,
        item.playSeq,
        typeof item.loudnessDb === 'number' && Number.isFinite(item.loudnessDb) ? item.loudnessDb : Number.NaN,
      );
    } else if (typeof bridge.playNativeAudioWithSeq === 'function') {
      bridge.playNativeAudioWithSeq(
        item.proxyUrl,
        item.title,
        item.artist,
        item.album,
        item.artworkUrl,
        item.durationSec,
        item.playSeq,
      );
    } else {
      bridge.playNativeAudio?.(
        item.proxyUrl,
        item.title,
        item.artist,
        item.album,
        item.artworkUrl,
        item.durationSec,
      );
    }
  };

  useEffect(() => {
    const bridge = getNativePlayerBridge();
    const track = currentTrackRef.current;
    if (!bridge || !track || hasBlobLocalAudio) {
      pendingNativeTrackRef.current = null;
      nativeStartedKeyRef.current = null;
      preparedNativeTrackIdRef.current = null;
      preparedNativeSeqRef.current = -1;
      setNativeStreamMode('idle');
      if (!hasBlobLocalAudio) {
        setNativeServiceOwnsMediaSession(false);
        bridge?.clearNextNativeAudio?.();
        bridge?.stopNativeAudio?.();
      }
      return;
    }

    const lowData = isAndroidLowDataRef.current;
    const nativePlayUrl = serverDirectAudioUrl
      ? serverDirectAudioUrl.startsWith('/')
        ? `${LOCAL_SERVER}${serverDirectAudioUrl}`
        : serverDirectAudioUrl
      : videoId
        ? `${LOCAL_SERVER}/api/youtube/audio-proxy/${encodeURIComponent(videoId)}${lowData ? '?quality=low' : ''}`
        : null;

    if (!nativePlayUrl) {
      // Waiting for Spotify/metadata -> YouTube/Lossless resolution: keep foreground service alive if playing
      pendingNativeTrackRef.current = null;
      nativeStartedKeyRef.current = null;
      setNativeStreamMode('resolving');
      if (isPlayingRef.current) {
        setNativeServiceOwnsMediaSession(true);
      } else {
        setNativeServiceOwnsMediaSession(false);
        bridge.stopNativeAudio?.();
      }
      return;
    }

    const trackKey = `${track.id}:${nativePlayUrl}`;
    nativeStreamVideoRef.current = videoId;
    nativeEndedSeqRef.current = -1;

    // Pause any fallback iframe while native proxy/local/lossless handles playback
    try {
      playerRef.current?.pauseVideo();
    } catch {
      // ignore
    }

    const proxyUrl = nativePlayUrl;
    const nativeArtworkUrl = lowData ? toLowDataArtworkUrl(track.artworkUrl) : (track.artworkUrl || '');
    const knownLoudness = videoId ? (loudnessCacheRef.current.get(videoId) ?? null) : null;

    if (adoptedNativeTrackIdRef.current === track.id) {
      adoptedNativeTrackIdRef.current = null;
      const adoptedSeq = nativePlaySeqRef.current;
      pendingNativeTrackRef.current = {
        key: trackKey,
        playSeq: adoptedSeq,
        proxyUrl,
        title: track.title,
        artist: track.artist,
        album: sanitizeAlbumName(track.album),
        artworkUrl: nativeArtworkUrl,
        durationSec: track.durationSec || 0,
        loudnessDb: knownLoudness,
      };
      nativeStartedKeyRef.current = trackKey;
      setNativeStreamMode('native');
      setNativeServiceOwnsMediaSession(true);
      return;
    }

    preparedNativeTrackIdRef.current = null;
    preparedNativeSeqRef.current = -1;
    bridge.clearNextNativeAudio?.();

    const playSeq = ++nativePlaySeqRef.current;
    const nextItem = {
      key: trackKey,
      playSeq,
      proxyUrl,
      title: track.title,
      artist: track.artist,
      album: sanitizeAlbumName(track.album),
      artworkUrl: nativeArtworkUrl,
      durationSec: track.durationSec || 0,
      loudnessDb: knownLoudness,
    };
    pendingNativeTrackRef.current = nextItem;
    nativeStartedKeyRef.current = null;
    setNativeStreamMode('native');
    setNativeServiceOwnsMediaSession(true);
    if (isPlayingRef.current) {
      nativeStartedKeyRef.current = trackKey;
      invokePlayNative(bridge, nextItem);
    }
  }, [videoId, serverDirectAudioUrl, hasBlobLocalAudio, currentTrack?.id]);

  // Listen to native Android MediaPlayer events (gapless/crossfade advance, time, playing, ended, error -> iframe fallback)
  useEffect(() => {
    if (!isNativeApp()) return;
    const onNativeEvt = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        type?: string;
        trackId?: string;
        positionSec?: number;
        durationSec?: number;
        playing?: boolean;
        playSeq?: number;
      }>).detail;
      if (!detail?.type) return;
      if (detail.type === 'gapless_advance' || detail.type === 'crossfade_advance') {
        const expectedSeq = preparedNativeSeqRef.current;
        if (
          typeof detail.trackId === 'string' &&
          detail.trackId.length > 0 &&
          detail.trackId === preparedNativeTrackIdRef.current &&
          (expectedSeq <= 0 || detail.playSeq === expectedSeq)
        ) {
          nativePlaySeqRef.current = typeof detail.playSeq === 'number' && detail.playSeq > 0 ? detail.playSeq : nativePlaySeqRef.current + 1;
          nativeEndedSeqRef.current = -1;
          preparedNativeTrackIdRef.current = null;
          preparedNativeSeqRef.current = -1;
          adoptedNativeTrackIdRef.current = detail.trackId;
          if (adoptPreloadedNextTrackRef.current(detail.trackId)) {
            if (typeof detail.durationSec === 'number' && detail.durationSec > 10) {
              onDurationChangeRef.current(detail.durationSec);
            }
            onPlayingChangeRef.current(Boolean(detail.playing ?? true));
          } else {
            adoptedNativeTrackIdRef.current = null;
          }
        }
        return;
      }
      if (typeof detail.playSeq === 'number' && detail.playSeq > 0 && detail.playSeq !== nativePlaySeqRef.current) {
        return;
      }
      if (detail.type === 'time' || detail.type === 'playing') {
        if (detail.type === 'playing') {
          nativeEndedSeqRef.current = -1;
        }
        const nativePlaying = Boolean(detail.playing);
        if (!isPlayingRef.current && nativePlaying) {
          onPlayingChangeRef.current(false);
          if (Date.now() - lastPausedAtRef.current > 350) {
            lastPausedAtRef.current = Date.now();
            getNativePlayerBridge()?.pauseNativeAudio?.();
          }
          return;
        }
        onPlayingChangeRef.current(nativePlaying);
        if (typeof detail.durationSec === 'number' && detail.durationSec > 10) {
          onDurationChangeRef.current(detail.durationSec);
        }
        if (typeof detail.positionSec === 'number' && detail.positionSec >= 0) {
          syncExternalPosition(detail.positionSec);
        }
      } else if (detail.type === 'ended') {
        if (nativeEndedSeqRef.current === nativePlaySeqRef.current) return;
        nativeEndedSeqRef.current = nativePlaySeqRef.current;
        onPlayingChangeRef.current(false);
        onEndedRef.current();
      } else if (detail.type === 'error') {
        const pending = pendingNativeTrackRef.current;
        const bridge = getNativePlayerBridge();
        if (pending && bridge && !nativeRefreshRetriedRef.current.has(pending.key)) {
          nativeRefreshRetriedRef.current.add(pending.key);
          const refreshedSeq = ++nativePlaySeqRef.current;
          const refreshedUrl = pending.proxyUrl.includes('?')
            ? `${pending.proxyUrl}&refresh=1`
            : `${pending.proxyUrl}?refresh=1`;
          const retried = { ...pending, playSeq: refreshedSeq, proxyUrl: refreshedUrl };
          pendingNativeTrackRef.current = retried;
          nativeStartedKeyRef.current = retried.key;
          invokePlayNative(bridge, retried);
          return;
        }
        onPlayingChangeRef.current(false);
        setNativeServiceOwnsMediaSession(false);
        setNativeStreamMode('iframe');
        window.dispatchEvent(new CustomEvent('cyanide:native-session-resync'));
      }
    };
    window.addEventListener('cyanide:native-player', onNativeEvt);
    return () => window.removeEventListener('cyanide:native-player', onNativeEvt);
  }, [syncExternalPosition]);

  const prevNativeIsPlayingRef = useRef(isPlaying);
  const prevNativeModeRef = useRef(nativeStreamMode);
  const lastPausedAtRef = useRef(0);

  // Sync play/pause, volume, and seek to NativeAudioService when in native mode
  useEffect(() => {
    const prevIsPlaying = prevNativeIsPlayingRef.current;
    const prevMode = prevNativeModeRef.current;
    prevNativeIsPlayingRef.current = isPlaying;
    prevNativeModeRef.current = nativeStreamMode;
    const bridge = getNativePlayerBridge();
    if (!bridge || nativeStreamMode !== 'native') return;
    if (isPlaying) {
      const pending = pendingNativeTrackRef.current;
      if (pending && nativeStartedKeyRef.current !== pending.key) {
        nativeStartedKeyRef.current = pending.key;
        invokePlayNative(bridge, pending);
      } else if (prevMode === 'native' && !prevIsPlaying) {
        bridge.resumeNativeAudio?.();
      }
    } else if (nativeStartedKeyRef.current !== null || prevIsPlaying) {
      lastPausedAtRef.current = Date.now();
      bridge.pauseNativeAudio?.();
      audioEngine.pause();
      try {
        playerRef.current?.pauseVideo();
      } catch {
        // ignore
      }
    }
  }, [isPlaying, nativeStreamMode]);

  useEffect(() => {
    const bridge = getNativePlayerBridge();
    if (!bridge || nativeStreamMode !== 'native') return;
    bridge.setNativeAudioVolume?.(muted ? 0 : volume);
  }, [volume, muted, nativeStreamMode]);

  useEffect(() => {
    const bridge = getNativePlayerBridge();
    if (!bridge || nativeStreamMode !== 'native' || !externalSeekRequest) return;
    const sec = Math.max(0, externalSeekRequest.sec);
    const autoPlay = Boolean(externalSeekRequest.autoPlay);
    if (autoPlay) {
      nativeEndedSeqRef.current = -1;
    }
    if (typeof bridge.seekNativeAudioWithAutoPlay === 'function') {
      bridge.seekNativeAudioWithAutoPlay(sec, autoPlay);
    } else {
      bridge.seekNativeAudio?.(sec);
      if (autoPlay) bridge.resumeNativeAudio?.();
    }
  }, [externalSeekRequest, nativeStreamMode]);

  // Push AudioLab DSP settings + sleep timer policy to Android NativeAudioService
  useEffect(() => {
    const bridge = getNativePlayerBridge();
    if (!bridge || nativeStreamMode !== 'native') return;
    const gains = audioLab.bandGainsDb || [0, 0, 0, 0, 0];
    const gainOf = (idx: number) => (typeof gains[idx] === 'number' ? gains[idx] : 0);
    bridge.applyNativeDsp?.(
      Boolean(audioLab.bypassed),
      Boolean(audioLab.eqEnabled),
      gainOf(0),
      gainOf(1),
      gainOf(2),
      gainOf(3),
      gainOf(4),
      Boolean(audioLab.loudnessEnabled),
      typeof audioLab.loudnessTargetLufs === 'number' ? audioLab.loudnessTargetLufs : -14,
      typeof audioLab.tempo === 'number' ? audioLab.tempo : 1,
      typeof audioLab.pitchSemitones === 'number' ? audioLab.pitchSemitones : 0,
      typeof audioLab.crossfadeDurationSec === 'number' ? audioLab.crossfadeDurationSec : 0,
      Boolean(sleepTimerEndOfTrack),
    );
  }, [nativeStreamMode, audioLab, sleepTimerEndOfTrack]);

  // Prepare / clear upcoming track on Android NativeAudioService for gapless & crossfade transitions
  useEffect(() => {
    const bridge = getNativePlayerBridge();
    if (!bridge || nativeStreamMode !== 'native') return;
    if (isAndroidLowData) {
      if (preparedNativeTrackIdRef.current !== null) {
        preparedNativeTrackIdRef.current = null;
        preparedNativeSeqRef.current = -1;
      }
      bridge.clearNextNativeAudio?.();
      return;
    }
    const nextDirectUrl = upcomingTrack?.safUri
      ? upcomingTrack.safUri
      : upcomingTrack?.localObjectUrl &&
          (upcomingTrack.localObjectUrl.startsWith('/api/local/') ||
            upcomingTrack.localObjectUrl.startsWith('/api/downloads/') ||
            upcomingTrack.localObjectUrl.startsWith('/api/lossless/'))
        ? `${LOCAL_SERVER}${upcomingTrack.localObjectUrl}`
        : null;
    const nextVid =
      !nextDirectUrl && upcomingTrack && upcomingTrack.source !== 'local' ? upcomingTrack.youtubeVideoId : null;
    if (!upcomingTrack || (!nextDirectUrl && !nextVid) || repeatMode === 'one' || sleepTimerEndOfTrack) {
      if (preparedNativeTrackIdRef.current !== null) {
        preparedNativeTrackIdRef.current = null;
        preparedNativeSeqRef.current = -1;
        bridge.clearNextNativeAudio?.();
      }
      return;
    }

    const shouldPrep = shouldPrepareNextTrack({
      positionSec,
      durationSec,
      hasNextTrack: true,
      alreadyPrepared: preparedNativeTrackIdRef.current === upcomingTrack.id,
      repeatMode,
      sleepTimerEndOfTrack,
    });
    if (!shouldPrep) return;

    let cancelled = false;
    const nextTrackId = upcomingTrack.id;
    const nextProxyUrl =
      nextDirectUrl || `${LOCAL_SERVER}/api/youtube/audio-proxy/${encodeURIComponent(nextVid!)}`;
    const cachedLoudness = nextVid ? loudnessCacheRef.current.get(nextVid) : null;

    const dispatchPrepare = (loudnessDb: number | null) => {
      if (cancelled) return;
      const nextSeq = ++nativePlaySeqRef.current;
      preparedNativeTrackIdRef.current = nextTrackId;
      preparedNativeSeqRef.current = nextSeq;
      bridge.prepareNextNativeAudio?.(
        nextProxyUrl,
        upcomingTrack.title,
        upcomingTrack.artist,
        upcomingTrack.album || '',
        upcomingTrack.artworkUrl || '',
        upcomingTrack.durationSec || 0,
        nextSeq,
        nextTrackId,
        typeof loudnessDb === 'number' && Number.isFinite(loudnessDb) ? loudnessDb : Number.NaN,
      );
    };

    if (nextDirectUrl || cachedLoudness !== undefined) {
      dispatchPrepare(cachedLoudness ?? null);
    } else if (nextVid) {
      // Warm server stream cache non-blockingly so next track starts without InnerTube latency
      fetch(`/api/youtube/stream?videoId=${encodeURIComponent(nextVid)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { loudnessDb?: number | null } | null) => {
          const ldb = typeof data?.loudnessDb === 'number' && Number.isFinite(data.loudnessDb) ? data.loudnessDb : null;
          loudnessCacheRef.current.set(nextVid, ldb);
          dispatchPrepare(ldb);
        })
        .catch(() => dispatchPrepare(null));
    }

    return () => {
      cancelled = true;
    };
  }, [
    nativeStreamMode,
    upcomingTrack?.id,
    upcomingTrack?.youtubeVideoId,
    upcomingTrack?.localObjectUrl,
    upcomingTrack?.safUri,
    repeatMode,
    sleepTimerEndOfTrack,
    isAndroidLowData,
    Math.floor(positionSec / 4),
    durationSec,
  ]);

  // Direct Audio Proxy eligibility on Web / Desktop (Windows & macOS) when Express proxy is available
  void directFallbackTick;
  const codecSupport = getAudioCodecSupport();
  const directProxyPrefer: 'opus' | 'mp4' = codecSupport.opus ? 'opus' : 'mp4';
  const isDirectProxyEligible =
    !isNativeApp() &&
    !serverDirectAudioUrl &&
    currentTrack?.source !== 'local' &&
    Boolean(integrationsStatus?.directAudioProxy) &&
    (codecSupport.opus || codecSupport.aac) &&
    videoId !== null &&
    !directFailedVideosRef.current.has(videoId);

  // Fall back smoothly to YouTube IFrame when a direct proxy stream cannot be decoded by Electron/Chromium
  useEffect(() => {
    const onDirectProxyError = (evt: Event) => {
      const detail = (evt as CustomEvent<{ videoId?: string; trackId?: string }>).detail;
      const failedVid = detail?.videoId;
      if (!failedVid) return;
      if (!directFailedVideosRef.current.has(failedVid)) {
        directFailedVideosRef.current.add(failedVid);
      }
      activeDirectKeyRef.current = null;
      preparedProxyNextRef.current = null;
      audioEngine.stopDirectProxy();
      setDirectFallbackTick((t) => t + 1);
    };
    window.addEventListener('cyanide:direct-proxy-error', onDirectProxyError);
    return () => window.removeEventListener('cyanide:direct-proxy-error', onDirectProxyError);
  }, []);

  // Fetch stream loudness metadata & warm direct proxy cache (non-blocking)
  useEffect(() => {
    if (!videoId || currentTrack?.source === 'local' || serverDirectAudioUrl) {
      setActiveLoudnessDb(null);
      return;
    }
    if (isAndroidLowData && !audioLab.loudnessEnabled) {
      setActiveLoudnessDb(null);
      return;
    }
    if (loudnessCacheRef.current.has(videoId)) {
      const cached = loudnessCacheRef.current.get(videoId) ?? null;
      setActiveLoudnessDb(cached);
      if (isDirectProxyEligible) audioEngine.setActiveTrackLoudnessDb(cached);
      return;
    }
    const controller = new AbortController();
    fetch(
      `/api/youtube/stream?videoId=${encodeURIComponent(videoId)}&prefer=${directProxyPrefer}${isAndroidLowData ? '&quality=low' : ''}`,
      {
        signal: controller.signal,
      },
    )
      .then((r) => {
        if (!r.ok) throw new Error(`Stream probe ${r.status}`);
        return r.json();
      })
      .then((data: { mimeType?: string; loudnessDb?: number | null }) => {
        if (controller.signal.aborted) return;
        if (isDirectProxyEligible && data?.mimeType && !canAudioElementPlayMime(data.mimeType)) {
          directFailedVideosRef.current.add(videoId);
          activeDirectKeyRef.current = null;
          audioEngine.stopDirectProxy();
          setDirectFallbackTick((t) => t + 1);
          return;
        }
        const ldb = typeof data?.loudnessDb === 'number' && Number.isFinite(data.loudnessDb) ? data.loudnessDb : null;
        loudnessCacheRef.current.set(videoId, ldb);
        setActiveLoudnessDb(ldb);
        if (isDirectProxyEligible) {
          audioEngine.setActiveTrackLoudnessDb(ldb);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // Fallback cleanly to YouTube IFrame if direct stream resolution failed on desktop/web
        if (isDirectProxyEligible && !directFailedVideosRef.current.has(videoId)) {
          directFailedVideosRef.current.add(videoId);
          activeDirectKeyRef.current = null;
          audioEngine.stopDirectProxy();
          setDirectFallbackTick((t) => t + 1);
        }
      });
    return () => controller.abort();
  }, [videoId, currentTrack?.source, isDirectProxyEligible, directProxyPrefer, isAndroidLowData, audioLab.loudnessEnabled]);

  // Report authoritative active playback engine + loudness metadata for AudioCapabilities
  useEffect(() => {
    let engine: PlaybackEngineKind = 'idle';
    if (!currentTrack) {
      engine = 'idle';
    } else if (serverDirectAudioUrl) {
      engine = isNativeApp() ? 'android_native' : 'web_audio_dual_deck';
    } else if (currentTrack.source === 'local') {
      engine = 'web_audio_dual_deck';
    } else if (isNativeApp()) {
      engine = nativeStreamMode === 'native' ? 'android_native' : videoId ? 'youtube_iframe' : 'idle';
    } else if (isDirectProxyEligible) {
      engine = 'web_audio_dual_deck';
    } else if (videoId) {
      const hasDesktopBridge = typeof window !== 'undefined' && Boolean((window as unknown as { yumaDesktop?: unknown }).yumaDesktop);
      engine = hasDesktopBridge ? 'electron_iframe_dsp' : 'youtube_iframe';
    }
    reportActiveAudioEngine(engine, activeLoudnessDb);
  }, [currentTrack?.id, currentTrack?.source, serverDirectAudioUrl, videoId, nativeStreamMode, isDirectProxyEligible, activeLoudnessDb, reportActiveAudioEngine]);

  // Load / adopt / teardown tracks on YumaAudioEngine when Direct Proxy mode is active (Desktop & Proxy Web)
  useEffect(() => {
    if (!isDirectProxyEligible || !currentTrack || !videoId) {
      activeDirectKeyRef.current = null;
      if (!serverDirectAudioUrl && currentTrack?.source !== 'local' && audioEngine.isDirectProxyActive()) {
        audioEngine.stopDirectProxy();
      }
      return;
    }

    try {
      playerRef.current?.pauseVideo();
    } catch {
      // ignore
    }

    const trackKey = `${currentTrack.id}:${videoId}`;
    if (activeDirectKeyRef.current === trackKey) return;
    activeDirectKeyRef.current = trackKey;

    // If Deck B was promoted cleanly inside YumaAudioEngine (gapless/crossfade), adopt without reloading Deck A
    if (
      preparedProxyNextRef.current?.trackId === currentTrack.id &&
      audioEngine.isDirectProxyActive() &&
      audioEngine.getPreparedNextTrackId() === null
    ) {
      preparedProxyNextRef.current = null;
      const ldb = loudnessCacheRef.current.get(videoId) ?? null;
      if (ldb !== null) audioEngine.setActiveTrackLoudnessDb(ldb);
      return;
    }

    preparedProxyNextRef.current = null;
    const proxyUrl = `/api/youtube/audio-proxy/${encodeURIComponent(videoId)}?prefer=${directProxyPrefer}`;
    const ldb = loudnessCacheRef.current.get(videoId) ?? null;
    void audioEngine.loadDirectStreamOnActiveDeck(currentTrack, proxyUrl, {
      autoPlay: isPlayingRef.current,
      loudnessDb: ldb,
    });
  }, [isDirectProxyEligible, currentTrack?.id, videoId, directProxyPrefer]);

  // Prepare / clear standby Deck B on Web Audio Dual Deck for gapless & overlapping crossfade
  useEffect(() => {
    if (!isDirectProxyEligible) return;
    const nextVid = upcomingTrack && upcomingTrack.source !== 'local' ? upcomingTrack.youtubeVideoId : null;
    if (!upcomingTrack || !nextVid || repeatMode === 'one' || sleepTimerEndOfTrack || directFailedVideosRef.current.has(nextVid)) {
      if (preparedProxyNextRef.current) {
        preparedProxyNextRef.current = null;
        audioEngine.clearNextDeck();
      }
      return;
    }

    const shouldPrep = shouldPrepareNextTrack({
      positionSec,
      durationSec,
      hasNextTrack: true,
      alreadyPrepared: preparedProxyNextRef.current?.trackId === upcomingTrack.id,
      repeatMode,
      sleepTimerEndOfTrack,
    });
    if (!shouldPrep) return;

    let cancelled = false;
    preparedProxyNextRef.current = { trackId: upcomingTrack.id, videoId: nextVid };
    const nextProxyUrl = `/api/youtube/audio-proxy/${encodeURIComponent(nextVid)}?prefer=${directProxyPrefer}`;
    const cached = loudnessCacheRef.current.get(nextVid);

    const startPrepare = (ldb: number | null) => {
      if (cancelled) return;
      void audioEngine.prepareNextDeck(upcomingTrack, nextProxyUrl, ldb);
    };

    if (cached !== undefined) {
      startPrepare(cached);
    } else {
      fetch(`/api/youtube/stream?videoId=${encodeURIComponent(nextVid)}&prefer=${directProxyPrefer}`)
        .then((r) => {
          if (!r.ok) throw new Error('Next stream unavailable');
          return r.json();
        })
        .then((data: { mimeType?: string; loudnessDb?: number | null }) => {
          if (data?.mimeType && !canAudioElementPlayMime(data.mimeType)) {
            throw new Error(`Unsupported MIME ${data.mimeType}`);
          }
          const ldb = typeof data?.loudnessDb === 'number' && Number.isFinite(data.loudnessDb) ? data.loudnessDb : null;
          loudnessCacheRef.current.set(nextVid, ldb);
          startPrepare(ldb);
        })
        .catch(() => {
          preparedProxyNextRef.current = null;
          directFailedVideosRef.current.add(nextVid);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    isDirectProxyEligible,
    upcomingTrack?.id,
    upcomingTrack?.youtubeVideoId,
    repeatMode,
    sleepTimerEndOfTrack,
    isAndroidLowData,
    Math.floor(positionSec / 4),
    durationSec,
  ]);

  // SponsorBlock auto-skip in direct proxy playback mode
  useEffect(() => {
    if (!isDirectProxyEligible || !videoId || introEndSecRef.current === null) return;
    if (introSkippedForRef.current === videoId) return;
    if (positionSec > 0.25 && positionSec < 3.5 && positionSec < introEndSecRef.current - 1.5) {
      introSkippedForRef.current = videoId;
      audioEngine.seek(introEndSecRef.current);
      syncExternalPosition(introEndSecRef.current);
    }
  }, [isDirectProxyEligible, videoId, positionSec, syncExternalPosition]);

  const useIframe = isNativeApp()
    ? nativeStreamMode === 'iframe' && !serverDirectAudioUrl
    : !isDirectProxyEligible && !serverDirectAudioUrl && currentTrack?.source !== 'local' && Boolean(videoId);
  const useIframeRef = useRef(useIframe);
  useIframeRef.current = useIframe;

  // Fetch SponsorBlock non-music intro segment if enabled
  useEffect(() => {
    introEndSecRef.current = null;
    introSkippedForRef.current = null;
    if (!videoId || !appearance.sponsorBlockEnabled) return;

    const controller = new AbortController();
    fetch(`/api/sponsorblock/segments?videoId=${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { segments?: { category: string; startSec: number; endSec: number }[] } | null) => {
        if (controller.signal.aborted || !data?.segments?.length) return;
        const intro = data.segments.find(
          (s) =>
            (s.category === 'music_offtopic' || s.category === 'intro') &&
            s.startSec <= 3.5 &&
            s.endSec >= 4.5 &&
            s.endSec <= 65,
        );
        if (intro) {
          introEndSecRef.current = intro.endSec;
        }
      })
      .catch(() => {});

    return () => controller.abort();
  }, [videoId, appearance.sponsorBlockEnabled]);

  const requestedVideo = useRef(videoId);
  useEffect(() => { requestedVideo.current = videoId; }, [videoId]);
  const pendingStart = useRef<number | null>(null);
  const bufferingSince = useRef<number | null>(null);
  const iframeLoadSeqRef = useRef(0);
  const iframeCompletedSeqRef = useRef(-1);
  const maxSeenPosRef = useRef(0);
  const spuriousRetryCountRef = useRef(0);
  const justLoadedVideoRef = useRef<string | null>(null);

  // Initialize YT.Player once when first YouTube track is requested (skipped while Android NativeAudioService handles playback)
  useEffect(() => {
    if (!useIframe || !videoId || playerRef.current || !hostRef.current) return;

    let cancelled = false;
    pendingStart.current = isPlayingRef.current ? performance.now() : null;
    void loadYouTubeIframeApi().then((YT) => {
      if (cancelled || !hostRef.current || playerRef.current) return;
      const mount = document.createElement('div');
      hostRef.current.innerHTML = '';
      hostRef.current.appendChild(mount);

      lastLoadAtRef.current = Date.now();
      lastReportedDurRef.current = 0;

      const playerVars: Record<string, string | number> = {
        autoplay: isPlayingRef.current ? 1 : 0,
        controls: 0,
        disablekb: 1,
        modestbranding: 1,
        rel: 0,
        playsinline: 1,
      };
      if (window.location.protocol === 'https:') {
        playerVars.origin = window.location.origin;
      }

      playerRef.current = new YT.Player(mount, {
        height: '180',
        width: '320',
        videoId,
        playerVars,
        events: {
          onReady: (evt) => {
            readyRef.current = true;
            const latest = requestedVideo.current;
            activeVideoIdRef.current = useIframeRef.current ? latest : null;
            iframeLoadSeqRef.current += 1;
            maxSeenPosRef.current = 0;
            spuriousRetryCountRef.current = 0;
            justLoadedVideoRef.current = activeVideoIdRef.current;
            lastLoadAtRef.current = Date.now();
            evt.target.setVolume(Math.round(volumeRef.current * 100));
            if (mutedRef.current) evt.target.mute();
            else evt.target.unMute();
            applyRateToPlayer(evt.target, playbackRateRef.current);
            if (useIframeRef.current && latest && latest !== videoId) {
              if (isPlayingRef.current) evt.target.loadVideoById(latest, 0);
              else evt.target.cueVideoById(latest, 0);
              return;
            }
            if (!latest || !useIframeRef.current || !isPlayingRef.current) {
              evt.target.pauseVideo();
            } else {
              evt.target.playVideo();
            }
          },
          onStateChange: (evt) => {
            const p = playerRef.current;
            const state = evt.data;

            if (state === YT.PlayerState.BUFFERING && bufferingSince.current === null) {
              bufferingSince.current = performance.now();
            }
            if (state === YT.PlayerState.PAUSED) bufferingSince.current = null;
            if (state === YT.PlayerState.PLAYING) {
              const start = pendingStart.current ?? bufferingSince.current;
              if (start !== null) {
                const label = pendingStart.current === null ? 'cyanide:buffer' : 'cyanide:start';
                performance.clearMeasures(label);
                performance.measure(label, { start });
              }
              pendingStart.current = bufferingSince.current = null;
              justLoadedVideoRef.current = null;
              if (!isPlayingRef.current || !useIframeRef.current) {
                try {
                  p?.pauseVideo();
                } catch {
                  // ignore
                }
                onPlayingChangeRef.current(false);
                return;
              }
              onPlayingChangeRef.current(true);
              if (isNativeApp() && useIframeRef.current) {
                window.dispatchEvent(new CustomEvent('cyanide:native-session-resync'));
              }
              if (p) {
                applyRateToPlayer(p, playbackRateRef.current);
                try {
                  const dur = p.getDuration();
                  if (Number.isFinite(dur) && dur > 10 && Math.abs(dur - lastReportedDurRef.current) > 1.5) {
                    lastReportedDurRef.current = dur;
                    onDurationChangeRef.current(dur);
                  }
                } catch {
                  // ignore
                }
              }
              return;
            }

            if (state === YT.PlayerState.CUED) {
              if (useIframeRef.current && isPlayingRef.current && justLoadedVideoRef.current === activeVideoIdRef.current && p) {
                justLoadedVideoRef.current = null;
                try {
                  p.playVideo();
                  return;
                } catch {
                  // fall through
                }
              }
              onPlayingChangeRef.current(false);
              return;
            }

            if (state === YT.PlayerState.BUFFERING || state === YT.PlayerState.PAUSED) {
              onPlayingChangeRef.current(false);
              return;
            }

            if (state === YT.PlayerState.ENDED) {
              onPlayingChangeRef.current(false);
              if (iframeCompletedSeqRef.current === iframeLoadSeqRef.current) return;
              // Guard against premature ENDED firing right after loadVideoById or transient hiccups
              const msSinceLoad = Date.now() - lastLoadAtRef.current;
              if (msSinceLoad < 1500) return;

              try {
                const dur = p ? p.getDuration() : 0;
                const cur = p ? p.getCurrentTime() : 0;
                // Only treat as spurious mid-song end if genuinely mid-track and not reset to 0 after ending
                if (
                  dur > 15 &&
                  cur > 1 &&
                  cur < dur - 8 &&
                  maxSeenPosRef.current < dur - 8 &&
                  spuriousRetryCountRef.current < 1
                ) {
                  spuriousRetryCountRef.current += 1;
                  if (isPlayingRef.current && p) {
                    p.seekTo(cur, true);
                    p.playVideo();
                  }
                  return;
                }
              } catch {
                // ignore and proceed
              }

              iframeCompletedSeqRef.current = iframeLoadSeqRef.current;
              onEndedRef.current();
            }
          },
          onError: (evt) => {
            onPlayingChangeRef.current(false);
            // Ignore transient invalid-param error 2 during rapid track switching
            if (evt.data === 2) return;
            const failedId = activeVideoIdRef.current;
            if (failedId) {
              onErrorRef.current(failedId, evt.data);
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;
    };
  }, [videoId, useIframe]);

  // Load new videoId or stop when switching away from YouTube track
  useEffect(() => {
    const p = playerRef.current;
    if (!p || !readyRef.current) return;

    if (!useIframe || !videoId) {
      if (activeVideoIdRef.current !== null || justLoadedVideoRef.current !== null) {
        activeVideoIdRef.current = null;
        justLoadedVideoRef.current = null;
        onPlayingChangeRef.current(false);
        p.pauseVideo();
      }
      return;
    }

    if (activeVideoIdRef.current !== videoId) {
      pendingStart.current = isPlaying ? performance.now() : null;
      bufferingSince.current = null;
      activeVideoIdRef.current = videoId;
      iframeLoadSeqRef.current += 1;
      maxSeenPosRef.current = 0;
      spuriousRetryCountRef.current = 0;
      justLoadedVideoRef.current = videoId;
      lastLoadAtRef.current = Date.now();
      lastReportedDurRef.current = 0;
      onPlayingChangeRef.current(false);
      if (isPlaying) {
        p.loadVideoById(videoId, 0);
      } else {
        p.cueVideoById(videoId, 0);
      }
    }
  }, [videoId, isPlaying, useIframe]);

  // Sync play/pause
  useEffect(() => {
    const p = playerRef.current;
    if (!p || !readyRef.current) return;
    if (!useIframe || !videoId) {
      if (!isPlaying) {
        justLoadedVideoRef.current = null;
        onPlayingChangeRef.current(false);
        try {
          p.pauseVideo();
        } catch {
          // ignore
        }
      }
      return;
    }
    if (!isPlaying) {
      justLoadedVideoRef.current = null;
      onPlayingChangeRef.current(false);
      p.pauseVideo();
      return;
    }
    if (justLoadedVideoRef.current === videoId) {
      justLoadedVideoRef.current = null;
      return;
    }
    p.playVideo();
  }, [isPlaying, videoId, useIframe]);

  // Sync volume & mute
  useEffect(() => {
    const p = playerRef.current;
    if (!p || !readyRef.current) return;
    p.setVolume(Math.round(volume * 100));
    if (muted || volume === 0) p.mute();
    else p.unMute();
  }, [volume, muted]);

  // Sync live Tempo & Pitch playback rate directly to YouTube player
  useEffect(() => {
    const p = playerRef.current;
    if (!p || !readyRef.current || !videoId) return;
    applyRateToPlayer(p, computedRate);
  }, [computedRate, videoId]);

  // Sync explicit seek requests (including back-to-0 rewind & Repeat One replay)
  useEffect(() => {
    const p = playerRef.current;
    if (!useIframe || !p || !readyRef.current || !videoId || !externalSeekRequest) return;
    try {
      iframeLoadSeqRef.current += 1;
      maxSeenPosRef.current = Math.max(0, externalSeekRequest.sec);
      spuriousRetryCountRef.current = 0;
      p.seekTo(Math.max(0, externalSeekRequest.sec), true);
      if (isPlayingRef.current || externalSeekRequest.autoPlay) {
        p.playVideo();
      }
    } catch {
      // ignore transient iframe errors
    }
  }, [externalSeekRequest, videoId, useIframe]);

  // High-precision 80ms position polling while actively playing (for tight Apple Music lyric sync)
  useEffect(() => {
    if (!useIframe || !videoId || !isPlaying) return;
    const id = window.setInterval(() => {
      const p = playerRef.current;
      const YT = window.YT;
      if (!p || !readyRef.current || !YT) return;
      try {
        const state = p.getPlayerState();
        const activelyPlaying = state === YT.PlayerState.PLAYING;
        onPlayingChangeRef.current(activelyPlaying);
        if (!activelyPlaying) return;

        const cur = p.getCurrentTime();
        const dur = p.getDuration();
        if (Number.isFinite(cur) && cur > maxSeenPosRef.current) {
          maxSeenPosRef.current = cur;
        }
        if (Number.isFinite(dur) && dur > 10 && Math.abs(dur - lastReportedDurRef.current) > 1.5) {
          lastReportedDurRef.current = dur;
          onDurationChangeRef.current(dur);
        }

        // Auto-skip SponsorBlock non-music intro once per track load
        if (
          introEndSecRef.current !== null &&
          introSkippedForRef.current !== videoId &&
          cur < introEndSecRef.current - 1.5 &&
          cur < 3.5
        ) {
          introSkippedForRef.current = videoId;
          p.seekTo(introEndSecRef.current, true);
          syncExternalPosition(introEndSecRef.current);
          return;
        }

        if (Number.isFinite(cur) && cur >= 0) {
          syncExternalPosition(cur);
        }
      } catch {
        // ignore transient iframe readiness errors
      }
    }, 80);
    return () => window.clearInterval(id);
  }, [videoId, isPlaying, useIframe, syncExternalPosition]);

  // Keep YouTube iframe playing when app is backgrounded or screen locks on mobile/desktop
  useEffect(() => {
    const resumeIfShouldPlay = () => {
      if (!useIframeRef.current) return;
      const p = playerRef.current;
      const YT = window.YT;
      if (!p || !readyRef.current || !YT || !isPlayingRef.current) return;
      try {
        const st = p.getPlayerState();
        if (st === YT.PlayerState.PAUSED || st === YT.PlayerState.CUED) {
          p.playVideo();
        }
      } catch {
        // ignore transient errors
      }
    };
    const onVisibility = () => {
      if (!isPlayingRef.current) return;
      // Re-assert playback shortly after backgrounding in case WebView paused the video element
      window.setTimeout(resumeIfShouldPlay, 180);
      window.setTimeout(resumeIfShouldPlay, 650);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onVisibility);
    };
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      try {
        playerRef.current?.destroy();
      } catch {
        // ignore
      }
      playerRef.current = null;
      readyRef.current = false;
    };
  }, []);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="fixed bottom-0 right-0 w-[1px] h-[1px] opacity-[0.001] pointer-events-none overflow-hidden"
    />
  );
};
