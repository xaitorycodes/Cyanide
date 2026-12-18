import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useYuma } from './YumaContext';
import { livePayloadToTrack } from '../utils/liveTrack';
import { resolveEffectiveDiscordPresence, shouldPushLocalNowPlaying } from '../utils/discordPresence';
import {
  getOrCreateLocalDeviceId,
  resolveControlledRemoteDevice,
  resolveLocalDeviceIdentity,
  shouldAutoAdoptRemoteDevice,
  type ConnectCommand,
  type ConnectCommandName,
  type ConnectDevice,
  type LocalDeviceIdentity,
} from '../utils/connectDevices';
import {
  shouldPushReconciledCloudState,
  shouldRestoreLinkedAccount,
  shouldUploadLinkedAccount,
  type SyncedLinkedAccountRecord,
} from '../utils/cloudSync';
import {
  clearAndroidDiscordSdk,
  configureAndroidDiscordSdk,
  consumePendingNativeDiscordAuth,
  getAndroidDiscordSdkStatus,
  isNativeApp,
  openNativeDiscordAuth,
  setAndroidDiscordDisplayOptions,
  setAndroidDiscordPresenceEnabled,
  waitForLocalServer,
} from '../platform/native';
import { useFollowedArtists } from '../hooks/useFollowedArtists';
import {
  clearSecureAuth,
  loadSecureAuth,
  saveSecureAuth,
  type AuthStorageBackend,
  type StoredAuthSession,
} from '../platform/secureAuthStore';

export const SOCIAL_API = 'https://f00lish.xyz/api/social';
const PROFILE_CACHE_KEY = 'cyanide_profile_cache_v1';

export type SocialRole = 'owner' | 'staff' | null;

export interface SocialUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bannerUrl?: string | null;
  bio: string;
  role?: SocialRole;
  hasBannerAccess?: boolean;
  createdAt: number;
}

export interface SocialNowPlaying {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  artworkUrl: string | null;
  durationSec: number;
  positionSec: number;
  isPlaying: boolean;
  updatedAt: number;
}

export interface SocialMe extends SocialUser {
  showListening: boolean;
  allowListenAlong: boolean;
  followers: number;
  following: number;
}

export interface SocialProfile extends SocialUser {
  followers: number;
  following: number;
  nowPlaying: SocialNowPlaying | null;
  allowListenAlong: boolean;
  artists: Array<{ id: string; name: string; artworkUrl?: string | null }>;
  isFollowing: boolean;
  followsYou: boolean;
  isMe: boolean;
}

export interface FriendActivity extends SocialUser {
  allowListenAlong: boolean;
  nowPlaying: SocialNowPlaying | null;
  lastSeen: number | null;
}

export interface AndroidDiscordSdkState {
  jniLoaded: boolean;
  sdkBundled: boolean;
  connected: boolean;
  status: string;
  error?: string;
  needsReauth: boolean;
  hasPresenceScope: boolean;
  enabled: boolean;
}

