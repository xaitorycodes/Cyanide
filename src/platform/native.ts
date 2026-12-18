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

    const isLongSync = localUrl.includes('/user-playlists');
    const res = await CapacitorHttp.request({
      url: localUrl,
      method,
      headers,
      data,
      responseType: 'text',
      connectTimeout: 15_000,
      readTimeout: isLongSync ? 120_000 : 30_000,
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
  await waitForLocalServer();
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
  consumePendingDiscordAuth?: () => string;
  consumePendingProviderOAuth?: () => string;
  setDiscordSdkToken?: (applicationId: string, accessToken: string) => void;
  clearDiscordSdkToken?: () => void;
  setDiscordPresenceEnabled?: (enabled: boolean) => void;
  setDiscordDisplayOptions?: (statusDisplay: string, activityLayout: string, showAlbum: boolean, showTimestamps: boolean) => void;
  getDiscordSdkStatus?: () => string;
  getConnectedAudioOutput?: () => string;
  openBluetoothSettings?: () => void;
}

export interface ConnectedAudioOutputInfo {
  name: string;
  type: 'bluetooth' | 'wired';
}

export function getAndroidConnectedAudioOutput(): ConnectedAudioOutputInfo | null {
  if (!isNativeApp()) return null;
  try {
    const raw = getAndroidBridge()?.getConnectedAudioOutput?.();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConnectedAudioOutputInfo> | null;
    if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
      return {
        name: parsed.name.trim(),
        type: parsed.type === 'wired' ? 'wired' : 'bluetooth',
      };
    }
  } catch {
    // ignore parse failure
  }
  return null;
}

