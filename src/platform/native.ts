/**
 * Android (Capacitor) integration.
 *
 * On Android the UI is served from https://cyanide.f00lish.xyz (a local asset
 * origin, so YouTube embeds get a valid embedder identity) while Cyanide's own
 * server runs on-device in Node.js at http://127.0.0.1:38420. Requests to
 * `/api/*` and `/auth/*` are sent to that server through Capacitor's native HTTP
 * layer, which avoids WebView CORS / mixed-content / local-network restrictions.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';

export const LOCAL_SERVER = 'http://127.0.0.1:38420';

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

let serverReady: Promise<void> | null = null;

/** Waits (up to ~20s) for the on-device Node.js server to start listening. */
export function waitForLocalServer(): Promise<void> {
  if (serverReady) return serverReady;
  serverReady = (async () => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        const res = await CapacitorHttp.get({ url: `${LOCAL_SERVER}/api/integrations/status`, connectTimeout: 1500, readTimeout: 1500 });
        if (res.status >= 200 && res.status < 500) return;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  })();
  return serverReady;
}

function toLocalUrl(input: RequestInfo | URL): string | null {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let path: string;
  if (raw.startsWith('/')) path = raw;
  else {
    try {
      const u = new URL(raw);
      if (u.origin !== window.location.origin) return null;
      path = u.pathname + u.search;
    } catch {
      return null;
    }
  }
  if (path.startsWith('/api/') || path.startsWith('/auth/') || path.startsWith('/social/')) {
    return `${LOCAL_SERVER}${path}`;
  }
  return null;
}

/** Routes the app's relative API calls to the on-device server. Call once at startup. */
export function installNativeFetchBridge(): void {
  if (!isNativeApp()) return;
  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const localUrl = toLocalUrl(input);
    if (!localUrl) return originalFetch(input, init);

    const body = init?.body;
    // Native HTTP handles string / JSON bodies; anything else goes through the normal fetch
    if (body !== undefined && body !== null && typeof body !== 'string') {
      return originalFetch(localUrl, init);
    }

    await waitForLocalServer();

    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

    let data: unknown = undefined;
    if (typeof body === 'string') {
      const isJson = /json/i.test(headers['content-type'] || '');
      if (isJson) {
        try {
          data = JSON.parse(body);
        } catch {
          data = body;
        }
      } else {
        data = body;
      }
    }

    const res = await CapacitorHttp.request({
      url: localUrl,
      method,
      headers,
      data,
      responseType: 'text',
      connectTimeout: 15_000,
      readTimeout: 30_000,
    });

    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? null);
    return new Response(res.status === 204 ? null : text, {
      status: res.status,
      headers: res.headers as Record<string, string>,
    });
  };
}

/**
 * Opens a sign-in page in the system browser (Google blocks embedded WebViews)
 * and resolves once `isDone()` reports success or the user closes the browser.
 */
export async function openNativeAuth(url: string, isDone: () => Promise<boolean>): Promise<'success' | 'closed'> {
  const { Browser } = await import('@capacitor/browser');
  let closed = false;
  const handle = await Browser.addListener('browserFinished', () => {
    closed = true;
  });
  try {
    await Browser.open({ url, presentationStyle: 'popover' });
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      if (await isDone().catch(() => false)) {
        await Browser.close().catch(() => {});
        return 'success';
      }
      if (closed) {
        // One last check in case sign-in completed right before the tab closed
        return (await isDone().catch(() => false)) ? 'success' : 'closed';
      }
    }
    return 'closed';
  } finally {
    await handle.remove();
  }
}

/** Mirrors playback state to the single authoritative Android NativeAudioService MediaSession. */
let nativeServiceOwnsMediaSession = false;
let lastMetaKey = '';
let lastExternalSyncAt = 0;
let lastExternalKey = '';

interface CyanideAndroidBridge {
  setPlaybackState?: (playing: boolean, title: string, artist: string) => void;
  playNativeAudio?: (url: string, title: string, artist: string, album: string, artworkUrl: string, durationSec: number) => void;
  pauseNativeAudio?: () => void;
  resumeNativeAudio?: () => void;
  seekNativeAudio?: (positionSec: number) => void;
  setNativeAudioVolume?: (volume: number) => void;
  stopNativeAudio?: () => void;
  syncExternalMediaSession?: (
    playing: boolean,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    positionSec: number,
    durationSec: number,
    liked: boolean,
    repeatMode: string,
  ) => void;
  updateNativeMetadata?: (liked: boolean, repeatMode: string, title: string, artist: string, album: string) => void;
  setSecureAuth?: (json: string) => boolean;
  getSecureAuth?: () => string;
  clearSecureAuth?: () => boolean;
}

