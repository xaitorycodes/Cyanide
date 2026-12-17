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

/** Mirrors the current track to Android's media notification / lock screen. */
let mediaSessionMod: typeof import('@capgo/capacitor-media-session') | null = null;
async function mediaSession() {
  if (!mediaSessionMod) mediaSessionMod = await import('@capgo/capacitor-media-session');
  return mediaSessionMod.MediaSession;
}

let lastBgKey = '';
let nativeServiceOwnsMediaSession = false;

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
}): Promise<void> {
  if (!isNativeApp()) return;
  // When NativeAudioService is actively playing a direct stream, it owns the
  // Android MediaSession & notification card directly (avoid duplicate notifications).
  if (nativeServiceOwnsMediaSession) return;
  // Keep native WakeLock synced only when state or track changes
  const bgKey = `${opts.playing ? 1 : 0}|${opts.title}|${opts.artist}`;
  if (bgKey !== lastBgKey) {
    lastBgKey = bgKey;
    try {
      const bridge = (window as unknown as {
        CyanideAndroid?: { setPlaybackState?: (playing: boolean, title: string, artist: string) => void };
      }).CyanideAndroid;
      bridge?.setPlaybackState?.(opts.playing, opts.title, opts.artist);
    } catch {
      // bridge unavailable
    }
  }
  try {
    const ms = await mediaSession();
    await ms.setMetadata({
      title: opts.title,
      artist: opts.artist,
      album: opts.album,
      artwork: opts.artworkUrl ? [{ src: opts.artworkUrl, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
    await ms.setPlaybackState({ playbackState: opts.playing ? 'playing' : 'paused' });
    if (opts.durationSec > 0) {
      await ms.setPositionState({
        duration: opts.durationSec,
        position: Math.min(opts.durationSec, Math.max(0, opts.positionSec)),
        playbackRate: 1,
      });
    }
  } catch {
    // plugin unavailable
  }
}

let nativeAudioListenerInstalled = false;
let nativeAudioHandlersRef: { play: () => void; pause: () => void; next: () => void; prev: () => void } | null = null;

export async function setNativeMediaHandlers(handlers: {
  play: () => void;
  pause: () => void;
  next: () => void;
  prev: () => void;
  seek: (sec: number) => void;
}): Promise<void> {
  if (!isNativeApp()) return;
  nativeAudioHandlersRef = {
    play: handlers.play,
    pause: handlers.pause,
    next: handlers.next,
    prev: handlers.prev,
  };
  if (!nativeAudioListenerInstalled) {
    nativeAudioListenerInstalled = true;
    window.addEventListener('cyanide:native-audio', (evt) => {
      const cmd = (evt as CustomEvent<string>).detail;
      if (cmd === 'pause') nativeAudioHandlersRef?.pause();
      else if (cmd === 'resume') nativeAudioHandlersRef?.play();
      else if (cmd === 'next') nativeAudioHandlersRef?.next();
      else if (cmd === 'prev') nativeAudioHandlersRef?.prev();
    });
  }
  try {
    const ms = await mediaSession();
    await ms.setActionHandler({ action: 'play' }, () => handlers.play());
    await ms.setActionHandler({ action: 'pause' }, () => handlers.pause());
    await ms.setActionHandler({ action: 'nexttrack' }, () => handlers.next());
    await ms.setActionHandler({ action: 'previoustrack' }, () => handlers.prev());
    await ms.setActionHandler({ action: 'seekto' }, (details) => {
      if (typeof details?.seekTime === 'number') handlers.seek(details.seekTime);
    });
  } catch {
    // plugin unavailable
  }
}
