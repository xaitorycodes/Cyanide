import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useYuma } from './YumaContext';
import { livePayloadToTrack } from '../utils/liveTrack';
import { isNativeApp, LOCAL_SERVER, openNativeAuth } from '../platform/native';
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
  listenAlongTarget: { username: string; displayName: string; avatarUrl: string | null } | null;
  signInWithDiscord: () => Promise<void>;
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
    playTrack,
    seekTo,
    togglePlayPause,
    stopPlayback,
    showToast,
    appearance,
    likedTrackIds,
    playlists,
    history,
    scrobbles,
    searchHistory,
    audioLab,
    exportCloudState,
    importCloudState,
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
              ? 'Your Discord authorization was revoked. Sign in again to continue — your library and history are safe.'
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
            ? 'Your Discord authorization was revoked. Sign in again to continue — your library and history are safe.'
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
          showToast('Signed in with Discord — syncing library');
        } else if (urlAuthOk) {
          setAuthError(null);
          setAuthNotice(null);
          showToast('Signed in with Discord — syncing library');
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

  useEffect(() => {
    if (!me) {
      setFriends([]);
      return;
    }
    void refreshFriends();
    const id = window.setInterval(() => void refreshFriends(), 20_000);
    return () => window.clearInterval(id);
  }, [me, refreshFriends]);

  // Cloud Sync: pull full library, playlists, liked songs, followed artists, history & settings on login
  const cloudHydratedForRef = useRef<string | null>(null);
  const lastSyncPullAtRef = useRef<number>(0);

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
      const payload = exportCloudState();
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
      return false;
    } catch {
      return false;
    } finally {
      setSyncing(false);
    }
  }, [apiFetch, exportCloudState, importCloudState]);

  useEffect(() => {
    if (!me) {
      cloudHydratedForRef.current = null;
      return;
    }
    if (cloudHydratedForRef.current === me.id) return;
    let cancelled = false;
    void apiFetch('/sync')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { state?: Record<string, unknown> | null } | null) => {
        if (cancelled) return;
        cloudHydratedForRef.current = me.id;
        lastSyncPullAtRef.current = Date.now();
        if (data?.state) {
          importCloudState(data.state);
        }
        setLastSyncedAt(Date.now());
      })
      .catch(() => {
        cloudHydratedForRef.current = me.id;
      });
    return () => {
      cancelled = true;
    };
  }, [me, apiFetch, importCloudState]);

  // Periodically pull remote changes when returning focus from another device
  useEffect(() => {
    if (!me) return;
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
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', pullIfStale);
    window.addEventListener('focus', pullIfStale);
    return () => {
      document.removeEventListener('visibilitychange', pullIfStale);
      window.removeEventListener('focus', pullIfStale);
    };
  }, [me, apiFetch, importCloudState]);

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

  // Broadcast current track to followers & listen-along listeners (can be disabled in Settings)
  useEffect(() => {
    if (!me || !me.showListening || !appearance.discordPresenceEnabled) {
      if (me) void apiFetch('/me/now-playing', { method: 'DELETE' }).catch(() => {});
      return;
    }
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
    if (!isPlaying) return;
    const id = window.setInterval(sendNowPlaying, 20_000);
    return () => window.clearInterval(id);
  }, [me, appearance.discordPresenceEnabled, currentTrack?.id, currentTrack?.youtubeVideoId, isPlaying, apiFetch]);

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

  const signInWithDiscord = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    setAuthNotice(null);

    if (isNativeApp()) {
      // Android: the on-device server receives the callback and hands us the tokens
      try {
        const nativeReturn = `${LOCAL_SERVER}/social/callback`;
        let sessionResult: StoredAuthSession | null = null;
        const outcome = await openNativeAuth(
          `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(nativeReturn)}`,
          async () => {
            const res = await fetch('/api/local/social-token');
            if (!res.ok) return false;
            const data = (await res.json()) as { token?: string | null; refreshToken?: string | null; error?: string | null };
            if (data.error) {
              setAuthError(data.error);
              return true;
            }
            if (data.token) {
              sessionResult = { token: data.token, refreshToken: data.refreshToken ?? null };
              return true;
            }
            return false;
          },
        );
        if (outcome === 'success' && sessionResult) {
          await persistSession(sessionResult);
          await refreshMe();
          showToast('Signed in with Discord');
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
      window.location.href = `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(webReturn)}`;
      return;
    }

    const returnUrl = `${window.location.origin}/social/callback`;
    const authUrl = `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(returnUrl)}`;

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

      // Browser fallback (postMessage & BroadcastChannel only — no localStorage token relay)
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

  const signOut = useCallback(async () => {
    stopPlayback();
    await apiFetch('/auth/logout', { method: 'POST' }, false).catch(() => {});
    await persistSession(null);
    writeProfileCache(null);
    await window.yumaDesktop?.setDiscordEnabled?.(false)?.catch(() => {});
    setMe(null);
    setFriends([]);
    setListenAlongTarget(null);
    setAuthNotice(null);
    showToast('Signed out — your library and history were kept.');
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
      listenAlongTarget,
      signInWithDiscord,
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
      listenAlongTarget,
      signInWithDiscord,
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