export function openNativeBluetoothSettings(): boolean {
  if (!isNativeApp()) return false;
  try {
    const bridge = getAndroidBridge();
    if (bridge?.openBluetoothSettings) {
      bridge.openBluetoothSettings();
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export interface NativeOAuthResult {
  outcome: 'success' | 'error' | 'closed';
  token?: string | null;
  refreshToken?: string | null;
  error?: string | null;
}

export function consumePendingNativeDiscordAuth(): NativeOAuthResult | null {
  if (!isNativeApp()) return null;
  try {
    const raw = getAndroidBridge()?.consumePendingDiscordAuth?.();
    if (!raw) return null;
    const detail = JSON.parse(raw) as {
      token?: string | null;
      refreshToken?: string | null;
      error?: string | null;
      cancelled?: boolean;
    };
    if (detail?.token && !detail?.error) {
      return { outcome: 'success', token: detail.token, refreshToken: detail.refreshToken ?? null };
    }
    if (detail?.error) {
      return { outcome: 'error', error: detail.error };
    }
  } catch {
    // ignore
  }
  return null;
}

export interface NativeProviderOAuthPayload {
  provider: 'google' | 'spotify' | 'lastfm';
  code?: string | null;
  token?: string | null;
  state?: string | null;
  error?: string | null;
}

export function consumePendingNativeProviderOAuth(): NativeProviderOAuthPayload | null {
  if (!isNativeApp()) return null;
  try {
    const raw = getAndroidBridge()?.consumePendingProviderOAuth?.();
    if (!raw) return null;
    const detail = JSON.parse(raw) as Partial<NativeProviderOAuthPayload>;
    if (detail?.provider === 'google' || detail?.provider === 'spotify' || detail?.provider === 'lastfm') {
      return {
        provider: detail.provider,
        code: detail.code ?? null,
        token: detail.token ?? null,
        state: detail.state ?? null,
        error: detail.error ?? null,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Opens Google/Spotify/Last.fm sign-in in Chrome Custom Tabs on Android and completes the
 * code/token exchange cleanly as soon as the `cyanide://oauth/<provider>` deep link wakes Cyanide.
 */
export async function openNativeProviderOAuth(
  provider: 'google' | 'spotify' | 'lastfm',
  url: string,
): Promise<{ outcome: 'success' | 'error' | 'closed'; error?: string }> {
  await waitForLocalServer();
  const { Browser } = await import('@capacitor/browser');

  return new Promise((resolve) => {
    let settled = false;
    let exchanging = false;
    let browserHandle: { remove: () => Promise<void> } | null = null;
    let timeoutId = 0;

    const cleanup = () => {
      window.removeEventListener('cyanide:native-provider-oauth', onDeepLink as EventListener);
      document.removeEventListener('visibilitychange', onVisible);
      if (timeoutId) window.clearTimeout(timeoutId);
      void browserHandle?.remove().catch(() => {});
    };

    const finish = (res: { outcome: 'success' | 'error' | 'closed'; error?: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const handlePayload = async (detail: Partial<NativeProviderOAuthPayload> | null) => {
      if (!detail || detail.provider !== provider || settled || exchanging) return;
      exchanging = true;
      // Drain native pending slot too so startup handler won't double-process
      consumePendingNativeProviderOAuth();
      await Browser.close().catch(() => {});
      if (detail.error) {
        finish({ outcome: 'error', error: detail.error });
        return;
      }
      if (!detail.code && !detail.token) {
        finish({ outcome: 'closed' });
        return;
      }
      try {
        await waitForLocalServer();
        const res = await fetch(`/api/auth/${provider}/exchange`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: detail.code, token: detail.token, state: detail.state ?? '' }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.ok) {
          finish({ outcome: 'success' });
        } else {
          finish({ outcome: 'error', error: body.error || `${provider} token exchange failed.` });
        }
      } catch {
        finish({ outcome: 'error', error: 'Could not reach the local server to finish sign-in.' });
      }
    };

    const checkPendingOrStatus = async (fromClose: boolean) => {
      if (settled || exchanging) return;
      const pending = consumePendingNativeProviderOAuth();
      if (pending && pending.provider === provider) {
        await handlePayload(pending);
        return;
      }
      if (fromClose) {
        try {
          const statusRes = await fetch('/api/auth/status');
          if (statusRes.ok) {
            const data = (await statusRes.json()) as Record<string, { connected?: boolean } | undefined>;
            if (data[provider]?.connected) {
              finish({ outcome: 'success' });
              return;
            }
          }
        } catch {
          // ignore
        }
        finish({ outcome: 'closed' });
      }
    };

    const onDeepLink = (ev: Event) => {
      const detail = (ev as CustomEvent<NativeProviderOAuthPayload>).detail;
      void handlePayload(detail);
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkPendingOrStatus(false);
      }
    };

    window.addEventListener('cyanide:native-provider-oauth', onDeepLink as EventListener);
    document.addEventListener('visibilitychange', onVisible);

    void Browser.addListener('browserFinished', () => {
      window.setTimeout(() => void checkPendingOrStatus(true), 250);
    }).then((h) => {
      browserHandle = h;
    });

    timeoutId = window.setTimeout(() => finish({ outcome: 'closed' }), 10 * 60 * 1000);

    void Browser.open({ url, presentationStyle: 'popover' }).catch(() => {
      finish({ outcome: 'error', error: 'Could not open system browser for sign-in.' });
    });
  });
}

export interface AndroidDiscordSdkNativeStatus {
  jniLoaded: boolean;
  sdkBundled: boolean;
  connected: boolean;
  status: string;
  error?: string;
  hasToken: boolean;
  enabled: boolean;
}

export function configureAndroidDiscordSdk(applicationId: string, accessToken: string): void {
  if (!isNativeApp()) return;
  try {
    getAndroidBridge()?.setDiscordSdkToken?.(applicationId, accessToken);
  } catch {
    // bridge unavailable
  }
}

export function clearAndroidDiscordSdk(): void {
  if (!isNativeApp()) return;
  try {
    getAndroidBridge()?.clearDiscordSdkToken?.();
  } catch {
    // bridge unavailable
  }
}

export function setAndroidDiscordPresenceEnabled(enabled: boolean): void {
  if (!isNativeApp()) return;
  try {
    getAndroidBridge()?.setDiscordPresenceEnabled?.(Boolean(enabled));
  } catch {
    // bridge unavailable
  }
}

export function setAndroidDiscordDisplayOptions(opts: {
  statusDisplay: string;
  activityLayout: string;
  showAlbum: boolean;
  showTimestamps: boolean;
}): void {
  if (!isNativeApp()) return;
  try {
    getAndroidBridge()?.setDiscordDisplayOptions?.(
      opts.statusDisplay,
      opts.activityLayout,
      Boolean(opts.showAlbum),
      Boolean(opts.showTimestamps),
    );
  } catch {
    // bridge unavailable
  }
}

export function getAndroidDiscordSdkStatus(): AndroidDiscordSdkNativeStatus | null {
  if (!isNativeApp()) return null;
  try {
    const raw = getAndroidBridge()?.getDiscordSdkStatus?.();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AndroidDiscordSdkNativeStatus> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      jniLoaded: Boolean(parsed.jniLoaded),
      sdkBundled: Boolean(parsed.sdkBundled),
      connected: Boolean(parsed.connected),
      status: typeof parsed.status === 'string' ? parsed.status : 'idle',
      error: typeof parsed.error === 'string' && parsed.error ? parsed.error : undefined,
      hasToken: Boolean(parsed.hasToken),
      enabled: Boolean(parsed.enabled),
    };
  } catch {
    return null;
  }
}

export async function openNativeDiscordAuth(url: string): Promise<NativeOAuthResult | null> {
  if (!isNativeApp()) return null;
  const { Browser } = await import('@capacitor/browser');

  return new Promise<NativeOAuthResult>((resolve) => {
    let settled = false;
    let finishGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    let browserHandle: { remove: () => Promise<void> } | null = null;

    const cleanup = () => {
      window.removeEventListener('cyanide:native-oauth-result', onResult);
      if (finishGraceTimer) clearTimeout(finishGraceTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      void browserHandle?.remove().catch(() => {});
    };

    const finish = (res: NativeOAuthResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      void Browser.close().catch(() => {});
      resolve(res);
    };

    const parseDetail = (detail?: {
      token?: string | null;
      refreshToken?: string | null;
      error?: string | null;
    } | null): NativeOAuthResult | null => {
      if (detail?.token && !detail?.error) {
        return { outcome: 'success', token: detail.token, refreshToken: detail.refreshToken ?? null };
      }
      if (detail?.error) {
        return { outcome: 'error', error: detail.error };
      }
      return null;
    };

    const onResult = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        token?: string | null;
        refreshToken?: string | null;
        error?: string | null;
        cancelled?: boolean;
      }>).detail;
      const parsed = parseDetail(detail);
      finish(parsed ?? { outcome: 'closed' });
    };

    window.addEventListener('cyanide:native-oauth-result', onResult);

    void Browser.addListener('browserFinished', () => {
      finishGraceTimer = setTimeout(() => {
        const pending = consumePendingNativeDiscordAuth();
        finish(pending ?? { outcome: 'closed' });
      }, 650);
    }).then((h) => {
      browserHandle = h;
    });

    deadlineTimer = setTimeout(() => {
      finish({ outcome: 'closed' });
    }, 10 * 60 * 1000);

    void Browser.open({ url, presentationStyle: 'popover' }).catch(() => {
      finish({ outcome: 'error', error: 'Could not open your browser for Discord sign-in.' });
    });
  });
}

function getAndroidBridge(): CyanideAndroidBridge | undefined {
  return (window as unknown as { CyanideAndroid?: CyanideAndroidBridge }).CyanideAndroid;
}

export function setNativeServiceOwnsMediaSession(active: boolean): void {
  if (active !== nativeServiceOwnsMediaSession) {
    nativeServiceOwnsMediaSession = active;
    lastMetaKey = '';
    lastExternalKey = '';
    lastExternalSyncAt = 0;
  }
}

export function getNativeServiceOwnsMediaSession(): boolean {
  return nativeServiceOwnsMediaSession;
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
