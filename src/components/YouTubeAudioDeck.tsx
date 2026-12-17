import React, { useEffect, useRef, useState } from 'react';
import { useYuma } from '../context/YumaContext';
import { isNativeApp, LOCAL_SERVER, setNativeServiceOwnsMediaSession } from '../platform/native';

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
    isPlaying,
    volume,
    muted,
    audioLab,
    appearance,
    externalSeekRequest,
    syncExternalPosition,
    syncExternalDuration,
    syncExternalPlaying,
    handleExternalTrackEnded,
    handleExternalPlaybackError,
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

  const computedRate = Math.max(
    0.25,
    Math.min(2.0, audioLab.tempo * Math.pow(2, audioLab.pitchSemitones / 12)),
  );
  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  mutedRef.current = muted;
  playbackRateRef.current = computedRate;
  onEndedRef.current = handleExternalTrackEnded;
  onErrorRef.current = handleExternalPlaybackError;
  onPlayingChangeRef.current = syncExternalPlaying;
  onDurationChangeRef.current = syncExternalDuration;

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

  const videoId = currentTrack?.youtubeVideoId ?? null;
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
  } | null>(null);
  const nativeStartedKeyRef = useRef<string | null>(null);

  const invokePlayNative = (
    bridge: CyanideAndroidNativePlayer,
    item: { proxyUrl: string; title: string; artist: string; album: string; artworkUrl: string; durationSec: number; playSeq: number },
  ) => {
    if (typeof bridge.playNativeAudioWithSeq === 'function') {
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
    if (!bridge || !track) {
      pendingNativeTrackRef.current = null;
      nativeStartedKeyRef.current = null;
      setNativeStreamMode('idle');
      setNativeServiceOwnsMediaSession(false);
      bridge?.stopNativeAudio?.();
      return;
    }

    if (!videoId) {
      // Waiting for Spotify/metadata -> YouTube ID resolution: keep foreground service alive if playing
      pendingNativeTrackRef.current = null;
      nativeStartedKeyRef.current = null;
      setNativeStreamMode('resolving');
      if (!isPlayingRef.current) {
        setNativeServiceOwnsMediaSession(false);
        bridge.stopNativeAudio?.();
      }
      return;
    }

    const trackKey = `${track.id}:${videoId}`;
    nativeStreamVideoRef.current = videoId;
    nativeEndedSeqRef.current = -1;
    const playSeq = ++nativePlaySeqRef.current;

    // Pause any fallback iframe while native proxy handles playback
    try {
      playerRef.current?.pauseVideo();
    } catch {
      // ignore
    }

    const proxyUrl = `${LOCAL_SERVER}/api/youtube/audio-proxy/${encodeURIComponent(videoId)}`;
    const nextItem = {
      key: trackKey,
      playSeq,
      proxyUrl,
      title: track.title,
      artist: track.artist,
      album: track.album || '',
      artworkUrl: track.artworkUrl || '',
      durationSec: track.durationSec || 0,
    };
    pendingNativeTrackRef.current = nextItem;
    nativeStartedKeyRef.current = null;
    setNativeStreamMode('native');
    setNativeServiceOwnsMediaSession(true);
    if (isPlayingRef.current) {
      nativeStartedKeyRef.current = trackKey;
      invokePlayNative(bridge, nextItem);
    }
  }, [videoId, currentTrack?.id]);

  // Listen to native Android MediaPlayer events (time, playing, ended, error -> iframe fallback)
  useEffect(() => {
    if (!isNativeApp()) return;
    const onNativeEvt = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        type?: string;
        positionSec?: number;
        durationSec?: number;
        playing?: boolean;
        playSeq?: number;
      }>).detail;
      if (!detail?.type) return;
      if (typeof detail.playSeq === 'number' && detail.playSeq > 0 && detail.playSeq !== nativePlaySeqRef.current) {
        return;
      }
      if (detail.type === 'time' || detail.type === 'playing') {
        if (detail.type === 'playing') {
          nativeEndedSeqRef.current = -1;
        }
        onPlayingChangeRef.current(Boolean(detail.playing));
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
        onPlayingChangeRef.current(false);
        setNativeServiceOwnsMediaSession(false);
        setNativeStreamMode('iframe');
      }
    };
    window.addEventListener('cyanide:native-player', onNativeEvt);
    return () => window.removeEventListener('cyanide:native-player', onNativeEvt);
  }, [syncExternalPosition]);

  // Sync play/pause, volume, and seek to NativeAudioService when in native mode
  useEffect(() => {
    const bridge = getNativePlayerBridge();
    if (!bridge || nativeStreamMode !== 'native') return;
    if (isPlaying) {
      const pending = pendingNativeTrackRef.current;
      if (pending && nativeStartedKeyRef.current !== pending.key) {
        nativeStartedKeyRef.current = pending.key;
        invokePlayNative(bridge, pending);
      } else {
        bridge.resumeNativeAudio?.();
      }
    } else {
      bridge.pauseNativeAudio?.();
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

  const useIframe = !isNativeApp() || nativeStreamMode === 'iframe';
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

  const iframeLoadSeqRef = useRef(0);
  const iframeCompletedSeqRef = useRef(-1);
  const maxSeenPosRef = useRef(0);
  const spuriousRetryCountRef = useRef(0);
  const justLoadedVideoRef = useRef<string | null>(null);

  // Initialize YT.Player once when first YouTube track is requested (skipped while Android NativeAudioService handles playback)
  useEffect(() => {
    if (!useIframe || !videoId || playerRef.current || !hostRef.current) return;

    let cancelled = false;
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
            activeVideoIdRef.current = videoId;
            iframeLoadSeqRef.current += 1;
            maxSeenPosRef.current = 0;
            spuriousRetryCountRef.current = 0;
            justLoadedVideoRef.current = videoId;
            lastLoadAtRef.current = Date.now();
            evt.target.setVolume(Math.round(volumeRef.current * 100));
            if (mutedRef.current) evt.target.mute();
            else evt.target.unMute();
            applyRateToPlayer(evt.target, playbackRateRef.current);
            if (isPlayingRef.current) evt.target.playVideo();
          },
          onStateChange: (evt) => {
            const p = playerRef.current;
            const state = evt.data;

            if (state === YT.PlayerState.PLAYING) {
              onPlayingChangeRef.current(true);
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
              if (isPlayingRef.current && justLoadedVideoRef.current === activeVideoIdRef.current && p) {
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
      activeVideoIdRef.current = null;
      justLoadedVideoRef.current = null;
      onPlayingChangeRef.current(false);
      p.pauseVideo();
      return;
    }

    if (activeVideoIdRef.current !== videoId) {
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
    if (!useIframe || !p || !readyRef.current || !videoId) return;
    if (justLoadedVideoRef.current === videoId) {
      justLoadedVideoRef.current = null;
      return;
    }
    if (isPlaying) {
      p.playVideo();
    } else {
      onPlayingChangeRef.current(false);
      p.pauseVideo();
    }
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
