import { createSilentWavUrl } from '../utils/silentAudio';
import { isNativeApp, setNativeMediaHandlers, stopNativeMediaSession, updateNativeMediaSession } from '../platform/native';
import { getFollowedArtistsSnapshot, mergeFollowedArtists } from '../hooks/useFollowedArtists';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { DEFAULT_EQ_PRESETS, INITIAL_PLAYLISTS, INITIAL_TRACKS, SOUND_PROFILES } from '../data/catalog';
import type {
  AppearanceSettings,
  AudioLabSettings,
  ConnectedAccountProfile,
  DiscordDesktopStatus,
  EqPreset,
  HistoryEntry,
  IntegrationsStatus,
  LyricsLine,
  NavTab,
  Playlist,
  RepeatMode,
  ScrobbleEntry,
  StageSource,
  Track,
} from '../types/music';
import { livePayloadToTrack, type LiveTrackPayload } from '../utils/liveTrack';
import { parseLrc } from '../utils/lrcParser';
import { computeNextTrackTransition, createCompletionGuard, type AdvanceReason } from '../utils/queuePlayback';

const STORAGE_KEYS = {
  PLAYLISTS: 'yuma_win_playlists_v2',
  LIKED: 'yuma_win_liked_v2',
  DOWNLOADED: 'yuma_win_downloaded_v2',
  BLOCKED_ARTISTS: 'yuma_win_blocked_artists_v2',
  HISTORY: 'yuma_win_history_v2',
  SCROBBLES: 'yuma_win_scrobbles_v2',
  SEARCH_HISTORY: 'yuma_win_search_history_v2',
  AUDIOLAB: 'yuma_win_audiolab_v2',
  APPEARANCE: 'yuma_win_appearance_v2',
  CUSTOM_LYRICS: 'yuma_win_custom_lyrics_v2',
  TRACK_LYRIC_OFFSETS: 'cyanide_track_lyric_offsets_v1',
  SIDEBAR_COLLAPSED: 'cyanide_sidebar_collapsed_v1',
  SETUP_COMPLETED: 'cyanide_setup_completed_v1',
  SAVED_TRACKS: 'cyanide_saved_tracks_v1',
  LAST_PLAYED: 'cyanide_last_played_v1',
};

const isLegacyFakeTrackId = (id: string): boolean => /^yuma-0[1-8]$/.test(id);
const isLegacyFakePlaylistId = (id: string): boolean => /^pl-(late-night|hyperfocus|bass-lab)$/.test(id);

export const DEFAULT_STAGE_SOURCES: StageSource[] = [
  { id: 'vocals', label: 'Vocals', x: 0, y: -0.62, gain: 0.95, color: '#60a5fa' },
  { id: 'bass', label: 'Sub Bass', x: 0, y: -0.25, gain: 0.9, color: '#34d399' },
  { id: 'synths-l', label: 'Left Stage', x: -0.68, y: -0.2, gain: 0.85, color: '#c084fc' },
  { id: 'synths-r', label: 'Right Stage', x: 0.68, y: -0.2, gain: 0.85, color: '#f472b6' },
];

const DEFAULT_AUDIO_LAB: AudioLabSettings = {
  bypassed: false,
  eqEnabled: true,
  activePresetId: 'yuma_studio',
  bandGainsDb: [2.4, 0.8, -0.5, 1.8, 2.6],
  preampDb: -0.5,
  reverbEnabled: true,
  reverbMix: 0.14,
  spatialEnabled: true,
  spatialWidth: 1.25,
  loudnessEnabled: false,
  loudnessDb: 1.2,
  eightDEnabled: false,
  eightDSpeedHz: 0.18,
  tempo: 1.0,
  pitchSemitones: 0,
  transitionMode: 'crossmix',
  crossfadeDurationSec: 5,
  crossmixStyleId: 'silk_blend',
  losslessEnabled: true,
  audioQuality: 'highest',
  providerOrder: ['Monochrome', 'Qobuz (QBDLX)', 'YouTube Music'],
  customEqPresets: [],
  stageEnabled: true,
  stagePreset: 'studio',
  stageSources: DEFAULT_STAGE_SOURCES,
  lyricsSyncOffsetMs: 0,
};

const DEFAULT_APPEARANCE: AppearanceSettings = {
  dynamicTheme: true,
  pureBlack: false,
  glassBlur: true,
  canvasBackdrop: true,
  homeFeedMode: 'yuma',
  showLyricsRomanization: true,
  showLyricsTranslation: true,
  sponsorBlockEnabled: true,
  skipSilence: false,
  aiContentFilterEnabled: false,
  autoScrobbleEnabled: true,
  discordRpcEnabled: true,
  discordPresenceEnabled: true,
};