interface SocialContextValue {
  me: SocialMe | null;
  loading: boolean;
  authChecked: boolean;
  signingIn: boolean;
  authError: string | null;
  authNotice: string | null;
  authBackend: AuthStorageBackend;
  syncing: boolean;
  lastSyncedAt: number | null;
  friends: FriendActivity[];
  remoteNowPlaying: SocialNowPlaying | null;
  localDevice: LocalDeviceIdentity;
  connectDevices: ConnectDevice[];
  activeRemoteDevice: ConnectDevice | null;
  refreshDevices: () => Promise<void>;
  selectConnectDevice: (targetDeviceId: string) => Promise<void>;
  deselectRemoteDevice: () => void;
  sendRemoteCommand: (command: ConnectCommandName, payload?: Record<string, unknown>) => Promise<void>;
  androidDiscordSdk: AndroidDiscordSdkState | null;
  listenAlongTarget: { username: string; displayName: string; avatarUrl: string | null } | null;
  signInWithDiscord: (options?: { promptConsent?: boolean }) => Promise<void>;
  reauthorizeDiscord: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshMe: () => Promise<void>;
  refreshFriends: () => Promise<void>;
  syncNow: () => Promise<boolean>;
  updateProfile: (patch: {
    displayName?: string;
    username?: string;
    bio?: string;
    showListening?: boolean;
    allowListenAlong?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  uploadAvatar: (file: File) => Promise<{ ok: boolean; error?: string }>;
  uploadBanner: (file: File) => Promise<{ ok: boolean; error?: string }>;
  removeBanner: () => Promise<{ ok: boolean; error?: string }>;
  searchUsers: (query: string) => Promise<SocialUser[]>;
  fetchProfile: (username: string) => Promise<SocialProfile | null>;
  setFollowUser: (username: string, follow: boolean) => Promise<boolean>;
  syncArtistFollow: (artist: { id: string; name: string; artworkUrl?: string }, follow: boolean) => void;
  startListenAlong: (target: { username: string; displayName: string; avatarUrl: string | null }) => void;
  stopListenAlong: () => void;
}

const SocialContext = createContext<SocialContextValue | null>(null);

function readProfileCache(): SocialMe | null {
  try {
    const raw = window.localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SocialMe> | null;
    if (parsed && typeof parsed.id === 'string' && typeof parsed.username === 'string') {
      return parsed as SocialMe;
    }
  } catch {
    // ignore corrupt profile cache
  }
  return null;
}

function writeProfileCache(user: SocialMe | null): void {
  try {
    if (!user) {
      window.localStorage.removeItem(PROFILE_CACHE_KEY);
      return;
    }
    const safeProfile: SocialMe = {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      bannerUrl: user.bannerUrl ?? null,
      bio: user.bio || '',
      role: user.role ?? null,
      hasBannerAccess: Boolean(user.hasBannerAccess),
      createdAt: user.createdAt,
      showListening: Boolean(user.showListening),
      allowListenAlong: Boolean(user.allowListenAlong),
      followers: Number(user.followers) || 0,
      following: Number(user.following) || 0,
    };
    window.localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(safeProfile));
  } catch {
    // ignore storage errors
  }
}

export const SocialProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    currentTrack,
    isPlaying,
    positionSec,
    volume,
    shuffle,
    repeatMode,
    playTrack,
    seekTo,
    togglePlayPause,
    nextTrack,
    prevTrack,
    setVolume,
    toggleShuffle,
    cycleRepeat,
    stopPlayback,
    showToast,
    appearance,
    likedTrackIds,
    playlists,
    history,
    scrobbles,
    searchHistory,
    audioLab,
    discordStatus,
    externalSeekRequest,
    exportCloudState,
    importCloudState,
    refreshConnectedAccounts,
  } = useYuma();
  const { followedArtists } = useFollowedArtists();

  const [me, setMe] = useState<SocialMe | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [authBackend, setAuthBackend] = useState<AuthStorageBackend>('memory');
  const [syncing, setSyncing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [friends, setFriends] = useState<FriendActivity[]>([]);
  const [remoteNowPlaying, setRemoteNowPlaying] = useState<SocialNowPlaying | null>(null);
  const [localDevice, setLocalDevice] = useState<LocalDeviceIdentity>(() => ({
    deviceId: getOrCreateLocalDeviceId(),
    name: typeof window !== 'undefined' && window.yumaDesktop ? 'This PC' : isNativeApp() ? 'This Phone' : 'This Browser',
    deviceType: typeof window !== 'undefined' && window.yumaDesktop ? 'desktop' : isNativeApp() ? 'mobile' : 'web',
  }));
  const [connectDevices, setConnectDevices] = useState<ConnectDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [remoteDeselected, setRemoteDeselected] = useState<boolean>(false);
  const [androidDiscordSdk, setAndroidDiscordSdk] = useState<AndroidDiscordSdkState | null>(null);
  const [listenAlongTarget, setListenAlongTarget] = useState<{
    username: string;
    displayName: string;
    avatarUrl: string | null;
  } | null>(null);

  const tokenRef = useRef<string | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const backendRef = useRef<AuthStorageBackend>('memory');
  const refreshPromiseRef = useRef<Promise<boolean> | null>(null);
  const meRef = useRef(me);
  meRef.current = me;
  const posRef = useRef(positionSec);
  posRef.current = positionSec;
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;
  const trackRef = useRef(currentTrack);
  trackRef.current = currentTrack;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const repeatRef = useRef(repeatMode);
  repeatRef.current = repeatMode;
  const localDeviceRef = useRef(localDevice);
  localDeviceRef.current = localDevice;
  const playlistsRef = useRef(playlists);
  playlistsRef.current = playlists;
  const likedIdsRef = useRef(likedTrackIds);
  likedIdsRef.current = likedTrackIds;
  const historyRef = useRef(history);
  historyRef.current = history;
  const exportCloudStateRef = useRef(exportCloudState);
  exportCloudStateRef.current = exportCloudState;
  const processedCmdIdsRef = useRef<Set<string>>(new Set());
  const claimActiveNextRef = useRef<boolean>(false);

  useEffect(() => {
    void resolveLocalDeviceIdentity().then((id) => setLocalDevice(id)).catch(() => {});
  }, []);

  useEffect(() => {
    if (isPlaying) {
      setRemoteDeselected(false);
      setSelectedDeviceId(localDevice.deviceId);
    }
  }, [isPlaying, localDevice.deviceId]);

  useEffect(() => {
    if (me) writeProfileCache(me);
  }, [me]);

  const persistSession = useCallback(async (session: StoredAuthSession | null) => {
    if (!session) {
      tokenRef.current = null;
      refreshTokenRef.current = null;
      await clearSecureAuth();
      return;
    }
    tokenRef.current = session.token;
    refreshTokenRef.current = session.refreshToken ?? null;
    const backend = await saveSecureAuth(session, SOCIAL_API);
    backendRef.current = backend;
    setAuthBackend(backend);
    if (backend === 'httpOnlyCookie') {
      tokenRef.current = null;
      refreshTokenRef.current = null;
    }
  }, []);

  const handleSessionInvalidated = useCallback(
    async (notice: string) => {
      tokenRef.current = null;
      refreshTokenRef.current = null;
      await clearSecureAuth();
      writeProfileCache(null);
      stopPlayback();
      clearAndroidDiscordSdk();
      setAndroidDiscordSdk(null);
      setMe(null);
      setFriends([]);
      setListenAlongTarget(null);
      setAuthNotice(notice);
    },
    [stopPlayback],
  );

  const tryRefreshSession = useCallback(async (): Promise<boolean> => {
    if (refreshPromiseRef.current) return refreshPromiseRef.current;
    const run = (async () => {
      const canCookieRefresh = backendRef.current === 'httpOnlyCookie';
      const refTok = refreshTokenRef.current;
      if (!canCookieRefresh && !refTok) return false;
      try {
        const res = await fetch(`${SOCIAL_API}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(refTok ? { refreshToken: refTok } : {}),
            cookie: canCookieRefresh,
          }),
        });
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            token?: string | null;
            refreshToken?: string | null;
          };
          if (data.token) {
            await persistSession({
              token: data.token,
              refreshToken: data.refreshToken ?? refTok,
            });
          }
          setAuthNotice(null);
          return true;
        }
        if (res.status === 401) {
          const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
          const msg =
            body.code === 'DISCORD_REVOKED'
              ? 'Your Discord authorization was revoked. Sign in again to continue. Your library and history are safe.'
              : body.error || 'Your Cyanide session expired. Please sign in with Discord again.';
          await handleSessionInvalidated(msg);
          return false;
        }
      } catch {
        // Transient network error while offline: keep existing credentials intact
      }
      return false;
    })();
    refreshPromiseRef.current = run;
    try {
      return await run;
    } finally {
      refreshPromiseRef.current = null;
    }
  }, [handleSessionInvalidated, persistSession]);

  const apiFetch = useCallback(
    async (path: string, init: RequestInit = {}, allowRefresh = true): Promise<Response> => {
      const makeHeaders = () => {
        const headers = new Headers(init.headers);
        if (tokenRef.current) headers.set('Authorization', `Bearer ${tokenRef.current}`);
        return headers;
      };
      const res = await fetch(`${SOCIAL_API}${path}`, {
        ...init,
        credentials: 'include',
        headers: makeHeaders(),
      });
      if (res.status === 401 && allowRefresh && (backendRef.current === 'httpOnlyCookie' || refreshTokenRef.current)) {
        const refreshed = await tryRefreshSession();
        if (refreshed) {
          return fetch(`${SOCIAL_API}${path}`, {
            ...init,
            credentials: 'include',
            headers: makeHeaders(),
          });
        }
      }
      return res;
    },
    [tryRefreshSession],
  );

  const refreshMe = useCallback(async () => {
    const canTryCookie = backendRef.current === 'httpOnlyCookie';
    if (!canTryCookie && !tokenRef.current && !refreshTokenRef.current) {
      setMe(null);
      setLoading(false);
      setAuthChecked(true);
      return;
    }
    setLoading(true);
    try {
      let res = await apiFetch('/me');
      if (res.status === 401 && !tokenRef.current && refreshTokenRef.current) {
        const refreshed = await tryRefreshSession();
        if (refreshed) res = await apiFetch('/me', {}, false);
      }
      if (res.status === 401) {
        const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
        const msg =
          body.code === 'DISCORD_REVOKED'
            ? 'Your Discord authorization was revoked. Sign in again to continue. Your library and history are safe.'
            : body.error || 'Your Cyanide session expired. Please sign in with Discord again.';
        await handleSessionInvalidated(msg);
      } else if (res.ok) {
        const fresh = (await res.json()) as SocialMe;
        setMe(fresh);
        writeProfileCache(fresh);
        setAuthNotice(null);
      }
    } catch {
      // Offline: restore cached public profile if an encrypted credential or cookie backend exists
      if (tokenRef.current || refreshTokenRef.current || backendRef.current === 'httpOnlyCookie') {
        const cached = readProfileCache();
        if (cached) setMe(cached);
      }
    } finally {
      setLoading(false);
      setAuthChecked(true);
    }
  }, [apiFetch, handleSessionInvalidated, tryRefreshSession]);

  const refreshFriends = useCallback(async () => {
    if (!meRef.current && !tokenRef.current && backendRef.current !== 'httpOnlyCookie') {
      setFriends([]);
      return;
    }
    try {
      const res = await apiFetch('/feed');
      if (res.ok) {
        const data = (await res.json()) as { friends?: FriendActivity[] };
        setFriends(data.friends ?? []);
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  // Initial startup auth hydration + web callback check
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { session, backend } = await loadSecureAuth(SOCIAL_API);
      if (cancelled) return;
      backendRef.current = backend;
      setAuthBackend(backend);
      if (session) {
        tokenRef.current = session.token;
        refreshTokenRef.current = session.refreshToken ?? null;
      }

      // Check if cold-started from a browser OAuth deep-link callback on Android
      const pendingNative = consumePendingNativeDiscordAuth();
      if (pendingNative?.outcome === 'success' && pendingNative.token) {
        await persistSession({ token: pendingNative.token, refreshToken: pendingNative.refreshToken ?? null });
        setAuthError(null);
        setAuthNotice(null);
        showToast('Signed in with Discord, syncing library');
      } else if (pendingNative?.outcome === 'error' && pendingNative.error) {
        setAuthError(pendingNative.error);
      }

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const urlToken = params.get('token');
        const urlRefresh = params.get('refresh');
        const urlAuthOk = params.get('auth') === 'ok';
        const urlErr = params.get('error');

        if (urlToken) {
          await persistSession({ token: urlToken, refreshToken: urlRefresh });
          setAuthError(null);
          setAuthNotice(null);
          showToast('Signed in with Discord, syncing library');
        } else if (urlAuthOk) {
          setAuthError(null);
          setAuthNotice(null);
          showToast('Signed in with Discord, syncing library');
        } else if (urlErr) {
          setAuthError(urlErr);
        }

        if (urlToken || urlRefresh || urlAuthOk || urlErr) {
          params.delete('token');
          params.delete('refresh');
          params.delete('auth');
          params.delete('error');
          const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
          window.history.replaceState({}, '', clean);

          if (window.opener && window.opener !== window) {
            try {
              const msg = urlErr
                ? { type: 'SOCIAL_AUTH_ERROR', error: urlErr }
                : { type: 'SOCIAL_AUTH_SUCCESS' };
              window.opener.postMessage(msg, window.location.origin);
            } catch {
              // ignore
            }
            window.setTimeout(() => window.close(), 150);
          }
        }
      }

      if (!cancelled) {
        await refreshMe();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [persistSession, refreshMe, showToast]);

  // Gate Electron Discord Desktop IPC strictly on authenticated session AND discordRpcEnabled
  useEffect(() => {
    void window.yumaDesktop?.setDiscordEnabled?.(Boolean(me && appearance.discordRpcEnabled !== false))?.catch(() => {});
  }, [me, appearance.discordRpcEnabled]);

  // Android: feed Discord OAuth2 bearer token + Listening Status toggle into DiscordPresenceManager (Social SDK)
  useEffect(() => {
    if (!isNativeApp()) return;
    if (!me) {
      clearAndroidDiscordSdk();
      setAndroidDiscordSdk(null);
      return;
    }

    const presenceEnabled = Boolean(me.showListening && appearance.discordPresenceEnabled);
    setAndroidDiscordPresenceEnabled(presenceEnabled);

    if (!presenceEnabled) {
      const nativeSnap = getAndroidDiscordSdkStatus();
      setAndroidDiscordSdk({
        jniLoaded: Boolean(nativeSnap?.jniLoaded),
        sdkBundled: Boolean(nativeSnap?.sdkBundled),
        connected: false,
        status: 'disabled',
        error: nativeSnap?.error,
        needsReauth: false,
        hasPresenceScope: true,
        enabled: false,
      });
      return;
    }

    let cancelled = false;
    let refreshTimer: number | null = null;
    const statusTimers: number[] = [];

    const syncNativeSnapshot = (needsReauth: boolean, hasPresenceScope: boolean) => {
      if (cancelled) return;
      const snap = getAndroidDiscordSdkStatus();
      if (!snap) return;
      setAndroidDiscordSdk({
        jniLoaded: snap.jniLoaded,
        sdkBundled: snap.sdkBundled,
        connected: snap.connected,
        status: snap.status,
        error: snap.error,
        needsReauth,
        hasPresenceScope,
        enabled: snap.enabled,
      });
    };

    const hydrateToken = async () => {
      try {
        const res = await apiFetch('/me/discord-sdk-token');
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          accessToken?: string | null;
          expiresAt?: number | null;
          hasPresenceScope?: boolean;
          needsReauth?: boolean;
          applicationId?: string;
        };
        if (cancelled) return;

        const hasScope = Boolean(data.hasPresenceScope);
        if (data.accessToken && data.applicationId && hasScope) {
          configureAndroidDiscordSdk(data.applicationId, data.accessToken);
          setAndroidDiscordPresenceEnabled(true);
          syncNativeSnapshot(false, true);
          statusTimers.push(window.setTimeout(() => syncNativeSnapshot(false, true), 1200));
          statusTimers.push(window.setTimeout(() => syncNativeSnapshot(false, true), 4500));

          if (typeof data.expiresAt === 'number' && Number.isFinite(data.expiresAt)) {
            const msUntilRefresh = Math.max(60_000, Math.min(6 * 3600 * 1000, data.expiresAt - Date.now() - 5 * 60 * 1000));
            refreshTimer = window.setTimeout(() => void hydrateToken(), msUntilRefresh);
          }
        } else {
          clearAndroidDiscordSdk();
          syncNativeSnapshot(Boolean(data.needsReauth), hasScope);
        }
      } catch {
        syncNativeSnapshot(false, true);
      }
    };

    void hydrateToken();
    const onWake = () => {
      if (document.visibilityState === 'visible') {
        syncNativeSnapshot(false, true);
      }
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      cancelled = true;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      for (const t of statusTimers) window.clearTimeout(t);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [me, appearance.discordPresenceEnabled, apiFetch]);

  useEffect(() => {
    if (!isNativeApp()) return;
    setAndroidDiscordDisplayOptions({
      statusDisplay: appearance.discordStatusDisplay ?? 'artist',
      activityLayout: appearance.discordActivityLayout ?? 'artist_first',
      showAlbum: appearance.discordShowAlbum !== false,
      showTimestamps: appearance.discordShowTimestamps !== false,
    });
  }, [
    me,
    appearance.discordStatusDisplay,
    appearance.discordActivityLayout,
    appearance.discordShowAlbum,
    appearance.discordShowTimestamps,
  ]);

  const isAndroidLowData = isNativeApp() && Boolean(appearance.lowDataMode);

  useEffect(() => {
    if (!me) {
      setFriends([]);
      return;
    }
    void refreshFriends();
    const id = window.setInterval(() => void refreshFriends(), isAndroidLowData ? 60_000 : 20_000);
    return () => window.clearInterval(id);
  }, [me, refreshFriends, isAndroidLowData]);

  // Cloud Sync: pull full library, playlists, liked songs, followed artists, history, settings & linked accounts on login
  const cloudHydratedForRef = useRef<string | null>(null);
  const lastSyncPullAtRef = useRef<number>(0);
  const reconcileTimerRef = useRef<number>(0);
  const hasLocalAuthBackend =
    typeof window !== 'undefined' &&
    (Boolean(window.yumaDesktop) || isNativeApp() || window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');

  const syncLinkedAccounts = useCallback(async (): Promise<void> => {
    if (!meRef.current || !hasLocalAuthBackend) return;
    try {
      if (isNativeApp()) await waitForLocalServer();
      const [cloudRes, localRes] = await Promise.all([
        apiFetch('/me/linked-accounts'),
        fetch('/api/auth/export-linked', { credentials: 'include' }),
      ]);
      if (!cloudRes.ok || !localRes.ok) return;
      const cloudData = (await cloudRes.json()) as {
        google?: SyncedLinkedAccountRecord | null;
        spotify?: SyncedLinkedAccountRecord | null;
        lastfm?: SyncedLinkedAccountRecord | null;
      };
      const localData = (await localRes.json()) as {
        google?: SyncedLinkedAccountRecord | null;
        spotify?: SyncedLinkedAccountRecord | null;
        lastfm?: SyncedLinkedAccountRecord | null;
      };

      const toRestore: Record<string, SyncedLinkedAccountRecord> = {};
      for (const provider of ['google', 'spotify', 'lastfm'] as const) {
        const l = localData?.[provider];
        const c = cloudData?.[provider];
        if (shouldRestoreLinkedAccount(l, c) && c) {
          toRestore[provider] = c;
        }
      }
      if (Object.keys(toRestore).length > 0) {
        const r = await fetch('/api/auth/restore-linked', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(toRestore),
        });
        if (r.ok) {
          await refreshConnectedAccounts();
        }
      }

      for (const provider of ['google', 'spotify', 'lastfm'] as const) {
        const l = localData?.[provider];
        const c = cloudData?.[provider];
        if (shouldUploadLinkedAccount(l, c) && l) {
          await apiFetch(`/me/linked-accounts/${provider}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(l),
          }).catch(() => {});
        }
      }
    } catch {
      // ignore transient linked account sync failure
    }
  }, [apiFetch, hasLocalAuthBackend, refreshConnectedAccounts]);

  const pushCloudSnapshotNow = useCallback(async (): Promise<boolean> => {
    if (!meRef.current) return false;
    try {
      const payload = exportCloudStateRef.current();
      const pushRes = await apiFetch('/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (pushRes.ok) {
        const now = Date.now();
        lastSyncPullAtRef.current = now;
        setLastSyncedAt(now);
        return true;
      }
    } catch {
      // ignore transient network failure
    }
    return false;
  }, [apiFetch]);

  const syncNow = useCallback(async (): Promise<boolean> => {
    if (!meRef.current) return false;
    setSyncing(true);
    try {
      const pullRes = await apiFetch('/sync');
      if (pullRes.ok) {
        const data = (await pullRes.json()) as { state?: Record<string, unknown> | null };
        if (data?.state) {
          importCloudState(data.state);
        }
      }
      await syncLinkedAccounts();
      return await pushCloudSnapshotNow();
    } catch {
      return false;
    } finally {
      setSyncing(false);
    }
  }, [apiFetch, importCloudState, pushCloudSnapshotNow, syncLinkedAccounts]);

  useEffect(() => {
    const userId = me?.id ?? null;
    if (!userId) {
      cloudHydratedForRef.current = null;
      return;
    }
    if (cloudHydratedForRef.current === userId) return;
    let cancelled = false;

    const runHydration = async () => {
      const backoffs = [0, 1000, 2500];
      for (let attempt = 0; attempt < backoffs.length; attempt++) {
        if (cancelled) return;
        if (backoffs[attempt] > 0) {
          await new Promise((r) => window.setTimeout(r, backoffs[attempt]));
          if (cancelled) return;
        }
        try {
          const r = await apiFetch('/sync');
          if (!r.ok) continue;
          const data = (await r.json()) as { state?: Record<string, unknown> | null };
          if (cancelled) return;
          cloudHydratedForRef.current = userId;
          lastSyncPullAtRef.current = Date.now();
          if (data?.state) {
            importCloudState(data.state);
          }
          setLastSyncedAt(Date.now());
          void syncLinkedAccounts();
          if (
            shouldPushReconciledCloudState(data?.state ?? null, {
              playlists: playlistsRef.current,
              likedTrackIds: likedIdsRef.current,
              history: historyRef.current,
            })
          ) {
            window.clearTimeout(reconcileTimerRef.current);
            reconcileTimerRef.current = window.setTimeout(() => {
              if (!cancelled) void pushCloudSnapshotNow();
            }, 1500);
          }
          return;
        } catch {
          // Retry on transient error; never mark hydrated unless GET /sync succeeded
        }
      }
    };

    void runHydration();
    return () => {
      cancelled = true;
      window.clearTimeout(reconcileTimerRef.current);
    };
  }, [me?.id, apiFetch, importCloudState, syncLinkedAccounts, pushCloudSnapshotNow]);

  // Periodically pull remote changes when returning focus from another device
  useEffect(() => {
    if (!me?.id) return;
    const pullIfStale = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastSyncPullAtRef.current < 60_000) return;
      lastSyncPullAtRef.current = Date.now();
      void apiFetch('/sync')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { state?: Record<string, unknown> | null } | null) => {
          if (data?.state) {
            importCloudState(data.state, { preserveLocalPrefs: true });
            setLastSyncedAt(Date.now());
          }
          void syncLinkedAccounts();
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', pullIfStale);
    window.addEventListener('focus', pullIfStale);
    return () => {
      document.removeEventListener('visibilitychange', pullIfStale);
      window.removeEventListener('focus', pullIfStale);
    };
  }, [me?.id, apiFetch, importCloudState, syncLinkedAccounts]);

  // Mirror local Google/Spotify sign-ins & disconnects to encrypted cloud sync immediately
  useEffect(() => {
    if (!me?.id) return;
    const onLinkedChange = async (ev: Event) => {
      const detail = (ev as CustomEvent<{ provider?: 'google' | 'spotify' | 'lastfm'; action?: 'connected' | 'disconnected' }>).detail;
      if (!detail?.provider) return;
      if (detail.action === 'disconnected') {
        await apiFetch(`/me/linked-accounts/${detail.provider}`, { method: 'DELETE' }).catch(() => {});
        return;
      }
      if (!hasLocalAuthBackend) return;
      try {
        if (isNativeApp()) await waitForLocalServer();
        const localRes = await fetch('/api/auth/export-linked', { credentials: 'include' });
        if (!localRes.ok) return;
        const data = (await localRes.json()) as Record<string, SyncedLinkedAccountRecord | undefined>;
        const rec = data[detail.provider];
        if (rec?.accessToken) {
          await apiFetch(`/me/linked-accounts/${detail.provider}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(rec),
          });
        }
      } catch {
        // ignore transient error
      }
    };
    const onLibraryUpdated = () => {
      if (cloudHydratedForRef.current !== me.id) return;
      window.clearTimeout(reconcileTimerRef.current);
      reconcileTimerRef.current = window.setTimeout(() => {
        void pushCloudSnapshotNow();
      }, 600);
    };
    window.addEventListener('cyanide:linked-account-changed', onLinkedChange as EventListener);
    window.addEventListener('cyanide:library-updated', onLibraryUpdated);
    return () => {
      window.removeEventListener('cyanide:linked-account-changed', onLinkedChange as EventListener);
      window.removeEventListener('cyanide:library-updated', onLibraryUpdated);
    };
  }, [me?.id, apiFetch, hasLocalAuthBackend, pushCloudSnapshotNow]);

  // Cloud Sync: push updates automatically while signed in with Discord (debounced)
  useEffect(() => {
    if (!me || cloudHydratedForRef.current !== me.id) return;
    const timer = window.setTimeout(() => {
      const payload = exportCloudState();
      void apiFetch('/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
        .then((r) => {
          if (r.ok) setLastSyncedAt(Date.now());
        })
        .catch(() => {});
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [me, likedTrackIds, playlists, history, scrobbles, followedArtists, searchHistory, appearance, audioLab, exportCloudState, apiFetch]);

  const wasLocalPlayingRef = useRef<boolean>(false);
  const hasLocalPlayedThisSessionRef = useRef<boolean>(false);
  const prevListeningAllowedRef = useRef<boolean>(false);
  const lastSentRpcRef = useRef<{
    key: string;
    sentAt: number;
    positionSec: number;
    connected: boolean;
    seekSeq: number;
  } | null>(null);

  // Broadcast current track to followers, listen-along listeners, and cross-device Discord RPC
  // (Idle/cold-opened devices never overwrite or delete another device's active playback)
  useEffect(() => {
    const listeningAllowed = Boolean(me && me.showListening && appearance.discordPresenceEnabled);
    const prevAllowed = prevListeningAllowedRef.current;
    prevListeningAllowedRef.current = listeningAllowed;

    const action = shouldPushLocalNowPlaying({
      signedIn: Boolean(me),
      listeningAllowed,
      prevListeningAllowed: prevAllowed,
      localIsPlaying: isPlaying,
      wasLocalPlaying: wasLocalPlayingRef.current,
      hasVideoId: Boolean(currentTrack?.youtubeVideoId),
    });

    if (action === 'delete') {
      wasLocalPlayingRef.current = false;
      void apiFetch('/me/now-playing', { method: 'DELETE' }).catch(() => {});
      return;
    }
    if (action === 'noop') return;

    const sendNowPlaying = () => {
      const t = trackRef.current;
      if (!t?.youtubeVideoId) {
        void apiFetch('/me/now-playing', { method: 'DELETE' }).catch(() => {});
        return;
      }
      void apiFetch('/me/now-playing', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: t.youtubeVideoId,
          title: t.title,
          artist: t.artist,
          album: t.album,
          artworkUrl: t.artworkUrl ?? null,
          durationSec: t.durationSec,
          positionSec: posRef.current,
          isPlaying: playingRef.current,
        }),
      }).catch(() => {});
    };

    sendNowPlaying();
    if (!isPlaying) {
      wasLocalPlayingRef.current = false;
      return;
    }
    wasLocalPlayingRef.current = true;
    hasLocalPlayedThisSessionRef.current = true;
    const id = window.setInterval(sendNowPlaying, 15_000);
    return () => window.clearInterval(id);
  }, [me, appearance.discordPresenceEnabled, currentTrack?.id, currentTrack?.youtubeVideoId, isPlaying, externalSeekRequest?.seq, apiFetch]);

  // Desktop-only: poll the user's cloud now-playing state when idle/paused locally so Android playback relays to Discord Desktop RPC
  useEffect(() => {
    const bridge = window.yumaDesktop;
    if (
      !bridge?.updateDiscordPresence ||
      !me ||
      !me.showListening ||
      appearance.discordRpcEnabled === false ||
      !appearance.discordPresenceEnabled ||
      isPlaying
    ) {
      setRemoteNowPlaying(null);
      return;
    }

    let cancelled = false;
    const pollOwnNowPlaying = async () => {
      try {
        const res = await apiFetch(`/users/${encodeURIComponent(me.username)}/now-playing?t=${Date.now()}`, {
          cache: 'no-store',
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { nowPlaying?: SocialNowPlaying | null };
        if (cancelled) return;
        const np = data.nowPlaying;
        setRemoteNowPlaying(np && np.isPlaying && np.title ? np : null);
      } catch {
        // transient network failure: keep last known remote status until next poll
      }
    };

    void pollOwnNowPlaying();
    const id = window.setInterval(() => void pollOwnNowPlaying(), 5_000);
    const onWake = () => {
      if (document.visibilityState === 'visible') {
        void pollOwnNowPlaying();
      }
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [me, appearance.discordRpcEnabled, appearance.discordPresenceEnabled, isPlaying, apiFetch]);

  const activeRemoteDevice = useMemo(
    () =>
      resolveControlledRemoteDevice({
        localDeviceId: localDevice.deviceId,
        localIsPlaying: isPlaying,
        selectedDeviceId,
        remoteDeselected,
        devices: connectDevices,
      }),
    [localDevice.deviceId, isPlaying, selectedDeviceId, remoteDeselected, connectDevices],
  );

  // Sync activeRemoteDevice with Discord Rich Presence when local PC isn't playing
  // Skip mobile devices because Android publishes its own native Discord Social SDK presence directly
  const effectiveRemoteForRpc = useMemo<SocialNowPlaying | null>(() => {
    if (activeRemoteDevice && activeRemoteDevice.isPlaying && activeRemoteDevice.videoId && activeRemoteDevice.title) {
      if (activeRemoteDevice.deviceType === 'mobile') {
        return null;
      }
      return {
        videoId: activeRemoteDevice.videoId,
        title: activeRemoteDevice.title,
        artist: activeRemoteDevice.artist || '',
        album: activeRemoteDevice.album || '',
        artworkUrl: activeRemoteDevice.artworkUrl,
        durationSec: activeRemoteDevice.durationSec,
        positionSec: activeRemoteDevice.positionSec,
        isPlaying: true,
        updatedAt: activeRemoteDevice.lastSeen || Date.now(),
      };
    }
    const mobilePlaying = connectDevices.some((d) => d.deviceType === 'mobile' && d.isPlaying);
    if (mobilePlaying) return null;
    return remoteNowPlaying;
  }, [activeRemoteDevice, connectDevices, remoteNowPlaying]);

  const prevPlayingRemoteIdsRef = useRef<Set<string>>(new Set());
  const prevLocalPlayingForClaimRef = useRef<boolean>(false);

  const executeRemoteCommand = useCallback(
    (cmd: ConnectCommand) => {
      if (!cmd?.id || processedCmdIdsRef.current.has(cmd.id)) return;
      processedCmdIdsRef.current.add(cmd.id);
      if (processedCmdIdsRef.current.size > 200) {
        processedCmdIdsRef.current.clear();
        processedCmdIdsRef.current.add(cmd.id);
      }

      const payload = cmd.payload || {};
      switch (cmd.command) {
        case 'play':
          if (!playingRef.current) togglePlayPause();
          break;
        case 'pause':
          if (playingRef.current) togglePlayPause();
          if (payload.reason === 'playback_claimed_elsewhere') {
            const nextOwnerId =
              typeof payload.activeDeviceId === 'string' && payload.activeDeviceId
                ? payload.activeDeviceId
                : cmd.senderDeviceId && cmd.senderDeviceId !== localDeviceRef.current.deviceId
                  ? cmd.senderDeviceId
                  : null;
            setRemoteDeselected(false);
            setSelectedDeviceId(nextOwnerId);
            const activeName =
              typeof payload.activeDeviceName === 'string' && payload.activeDeviceName.trim()
                ? payload.activeDeviceName.trim()
                : 'another device';
            showToast(`Playback moved to ${activeName}`);
          }
          break;
        case 'toggle':
          togglePlayPause();
          break;
        case 'next':
          nextTrack();
          break;
        case 'prev':
          prevTrack();
          break;
        case 'seek':
          if (typeof payload.positionSec === 'number' && Number.isFinite(payload.positionSec)) {
            seekTo(Math.max(0, payload.positionSec));
          }
          break;
        case 'volume':
          if (typeof payload.volume === 'number' && Number.isFinite(payload.volume)) {
            setVolume(Math.max(0, Math.min(1, payload.volume)));
          }
          break;
        case 'shuffle':
          if (typeof payload.shuffle !== 'boolean' || payload.shuffle !== shuffleRef.current) {
            toggleShuffle();
          }
          break;
        case 'repeat':
          cycleRepeat();
          break;
        case 'play_track': {
          const videoId = typeof payload.videoId === 'string' ? payload.videoId : '';
          if (!videoId) break;
          const nextTrackObj = livePayloadToTrack({
            id: typeof payload.trackId === 'string' && payload.trackId ? payload.trackId : `ytm-${videoId}`,
            youtubeVideoId: videoId,
            title: typeof payload.title === 'string' ? payload.title : 'Track',
            artist: typeof payload.artist === 'string' ? payload.artist : '',
            album: typeof payload.album === 'string' ? payload.album : 'Cyanide',
            durationSec: typeof payload.durationSec === 'number' ? payload.durationSec : 210,
            artworkUrl: typeof payload.artworkUrl === 'string' ? payload.artworkUrl : undefined,
            source: 'yt_music',
          });
          claimActiveNextRef.current = true;
          playTrack(nextTrackObj, [nextTrackObj]);
          const pos = typeof payload.positionSec === 'number' ? payload.positionSec : 0;
          if (pos > 1.5) {
            window.setTimeout(() => seekTo(pos), 800);
          }
          break;
        }
      }
    },
    [cycleRepeat, nextTrack, playTrack, prevTrack, seekTo, setVolume, showToast, togglePlayPause, toggleShuffle],
  );

  const sendDeviceHeartbeat = useCallback(async () => {
    if (!meRef.current) return;
    const dev = localDeviceRef.current;
    const t = trackRef.current;
    const claimActive = claimActiveNextRef.current;
    claimActiveNextRef.current = false;
    try {
      const res = await apiFetch('/me/devices/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: dev.deviceId,
          name: dev.name,
          deviceType: dev.deviceType,
          isPlaying: playingRef.current,
          claimActive,
          volume: volumeRef.current,
          videoId: t?.youtubeVideoId ?? null,
          trackId: t?.id ?? null,
          title: t?.title ?? null,
          artist: t?.artist ?? null,
          album: t?.album ?? null,
          artworkUrl: t?.artworkUrl ?? null,
          durationSec: t?.durationSec ?? 0,
          positionSec: posRef.current,
          shuffle: shuffleRef.current,
          repeatMode: repeatRef.current,
          audioOutputName: dev.audioOutputName ?? null,
          audioOutputType: dev.audioOutputType ?? null,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { devices?: ConnectDevice[]; commands?: ConnectCommand[] };
      if (Array.isArray(data.devices)) {
        setConnectDevices(data.devices);
        const { autoAdoptDeviceId, nextPlayingRemoteIds } = shouldAutoAdoptRemoteDevice({
          localDeviceId: dev.deviceId,
          localIsPlaying: playingRef.current,
          prevPlayingRemoteIds: prevPlayingRemoteIdsRef.current,
          devices: data.devices,
        });
        prevPlayingRemoteIdsRef.current = nextPlayingRemoteIds;
        if (autoAdoptDeviceId) {
          setRemoteDeselected(false);
          setSelectedDeviceId(null);
        }
      }
      if (Array.isArray(data.commands)) {
        for (const cmd of data.commands) {
          executeRemoteCommand(cmd);
        }
      }
    } catch {
      // ignore transient offline heartbeat failures
    }
  }, [apiFetch, executeRemoteCommand]);

  const refreshDevices = useCallback(async () => {
    try {
      const latest = await resolveLocalDeviceIdentity();
      localDeviceRef.current = latest;
      setLocalDevice(latest);
    } catch {
      // keep previous device identity
    }
    if (!meRef.current) {
      setConnectDevices([]);
      return;
    }
    await sendDeviceHeartbeat();
  }, [sendDeviceHeartbeat]);

  // Fast Cyanide Connect device heartbeat & command inbox polling
  useEffect(() => {
    if (!me) {
      setConnectDevices([]);
      setSelectedDeviceId(null);
      setRemoteDeselected(false);
      return;
    }
    void sendDeviceHeartbeat();
    const id = window.setInterval(
      () => void sendDeviceHeartbeat(),
      isAndroidLowData
        ? typeof document !== 'undefined' && document.visibilityState === 'hidden'
          ? 10_000
          : 6_000
        : typeof document !== 'undefined' && document.visibilityState === 'hidden'
          ? 5_000
          : 2_500,
    );
    const onWake = () => {
      if (document.visibilityState === 'visible') {
        void resolveLocalDeviceIdentity()
          .then((latest) => {
            localDeviceRef.current = latest;
            setLocalDevice(latest);
          })
          .catch(() => {})
          .finally(() => void sendDeviceHeartbeat());
      }
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [me, sendDeviceHeartbeat, isAndroidLowData]);

  // Claim exclusive single-device playback whenever local playback transitions from paused/idle to playing
  useEffect(() => {
    const wasPlaying = prevLocalPlayingForClaimRef.current;
    prevLocalPlayingForClaimRef.current = isPlaying;
    if (isPlaying && !wasPlaying) {
      claimActiveNextRef.current = true;
      setRemoteDeselected(false);
      setSelectedDeviceId(null);
    }
  }, [isPlaying]);

  // Push an immediate device state update whenever local playback metadata/controls change
  useEffect(() => {
    if (!me) return;
    const t = window.setTimeout(() => void sendDeviceHeartbeat(), 160);
    return () => window.clearTimeout(t);
  }, [
    me,
    localDevice.deviceId,
    localDevice.name,
    isPlaying,
    currentTrack?.id,
    currentTrack?.youtubeVideoId,
    shuffle,
    repeatMode,
    Math.round(volume * 20),
    externalSeekRequest?.seq,
    sendDeviceHeartbeat,
  ]);

  const deselectRemoteDevice = useCallback(() => {
    setRemoteDeselected(true);
    setSelectedDeviceId(null);
    showToast('Returned media controls to this device');
  }, [showToast]);

  const selectConnectDevice = useCallback(
    async (targetDeviceId: string) => {
      const localId = localDeviceRef.current.deviceId;
      if (!targetDeviceId) return;

      if (targetDeviceId === localId) {
        setRemoteDeselected(false);
        setSelectedDeviceId(localId);
        const source =
          connectDevices.find((d) => d.deviceId !== localId && (d.isPlaying || d.isActive) && d.videoId) ?? null;
        if (source && source.videoId && (!playingRef.current || trackRef.current?.youtubeVideoId !== source.videoId)) {
          claimActiveNextRef.current = true;
          const transferredTrack = livePayloadToTrack({
            id: source.trackId || `ytm-${source.videoId}`,
            youtubeVideoId: source.videoId,
            title: source.title || 'Track',
            artist: source.artist || '',
            album: source.album || 'Cyanide',
            durationSec: source.durationSec || 210,
            artworkUrl: source.artworkUrl ?? undefined,
            source: 'yt_music',
          });
          playTrack(transferredTrack, [transferredTrack]);
          if (source.positionSec > 1.5) {
            window.setTimeout(() => seekTo(source.positionSec), 800);
          }
          void apiFetch('/me/devices/transfer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fromDeviceId: source.deviceId,
              toDeviceId: localId,
            }),
          })
            .then(() => sendDeviceHeartbeat())
            .catch(() => {});
          showToast(`Playing on ${localDeviceRef.current.name}`);
        } else {
          showToast(`Controlling ${localDeviceRef.current.name}`);
        }
        return;
      }

      const target = connectDevices.find((d) => d.deviceId === targetDeviceId);
      setRemoteDeselected(false);
      setSelectedDeviceId(targetDeviceId);

      // If this device is actively playing with a transferable stream, hand playback over to target
      const cur = trackRef.current;
      if (playingRef.current && cur?.youtubeVideoId) {
        togglePlayPause();
        try {
          await apiFetch('/me/devices/transfer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fromDeviceId: localId,
              toDeviceId: targetDeviceId,
              track: {
                videoId: cur.youtubeVideoId,
                trackId: cur.id,
                title: cur.title,
                artist: cur.artist,
                album: cur.album,
                artworkUrl: cur.artworkUrl ?? null,
                durationSec: cur.durationSec,
              },
              positionSec: posRef.current,
              isPlaying: true,
            }),
          });
          await sendDeviceHeartbeat();
          showToast(`Transferred playback to ${target?.name || 'device'}`);
        } catch {
          showToast('Could not transfer playback');
        }
        return;
      }

      if (target) {
        showToast(`Controlling ${target.name}`);
      }
    },
    [apiFetch, connectDevices, playTrack, seekTo, sendDeviceHeartbeat, showToast, togglePlayPause],
  );

  const sendRemoteCommand = useCallback(
    async (command: ConnectCommandName, payload?: Record<string, unknown>) => {
      const target = resolveControlledRemoteDevice({
        localDeviceId: localDeviceRef.current.deviceId,
        localIsPlaying: playingRef.current,
        selectedDeviceId,
        remoteDeselected,
        devices: connectDevices,
      });
      if (!target) return;

      // Optimistic UI state update for 0ms control responsiveness
      setConnectDevices((prev) =>
        prev.map((d) => {
          if (d.deviceId !== target.deviceId) return d;
          if (command === 'play') return { ...d, isPlaying: true, lastSeen: Date.now() };
          if (command === 'pause') return { ...d, isPlaying: false, lastSeen: Date.now() };
          if (command === 'toggle') return { ...d, isPlaying: !d.isPlaying, lastSeen: Date.now() };
          if (command === 'seek' && typeof payload?.positionSec === 'number') {
            return { ...d, positionSec: Math.max(0, payload.positionSec), lastSeen: Date.now() };
          }
          if (command === 'volume' && typeof payload?.volume === 'number') {
            return { ...d, volume: Math.max(0, Math.min(1, payload.volume)) };
          }
          if (command === 'shuffle') return { ...d, shuffle: Boolean(payload?.shuffle ?? !d.shuffle) };
          if (command === 'repeat') {
            const nextRep = d.repeatMode === 'off' ? 'all' : d.repeatMode === 'all' ? 'one' : 'off';
            return { ...d, repeatMode: nextRep };
          }
          return d;
        }),
      );

      try {
        await apiFetch('/me/devices/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetDeviceId: target.deviceId,
            senderDeviceId: localDeviceRef.current.deviceId,
            command,
            payload: payload ?? null,
          }),
        });
      } catch {
        // heartbeat will resynchronize state
      }
    },
    [apiFetch, connectDevices, remoteDeselected, selectedDeviceId],
  );

  // Single authoritative Discord Desktop Rich Presence publisher (local PC playback or relayed from Android/Web)
  useEffect(() => {
    const bridge = window.yumaDesktop;
    if (!bridge?.updateDiscordPresence) return;

    if (!me) {
      lastSentRpcRef.current = null;
      void bridge.updateDiscordPresence(null).catch(() => {});
      return;
    }

    const effective = resolveEffectiveDiscordPresence({
      rpcEnabled: appearance.discordRpcEnabled !== false,
      presenceEnabled: Boolean(me.showListening && appearance.discordPresenceEnabled),
      localTrack: currentTrack,
      localIsPlaying: isPlaying,
      localPositionSec: posRef.current,
      localHasPlayedThisSession: hasLocalPlayedThisSessionRef.current,
      remoteNowPlaying: effectiveRemoteForRpc,
      displayOptions: {
        statusDisplay: appearance.discordStatusDisplay ?? 'artist',
        activityLayout: appearance.discordActivityLayout ?? 'artist_first',
        showAlbum: appearance.discordShowAlbum !== false,
        showTimestamps: appearance.discordShowTimestamps !== false,
        showButton: appearance.discordShowButton !== false,
      },
    });

    const connected = Boolean(discordStatus?.connected);
    const seekSeq = effective.source === 'local' ? (externalSeekRequest?.seq ?? 0) : 0;

    if (effective.source === 'none' || !effective.payload) {
      const prev = lastSentRpcRef.current;
      if (prev?.key !== 'none' || (connected && !prev?.connected)) {
        lastSentRpcRef.current = { key: 'none', sentAt: Date.now(), positionSec: 0, connected, seekSeq: 0 };
        void bridge.updateDiscordPresence(null).catch(() => {});
      }
      return;
    }

    const p = effective.payload;
    const key = [
      effective.source,
      p.videoId ?? '',
      p.title ?? '',
      p.artist ?? '',
      p.isPlaying ? 1 : 0,
      p.statusDisplay ?? 'artist',
      p.activityLayout ?? 'artist_first',
      p.showAlbum === false ? 0 : 1,
      p.showTimestamps === false ? 0 : 1,
      p.showButton === false ? 0 : 1,
    ].join('|');
    const prev = lastSentRpcRef.current;
    const now = Date.now();
    const pos = p.positionSec ?? 0;

    let shouldSend = false;
    if (!prev || prev.key !== key || (connected && !prev.connected) || (effective.source === 'local' && prev.seekSeq !== seekSeq)) {
      shouldSend = true;
    } else if (p.isPlaying) {
      const elapsedSec = Math.max(0, (now - prev.sentAt) / 1000);
      const projectedPos = prev.positionSec + elapsedSec;
      if (Math.abs(pos - projectedPos) > 6) {
        shouldSend = true;
      }
    }

    if (!shouldSend) return;
    lastSentRpcRef.current = { key, sentAt: now, positionSec: pos, connected, seekSeq };
    void bridge.updateDiscordPresence(p).catch(() => {});
  }, [
    me,
    appearance.discordRpcEnabled,
    appearance.discordPresenceEnabled,
    appearance.discordStatusDisplay,
    appearance.discordActivityLayout,
    appearance.discordShowAlbum,
    appearance.discordShowTimestamps,
    appearance.discordShowButton,
    discordStatus?.connected,
    currentTrack?.id,
    currentTrack?.youtubeVideoId,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.artworkUrl,
    currentTrack?.durationSec,
    isPlaying,
    externalSeekRequest?.seq,
    effectiveRemoteForRpc,
  ]);

  // Listen Along sync loop
  useEffect(() => {
    if (!listenAlongTarget) return;
    let cancelled = false;
    let lastSyncedVideo: string | null = null;

    const syncOnce = async () => {
      try {
        const res = await apiFetch(`/users/${encodeURIComponent(listenAlongTarget.username)}/now-playing`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { nowPlaying: SocialNowPlaying | null; allowListenAlong: boolean };
        if (!data.allowListenAlong) {
          showToast(`${listenAlongTarget.displayName} disabled Listen Along`);
          setListenAlongTarget(null);
          return;
        }
        const np = data.nowPlaying;
        if (!np?.videoId) return;

        const cur = trackRef.current;
        if (cur?.youtubeVideoId !== np.videoId || lastSyncedVideo !== np.videoId) {
          lastSyncedVideo = np.videoId;
          const track = livePayloadToTrack({
            id: `ytm-${np.videoId}`,
            youtubeVideoId: np.videoId,
            title: np.title,
            artist: np.artist,
            album: np.album,
            durationSec: np.durationSec || 210,
            artworkUrl: np.artworkUrl ?? undefined,
            source: 'yt_music',
          });
          playTrack(track, [track]);
          if (np.positionSec > 2) {
            window.setTimeout(() => seekTo(np.positionSec), 800);
          }
          return;
        }

        // Keep play/pause & position in sync (avoid micro-stutter for < 4.5s drift)
        if (np.isPlaying !== playingRef.current) {
          togglePlayPause();
        }
        if (np.isPlaying && Math.abs(posRef.current - np.positionSec) > 4.5) {
          seekTo(np.positionSec);
        }
      } catch {
        // ignore transient errors
      }
    };

    void syncOnce();
    const id = window.setInterval(() => void syncOnce(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [listenAlongTarget, apiFetch, playTrack, seekTo, togglePlayPause, showToast]);

  const signInWithDiscord = useCallback(async (options?: { promptConsent?: boolean }) => {
    setSigningIn(true);
    setAuthError(null);
    setAuthNotice(null);
    const promptSuffix = options?.promptConsent ? '&prompt=consent' : '';

    if (isNativeApp()) {
      // Android: open system browser / Chrome Custom Tabs and return via cyanide://auth/callback
      try {
        const nativeReturn = 'cyanide://auth/callback';
        const authUrl = `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(nativeReturn)}${promptSuffix}`;
        const nativeRes = await openNativeDiscordAuth(authUrl);
        if (nativeRes !== null) {
          if (nativeRes.outcome === 'success' && nativeRes.token) {
            await persistSession({ token: nativeRes.token, refreshToken: nativeRes.refreshToken ?? null });
            await refreshMe();
            showToast('Signed in with Discord');
          } else if (nativeRes.outcome === 'error' && nativeRes.error) {
            setAuthError(nativeRes.error);
          }
        }
      } catch {
        setAuthError('Unable to reach Cyanide profiles service.');
      } finally {
        setSigningIn(false);
      }
      return;
    }

    const isHostedSubpathWeb = !window.yumaDesktop && window.location.hostname === 'f00lish.xyz';
    if (isHostedSubpathWeb) {
      const webReturn = `${window.location.origin}${window.location.pathname}`;
      window.location.href = `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(webReturn)}${promptSuffix}`;
      return;
    }

    const returnUrl = `${window.location.origin}/social/callback`;
    const authUrl = `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(returnUrl)}${promptSuffix}`;

    try {
      if (window.yumaDesktop?.startOAuth) {
        const res = await window.yumaDesktop.startOAuth('discord', authUrl);
        if (res.type === 'success' && res.token) {
          await persistSession({ token: res.token, refreshToken: res.refreshToken ?? null });
          await refreshMe();
          showToast('Signed in with Discord');
        } else if (res.type === 'error') {
          setAuthError(res.error || 'Could not sign in with Discord');
        }
        setSigningIn(false);
        return;
      }

      // Browser fallback (postMessage & BroadcastChannel only, no localStorage token relay)
      const popup = window.open(authUrl, 'cyanide_social_discord', 'width=520,height=720');
      if (!popup) {
        setAuthError('Pop-up was blocked. Allow pop-ups and try again.');
        setSigningIn(false);
        return;
      }
      await new Promise<void>((resolve) => {
        let done = false;
        let bc: BroadcastChannel | null = null;
        const finish = () => {
          if (done) return;
          done = true;
          window.removeEventListener('message', onMsg);
          window.clearInterval(timer);
          bc?.close();
          resolve();
        };
        const handle = (raw: unknown) => {
          const m = raw as { type?: string; token?: string; refreshToken?: string; error?: string } | null;
          if (!m) return;
          if (m.type === 'SOCIAL_AUTH_SUCCESS') {
            void (async () => {
              if (m.token) {
                await persistSession({ token: m.token, refreshToken: m.refreshToken ?? null });
              }
              await refreshMe();
              showToast('Signed in with Discord');
              finish();
            })();
          } else if (m.type === 'SOCIAL_AUTH_ERROR') {
            setAuthError(m.error || 'Discord sign-in failed');
            finish();
          }
        };
        const onMsg = (e: MessageEvent) => {
          if (e.origin === window.location.origin) handle(e.data);
        };
        window.addEventListener('message', onMsg);
        if ('BroadcastChannel' in window) {
          bc = new BroadcastChannel('cyanide-social');
          bc.onmessage = (e) => handle(e.data);
        }
        const timer = window.setInterval(() => {
          if (popup.closed) finish();
        }, 500);
      });
    } catch {
      setAuthError('Unable to reach Cyanide profiles service.');
    } finally {
      setSigningIn(false);
    }
  }, [persistSession, refreshMe, showToast]);

  const reauthorizeDiscord = useCallback(async () => {
    await signInWithDiscord({ promptConsent: true });
  }, [signInWithDiscord]);

  const signOut = useCallback(async () => {
    stopPlayback();
    clearAndroidDiscordSdk();
    setAndroidDiscordSdk(null);
    await apiFetch(`/me/devices/${encodeURIComponent(localDeviceRef.current.deviceId)}`, { method: 'DELETE' }, false).catch(() => {});
    await apiFetch('/auth/logout', { method: 'POST' }, false).catch(() => {});
    await persistSession(null);
    writeProfileCache(null);
    await window.yumaDesktop?.setDiscordEnabled?.(false)?.catch(() => {});
    setMe(null);
    setFriends([]);
    setListenAlongTarget(null);
    setAuthNotice(null);
    showToast('Signed out. Your library and history were kept.');
  }, [apiFetch, persistSession, showToast, stopPlayback]);

  const updateProfile = useCallback(
    async (patch: {
      displayName?: string;
      username?: string;
      bio?: string;
      showListening?: boolean;
      allowListenAlong?: boolean;
    }) => {
      try {
        const res = await apiFetch('/me', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<SocialMe> & { error?: string };
        if (!res.ok) return { ok: false, error: data.error || 'Could not save profile' };
        setMe((prev) => (prev ? { ...prev, ...data } : (data as SocialMe)));
        return { ok: true };
      } catch {
        return { ok: false, error: 'Network error saving profile' };
      }
    },
    [apiFetch],
  );

  const uploadAvatar = useCallback(
    async (file: File) => {
      try {
        const res = await apiFetch('/me/avatar', {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        const data = (await res.json().catch(() => ({}))) as { avatarUrl?: string; error?: string };
        if (!res.ok || !data.avatarUrl) return { ok: false, error: data.error || 'Could not upload image' };
        setMe((prev) => (prev ? { ...prev, avatarUrl: data.avatarUrl! } : prev));
        return { ok: true };
      } catch {
        return { ok: false, error: 'Upload failed' };
      }
    },
    [apiFetch],
  );

  const uploadBanner = useCallback(
    async (file: File) => {
      try {
        const res = await apiFetch('/me/banner', {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        const data = (await res.json().catch(() => ({}))) as { bannerUrl?: string; error?: string };
        if (!res.ok || !data.bannerUrl) return { ok: false, error: data.error || 'Could not upload banner' };
        setMe((prev) => (prev ? { ...prev, bannerUrl: data.bannerUrl! } : prev));
        return { ok: true };
      } catch {
        return { ok: false, error: 'Banner upload failed' };
      }
    },
    [apiFetch],
  );

  const removeBanner = useCallback(async () => {
    try {
      const res = await apiFetch('/me/banner', { method: 'DELETE' });
      if (!res.ok) return { ok: false, error: 'Could not remove banner' };
      setMe((prev) => (prev ? { ...prev, bannerUrl: null } : prev));
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not remove banner' };
    }
  }, [apiFetch]);

  const searchUsers = useCallback(
    async (query: string) => {
      if (query.trim().length < 2) return [];
      try {
        const res = await apiFetch(`/search?q=${encodeURIComponent(query.trim())}`);
        if (!res.ok) return [];
        const data = (await res.json()) as { users?: SocialUser[] };
        return data.users ?? [];
      } catch {
        return [];
      }
    },
    [apiFetch],
  );

  const fetchProfile = useCallback(
    async (username: string) => {
      try {
        const res = await apiFetch(`/users/${encodeURIComponent(username.toLowerCase())}`);
        if (!res.ok) return null;
        return (await res.json()) as SocialProfile;
      } catch {
        return null;
      }
    },
    [apiFetch],
  );

  const setFollowUser = useCallback(
    async (username: string, follow: boolean) => {
      try {
        const res = await apiFetch(`/users/${encodeURIComponent(username.toLowerCase())}/follow`, {
          method: follow ? 'POST' : 'DELETE',
        });
        if (res.ok) {
          void refreshFriends();
          void refreshMe();
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    [apiFetch, refreshFriends, refreshMe],
  );

  const syncArtistFollow = useCallback(
    (artist: { id: string; name: string; artworkUrl?: string }, follow: boolean) => {
      if (!meRef.current && !tokenRef.current && backendRef.current !== 'httpOnlyCookie') return;
      if (follow) {
        void apiFetch(`/me/artists/${encodeURIComponent(artist.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: artist.name, artworkUrl: artist.artworkUrl }),
        }).catch(() => {});
      } else {
        void apiFetch(`/me/artists/${encodeURIComponent(artist.id)}`, { method: 'DELETE' }).catch(() => {});
      }
    },
    [apiFetch],
  );

  const startListenAlong = useCallback(
    (target: { username: string; displayName: string; avatarUrl: string | null }) => {
      setListenAlongTarget(target);
      showToast(`Listening along with ${target.displayName}`);
    },
    [showToast],
  );

  const stopListenAlong = useCallback(() => {
    setListenAlongTarget(null);
    showToast('Left Listen Along');
  }, [showToast]);

  const value = useMemo<SocialContextValue>(
    () => ({
      me,
      loading,
      authChecked,
      signingIn,
      authError,
      authNotice,
      authBackend,
      syncing,
      lastSyncedAt,
      friends,
      remoteNowPlaying: effectiveRemoteForRpc,
      localDevice,
      connectDevices,
      activeRemoteDevice,
      refreshDevices,
      selectConnectDevice,
      deselectRemoteDevice,
      sendRemoteCommand,
      androidDiscordSdk,
      listenAlongTarget,
      signInWithDiscord,
      reauthorizeDiscord,
      signOut,
      refreshMe,
      refreshFriends,
      syncNow,
      updateProfile,
      uploadAvatar,
      uploadBanner,
      removeBanner,
      searchUsers,
      fetchProfile,
      setFollowUser,
      syncArtistFollow,
      startListenAlong,
      stopListenAlong,
    }),
    [
      me,
      loading,
      authChecked,
      signingIn,
      authError,
      authNotice,
      authBackend,
      syncing,
      lastSyncedAt,
      friends,
      effectiveRemoteForRpc,
      localDevice,
      connectDevices,
      activeRemoteDevice,
      refreshDevices,
      selectConnectDevice,
      deselectRemoteDevice,
      sendRemoteCommand,
      androidDiscordSdk,
      listenAlongTarget,
      signInWithDiscord,
      reauthorizeDiscord,
      signOut,
      refreshMe,
      refreshFriends,
      syncNow,
      updateProfile,
      uploadAvatar,
      uploadBanner,
      removeBanner,
      searchUsers,
      fetchProfile,
      setFollowUser,
      syncArtistFollow,
      startListenAlong,
      stopListenAlong,
    ],
  );

  return <SocialContext.Provider value={value}>{children}</SocialContext.Provider>;
};

export function useSocial(): SocialContextValue {
  const ctx = useContext(SocialContext);
  if (!ctx) throw new Error('useSocial must be used inside SocialProvider');
  return ctx;
}
