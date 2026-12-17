import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useYuma } from './YumaContext';
import { livePayloadToTrack } from '../utils/liveTrack';
import { isNativeApp, LOCAL_SERVER, openNativeAuth } from '../platform/native';

export const SOCIAL_API = 'https://f00lish.xyz/api/social';
const TOKEN_KEY = 'cyanide_social_token_v1';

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
  signingIn: boolean;
  authError: string | null;
  friends: FriendActivity[];
  listenAlongTarget: { username: string; displayName: string; avatarUrl: string | null } | null;
  signInWithDiscord: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshMe: () => Promise<void>;
  refreshFriends: () => Promise<void>;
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

function readToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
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
    showToast,
    appearance,
    likedTrackIds,
    playlists,
    history,
    searchHistory,
    audioLab,
    exportCloudState,
    importCloudState,
  } = useYuma();

  const [token, setToken] = useState<string | null>(() => (typeof window !== 'undefined' ? readToken() : null));
  const [me, setMe] = useState<SocialMe | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(readToken()));
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [friends, setFriends] = useState<FriendActivity[]>([]);
  const [listenAlongTarget, setListenAlongTarget] = useState<{
    username: string;
    displayName: string;
    avatarUrl: string | null;
  } | null>(null);

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const posRef = useRef(positionSec);
  posRef.current = positionSec;
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;
  const trackRef = useRef(currentTrack);
  trackRef.current = currentTrack;

  const apiFetch = useCallback(async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (tokenRef.current) headers.set('Authorization', `Bearer ${tokenRef.current}`);
    return fetch(`${SOCIAL_API}${path}`, { ...init, headers });
  }, []);

  const persistToken = useCallback((next: string | null) => {
    setToken(next);
    tokenRef.current = next;
    try {
      if (next) window.localStorage.setItem(TOKEN_KEY, next);
      else window.localStorage.removeItem(TOKEN_KEY);
    } catch {
      // ignore
    }
  }, []);

  const refreshMe = useCallback(async () => {
    if (!tokenRef.current) {
      setMe(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/me');
      if (res.status === 401) {
        persistToken(null);
        setMe(null);
      } else if (res.ok) {
        setMe((await res.json()) as SocialMe);
      }
    } catch {
      // keep existing state when offline
    } finally {
      setLoading(false);
    }
  }, [apiFetch, persistToken]);

  const refreshFriends = useCallback(async () => {
    if (!tokenRef.current) {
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

  useEffect(() => {
    void refreshMe();
  }, [token, refreshMe]);

  useEffect(() => {
    if (!me) {
      setFriends([]);
      return;
    }
    void refreshFriends();
    const id = window.setInterval(() => void refreshFriends(), 20_000);
    return () => window.clearInterval(id);
  }, [me, refreshFriends]);

  // Capture Discord OAuth token returned to the web app (e.g. https://f00lish.xyz/cyanide/?token=...)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    const urlErr = params.get('error');
    if (urlToken) {
      persistToken(urlToken);
      showToast('Signed in with Discord — syncing library');
    } else if (urlErr) {
      setAuthError(urlErr);
    }
    if (urlToken || urlErr) {
      params.delete('token');
      params.delete('error');
      const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', clean);
    }
  }, [persistToken, showToast]);

  // Cloud Sync: pull full library, playlists, liked songs, history & settings on Discord login
  const cloudHydratedForRef = useRef<string | null>(null);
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
        if (data?.state) {
          importCloudState(data.state);
        }
      })
      .catch(() => {
        cloudHydratedForRef.current = me.id;
      });
    return () => {
      cancelled = true;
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
      }).catch(() => {});
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [me, likedTrackIds, playlists, history, searchHistory, appearance, audioLab, exportCloudState, apiFetch]);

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

    if (isNativeApp()) {
      // Android: the on-device server receives the callback and hands us the token
      try {
        const nativeReturn = `${LOCAL_SERVER}/social/callback`;
        let token: string | null = null;
        const outcome = await openNativeAuth(
          `${SOCIAL_API}/auth/discord/start?return=${encodeURIComponent(nativeReturn)}`,
          async () => {
            const res = await fetch('/api/local/social-token');
            if (!res.ok) return false;
            const data = (await res.json()) as { token?: string | null; error?: string | null };
            if (data.error) {
              setAuthError(data.error);
              return true;
            }
            token = data.token ?? null;
            return Boolean(token);
          },
        );
        if (outcome === 'success' && token) {
          persistToken(token);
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
          persistToken(res.token);
          showToast('Signed in with Discord');
        } else if (res.type === 'error') {
          setAuthError(res.error || 'Could not sign in with Discord');
        }
        setSigningIn(false);
        return;
      }

      // Browser fallback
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
          window.removeEventListener('storage', onStorage);
          window.clearInterval(timer);
          bc?.close();
          resolve();
        };
        const handle = (raw: unknown) => {
          const m = raw as { type?: string; token?: string; error?: string } | null;
          if (!m) return;
          if (m.type === 'SOCIAL_AUTH_SUCCESS' && m.token) {
            persistToken(m.token);
            showToast('Signed in with Discord');
            finish();
          } else if (m.type === 'SOCIAL_AUTH_ERROR') {
            setAuthError(m.error || 'Discord sign-in failed');
            finish();
          }
        };
        const onMsg = (e: MessageEvent) => {
          if (e.origin === window.location.origin) handle(e.data);
        };
        const onStorage = (e: StorageEvent) => {
          if (e.key === 'cyanide-social-auth' && e.newValue) {
            try {
              handle(JSON.parse(e.newValue));
            } catch {
              // ignore
            }
          }
        };
        window.addEventListener('message', onMsg);
        window.addEventListener('storage', onStorage);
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
  }, [persistToken, showToast]);

  const signOut = useCallback(async () => {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    persistToken(null);
    setMe(null);
    setFriends([]);
    setListenAlongTarget(null);
    showToast('Signed out of profile');
  }, [apiFetch, persistToken, showToast]);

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
      if (!tokenRef.current) return;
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
      signingIn,
      authError,
      friends,
      listenAlongTarget,
      signInWithDiscord,
      signOut,
      refreshMe,
      refreshFriends,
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
      signingIn,
      authError,
      friends,
      listenAlongTarget,
      signInWithDiscord,
      signOut,
      refreshMe,
      refreshFriends,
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