const DEFAULT_INTEGRATIONS: IntegrationsStatus = {
  gemini: false,
  spotify: false,
  discord: false,
  listenbrainz: false,
  googleOAuth: false,
  spotifyOAuth: false,
  yumaScrobbler: true,
  trackInsights: true,
  lrclib: true,
  sponsorblock: true,
  musicTogether: true,
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface RemotePlaylistPayload {
  id?: string;
  externalId?: string;
  name: string;
  description: string;
  source: 'yt_music' | 'spotify';
  artworkUrl?: string;
  tracks: LiveTrackPayload[];
}

interface YumaContextValue {
  activeTab: NavTab;
  setActiveTab: (tab: NavTab) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setupWizardOpen: boolean;
  setSetupWizardOpen: (open: boolean) => void;
  setupCompleted: boolean;
  markSetupCompleted: () => void;
  playerExpanded: boolean;
  setPlayerExpanded: (open: boolean) => void;
  playerSheetTab: 'player' | 'lyrics' | 'queue' | 'similar';
  setPlayerSheetTab: (tab: 'player' | 'lyrics' | 'queue' | 'similar') => void;
  lyricsPanelOpen: boolean;
  setLyricsPanelOpen: (open: boolean) => void;
  toggleLyricsPanel: () => void;
  lyricsAutoStatus: 'idle' | 'loading' | 'synced' | 'plain' | 'not_found';
  effectiveLyricsOffsetMs: number;
  setCurrentTrackLyricsOffset: (offsetMs: number) => void;
  nudgeCurrentTrackLyricsOffset: (deltaMs: number) => void;
  snapLyricLineToNow: (lineTimeMs: number) => void;
  recapOpen: boolean;
  setRecapOpen: (open: boolean) => void;
  aodMode: boolean;
  setAodMode: (open: boolean) => void;
  miniWindowMode: boolean;
  setMiniWindowMode: (open: boolean) => void;
  quickSearchOpen: boolean;
  setQuickSearchOpen: (open: boolean) => void;

  // Connected accounts & Discord desktop auto-presence
  connectedAccounts: {
    google: ConnectedAccountProfile | null;
    spotify: ConnectedAccountProfile | null;
  };
  refreshConnectedAccounts: () => Promise<{ google: ConnectedAccountProfile | null; spotify: ConnectedAccountProfile | null } | null>;
  disconnectAccount: (provider: 'google' | 'spotify') => Promise<void>;
  syncPlaylistsFromProvider: (provider: 'google' | 'spotify') => Promise<{ ok: boolean; count: number; error?: string }>;
  importPlaylistFromUrl: (url: string) => Promise<{ ok: boolean; playlistName?: string; trackCount?: number; error?: string }>;
  discordStatus: DiscordDesktopStatus | null;

  // Library & catalog
  allTracks: Track[];
  tracks: Track[];
  liveTrendingTracks: Track[];
  trendingLoading: boolean;
  playlists: Playlist[];
  likedTrackIds: string[];
  downloadedTrackIds: string[];
  blockedArtists: string[];
  history: HistoryEntry[];
  scrobbles: ScrobbleEntry[];
  searchHistory: string[];
  integrationsStatus: IntegrationsStatus;
  registerLiveTracks: (items: Track[]) => void;
  scrobbleTrack: (track: Track, mode?: 'auto' | 'manual') => void;
  clearScrobbles: () => void;
  exportScrobblesCsv: () => string;
  addLocalFiles: (files: FileList | File[]) => Promise<void>;
  toggleLike: (trackId: string) => void;
  toggleDownload: (trackId: string) => void;
  blockArtist: (artist: string) => void;
  unblockArtist: (artist: string) => void;
  updateTrackLyrics: (trackId: string, lyrics: LyricsLine[]) => void;
  createPlaylist: (name: string, description: string, tags: string[]) => Playlist;
  duplicatePlaylist: (playlistId: string) => void;
  deletePlaylist: (playlistId: string) => void;
  addTrackToPlaylist: (playlistId: string, trackId: string) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  addSearchQuery: (query: string) => void;
  clearSearchHistory: () => void;

  // Playback & Queue
  queue: Track[];
  currentIndex: number;
  currentTrack: Track | null;
  isPlaying: boolean;
  isActuallyPlaying: boolean;
  positionSec: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  sleepTimerEndsAt: number | null;
  externalSeekRequest: { sec: number; seq: number; autoPlay?: boolean } | null;
  syncExternalPosition: (sec: number) => void;
  syncExternalDuration: (durSec: number) => void;
  syncExternalPlaying: (playing: boolean) => void;
  handleExternalTrackEnded: () => void;
  handleExternalPlaybackError: (failedVideoId: string, errorCode?: number) => void;
  playTrack: (track: Track, newQueue?: Track[]) => void;
  playQueue: (list: Track[], startIndex?: number) => void;
  playTrackWithRadio: (track: Track) => void;
  togglePlayPause: () => void;
  stopPlayback: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seekTo: (sec: number, opts?: { autoPlay?: boolean }) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  playNextInQueue: (track: Track) => void;
  addToQueueEnd: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  moveQueueItem: (fromIdx: number, toIdx: number) => void;
  clearQueue: () => void;
  setSleepTimerMinutes: (minutes: number | null) => void;

  // Audio Lab & Appearance
  audioLab: AudioLabSettings;
  updateAudioLab: (patch: Partial<AudioLabSettings>) => void;
  applyEqPreset: (preset: EqPreset) => void;
  saveCustomEqPreset: (name: string) => void;
  deleteCustomEqPreset: (id: string) => void;
  applySoundProfile: (profileId: string) => void;
  resetAudioLab: () => void;
  appearance: AppearanceSettings;
  updateAppearance: (patch: Partial<AppearanceSettings>) => void;
  activeAccentColor: string;
  activeSecondaryColor: string;
  toastMessage: string | null;
  showToast: (msg: string) => void;
  exportBackupJson: () => string;
  importBackupJson: (raw: string) => boolean;
  resetAllData: () => void;
  exportCloudState: () => Record<string, unknown>;
  importCloudState: (snapshot: Record<string, unknown>, opts?: { preserveLocalPrefs?: boolean }) => void;
}

const YumaContext = createContext<YumaContextValue | null>(null);

export const YumaProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStorage<boolean>(STORAGE_KEYS.SIDEBAR_COLLAPSED, false),
  );
  const [setupCompleted, setSetupCompleted] = useState<boolean>(() =>
    readStorage<boolean>(STORAGE_KEYS.SETUP_COMPLETED, false),
  );
  const [setupWizardOpen, setSetupWizardOpen] = useState<boolean>(false);
  const [playerExpanded, setPlayerExpanded] = useState(false);
  const [playerSheetTab, setPlayerSheetTabState] = useState<'player' | 'lyrics' | 'queue' | 'similar'>('player');
  const [lyricsPanelOpen, setLyricsPanelOpen] = useState(false);
  const toggleLyricsPanel = useCallback(() => setLyricsPanelOpen((v) => !v), []);
  const setPlayerSheetTab = useCallback((tab: 'player' | 'lyrics' | 'queue' | 'similar') => {
    if (tab === 'lyrics') {
      setPlayerSheetTabState('player');
      setLyricsPanelOpen(true);
    } else {
      setPlayerSheetTabState(tab);
    }
  }, []);
  const [lyricsAutoStatus, setLyricsAutoStatus] = useState<'idle' | 'loading' | 'synced' | 'plain' | 'not_found'>('idle');
  const autoLyricsAttemptedRef = useRef<Map<string, number>>(new Map());
  const ytRetryCountRef = useRef<Map<string, number>>(new Map());
  const [recapOpen, setRecapOpen] = useState(false);
  const [aodMode, setAodMode] = useState(false);
  const [miniWindowMode, setMiniWindowMode] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);

  const [connectedAccounts, setConnectedAccounts] = useState<{
    google: ConnectedAccountProfile | null;
    spotify: ConnectedAccountProfile | null;
  }>({ google: null, spotify: null });
  const [discordStatus, setDiscordStatus] = useState<DiscordDesktopStatus | null>(null);

  const [customLyricsMap, setCustomLyricsMap] = useState<Record<string, LyricsLine[]>>(() =>
    readStorage<Record<string, LyricsLine[]>>(STORAGE_KEYS.CUSTOM_LYRICS, {}),
  );
  const [trackLyricOffsets, setTrackLyricOffsets] = useState<Record<string, number>>(() =>
    readStorage<Record<string, number>>(STORAGE_KEYS.TRACK_LYRIC_OFFSETS, {}),
  );

  // Restore saved real tracks (imported playlists / liked songs) and purge any legacy fake tracks
  const [baseTracks, setBaseTracks] = useState<Track[]>(() => {
    const saved = readStorage<Track[]>(STORAGE_KEYS.SAVED_TRACKS, INITIAL_TRACKS);
    return saved.filter((t) => !isLegacyFakeTrackId(t.id) && !t.synthSpec);
  });
  const [liveTrendingTracks, setLiveTrendingTracks] = useState<Track[]>([]);
  const [trendingLoading, setTrendingLoading] = useState<boolean>(true);
  const [externalSeekRequest, setExternalSeekRequest] = useState<{ sec: number; seq: number; autoPlay?: boolean } | null>(null);
  const [externalDeckPlaying, setExternalDeckPlaying] = useState<boolean>(false);

  const [playlists, setPlaylists] = useState<Playlist[]>(() => {
    const saved = readStorage<Playlist[]>(STORAGE_KEYS.PLAYLISTS, INITIAL_PLAYLISTS);
    return saved
      .filter((p) => !isLegacyFakePlaylistId(p.id))
      .map((p) => ({
        ...p,
        trackIds: p.trackIds.filter((id) => !isLegacyFakeTrackId(id)),
      }));
  });
  const [likedTrackIds, setLikedTrackIds] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.LIKED, []).filter((id) => !isLegacyFakeTrackId(id)),
  );
  const [downloadedTrackIds, setDownloadedTrackIds] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.DOWNLOADED, []).filter((id) => !isLegacyFakeTrackId(id)),
  );
  const [blockedArtists, setBlockedArtists] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.BLOCKED_ARTISTS, []),
  );
  const [history, setHistory] = useState<HistoryEntry[]>(() =>
    readStorage<HistoryEntry[]>(STORAGE_KEYS.HISTORY, []).filter((h) => !isLegacyFakeTrackId(h.trackId)),
  );
  const [scrobbles, setScrobbles] = useState<ScrobbleEntry[]>(() =>
    readStorage<ScrobbleEntry[]>(STORAGE_KEYS.SCROBBLES, []).filter((s) => !isLegacyFakeTrackId(s.trackId)),
  );
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    const saved = readStorage<string[]>(STORAGE_KEYS.SEARCH_HISTORY, []);
    const cleaned = saved.filter((q) => !/^(Midnight Glass|Lossless FLAC|Lo-Fi R&B)$/i.test(q));
    return cleaned.length > 0 ? cleaned : ['Blinding Lights', 'Die With A Smile', 'Birds of a Feather'];
  });
  const [integrationsStatus, setIntegrationsStatus] = useState<IntegrationsStatus>(DEFAULT_INTEGRATIONS);

  const [audioLab, setAudioLab] = useState<AudioLabSettings>(() => ({
    ...DEFAULT_AUDIO_LAB,
    ...readStorage<Partial<AudioLabSettings>>(STORAGE_KEYS.AUDIOLAB, {}),
  }));
  const [appearance, setAppearance] = useState<AppearanceSettings>(() => ({
    ...DEFAULT_APPEARANCE,
    ...readStorage<Partial<AppearanceSettings>>(STORAGE_KEYS.APPEARANCE, {}),
  }));

  const allTracks = useMemo(
    () =>
      baseTracks.map((t) =>
        customLyricsMap[t.id] ? { ...t, lyrics: customLyricsMap[t.id] } : t,
      ),
    [baseTracks, customLyricsMap],
  );

  const tracks = useMemo(() => {
    const blockedLower = new Set(blockedArtists.map((a) => a.toLowerCase()));
    return allTracks.filter((t) => {
      if (blockedLower.has(t.artist.toLowerCase())) return false;
      if (appearance.aiContentFilterEnabled && t.isAiGenerated) return false;
      return true;
    });
  }, [allTracks, blockedArtists, appearance.aiContentFilterEnabled]);

  // Restore only the song the user last listened to before closing Cyanide; otherwise keep player hidden
  const [queue, setQueue] = useState<Track[]>(() => {
    const last = readStorage<Track | null>(STORAGE_KEYS.LAST_PLAYED, null);
    if (last && last.id && !isLegacyFakeTrackId(last.id) && !last.synthSpec && !last.localObjectUrl) {
      return [last];
    }
    return [];
  });
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [positionSec, setPositionSec] = useState<number>(0);
  const [volume, setVolumeState] = useState<number>(0.85);
  const [muted, setMuted] = useState<boolean>(false);
  const [shuffle, setShuffle] = useState<boolean>(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [sleepTimerEndsAt, setSleepTimerEndsAt] = useState<number | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const toastTimeoutRef = useRef<number | null>(null);
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const repeatRef = useRef(repeatMode);
  const shuffleRef = useRef(shuffle);
  const positionSecRef = useRef(positionSec);
  const seekSeqRef = useRef(0);
  const hasLoadedEngineRef = useRef(false);
  const playbackTokenRef = useRef(0);
  const completionGuardRef = useRef(createCompletionGuard());
  const queueClearedManuallyRef = useRef(false);

  const syncedQueue = useMemo(
    () =>
      queue.map((qItem) =>
        customLyricsMap[qItem.id] ? { ...qItem, lyrics: customLyricsMap[qItem.id] } : qItem,
      ),
    [queue, customLyricsMap],
  );

  queueRef.current = syncedQueue;
  currentIndexRef.current = currentIndex;
  repeatRef.current = repeatMode;
  shuffleRef.current = shuffle;
  positionSecRef.current = positionSec;

  const currentTrack = syncedQueue[currentIndex] ?? null;
  const isActuallyPlaying = Boolean(
    isPlaying && (currentTrack?.youtubeVideoId ? externalDeckPlaying : true),
  );

  const effectiveLyricsOffsetMs = useMemo(() => {
    const perTrack = currentTrack ? (trackLyricOffsets[currentTrack.id] ?? 0) : 0;
    return perTrack + audioLab.lyricsSyncOffsetMs;
  }, [currentTrack, trackLyricOffsets, audioLab.lyricsSyncOffsetMs]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimeoutRef.current !== null) {
      window.clearTimeout(toastTimeoutRef.current);
    }
    toastTimeoutRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3000);
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, []);

  const markSetupCompleted = useCallback(() => {
    setSetupCompleted(true);
    setSetupWizardOpen(false);
    window.localStorage.setItem(STORAGE_KEYS.SETUP_COMPLETED, 'true');
  }, []);

  const registerLiveTracks = useCallback((items: Track[]) => {
    if (items.length === 0) return;
    setBaseTracks((prev) => {
      const byId = new Map(prev.map((t) => [t.id, t]));
      let changed = false;
      const incoming: Track[] = [];
      for (const item of items) {
        if (isLegacyFakeTrackId(item.id)) continue;
        const existing = byId.get(item.id);
        if (!existing) {
          incoming.push(item);
          byId.set(item.id, item);
          changed = true;
        } else if (!existing.youtubeVideoId && item.youtubeVideoId) {
          byId.set(item.id, { ...existing, youtubeVideoId: item.youtubeVideoId, artworkUrl: existing.artworkUrl || item.artworkUrl });
          changed = true;
        }
      }
      if (!changed) return prev;
      return [...incoming, ...prev.map((p) => byId.get(p.id) ?? p)];
    });
  }, []);

  const refreshConnectedAccounts = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status', { credentials: 'include' });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        google?: ConnectedAccountProfile;
        spotify?: ConnectedAccountProfile;
      };
      const next = {
        google: data.google?.connected ? data.google : null,
        spotify: data.spotify?.connected ? data.spotify : null,
      };
      setConnectedAccounts(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  const disconnectAccount = useCallback(
    async (provider: 'google' | 'spotify') => {
      try {
        await fetch(`/api/auth/${provider}/logout`, { method: 'POST' });
        await refreshConnectedAccounts();
        showToast(`Disconnected ${provider === 'google' ? 'Google / YouTube' : 'Spotify'}`);
      } catch {
        showToast('Failed to disconnect account');
      }
    },
    [refreshConnectedAccounts, showToast],
  );

  const upsertRemotePlaylists = useCallback(
    (incoming: RemotePlaylistPayload[]): number => {
      if (incoming.length === 0) return 0;
      const allNewTracks: Track[] = [];
      const builtPlaylists: Playlist[] = [];

      const palettes: [string, string][] = [
        ['#22d3ee', '#3b82f6'],
        ['#10b981', '#06b6d4'],
        ['#f472b6', '#a855f7'],
        ['#f59e0b', '#ef4444'],
      ];

      incoming.forEach((pl, idx) => {
        const converted = pl.tracks.map(livePayloadToTrack);
        allNewTracks.push(...converted);
        const [accent, secondary] = palettes[idx % palettes.length];
        const normalizedSource: Playlist['source'] = pl.source === 'spotify' ? 'spotify' : 'yt_music';
        const resolvedId = pl.id || pl.externalId || `pl-sync-${Date.now()}-${idx}`;
        builtPlaylists.push({
          id: resolvedId,
          externalId: pl.externalId ?? resolvedId,
          name: pl.name,
          description: pl.description,
          source: normalizedSource,
          accentColor: accent,
          secondaryColor: secondary,
          artworkUrl: pl.artworkUrl || converted[0]?.artworkUrl,
          tags: [normalizedSource === 'yt_music' ? 'YouTube' : 'Spotify', 'Synced'],
          trackIds: converted.map((t) => t.id),
          createdAt: Date.now() - idx,
        });
      });

      registerLiveTracks(allNewTracks);
      setPlaylists((prev) => {
        const incomingKeys = new Set(builtPlaylists.map((p) => p.externalId || p.id));
        const kept = prev.filter((p) => !incomingKeys.has(p.externalId || p.id));
        return [...builtPlaylists, ...kept];
      });

      // Seed initial queue from user's synced playlists if nothing is loaded yet
      if (queueRef.current.length === 0 && allNewTracks.length > 0) {
        setQueue(allNewTracks.slice(0, 30));
        setCurrentIndex(0);
      }

      return builtPlaylists.length;
    },
    [registerLiveTracks],
  );

  const syncPlaylistsFromProvider = useCallback(
    async (provider: 'google' | 'spotify'): Promise<{ ok: boolean; count: number; error?: string }> => {
      try {
        const endpoint = provider === 'google' ? '/api/youtube/user-playlists' : '/api/spotify/user-playlists';
        const res = await fetch(endpoint);
        const data = (await res.json()) as { playlists?: RemotePlaylistPayload[]; error?: string };
        if (!res.ok) {
          return { ok: false, count: 0, error: data.error || 'Sync failed' };
        }
        const count = upsertRemotePlaylists(data.playlists ?? []);
        showToast(
          count > 0
            ? `Synced ${count} ${provider === 'google' ? 'YouTube' : 'Spotify'} playlist${count === 1 ? '' : 's'}`
            : `No playlists found on your ${provider === 'google' ? 'YouTube' : 'Spotify'} account`,
        );
        return { ok: true, count };
      } catch {
        return { ok: false, count: 0, error: 'Network error while syncing playlists' };
      }
    },
    [upsertRemotePlaylists, showToast],
  );

  const importPlaylistFromUrl = useCallback(
    async (url: string): Promise<{ ok: boolean; playlistName?: string; trackCount?: number; error?: string }> => {
      try {
        const res = await fetch('/api/playlists/import-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        });
        const data = (await res.json()) as { playlist?: RemotePlaylistPayload; error?: string };
        if (!res.ok || !data.playlist) {
          return { ok: false, error: data.error || 'Could not import that playlist link' };
        }
        upsertRemotePlaylists([data.playlist]);
        showToast(`Imported "${data.playlist.name}" (${data.playlist.tracks.length} songs)`);
        return {
          ok: true,
          playlistName: data.playlist.name,
          trackCount: data.playlist.tracks.length,
        };
      } catch {
        return { ok: false, error: 'Network error while importing playlist URL' };
      }
    },
    [upsertRemotePlaylists, showToast],
  );

  // Fetch server integrations, connected OAuth accounts, Discord desktop status, and real popular Top Charts on mount
  useEffect(() => {
    fetch('/api/integrations/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: IntegrationsStatus | null) => {
        if (data) setIntegrationsStatus(data);
      })
      .catch(() => {});

    void refreshConnectedAccounts();

    if (window.yumaDesktop?.getDiscordStatus) {
      void window.yumaDesktop.getDiscordStatus().then((st) => setDiscordStatus(st)).catch(() => {});
    }
    const unsubDiscord = window.yumaDesktop?.onDiscordStatus?.((st) => {
      setDiscordStatus(st);
    });

    setTrendingLoading(true);
    fetch('/api/music/trending')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: LiveTrackPayload[] } | null) => {
        if (!data?.items?.length) return;
        const converted = data.items.map(livePayloadToTrack);
        setLiveTrendingTracks(converted);
        registerLiveTracks(converted);
      })
      .catch(() => {})
      .finally(() => setTrendingLoading(false));

    return () => {
      unsubDiscord?.();
    };
  }, [refreshConnectedAccounts, registerLiveTracks]);

  // LocalStorage persistence
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.SIDEBAR_COLLAPSED, JSON.stringify(sidebarCollapsed));
  }, [sidebarCollapsed]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.PLAYLISTS, JSON.stringify(playlists));
  }, [playlists]);

  useEffect(() => {
    // Persist real tracks referenced by playlists, likes, or recent history (excluding transient blob URLs)
    const referenced = new Set<string>([
      ...likedTrackIds,
      ...downloadedTrackIds,
      ...playlists.flatMap((p) => p.trackIds),
      ...history.slice(0, 40).map((h) => h.trackId),
    ]);
    const persistable = baseTracks
      .filter((t) => referenced.has(t.id) && !t.localObjectUrl && !isLegacyFakeTrackId(t.id))
      .slice(0, 250);
    try {
      window.localStorage.setItem(STORAGE_KEYS.SAVED_TRACKS, JSON.stringify(persistable));
    } catch {
      // ignore quota limits
    }
  }, [baseTracks, playlists, likedTrackIds, downloadedTrackIds, history]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.LIKED, JSON.stringify(likedTrackIds));
  }, [likedTrackIds]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.DOWNLOADED, JSON.stringify(downloadedTrackIds));
  }, [downloadedTrackIds]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.BLOCKED_ARTISTS, JSON.stringify(blockedArtists));
  }, [blockedArtists]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(history.slice(0, 120)));
  }, [history]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.SCROBBLES, JSON.stringify(scrobbles.slice(0, 500)));
  }, [scrobbles]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.SEARCH_HISTORY, JSON.stringify(searchHistory.slice(0, 14)));
  }, [searchHistory]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.CUSTOM_LYRICS, JSON.stringify(customLyricsMap));
  }, [customLyricsMap]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.TRACK_LYRIC_OFFSETS, JSON.stringify(trackLyricOffsets));
  }, [trackLyricOffsets]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.AUDIOLAB, JSON.stringify(audioLab));
    audioEngine.applySettings(audioLab);
    window.yumaDesktop?.applyDesktopDsp?.(audioLab);
  }, [audioLab]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.APPEARANCE, JSON.stringify(appearance));
  }, [appearance]);

  // Automatic Discord Background Rich Presence Broadcast (Electron desktop app)
  useEffect(() => {
    const bridge = window.yumaDesktop;
    if (!bridge?.updateDiscordPresence) return;

    if (appearance.discordRpcEnabled === false || !appearance.discordPresenceEnabled || !currentTrack) {
      void bridge.updateDiscordPresence(null).catch(() => {});
      return;
    }

    void bridge
      .updateDiscordPresence({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        artworkUrl: currentTrack.artworkUrl,
        videoId: currentTrack.youtubeVideoId,
        durationSec: currentTrack.durationSec,
        positionSec: positionSecRef.current,
        isPlaying,
      })
      .catch(() => {});
  }, [
    appearance.discordRpcEnabled,
    appearance.discordPresenceEnabled,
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
  ]);

  const scrobbleTrack = useCallback(
    (track: Track, mode: 'auto' | 'manual' = 'manual') => {
      const entry: ScrobbleEntry = {
        id: `scr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        trackId: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        scrobbledAt: Date.now(),
        durationSec: track.durationSec,
        mode,
      };
      setScrobbles((prev) => [entry, ...prev.slice(0, 499)]);

      if (integrationsStatus.listenbrainz) {
        void fetch('/api/listenbrainz/scrobble', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationSec: track.durationSec,
            listenType: 'single',
          }),
        }).catch(() => {});
      }

      if (mode === 'manual') {
        showToast(
          integrationsStatus.listenbrainz
            ? `Scrobbled "${track.title}" to Cyanide & ListenBrainz`
            : `Scrobbled "${track.title}" to Cyanide Scrobbler`,
        );
      }
    },
    [integrationsStatus.listenbrainz, showToast],
  );

  const clearScrobbles = useCallback(() => {
    setScrobbles([]);
    showToast('Cleared scrobble log');
  }, [showToast]);

  const exportScrobblesCsv = useCallback(() => {
    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const header = 'Artist,Album,Track,Genre,TimestampISO,Mode';
    const rows = scrobbles.map((s) =>
      [
        escapeCsv(s.artist),
        escapeCsv(s.album),
        escapeCsv(s.title),
        escapeCsv(s.genre),
        escapeCsv(new Date(s.scrobbledAt).toISOString()),
        escapeCsv(s.mode),
      ].join(','),
    );
    return [header, ...rows].join('\n');
  }, [scrobbles]);

  const genreRequestedRef = useRef<Set<string>>(new Set());

  const resolveGenreForTrack = useCallback((track: Track) => {
    const existing = (track.genre || '').trim();
    const isPlaceholder = !existing || /^(youtube music|spotify stream|unknown)$/i.test(existing);
    if (!isPlaceholder || genreRequestedRef.current.has(track.id)) return;
    genreRequestedRef.current.add(track.id);

    const params = new URLSearchParams({ title: track.title, artist: track.artist });
    fetch(`/api/metadata/genre?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { genre?: string } | null) => {
        const g = (data?.genre || '').trim();
        if (!g) return;
        const patch = (t: Track): Track => (t.id === track.id ? { ...t, genre: g } : t);
        setBaseTracks((prev) => prev.map(patch));
        setQueue((prev) => prev.map(patch));
        setLiveTrendingTracks((prev) => prev.map(patch));
        setScrobbles((prev) => prev.map((s) => (s.trackId === track.id ? { ...s, genre: g } : s)));
      })
      .catch(() => {});
  }, []);

  // Backfill real genres for tracks already in listening history that had "YouTube Music" placeholder
  const backfilledGenresRef = useRef(false);
  useEffect(() => {
    if (backfilledGenresRef.current || history.length === 0 || baseTracks.length === 0) return;
    backfilledGenresRef.current = true;
    const byId = new Map(baseTracks.map((t) => [t.id, t]));
    const seen = new Set<string>();
    const toFix: Track[] = [];
    for (const h of history) {
      if (seen.has(h.trackId)) continue;
      seen.add(h.trackId);
      const t = byId.get(h.trackId);
      if (t && (!t.genre || /^(youtube music|spotify stream|unknown)$/i.test(t.genre))) {
        toFix.push(t);
        if (toFix.length >= 15) break;
      }
    }
    toFix.forEach((t, i) => {
      window.setTimeout(() => resolveGenreForTrack(t), 1200 + i * 250);
    });
  }, [history, baseTracks, resolveGenreForTrack]);

  const recordHistory = useCallback(
    (track: Track) => {
      setHistory((prev) => [
        {
          id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          trackId: track.id,
          playedAt: Date.now(),
          durationListenedSec: track.durationSec,
        },
        ...prev.slice(0, 119),
      ]);
      if (appearance.autoScrobbleEnabled) {
        scrobbleTrack(track, 'auto');
      }
      resolveGenreForTrack(track);
    },
    [appearance.autoScrobbleEnabled, scrobbleTrack, resolveGenreForTrack],
  );

  // Track all failed video IDs per track so fallback recovery never ping-pongs between the same blocked videos
  const failedYtIdsRef = useRef<Map<string, Set<string>>>(new Map());

  // Always route Spotify tracks exclusively through full-length YouTube Music playback (never Spotify preview clips)
  const resolveSpotifyToYouTubeIfNeeded = useCallback(
    async (track: Track, excludeVideoId?: string) => {
      if (!excludeVideoId && (track.youtubeVideoId || track.localObjectUrl || track.synthSpec)) return;
      if (excludeVideoId) {
        const existingSet = failedYtIdsRef.current.get(track.id) ?? new Set<string>();
        existingSet.add(excludeVideoId);
        failedYtIdsRef.current.set(track.id, existingSet);
      }
      const excludedList = Array.from(failedYtIdsRef.current.get(track.id) ?? []);
      const attemptResolve = async (artistQuery: string) => {
        const params = new URLSearchParams({
          title: track.title,
          artist: artistQuery,
          durationSec: String(Math.round(track.durationSec || 0)),
        });
        if (excludedList.length > 0) {
          params.set('excludeVideoIds', excludedList.join(','));
        }
        const res = await fetch(`/api/youtube/resolve?${params.toString()}`);
        if (!res.ok) return null;
        return (await res.json()) as {
          youtubeVideoId?: string;
          artworkUrl?: string;
          durationSec?: number;
        };
      };

      try {
        const data = await attemptResolve(track.artist);
        if (!data?.youtubeVideoId) {
          if (queueRef.current[currentIndexRef.current]?.id === track.id) {
            showToast(`Couldn't find "${track.title}" on YouTube Music`);
          }
          return;
        }
        const patchTrack = (t: Track): Track =>
          t.id === track.id
            ? {
                ...t,
                youtubeVideoId: data.youtubeVideoId,
                previewUrl: null,
                artworkUrl: t.artworkUrl || data.artworkUrl,
                durationSec: data.durationSec && data.durationSec > 10 ? data.durationSec : t.durationSec,
              }
            : t;
        setBaseTracks((prev) => prev.map(patchTrack));
        setQueue((prev) => prev.map(patchTrack));
        setLiveTrendingTracks((prev) => prev.map(patchTrack));
        audioEngine.pause();
      } catch {
        if (queueRef.current[currentIndexRef.current]?.id === track.id) {
          showToast(`Unable to load YouTube Music playback for "${track.title}"`);
        }
      }
    },
    [showToast],
  );

  const startTrackAt = useCallback(
    (targetQueue: Track[], idx: number, triggerCrossmix: boolean) => {
      const target = targetQueue[idx];
      if (!target) return;
      hasLoadedEngineRef.current = true;
      playbackTokenRef.current += 1;
      completionGuardRef.current.begin(playbackTokenRef.current);
      ytRetryCountRef.current.delete(target.id);
      failedYtIdsRef.current.delete(target.id);
      queueRef.current = targetQueue;
      currentIndexRef.current = idx;
      setQueue(targetQueue);
      setCurrentIndex(idx);
      setPositionSec(0);
      positionSecRef.current = 0;
      setExternalDeckPlaying(false);
      setIsPlaying(true);
      console.debug('[CyanidePlayback] startTrackAt', {
        index: idx,
        queueLen: targetQueue.length,
        trackId: target.id,
        videoId: target.youtubeVideoId ?? null,
        token: playbackTokenRef.current,
      });
      audioEngine.applySettings(audioLab);
      audioEngine.loadAndPlay(target, triggerCrossmix, false);
      recordHistory(target);
      if (!target.localObjectUrl && !target.synthSpec) {
        try {
          window.localStorage.setItem(STORAGE_KEYS.LAST_PLAYED, JSON.stringify({ ...target, lyrics: [] }));
        } catch {
          // ignore quota
        }
      }

      if (!target.youtubeVideoId && !target.localObjectUrl && !target.synthSpec) {
        void resolveSpotifyToYouTubeIfNeeded(target);
      }
    },
    [audioLab, recordHistory, resolveSpotifyToYouTubeIfNeeded],
  );

  const seekTo = useCallback(
    (sec: number, opts?: { autoPlay?: boolean }) => {
      const active = queueRef.current[currentIndexRef.current];
      const maxDur = active?.durationSec && active.durationSec > 0 ? active.durationSec : 3600;
      const clamped = Math.max(0, Math.min(maxDur, sec));
      setPositionSec(clamped);
      positionSecRef.current = clamped;
      if (active?.youtubeVideoId) {
        seekSeqRef.current += 1;
        setExternalSeekRequest({ sec: clamped, seq: seekSeqRef.current, autoPlay: opts?.autoPlay });
      } else {
        audioEngine.seek(clamped);
        if (opts?.autoPlay) {
          audioEngine.play();
        }
      }
    },
    [],
  );

  const radioRequestedForRef = useRef<Set<string>>(new Set());
  const radioGenRef = useRef(0);

  const fetchSimilarTracks = useCallback(async (seed: Track, existing: Track[]): Promise<Track[]> => {
    const params = new URLSearchParams({ limit: '30' });
    if (seed.youtubeVideoId) params.set('videoId', seed.youtubeVideoId);
    else {
      params.set('title', seed.title);
      params.set('artist', seed.artist);
      params.set('durationSec', String(Math.round(seed.durationSec || 0)));
    }
    try {
      const res = await fetch(`/api/youtube/radio?${params.toString()}`);
      if (!res.ok) return [];
      const data = (await res.json()) as { items?: LiveTrackPayload[]; tracks?: LiveTrackPayload[] };
      const rawItems = Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.tracks)
          ? data.tracks
          : [];
      const norm = (s: string) =>
        s
          .toLowerCase()
          .replace(/\s*[([].*?[)\]]/g, '')
          .replace(/[^a-z0-9]/g, '');
      // Skip anything already queued and any other version of a queued song title
      const takenIds = new Set(existing.map((t) => t.youtubeVideoId || t.id));
      const takenTitles = new Set(existing.map((t) => norm(t.title)));
      const out: Track[] = [];
      for (const item of rawItems) {
        const key = norm(item.title);
        if (!key || takenTitles.has(key) || takenIds.has(item.youtubeVideoId || item.id)) continue;
        takenTitles.add(key);
        takenIds.add(item.youtubeVideoId || item.id);
        out.push(livePayloadToTrack(item));
      }
      return out;
    } catch {
      return [];
    }
  }, []);

  const appendSimilarTo = useCallback(
    async (seed: Track): Promise<Track[]> => {
      if (radioRequestedForRef.current.has(seed.id)) return [];
      radioRequestedForRef.current.add(seed.id);
      const gen = radioGenRef.current;
      const extra = await fetchSimilarTracks(seed, queueRef.current);
      if (extra.length === 0) {
        radioRequestedForRef.current.delete(seed.id);
        return [];
      }
      if (gen !== radioGenRef.current) return [];
      registerLiveTracks(extra);
      const existingIds = new Set(queueRef.current.map((t) => t.id));
      const toAppend = extra.filter((t) => !existingIds.has(t.id));
      if (toAppend.length === 0) return [];
      const updated = [...queueRef.current, ...toAppend];
      queueRef.current = updated;
      setQueue((prev) => {
        const ids = new Set(prev.map((t) => t.id));
        const next = [...prev, ...toAppend.filter((t) => !ids.has(t.id))];
        queueRef.current = next;
        return next;
      });
      return toAppend;
    },
    [fetchSimilarTracks, registerLiveTracks],
  );

  const advanceTrack = useCallback(
    (reason: AdvanceReason) => {
      const q = queueRef.current;
      const cur = currentIndexRef.current;
      const decision = computeNextTrackTransition({
        queueLength: q.length,
        currentIndex: cur,
        repeatMode: repeatRef.current,
        shuffle: shuffleRef.current,
        reason,
      });
      console.debug('[CyanidePlayback] advanceTrack', {
        reason,
        cur,
        queueLen: q.length,
        repeat: repeatRef.current,
        shuffle: shuffleRef.current,
        decision,
      });

      if (decision.action === 'repeat_current') {
        playbackTokenRef.current += 1;
        completionGuardRef.current.begin(playbackTokenRef.current);
        seekTo(0, { autoPlay: true });
        setIsPlaying(true);
        return;
      }

      if (decision.action === 'advance') {
        startTrackAt(q, decision.nextIndex, true);
        return;
      }

      if (decision.action === 'need_radio') {
        const seed = q[cur];
        if (reason === 'ended' && !queueClearedManuallyRef.current && seed) {
          void (async () => {
            const gen = radioGenRef.current;
            const added = await appendSimilarTo(seed);
            if (gen !== radioGenRef.current) return;
            const latestQ = queueRef.current;
            if (added.length > 0 && latestQ.length > cur + 1) {
              startTrackAt(latestQ, cur + 1, true);
            } else {
              audioEngine.pause();
              setIsPlaying(false);
            }
          })();
          return;
        }
        audioEngine.pause();
        setIsPlaying(false);
        return;
      }

      audioEngine.pause();
      setIsPlaying(false);
    },
    [appendSimilarTo, seekTo, startTrackAt],
  );

  const nextTrack = useCallback(() => {
    advanceTrack('manual');
  }, [advanceTrack]);

  const prevTrack = useCallback(() => {
    const q = queueRef.current;
    if (q.length === 0) return;
    // Properly rewinds BOTH YouTube tracks AND local audio tracks back to 0:00
    if (positionSecRef.current > 3) {
      seekTo(0, { autoPlay: true });
      if (!isPlaying) {
        setIsPlaying(true);
      }
      return;
    }
    const prevIdx = (currentIndexRef.current - 1 + q.length) % q.length;
    startTrackAt(q, prevIdx, true);
  }, [isPlaying, seekTo, startTrackAt]);

  const playTrack = useCallback(
    (track: Track, newQueue?: Track[]) => {
      queueClearedManuallyRef.current = false;
      registerLiveTracks([track, ...(newQueue ?? [])]);
      const targetQueue = newQueue && newQueue.length > 0 ? newQueue : queueRef.current;
      const existingIdx = targetQueue.findIndex((t) => t.id === track.id);
      if (existingIdx >= 0) {
        startTrackAt(targetQueue, existingIdx, hasLoadedEngineRef.current);
      } else {
        const updated = [track, ...targetQueue];
        startTrackAt(updated, 0, hasLoadedEngineRef.current);
      }
    },
    [registerLiveTracks, startTrackAt],
  );

  const playQueue = useCallback(
    (list: Track[], startIndex = 0) => {
      if (list.length === 0) return;
      queueClearedManuallyRef.current = false;
      registerLiveTracks(list);
      const safeIdx = Math.max(0, Math.min(list.length - 1, startIndex));
      startTrackAt(list, safeIdx, hasLoadedEngineRef.current);
    },
    [registerLiveTracks, startTrackAt],
  );

  /** Play one song and follow it with similar songs (used for search results). */
  const playTrackWithRadio = useCallback(
    (track: Track) => {
      queueClearedManuallyRef.current = false;
      registerLiveTracks([track]);
      radioRequestedForRef.current.delete(track.id);
      startTrackAt([track], 0, hasLoadedEngineRef.current);
      void appendSimilarTo(track);
    },
    [appendSimilarTo, registerLiveTracks, startTrackAt],
  );

  // When the queue is about to run out (and repeat is off), top it up with similar songs
  useEffect(() => {
    if (repeatMode !== 'off' || !currentTrack || queueClearedManuallyRef.current) return;
    if (!hasLoadedEngineRef.current && !isPlaying) return;
    if (currentIndex < queue.length - 2) return;
    void appendSimilarTo(currentTrack);
  }, [repeatMode, currentTrack, currentIndex, queue.length, isPlaying, appendSimilarTo]);

  const togglePlayPause = useCallback(() => {
    if (!currentTrack) return;
    if (currentTrack.youtubeVideoId) {
      hasLoadedEngineRef.current = true;
      audioEngine.pause();
      setIsPlaying((prev) => !prev);
      return;
    }
    if (!hasLoadedEngineRef.current) {
      startTrackAt(queueRef.current, currentIndexRef.current, false);
      return;
    }
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      audioEngine.play();
      setIsPlaying(true);
    }
  }, [currentTrack, isPlaying, startTrackAt]);

  const stopPlayback = useCallback(() => {
    setIsPlaying(false);
    audioEngine.pause();
    void stopNativeMediaSession();
    if (!isNativeApp() && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch {
        // ignore
      }
    }
    window.yumaDesktop?.updateThumbar?.({
      hasTrack: Boolean(queueRef.current[currentIndexRef.current]),
      isPlaying: false,
    });
    void window.yumaDesktop?.updateDiscordPresence?.(null).catch(() => {});
  }, []);

  const syncExternalPosition = useCallback((sec: number) => {
    positionSecRef.current = sec;
    setPositionSec(sec);
  }, []);

  const syncExternalDuration = useCallback((durSec: number) => {
    const active = queueRef.current[currentIndexRef.current];
    if (!active || !Number.isFinite(durSec) || durSec < 10) return;
    const rounded = Math.round(durSec);
    if (Math.abs(active.durationSec - rounded) < 2) return;

    const prevFetchedDur = autoLyricsAttemptedRef.current.get(active.id);
    if (prevFetchedDur !== undefined && Math.abs(prevFetchedDur - rounded) > 4) {
      // Actual YouTube audio duration differs noticeably from metadata — re-fetch duration-matched lyrics!
      autoLyricsAttemptedRef.current.delete(active.id);
      setCustomLyricsMap((prev) => {
        if (!prev[active.id]) return prev;
        const next = { ...prev };
        delete next[active.id];
        return next;
      });
    }

    const patch = (t: Track): Track => (t.id === active.id ? { ...t, durationSec: rounded } : t);
    setQueue((prev) => prev.map(patch));
    setBaseTracks((prev) => prev.map(patch));
  }, []);

  const syncExternalPlaying = useCallback((playing: boolean) => {
    setExternalDeckPlaying(playing);
  }, []);

  const handleExternalTrackEnded = useCallback(() => {
    if (!completionGuardRef.current.tryConsume(playbackTokenRef.current)) {
      console.debug('[CyanidePlayback] suppressed duplicate/stale track-ended event');
      return;
    }
    console.debug('[CyanidePlayback] track-ended -> advance', { token: playbackTokenRef.current });
    advanceTrack('ended');
  }, [advanceTrack]);

  useEffect(() => {
    audioEngine.setCallbacks(
      (pos) => {
        positionSecRef.current = pos;
        setPositionSec(pos);
      },
      () => handleExternalTrackEnded(),
    );
  }, [handleExternalTrackEnded]);

  // Sleep timer with gentle 3-second fade-out that pauses BOTH YouTube Music & local playback
  const preSleepVolumeRef = useRef<number | null>(null);
  useEffect(() => {
    if (!sleepTimerEndsAt) {
      if (preSleepVolumeRef.current !== null) {
        const restore = preSleepVolumeRef.current;
        preSleepVolumeRef.current = null;
        setVolumeState(restore);
        audioEngine.setVolume(restore);
      }
      return;
    }

    const id = window.setInterval(() => {
      const remainingMs = sleepTimerEndsAt - Date.now();
      if (remainingMs <= 0) {
        audioEngine.pause();
        setIsPlaying(false);
        setExternalDeckPlaying(false);
        setSleepTimerEndsAt(null);
        if (preSleepVolumeRef.current !== null) {
          const restore = preSleepVolumeRef.current;
          preSleepVolumeRef.current = null;
          setVolumeState(restore);
          audioEngine.setVolume(restore);
        }
        showToast('Sleep timer paused playback');
      } else if (remainingMs <= 3000) {
        if (preSleepVolumeRef.current === null) {
          preSleepVolumeRef.current = volume;
        }
        const faded = Math.max(0.02, preSleepVolumeRef.current * (remainingMs / 3000));
        setVolumeState(faded);
        audioEngine.setVolume(faded);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [sleepTimerEndsAt, showToast, volume]);

  // Recover automatically when YouTube reports an embed-restricted error (101 / 150) instead of skipping
  const handleExternalPlaybackError = useCallback(
    (failedVideoId: string) => {
      const active = queueRef.current[currentIndexRef.current];
      if (!active || active.youtubeVideoId !== failedVideoId) return;

      const retries = ytRetryCountRef.current.get(active.id) ?? 0;
      if (retries < 2) {
        ytRetryCountRef.current.set(active.id, retries + 1);
        void resolveSpotifyToYouTubeIfNeeded(active, failedVideoId);
      } else {
        showToast(`"${active.title}" isn't available, skipping`);
        nextTrack();
      }
    },
    [nextTrack, resolveSpotifyToYouTubeIfNeeded, showToast],
  );

  const setCurrentTrackLyricsOffset = useCallback((offsetMs: number) => {
    const active = queueRef.current[currentIndexRef.current];
    if (!active) return;
    const clamped = Math.max(-30000, Math.min(30000, Math.round(offsetMs)));
    setTrackLyricOffsets((prev) => ({ ...prev, [active.id]: clamped }));
  }, []);

  const nudgeCurrentTrackLyricsOffset = useCallback((deltaMs: number) => {
    const active = queueRef.current[currentIndexRef.current];
    if (!active) return;
    setTrackLyricOffsets((prev) => {
      const cur = prev[active.id] ?? 0;
      return { ...prev, [active.id]: Math.max(-30000, Math.min(30000, Math.round(cur + deltaMs))) };
    });
  }, []);

  const snapLyricLineToNow = useCallback(
    (lineTimeMs: number) => {
      const active = queueRef.current[currentIndexRef.current];
      if (!active) return;
      const desiredTotalOffset = Math.round(lineTimeMs - positionSecRef.current * 1000);
      const perTrackOffset = Math.max(-30000, Math.min(30000, desiredTotalOffset - audioLab.lyricsSyncOffsetMs));
      setTrackLyricOffsets((prev) => ({ ...prev, [active.id]: perTrackOffset }));
      showToast(`Lyrics synced (${perTrackOffset >= 0 ? '+' : ''}${(perTrackOffset / 1000).toFixed(2)}s)`);
    },
    [audioLab.lyricsSyncOffsetMs, showToast],
  );

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setVolumeState(clamped);
    setMuted(clamped === 0);
    audioEngine.setVolume(clamped);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      audioEngine.setVolume(next ? 0 : volume);
      return next;
    });
  }, [volume]);

  // Windows/macOS/Web media flyout & hardware media keys (System Media Transport Controls).
  // On Android, native NativeAudioService owns the single foreground MediaSessionCompat.
  const sessionKeeperRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || isNativeApp()) return;
    if (!sessionKeeperRef.current) {
      const el = new Audio(createSilentWavUrl());
      el.loop = true;
      el.volume = 0.0001;
      el.setAttribute('aria-hidden', 'true');
      sessionKeeperRef.current = el;
    }
    const el = sessionKeeperRef.current;
    if (isPlaying && currentTrack) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [isPlaying, currentTrack]);

  useEffect(() => {
    return () => {
      try {
        sessionKeeperRef.current?.pause();
      } catch {
        // ignore
      }
    };
  }, []);

  useEffect(() => {
    if (isNativeApp() || !('mediaSession' in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const inferArtworkMime = (url: string): string | undefined => {
      try {
        const pathname = new URL(url, window.location.origin).pathname.toLowerCase();
        if (pathname.endsWith('.webp')) return 'image/webp';
        if (pathname.endsWith('.png')) return 'image/png';
        if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
      } catch {
        // ignore
      }
      return undefined;
    };
    const artMime = currentTrack.artworkUrl ? inferArtworkMime(currentTrack.artworkUrl) : undefined;
    const artworkList: MediaImage[] = currentTrack.artworkUrl
      ? [
          { src: currentTrack.artworkUrl, sizes: '512x512', ...(artMime ? { type: artMime } : {}) },
          { src: currentTrack.artworkUrl, sizes: '256x256', ...(artMime ? { type: artMime } : {}) },
        ]
      : [{ src: new URL(`${import.meta.env.BASE_URL}cyanide-icon.png`, window.location.origin).href, sizes: '512x512', type: 'image/png' }];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      artwork: artworkList,
    });
  }, [currentTrack]);

  useEffect(() => {
    if (isNativeApp() || !('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = currentTrack ? (isPlaying ? 'playing' : 'paused') : 'none';
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // action not supported
      }
    };
    set('play', () => {
      if (!isPlaying) togglePlayPause();
    });
    set('pause', () => {
      if (isPlaying) togglePlayPause();
    });
    set('nexttrack', () => nextTrack());
    set('previoustrack', () => prevTrack());
    set('seekto', (d) => {
      if (typeof d.seekTime === 'number') seekTo(d.seekTime);
    });
    set('seekbackward', (d) => {
      const offset = typeof d.seekOffset === 'number' && d.seekOffset > 0 ? d.seekOffset : 10;
      seekTo(Math.max(0, positionSecRef.current - offset));
    });
    set('seekforward', (d) => {
      const offset = typeof d.seekOffset === 'number' && d.seekOffset > 0 ? d.seekOffset : 10;
      const limit = queueRef.current[currentIndexRef.current]?.durationSec || Infinity;
      seekTo(Math.min(limit, positionSecRef.current + offset));
    });
    set('stop', () => stopPlayback());
  }, [currentTrack, isPlaying, togglePlayPause, nextTrack, prevTrack, seekTo, stopPlayback]);

  // Windows taskbar thumbnail toolbar buttons (Prev / Play-Pause / Next)
  useEffect(() => {
    window.yumaDesktop?.updateThumbar?.({
      hasTrack: Boolean(currentTrack),
      isPlaying,
    });
  }, [currentTrack, isPlaying]);

  // Keep the flyout's timeline in sync (throttled to whole seconds)
  const positionWholeSec = Math.floor(positionSec);
  useEffect(() => {
    if (isNativeApp() || !('mediaSession' in navigator) || !currentTrack || !navigator.mediaSession.setPositionState) return;
    const duration = currentTrack.durationSec || 0;
    if (duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.min(duration, Math.max(0, positionWholeSec)),
        playbackRate: 1,
      });
    } catch {
      // ignore invalid state during track changes
    }
  }, [currentTrack, positionWholeSec]);

  // Desktop: resize the real window when entering / leaving the mini player
  useEffect(() => {
    window.yumaDesktop?.setMiniMode?.(miniWindowMode);
  }, [miniWindowMode]);

  // Android: single authoritative notification + lock screen controls (stops cleanly when queue cleared)
  useEffect(() => {
    if (!isNativeApp()) return;
    if (!currentTrack) {
      void stopNativeMediaSession();
      return;
    }
    void updateNativeMediaSession({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      artworkUrl: currentTrack.artworkUrl,
      playing: isPlaying,
      positionSec: positionSecRef.current,
      durationSec: currentTrack.durationSec,
      liked: likedTrackIds.includes(currentTrack.id),
      repeatMode,
    });
  }, [currentTrack, isPlaying, externalSeekRequest?.seq, likedTrackIds, repeatMode]);

  const nativeHandlersRef = useRef({
    togglePlayPause: () => {},
    nextTrack: () => {},
    prevTrack: () => {},
    seekTo: (_sec: number) => {},
    stopPlayback: () => {},
    toggleCurrentLike: () => {},
    cycleRepeat: () => {},
    isPlaying: false,
  });
  useEffect(() => {
    if (!isNativeApp()) return;
    void setNativeMediaHandlers({
      play: () => {
        if (!nativeHandlersRef.current.isPlaying) nativeHandlersRef.current.togglePlayPause();
      },
      pause: () => {
        if (nativeHandlersRef.current.isPlaying) nativeHandlersRef.current.togglePlayPause();
      },
      next: () => nativeHandlersRef.current.nextTrack(),
      prev: () => nativeHandlersRef.current.prevTrack(),
      seek: (sec) => nativeHandlersRef.current.seekTo(sec),
      stop: () => nativeHandlersRef.current.stopPlayback(),
      toggleLike: () => nativeHandlersRef.current.toggleCurrentLike(),
      cycleRepeat: () => nativeHandlersRef.current.cycleRepeat(),
    });
  }, []);

  useEffect(() => {
    const unsub = window.yumaDesktop?.onMediaKey((key) => {
      if (key === 'play-pause') togglePlayPause();
      if (key === 'next') nextTrack();
      if (key === 'prev') prevTrack();
    });
    return () => unsub?.();
  }, [togglePlayPause, nextTrack, prevTrack]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if (e.key === 'Escape') {
        setQuickSearchOpen(false);
        setAodMode(false);
        setSetupWizardOpen(false);
        return;
      }
      if (inInput) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.ctrlKey && e.key === 'ArrowRight') {
        e.preventDefault();
        nextTrack();
      } else if (e.ctrlKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        prevTrack();
      } else if (e.key.toLowerCase() === 'm') {
        toggleMute();
      } else if (e.key.toLowerCase() === 'l') {
        if (!queueRef.current[currentIndexRef.current]) return;
        setPlayerSheetTabState('player');
        setPlayerExpanded(true);
        setLyricsPanelOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'q') {
        if (!queueRef.current[currentIndexRef.current]) return;
        setPlayerSheetTabState('queue');
        setPlayerExpanded(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlayPause, nextTrack, prevTrack, toggleMute, toggleSidebar]);

  const toggleShuffle = useCallback(() => {
    setShuffle((prev) => {
      const next = !prev;
      showToast(next ? 'Shuffle enabled' : 'Shuffle off');
      return next;
    });
  }, [showToast]);

  const cycleRepeat = useCallback(() => {
    setRepeatMode((prev) => {
      const next: RepeatMode = prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off';
      showToast(next === 'all' ? 'Repeat queue' : next === 'one' ? 'Repeat current track' : 'Repeat off');
      return next;
    });
  }, [showToast]);

  const playNextInQueue = useCallback(
    (track: Track) => {
      queueClearedManuallyRef.current = false;
      setQueue((prev) => {
        const copy = [...prev];
        const insertAt = Math.min(copy.length, currentIndexRef.current + 1);
        copy.splice(insertAt, 0, track);
        queueRef.current = copy;
        return copy;
      });
      showToast(`Playing "${track.title}" next`);
    },
    [showToast],
  );

  const addToQueueEnd = useCallback(
    (track: Track) => {
      queueClearedManuallyRef.current = false;
      setQueue((prev) => {
        const next = [...prev, track];
        queueRef.current = next;
        return next;
      });
      showToast(`Added "${track.title}" to queue`);
    },
    [showToast],
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => {
      if (prev.length <= 1) return prev;
      const copy = [...prev];
      copy.splice(index, 1);
      if (index < currentIndexRef.current) {
        const nextIdx = Math.max(0, currentIndexRef.current - 1);
        currentIndexRef.current = nextIdx;
        setCurrentIndex(nextIdx);
      } else if (index === currentIndexRef.current) {
        const nextIdx = Math.min(index, copy.length - 1);
        currentIndexRef.current = nextIdx;
        setCurrentIndex(nextIdx);
      }
      queueRef.current = copy;
      return copy;
    });
  }, []);

  const moveQueueItem = useCallback((fromIdx: number, toIdx: number) => {
    setQueue((prev) => {
      if (fromIdx < 0 || toIdx < 0 || fromIdx >= prev.length || toIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      const cur = currentIndexRef.current;
      let nextIdx = cur;
      if (fromIdx === cur) nextIdx = toIdx;
      else if (fromIdx < cur && toIdx >= cur) nextIdx = cur - 1;
      else if (fromIdx > cur && toIdx <= cur) nextIdx = cur + 1;
      currentIndexRef.current = nextIdx;
      setCurrentIndex(nextIdx);
      queueRef.current = copy;
      return copy;
    });
  }, []);

  const clearQueue = useCallback(() => {
    queueClearedManuallyRef.current = true;
    radioGenRef.current += 1;
    setQueue((prev) => {
      const cur = prev[currentIndexRef.current];
      if (!cur) return prev;
      radioRequestedForRef.current.add(cur.id);
      currentIndexRef.current = 0;
      setCurrentIndex(0);
      const next = [cur];
      queueRef.current = next;
      return next;
    });
    showToast('Cleared upcoming queue');
  }, [showToast]);

  const setSleepTimerMinutes = useCallback(
    (minutes: number | null) => {
      if (minutes === null) {
        setSleepTimerEndsAt(null);
        showToast('Sleep timer cancelled');
      } else {
        setSleepTimerEndsAt(Date.now() + minutes * 60_000);
        showToast(`Sleep timer set for ${minutes} min`);
      }
    },
    [showToast],
  );

  const toggleLike = useCallback(
    (trackId: string) => {
      setLikedTrackIds((prev) => {
        const exists = prev.includes(trackId);
        showToast(exists ? 'Removed from Liked Songs' : 'Added to Liked Songs');
        return exists ? prev.filter((id) => id !== trackId) : [trackId, ...prev];
      });
    },
    [showToast],
  );

  const toggleDownload = useCallback(
    (trackId: string) => {
      setDownloadedTrackIds((prev) => {
        const exists = prev.includes(trackId);
        showToast(exists ? 'Removed from Offline Cache' : 'Cached for offline listening');
        return exists ? prev.filter((id) => id !== trackId) : [trackId, ...prev];
      });
    },
    [showToast],
  );

  const blockArtist = useCallback(
    (artist: string) => {
      const clean = artist.trim();
      if (!clean) return;
      setBlockedArtists((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      showToast(`Hidden artist "${clean}" from feeds`);
    },
    [showToast],
  );

  const unblockArtist = useCallback(
    (artist: string) => {
      setBlockedArtists((prev) => prev.filter((a) => a !== artist));
      showToast(`Restored "${artist}"`);
    },
    [showToast],
  );

  const updateTrackLyrics = useCallback((trackId: string, lyrics: LyricsLine[]) => {
    setCustomLyricsMap((prev) => ({ ...prev, [trackId]: lyrics }));
  }, []);

  const addLocalFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter(
        (f) => f.type.startsWith('audio/') || /\.(flac|mp3|wav|ogg|m4a|opus|aac)$/i.test(f.name),
      );
      if (list.length === 0) {
        showToast('No supported audio files found');
        return;
      }

      const palettePairs: [string, string, Track['artworkStyle']][] = [
        ['#6c8cff', '#38bdf8', 'aurora'],
        ['#10b981', '#22d3ee', 'prism'],
        ['#f472b6', '#fb923c', 'horizon'],
        ['#eab308', '#f97316', 'vinyl'],
      ];

      const imported: Track[] = await Promise.all(
        list.map(async (file, idx) => {
          const objectUrl = URL.createObjectURL(file);
          const durationSec = await new Promise<number>((resolve) => {
            const probe = new Audio();
            probe.preload = 'metadata';
            probe.src = objectUrl;
            probe.onloadedmetadata = () => resolve(Number.isFinite(probe.duration) ? Math.round(probe.duration) : 180);
            probe.onerror = () => resolve(180);
          });

          const ext = file.name.split('.').pop()?.toUpperCase() ?? 'AUDIO';
          const cleanName = file.name.replace(/\.[^.]+$/, '');
          const parts = cleanName.split(' - ');
          const artist = parts.length > 1 ? parts[0].trim() : 'Local Library';
          const title = parts.length > 1 ? parts.slice(1).join(' - ').trim() : cleanName;
          const [accent, secondary, style] = palettePairs[idx % palettePairs.length];
          const isFlacOrWav = ext === 'FLAC' || ext === 'WAV';

          return {
            id: `local-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
            title,
            artist,
            album: 'Local Audio Files',
            year: new Date().getFullYear(),
            durationSec,
            bpm: 120,
            musicalKey: 'Local',
            genre: 'Local Audio',
            moods: ['All'],
            source: 'local',
            codecLabel: isFlacOrWav ? `${ext} · Lossless Local` : `${ext} · Local Audio`,
            sampleRateHz: isFlacOrWav ? 96000 : 48000,
            bitDepth: isFlacOrWav ? 24 : 16,
            bitrateKbps: Math.max(128, Math.round((file.size * 8) / Math.max(1, durationSec) / 1000)),
            accentColor: accent,
            secondaryColor: secondary,
            artworkStyle: style,
            localObjectUrl: objectUrl,
            fileSizeBytes: file.size,
            lyrics: [],
          };
        }),
      );

      setBaseTracks((prev) => [...imported, ...prev]);
      showToast(`Imported ${imported.length} local track${imported.length > 1 ? 's' : ''}`);
      if (imported[0]) {
        playTrack(imported[0], [...imported, ...queueRef.current]);
      }
    },
    [playTrack, showToast],
  );

  const createPlaylist = useCallback(
    (name: string, description: string, tags: string[]): Playlist => {
      const colors: [string, string][] = [
        ['#22d3ee', '#3b82f6'],
        ['#f472b6', '#f97316'],
        ['#10b981', '#38bdf8'],
        ['#eab308', '#ef4444'],
      ];
      const [accent, secondary] = colors[Math.floor(Math.random() * colors.length)];
      const created: Playlist = {
        id: `pl-${Date.now()}`,
        name: name.trim() || 'Untitled Playlist',
        description: description.trim() || 'Custom Cyanide playlist',
        source: 'local',
        accentColor: accent,
        secondaryColor: secondary,
        tags: tags.length > 0 ? tags : ['Custom'],
        trackIds: [],
        createdAt: Date.now(),
      };
      setPlaylists((prev) => [created, ...prev]);
      showToast(`Created playlist "${created.name}"`);
      return created;
    },
    [showToast],
  );

  const duplicatePlaylist = useCallback(
    (playlistId: string) => {
      setPlaylists((prev) => {
        const src = prev.find((p) => p.id === playlistId);
        if (!src) return prev;
        const copy: Playlist = {
          ...src,
          id: `pl-copy-${Date.now()}`,
          externalId: undefined,
          name: `${src.name} (Copy)`,
          source: 'local',
          createdAt: Date.now(),
        };
        showToast(`Copied playlist "${src.name}"`);
        return [copy, ...prev];
      });
    },
    [showToast],
  );

  const deletePlaylist = useCallback(
    (playlistId: string) => {
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      showToast('Playlist deleted');
    },
    [showToast],
  );

  const addTrackToPlaylist = useCallback(
    (playlistId: string, trackId: string) => {
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId || pl.trackIds.includes(trackId)) return pl;
          return { ...pl, trackIds: [...pl.trackIds, trackId] };
        }),
      );
      showToast('Added track to playlist');
    },
    [showToast],
  );

  const removeTrackFromPlaylist = useCallback((playlistId: string, trackId: string) => {
    setPlaylists((prev) =>
      prev.map((pl) =>
        pl.id === playlistId ? { ...pl, trackIds: pl.trackIds.filter((id) => id !== trackId) } : pl,
      ),
    );
  }, []);

  const addSearchQuery = useCallback((query: string) => {
    const clean = query.trim();
    if (!clean) return;
    setSearchHistory((prev) => [clean, ...prev.filter((q) => q.toLowerCase() !== clean.toLowerCase())].slice(0, 12));
  }, []);

  const clearSearchHistory = useCallback(() => {
    setSearchHistory([]);
  }, []);

  const updateAudioLab = useCallback((patch: Partial<AudioLabSettings>) => {
    setAudioLab((prev) => ({ ...prev, ...patch }));
  }, []);

  const applyEqPreset = useCallback(
    (preset: EqPreset) => {
      setAudioLab((prev) => ({
        ...prev,
        eqEnabled: true,
        bypassed: false,
        activePresetId: preset.id,
        bandGainsDb: [...preset.gainsDb] as [number, number, number, number, number],
        preampDb: preset.preampDb,
      }));
      showToast(`EQ preset: ${preset.name}`);
    },
    [showToast],
  );

  const saveCustomEqPreset = useCallback(
    (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      const preset: EqPreset = {
        id: `custom-${Date.now()}`,
        name: clean,
        gainsDb: [...audioLab.bandGainsDb] as [number, number, number, number, number],
        preampDb: audioLab.preampDb,
        isCustom: true,
      };
      setAudioLab((prev) => ({
        ...prev,
        activePresetId: preset.id,
        customEqPresets: [...prev.customEqPresets, preset],
      }));
      showToast(`Saved EQ preset "${clean}"`);
    },
    [audioLab.bandGainsDb, audioLab.preampDb, showToast],
  );

  const deleteCustomEqPreset = useCallback((id: string) => {
    setAudioLab((prev) => ({
      ...prev,
      customEqPresets: prev.customEqPresets.filter((p) => p.id !== id),
    }));
  }, []);

  const applySoundProfile = useCallback(
    (profileId: string) => {
      const profile = SOUND_PROFILES.find((p) => p.id === profileId);
      if (!profile) return;
      const eqPreset = DEFAULT_EQ_PRESETS.find((e) => e.id === profile.eqPresetId) ?? DEFAULT_EQ_PRESETS[0];
      setAudioLab((prev) => ({
        ...prev,
        bypassed: false,
        eqEnabled: true,
        activePresetId: eqPreset.id,
        bandGainsDb: [...eqPreset.gainsDb] as [number, number, number, number, number],
        preampDb: eqPreset.preampDb,
        reverbEnabled: profile.reverbMix > 0,
        reverbMix: profile.reverbMix,
        spatialEnabled: profile.spatialWidth !== 1.0,
        spatialWidth: profile.spatialWidth,
        loudnessEnabled: profile.loudnessDb > 0,
        loudnessDb: profile.loudnessDb,
        eightDEnabled: profile.eightDEnabled,
      }));
      showToast(`Applied ${profile.name} profile`);
    },
    [showToast],
  );

  const resetAudioLab = useCallback(() => {
    setAudioLab(DEFAULT_AUDIO_LAB);
    showToast('Audio Lab reset to defaults');
  }, [showToast]);

  const updateAppearance = useCallback((patch: Partial<AppearanceSettings>) => {
    setAppearance((prev) => ({ ...prev, ...patch }));
  }, []);

  const exportBackupJson = useCallback(() => {
    return JSON.stringify(
      {
        version: '2.0.0',
        exportedAt: new Date().toISOString(),
        playlists,
        likedTrackIds,
        downloadedTrackIds,
        blockedArtists,
        history,
        scrobbles,
        audioLab,
        appearance,
      },
      null,
      2,
    );
  }, [playlists, likedTrackIds, downloadedTrackIds, blockedArtists, history, scrobbles, audioLab, appearance]);

  const importBackupJson = useCallback(
    (raw: string): boolean => {
      try {
        const parsed = JSON.parse(raw) as {
          playlists?: Playlist[];
          likedTrackIds?: string[];
          downloadedTrackIds?: string[];
          blockedArtists?: string[];
          history?: HistoryEntry[];
          scrobbles?: ScrobbleEntry[];
          audioLab?: Partial<AudioLabSettings>;
          appearance?: Partial<AppearanceSettings>;
        };
        if (Array.isArray(parsed.playlists)) setPlaylists(parsed.playlists);
        if (Array.isArray(parsed.likedTrackIds)) setLikedTrackIds(parsed.likedTrackIds);
        if (Array.isArray(parsed.downloadedTrackIds)) setDownloadedTrackIds(parsed.downloadedTrackIds);
        if (Array.isArray(parsed.blockedArtists)) setBlockedArtists(parsed.blockedArtists);
        if (Array.isArray(parsed.history)) setHistory(parsed.history);
        if (Array.isArray(parsed.scrobbles)) setScrobbles(parsed.scrobbles);
        if (parsed.audioLab) setAudioLab((prev) => ({ ...prev, ...parsed.audioLab }));
        if (parsed.appearance) setAppearance((prev) => ({ ...prev, ...parsed.appearance }));
        showToast('Cyanide backup restored');
        return true;
      } catch {
        showToast('Invalid backup file');
        return false;
      }
    },
    [showToast],
  );

  const exportCloudState = useCallback(() => {
    const referencedIds = new Set<string>(likedTrackIds);
    playlists.forEach((p) => p.trackIds.forEach((id) => referencedIds.add(id)));
    history.slice(0, 400).forEach((h) => referencedIds.add(h.trackId));
    const compactTracks = allTracks
      .filter((t) => referencedIds.has(t.id))
      .slice(0, 800)
      .map((t) => ({ ...t, lyrics: undefined, lrcLyrics: undefined }));
    return {
      v: 2,
      likedTrackIds,
      playlists,
      history: history.slice(0, 400),
      scrobbles: scrobbles.slice(0, 500),
      followedArtists: getFollowedArtistsSnapshot(),
      searchHistory: searchHistory.slice(0, 40),
      appearance,
      audioLab,
      tracks: compactTracks,
    };
  }, [likedTrackIds, playlists, history, scrobbles, searchHistory, appearance, audioLab, allTracks]);

  const importCloudState = useCallback(
    (snapshot: Record<string, unknown>, opts?: { preserveLocalPrefs?: boolean }) => {
      if (!snapshot || typeof snapshot !== 'object') return;
      if (Array.isArray(snapshot.tracks) && snapshot.tracks.length > 0) {
        registerLiveTracks(snapshot.tracks as Track[]);
      }
      if (Array.isArray(snapshot.likedTrackIds)) {
        const incoming = snapshot.likedTrackIds.filter((id): id is string => typeof id === 'string');
        setLikedTrackIds((prev) => Array.from(new Set([...prev, ...incoming])));
      }
      if (Array.isArray(snapshot.playlists)) {
        const incomingPls = snapshot.playlists as Playlist[];
        setPlaylists((prev) => {
          const byId = new Map(prev.map((p) => [p.id, p]));
          for (const pl of incomingPls) {
            if (pl?.id && !byId.has(pl.id)) byId.set(pl.id, pl);
          }
          return Array.from(byId.values());
        });
      }
      if (Array.isArray(snapshot.history)) {
        const incomingHist = snapshot.history as HistoryEntry[];
        setHistory((prev) => {
          const seen = new Set(prev.map((h) => `${h.trackId}:${h.playedAt}`));
          const merged = [...prev];
          for (const h of incomingHist) {
            if (!h?.trackId || !h?.playedAt) continue;
            const k = `${h.trackId}:${h.playedAt}`;
            if (!seen.has(k)) {
              seen.add(k);
              merged.push(h);
            }
          }
          return merged.sort((a, b) => b.playedAt - a.playedAt).slice(0, 500);
        });
      }
      if (Array.isArray(snapshot.scrobbles)) {
        const incomingScrobbles = snapshot.scrobbles as ScrobbleEntry[];
        setScrobbles((prev) => {
          const seen = new Set(prev.map((s) => s.id));
          const merged = [...prev];
          for (const s of incomingScrobbles) {
            if (!s?.id || !s?.trackId || !s?.scrobbledAt) continue;
            if (!seen.has(s.id)) {
              seen.add(s.id);
              merged.push(s);
            }
          }
          return merged.sort((a, b) => b.scrobbledAt - a.scrobbledAt).slice(0, 500);
        });
      }
      if (snapshot.followedArtists) {
        mergeFollowedArtists(snapshot.followedArtists);
      }
      if (Array.isArray(snapshot.searchHistory)) {
        const incomingSearch = snapshot.searchHistory.filter((q): q is string => typeof q === 'string');
        setSearchHistory((prev) => Array.from(new Set([...prev, ...incomingSearch])).slice(0, 40));
      }
      if (snapshot.appearance && typeof snapshot.appearance === 'object') {
        const hasLocalAppearance = opts?.preserveLocalPrefs && Boolean(window.localStorage.getItem(STORAGE_KEYS.APPEARANCE));
        if (!hasLocalAppearance) {
          setAppearance((prev) => ({ ...prev, ...(snapshot.appearance as Partial<AppearanceSettings>) }));
        }
      }
      if (snapshot.audioLab && typeof snapshot.audioLab === 'object') {
        const hasLocalAudioLab = opts?.preserveLocalPrefs && Boolean(window.localStorage.getItem(STORAGE_KEYS.AUDIOLAB));
        if (!hasLocalAudioLab) {
          setAudioLab((prev) => ({ ...prev, ...(snapshot.audioLab as Partial<AudioLabSettings>) }));
        }
      }
    },
    [registerLiveTracks],
  );

  // Local disk backup for desktop / Android so WebView origin resets or updates never lose user data
  const hasLocalBackend =
    typeof window !== 'undefined' &&
    (Boolean(window.yumaDesktop) || isNativeApp() || window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
  const localStateHydratedRef = useRef(false);

  useEffect(() => {
    if (!hasLocalBackend) {
      localStateHydratedRef.current = true;
      return;
    }
    let cancelled = false;
    fetch('/api/local/user-state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { state?: Record<string, unknown> | null } | null) => {
        if (cancelled) return;
        if (data?.state && typeof data.state === 'object') {
          importCloudState(data.state, { preserveLocalPrefs: true });
        }
        localStateHydratedRef.current = true;
      })
      .catch(() => {
        localStateHydratedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, [hasLocalBackend, importCloudState]);

  useEffect(() => {
    if (!hasLocalBackend || !localStateHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      const payload = exportCloudState();
      void fetch('/api/local/user-state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: payload }),
      }).catch(() => {});
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [hasLocalBackend, likedTrackIds, playlists, history, scrobbles, searchHistory, appearance, audioLab, exportCloudState]);

  useEffect(() => {
    nativeHandlersRef.current = {
      togglePlayPause,
      nextTrack,
      prevTrack,
      seekTo,
      stopPlayback,
      toggleCurrentLike: () => {
        const cur = queueRef.current[currentIndexRef.current];
        if (cur) toggleLike(cur.id);
      },
      cycleRepeat,
      isPlaying,
    };
  }, [togglePlayPause, nextTrack, prevTrack, seekTo, stopPlayback, toggleLike, cycleRepeat, isPlaying]);

  const resetAllData = useCallback(() => {
    Object.values(STORAGE_KEYS).forEach((k) => window.localStorage.removeItem(k));
    if (hasLocalBackend) {
      void fetch('/api/local/user-state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: {} }),
      }).catch(() => {});
    }
    setPlaylists(INITIAL_PLAYLISTS);
    setLikedTrackIds([]);
    setDownloadedTrackIds([]);
    setBlockedArtists([]);
    setHistory([]);
    setScrobbles([]);
    setSearchHistory(['Blinding Lights', 'Die With A Smile', 'Birds of a Feather']);
    setCustomLyricsMap({});
    setTrackLyricOffsets({});
    setAudioLab(DEFAULT_AUDIO_LAB);
    setAppearance(DEFAULT_APPEARANCE);
    setSetupCompleted(false);
    setQueue([]);
    setCurrentIndex(0);
    setIsPlaying(false);
    showToast('Local library restored to factory state');
  }, [hasLocalBackend, showToast]);

  // Auto-fetch duration-matched synced lyrics whenever the active track or its real YouTube duration updates
  useEffect(() => {
    if (!currentTrack) {
      setLyricsAutoStatus('idle');
      return;
    }
    const existingCount =
      (currentTrack.lyrics?.length ?? 0) > 0
        ? currentTrack.lyrics!.length
        : currentTrack.lrcLyrics
          ? parseLrc(currentTrack.lrcLyrics).length
          : 0;
    if (existingCount > 0) {
      setLyricsAutoStatus('synced');
      return;
    }
    const attemptedDur = autoLyricsAttemptedRef.current.get(currentTrack.id);
    if (attemptedDur !== undefined && Math.abs(attemptedDur - currentTrack.durationSec) <= 4) {
      setLyricsAutoStatus('not_found');
      return;
    }

    autoLyricsAttemptedRef.current.set(currentTrack.id, Math.round(currentTrack.durationSec));
    const controller = new AbortController();
    setLyricsAutoStatus('loading');

    const params = new URLSearchParams({
      title: currentTrack.title,
      artist: currentTrack.artist,
      durationSec: String(Math.round(currentTrack.durationSec)),
    });

    fetch(`/api/lyrics/auto?${params.toString()}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            found?: boolean;
            synced?: boolean;
            syncedLyrics?: string | null;
            plainLyrics?: string | null;
          } | null,
        ) => {
          if (controller.signal.aborted) return;
          if (data?.syncedLyrics) {
            const parsed = parseLrc(data.syncedLyrics);
            if (parsed.length > 0) {
              updateTrackLyrics(currentTrack.id, parsed);
              setLyricsAutoStatus('synced');
              return;
            }
          }
          if (data?.plainLyrics) {
            const rawLines = data.plainLyrics.split(/\r?\n/).filter((l) => l.trim().length > 0);
            const stepMs = Math.max(
              2400,
              Math.floor((currentTrack.durationSec * 1000) / Math.max(1, rawLines.length)),
            );
            updateTrackLyrics(
              currentTrack.id,
              rawLines.map((text, idx) => ({
                timeMs: idx * stepMs,
                endMs: (idx + 1) * stepMs - 100,
                text: text.trim(),
              })),
            );
            setLyricsAutoStatus('plain');
            return;
          }
          setLyricsAutoStatus('not_found');
        },
      )
      .catch(() => {
        if (!controller.signal.aborted) setLyricsAutoStatus('not_found');
      });

    return () => controller.abort();
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.durationSec, updateTrackLyrics]);

  const activeAccentColor = useMemo(() => {
    if (appearance.dynamicTheme && currentTrack) return currentTrack.accentColor;
    return '#22d3ee';
  }, [appearance.dynamicTheme, currentTrack]);

  const activeSecondaryColor = useMemo(() => {
    if (appearance.dynamicTheme && currentTrack) return currentTrack.secondaryColor;
    return '#38bdf8';
  }, [appearance.dynamicTheme, currentTrack]);

  useEffect(() => {
    document.documentElement.style.setProperty('--yuma-accent', activeAccentColor);
    document.documentElement.style.setProperty('--yuma-accent-2', activeSecondaryColor);
  }, [activeAccentColor, activeSecondaryColor]);

  const value: YumaContextValue = {
    activeTab,
    setActiveTab,
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    setupWizardOpen,
    setSetupWizardOpen,
    setupCompleted,
    markSetupCompleted,
    playerExpanded,
    setPlayerExpanded,
    playerSheetTab,
    setPlayerSheetTab,
    lyricsPanelOpen,
    setLyricsPanelOpen,
    toggleLyricsPanel,
    lyricsAutoStatus,
    effectiveLyricsOffsetMs,
    setCurrentTrackLyricsOffset,
    nudgeCurrentTrackLyricsOffset,
    snapLyricLineToNow,
    recapOpen,
    setRecapOpen,
    aodMode,
    setAodMode,
    miniWindowMode,
    setMiniWindowMode,
    quickSearchOpen,
    setQuickSearchOpen,
    connectedAccounts,
    refreshConnectedAccounts,
    disconnectAccount,
    syncPlaylistsFromProvider,
    importPlaylistFromUrl,
    discordStatus,
    allTracks,
    tracks,
    liveTrendingTracks,
    trendingLoading,
    playlists,
    likedTrackIds,
    downloadedTrackIds,
    blockedArtists,
    history,
    scrobbles,
    searchHistory,
    integrationsStatus,
    registerLiveTracks,
    scrobbleTrack,
    clearScrobbles,
    exportScrobblesCsv,
    addLocalFiles,
    toggleLike,
    toggleDownload,
    blockArtist,
    unblockArtist,
    updateTrackLyrics,
    createPlaylist,
    duplicatePlaylist,
    deletePlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    addSearchQuery,
    clearSearchHistory,
    queue: syncedQueue,
    currentIndex,
    currentTrack,
    isPlaying,
    isActuallyPlaying,
    positionSec,
    volume,
    muted,
    shuffle,
    repeatMode,
    sleepTimerEndsAt,
    externalSeekRequest,
    syncExternalPosition,
    syncExternalDuration,
    syncExternalPlaying,
    handleExternalTrackEnded,
    handleExternalPlaybackError,
    playTrack,
    playQueue,
    playTrackWithRadio,
    togglePlayPause,
    stopPlayback,
    nextTrack,
    prevTrack,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    playNextInQueue,
    addToQueueEnd,
    removeFromQueue,
    moveQueueItem,
    clearQueue,
    setSleepTimerMinutes,
    audioLab,
    updateAudioLab,
    applyEqPreset,
    saveCustomEqPreset,
    deleteCustomEqPreset,
    applySoundProfile,
    resetAudioLab,
    appearance,
    updateAppearance,
    activeAccentColor,
    activeSecondaryColor,
    toastMessage,
    showToast,
    exportBackupJson,
    importBackupJson,
    resetAllData,
    exportCloudState,
    importCloudState,
  };

  return <YumaContext.Provider value={value}>{children}</YumaContext.Provider>;
};

export function useYuma(): YumaContextValue {
  const ctx = useContext(YumaContext);
  if (!ctx) throw new Error('useYuma must be used inside YumaProvider');
  return ctx;
}