function getAndroidBridge(): CyanideAndroidBridge | undefined {
  return (window as unknown as { CyanideAndroid?: CyanideAndroidBridge }).CyanideAndroid;
}

export function setNativeServiceOwnsMediaSession(active: boolean): void {
  nativeServiceOwnsMediaSession = active;
}

export async function updateNativeMediaSession(opts: {
  title: string;
  artist: string;
  album: string;
  artworkUrl?: string;
  playing: boolean;
  positionSec: number;
  durationSec: number;
  liked?: boolean;
  repeatMode?: string;
}): Promise<void> {
  if (!isNativeApp()) return;
  const bridge = getAndroidBridge();
  if (!bridge) return;

  const liked = Boolean(opts.liked);
  const repeatMode = opts.repeatMode || 'off';

  // When NativeAudioService owns playback (direct stream), only push metadata deltas
  // like Like / Repeat or track label changes so the service stays synchronized without restarting.
  if (nativeServiceOwnsMediaSession) {
    const metaKey = `${liked ? 1 : 0}|${repeatMode}|${opts.title}|${opts.artist}|${opts.album}`;
    if (metaKey !== lastMetaKey) {
      lastMetaKey = metaKey;
      try {
        bridge.updateNativeMetadata?.(liked, repeatMode, opts.title, opts.artist, opts.album);
      } catch {
        // bridge unavailable
      }
    }
    return;
  }

  // Fallback iframe playback in Chromium WebView: mirror state & metadata to NativeAudioService
  // (which enters externalEngine=true and does NOT request AudioFocus away from WebView).
  const key = `${opts.playing ? 1 : 0}|${liked ? 1 : 0}|${repeatMode}|${opts.title}|${opts.artist}|${opts.album}|${opts.artworkUrl || ''}`;
  const now = Date.now();
  if (key === lastExternalKey && now - lastExternalSyncAt < 3000) return;
  lastExternalKey = key;
  lastExternalSyncAt = now;
  try {
    bridge.syncExternalMediaSession?.(
      opts.playing,
      opts.title,
      opts.artist,
      opts.album,
      opts.artworkUrl || '',
      Math.max(0, opts.positionSec || 0),
      Math.max(0, opts.durationSec || 0),
      liked,
      repeatMode,
    );
  } catch {
    // bridge unavailable
  }
}

export async function stopNativeMediaSession(): Promise<void> {
  if (!isNativeApp()) return;
  nativeServiceOwnsMediaSession = false;
  lastMetaKey = '';
  lastExternalKey = '';
  try {
    getAndroidBridge()?.stopNativeAudio?.();
  } catch {
    // bridge unavailable
  }
}

let nativeAudioListenerInstalled = false;
let nativeAudioHandlersRef: {
  play: () => void;
  pause: () => void;
  next: () => void;
  prev: () => void;
  seek: (sec: number) => void;
  stop?: () => void;
  toggleLike?: () => void;
  cycleRepeat?: () => void;
} | null = null;

export async function setNativeMediaHandlers(handlers: {
  play: () => void;
  pause: () => void;
  next: () => void;
  prev: () => void;
  seek: (sec: number) => void;
  stop?: () => void;
  toggleLike?: () => void;
  cycleRepeat?: () => void;
}): Promise<void> {
  if (!isNativeApp()) return;
  nativeAudioHandlersRef = {
    play: handlers.play,
    pause: handlers.pause,
    next: handlers.next,
    prev: handlers.prev,
    seek: handlers.seek,
    stop: handlers.stop,
    toggleLike: handlers.toggleLike,
    cycleRepeat: handlers.cycleRepeat,
  };
  if (!nativeAudioListenerInstalled) {
    nativeAudioListenerInstalled = true;
    window.addEventListener('cyanide:native-audio', (evt) => {
      const cmd = (evt as CustomEvent<string>).detail;
      if (cmd === 'pause') nativeAudioHandlersRef?.pause();
      else if (cmd === 'resume') nativeAudioHandlersRef?.play();
      else if (cmd === 'next') nativeAudioHandlersRef?.next();
      else if (cmd === 'prev') nativeAudioHandlersRef?.prev();
      else if (cmd === 'stop') nativeAudioHandlersRef?.stop?.();
      else if (cmd === 'toggleLike') nativeAudioHandlersRef?.toggleLike?.();
      else if (cmd === 'cycleRepeat') nativeAudioHandlersRef?.cycleRepeat?.();
    });
    window.addEventListener('cyanide:native-audio-seek', (evt) => {
      const sec = (evt as CustomEvent<number>).detail;
      if (typeof sec === 'number' && Number.isFinite(sec)) {
        nativeAudioHandlersRef?.seek(sec);
      }
    });
  }
}
