import { createSilentWavUrl } from '../utils/silentAudio';
import { sanitizeAlbumName } from '../utils/albumSanitizer';
import { isNativeApp, LOCAL_SERVER, setNativeMediaHandlers, stopNativeMediaSession, updateNativeMediaSession, consumePendingNativeProviderOAuth, waitForLocalServer } from '../platform/native';
import { compactTrackForCloud, mergeCloudPlaylists } from '../utils/cloudSync';
import {
  cacheTrackAudio,
  getCachedTrackBlobUrl,
  hasCachedTrackAudio,
  isOfflineCacheSupported,
  listCachedTrackIds,
  removeCachedTrackAudio,
} from '../storage/offlineCache';
import { formatBytes } from '../utils/format';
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
import { extractArtworkPalette, getCachedArtworkPalette, type ArtworkPalette } from '../utils/artworkPalette';
import { detectAudioCapabilities } from '../audio/audioCapabilities';
import { shouldPrepareNextTrack } from '../audio/transitionScheduler';
import { isSupportedAudioFile, parseAudioMetadata } from '../audio/audioMetadata';
import type {
  AudioCapabilities,
  DownloadTaskState,
  LocalFolderEntry,
  LosslessProviderId,
  LosslessProviderStatus,
  PlaybackEngineKind,
  ResolvedAudioQuality,
} from '../types/music';

export interface LyricsCandidateOption {
  id: string;
  provider: string;
  synced: boolean;
  wordTimed?: boolean;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  durationSec?: number;
}

interface AutoLyricsResponse {
  found?: boolean;
  synced?: boolean;
  wordTimed?: boolean;
  provider?: string;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  durationSec?: number;
  candidates?: LyricsCandidateOption[];
}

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
  loudnessTargetLufs: -14,
  eightDEnabled: false,
  eightDSpeedHz: 0.18,
  tempo: 1.0,
  pitchSemitones: 0,
  preservePitch: true,
  qualityTier: 'cd_lossless',
  autoLosslessMatch: true,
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
  lastfmScrobbleEnabled: true,
  discordRpcEnabled: true,
  discordPresenceEnabled: true,
  discordStatusDisplay: 'artist',
  discordActivityLayout: 'artist_first',
  discordShowAlbum: true,
  discordShowTimestamps: true,
  discordShowButton: true,
  lowDataMode: false,
};

const DEFAULT_INTEGRATIONS: IntegrationsStatus = {
  gemini: false,
  spotify: false,
  audd: false,
  lastfm: false,
  discord: false,
  listenbrainz: false,
  googleOAuth: false,
  spotifyOAuth: false,
  yumaScrobbler: true,
  trackInsights: true,
  lrclib: true,
  sponsorblock: true,
  musicTogether: true,
  directAudioProxy: false,
  localLibrary: false,
  losslessEngine: false,
  serverDownloads: false,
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
  lyricsCandidates: LyricsCandidateOption[];
  activeLyricsProvider: string | null;
  selectLyricsCandidate: (index: number) => void;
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
    lastfm: ConnectedAccountProfile | null;
  };
  refreshConnectedAccounts: () => Promise<{
    google: ConnectedAccountProfile | null;
    spotify: ConnectedAccountProfile | null;
    lastfm: ConnectedAccountProfile | null;
  } | null>;
  disconnectAccount: (provider: 'google' | 'spotify' | 'lastfm') => Promise<void>;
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
  downloadingTrackIds: string[];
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
  localFolders: LocalFolderEntry[];
  localScanning: boolean;
  importLocalFolders: (manualPaths?: string[]) => Promise<void>;
  importDesktopLocalFiles: () => Promise<void>;
  rescanLocalFolders: () => Promise<void>;
  removeLocalFolder: (folderId: string) => Promise<void>;
  losslessProviders: LosslessProviderStatus[];
  refreshLosslessProviders: () => Promise<void>;
  configureLosslessProvider: (
    id: LosslessProviderId,
    payload: Record<string, unknown>,
  ) => Promise<{ ok: boolean; error?: string }>;
  reorderLosslessProviders: (order: LosslessProviderId[]) => Promise<void>;
  testLosslessProvider: (id: LosslessProviderId) => Promise<{ ok: boolean; message: string }>;
  clearLosslessProviderCredentials: (id: LosslessProviderId) => Promise<void>;
  downloadTasks: DownloadTaskState[];
  downloadDir: string;
  cancelDownload: (trackId: string) => Promise<void>;
  retryDownload: (trackId: string) => Promise<void>;
  selectDownloadDir: (manualDir?: string) => Promise<void>;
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
  sleepTimerEndOfTrack: boolean;
  upcomingTrack: Track | null;
  activePlaybackEngine: PlaybackEngineKind;
  audioCapabilities: AudioCapabilities;
  reportActiveAudioEngine: (engine: PlaybackEngineKind, loudnessDb?: number | null) => void;
  reportTabCaptureActive: (active: boolean) => void;
  adoptPreloadedNextTrack: (nextTrackId: string) => boolean;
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
  setSleepTimerEndOfTrack: (enabled: boolean) => void;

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
  const [lyricsCandidates, setLyricsCandidates] = useState<LyricsCandidateOption[]>([]);
  const [activeLyricsProvider, setActiveLyricsProvider] = useState<string | null>(null);
  const autoLyricsAttemptedRef = useRef<Map<string, number>>(new Map());
  const lyricsCandidatesByTrackRef = useRef<Map<string, { candidates: LyricsCandidateOption[]; activeProvider: string | null }>>(
    new Map(),
  );
  const preloadedLyricsRef = useRef<Map<string, { data: AutoLyricsResponse; durationSec: number }>>(new Map());
  const prefetchedVideoIdsRef = useRef<Set<string>>(new Set());
  const ytRetryCountRef = useRef<Map<string, number>>(new Map());
  const [recapOpen, setRecapOpen] = useState(false);
  const [aodMode, setAodMode] = useState(false);
  const [miniWindowMode, setMiniWindowMode] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);

  const [connectedAccounts, setConnectedAccounts] = useState<{
    google: ConnectedAccountProfile | null;
    spotify: ConnectedAccountProfile | null;
    lastfm: ConnectedAccountProfile | null;
  }>({ google: null, spotify: null, lastfm: null });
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
  const [downloadingTrackIds, setDownloadingTrackIds] = useState<string[]>([]);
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
  const [localFolders, setLocalFolders] = useState<LocalFolderEntry[]>([]);
  const [localScanning, setLocalScanning] = useState<boolean>(false);
  const [losslessProviders, setLosslessProviders] = useState<LosslessProviderStatus[]>([]);
  const [downloadTasks, setDownloadTasks] = useState<DownloadTaskState[]>([]);
  const [downloadDir, setDownloadDir] = useState<string>('');
  const downloadTasksRef = useRef<DownloadTaskState[]>([]);
  downloadTasksRef.current = downloadTasks;
  const losslessProvidersRef = useRef<LosslessProviderStatus[]>([]);
  losslessProvidersRef.current = losslessProviders;
  const audioLabRef = useRef<AudioLabSettings>(DEFAULT_AUDIO_LAB);

  const [audioLab, setAudioLab] = useState<AudioLabSettings>(() => ({
    ...DEFAULT_AUDIO_LAB,
    ...readStorage<Partial<AudioLabSettings>>(STORAGE_KEYS.AUDIOLAB, {}),
  }));
  audioLabRef.current = audioLab;
  const appearanceRef = useRef<AppearanceSettings>(DEFAULT_APPEARANCE);
  const [appearance, setAppearance] = useState<AppearanceSettings>(() => ({
    ...DEFAULT_APPEARANCE,
    ...readStorage<Partial<AppearanceSettings>>(STORAGE_KEYS.APPEARANCE, {}),
  }));
  appearanceRef.current = appearance;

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
  const [sleepTimerEndOfTrack, setSleepTimerEndOfTrackState] = useState<boolean>(false);
  const [activePlaybackEngine, setActivePlaybackEngine] = useState<PlaybackEngineKind>('idle');
  const [currentTrackLoudnessDb, setCurrentTrackLoudnessDb] = useState<number | null>(null);
  const [tabCaptureActive, setTabCaptureActive] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const toastTimeoutRef = useRef<number | null>(null);
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const repeatRef = useRef(repeatMode);
  const shuffleRef = useRef(shuffle);
  const positionSecRef = useRef(positionSec);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const sleepTimerEndOfTrackRef = useRef(sleepTimerEndOfTrack);
  sleepTimerEndOfTrackRef.current = sleepTimerEndOfTrack;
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
  const upcomingTrack = useMemo(() => {
    if (!currentTrack || repeatMode === 'one' || sleepTimerEndOfTrack) return null;
    if (currentIndex + 1 < syncedQueue.length) return syncedQueue[currentIndex + 1];
    if (repeatMode === 'all' && syncedQueue.length > 1) return syncedQueue[0];
    return null;
  }, [currentTrack, currentIndex, syncedQueue, repeatMode, sleepTimerEndOfTrack]);

  const isActuallyPlaying = Boolean(
    isPlaying && (currentTrack?.youtubeVideoId ? externalDeckPlaying : true),
  );

  const reportActiveAudioEngine = useCallback((engine: PlaybackEngineKind, loudnessDb?: number | null) => {
    setActivePlaybackEngine(engine);
    if (loudnessDb !== undefined) {
      setCurrentTrackLoudnessDb(loudnessDb);
    }
  }, []);

  const reportTabCaptureActive = useCallback((active: boolean) => {
    setTabCaptureActive(active);
  }, []);

  const detectedPlatform = useMemo<'windows' | 'mac' | 'android' | 'web'>(() => {
    if (isNativeApp()) return 'android';
    const desktopPlat = typeof window !== 'undefined' ? window.yumaDesktop?.platform : undefined;
    if (desktopPlat === 'win32' || desktopPlat === 'windows') return 'windows';
    if (desktopPlat === 'darwin' || desktopPlat === 'mac') return 'mac';
    if (typeof navigator !== 'undefined' && /macintosh|mac os x/i.test(navigator.userAgent)) return 'mac';
    return 'web';
  }, []);

  const audioCapabilities = useMemo(
    () =>
      detectAudioCapabilities({
        platform: detectedPlatform,
        engine: activePlaybackEngine,
        source: currentTrack?.source ?? 'none',
        preservePitch: audioLab.preservePitch !== false,
        tabCaptureActive,
        hasTrackLoudnessMetadata: currentTrackLoudnessDb !== null,
      }),
    [detectedPlatform, activePlaybackEngine, currentTrack?.source, audioLab.preservePitch, tabCaptureActive, currentTrackLoudnessDb],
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
        lastfm?: ConnectedAccountProfile;
      };
      const next = {
        google: data.google?.connected ? data.google : null,
        spotify: data.spotify?.connected ? data.spotify : null,
        lastfm: data.lastfm?.connected ? data.lastfm : null,
      };
      setConnectedAccounts(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  const disconnectAccount = useCallback(
    async (provider: 'google' | 'spotify' | 'lastfm') => {
      try {
        await fetch(`/api/auth/${provider}/logout`, { method: 'POST' });
        await refreshConnectedAccounts();
        window.dispatchEvent(new CustomEvent('cyanide:linked-account-changed', { detail: { provider, action: 'disconnected' } }));
        const label = provider === 'google' ? 'Google / YouTube' : provider === 'spotify' ? 'Spotify' : 'Last.fm';
        showToast(`Disconnected ${label}`);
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
        window.dispatchEvent(new Event('cyanide:library-updated'));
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

    // Reconcile persisted offline track IDs with actual bytes stored in Cache Storage / IndexedDB
    if (isOfflineCacheSupported()) {
      void listCachedTrackIds().then((actualIds) => {
        const actualSet = new Set(actualIds);
        setDownloadedTrackIds((prev) => {
          const valid = prev.filter((id) => actualSet.has(id));
          for (const id of actualIds) {
            if (!valid.includes(id)) valid.push(id);
          }
          if (valid.length === prev.length && valid.every((v, i) => v === prev[i])) return prev;
          return valid;
        });
      });
    }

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

      const lastfmManual = mode === 'manual' && Boolean(connectedAccounts.lastfm?.connected) && appearance.lastfmScrobbleEnabled !== false;
      if (lastfmManual) {
        void fetch('/api/lastfm/scrobble', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artist: track.artist,
            track: track.title,
            album: track.album,
            durationSec: track.durationSec,
            timestamp: Math.floor(Date.now() / 1000),
          }),
        }).catch(() => {});
      }

      if (mode === 'manual') {
        const targets = [
          'Cyanide',
          ...(integrationsStatus.listenbrainz ? ['ListenBrainz'] : []),
          ...(lastfmManual ? ['Last.fm'] : []),
        ];
        showToast(`Scrobbled "${track.title}" to ${targets.join(' & ')}`);
      }
    },
    [integrationsStatus.listenbrainz, connectedAccounts.lastfm?.connected, appearance.lastfmScrobbleEnabled, showToast],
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

  const offlineBlobUrlRef = useRef<string | null>(null);

  const startTrackAt = useCallback(
    (targetQueue: Track[], idx: number, triggerCrossmix: boolean) => {
      const target = targetQueue[idx];
      if (!target) return;
      // Server download takes priority when available so offline playback works without internet
      const offlineDone = downloadTasksRef.current.find(
        (d) => d.trackId === target.id && d.status === 'completed',
      );
      if (offlineDone && integrationsStatus.serverDownloads) {
        const offlineStream = `/api/downloads/stream/${encodeURIComponent(target.id)}`;
        target.localObjectUrl = offlineStream;
        target.downloadedIsLossless = offlineDone.isLossless;
        target.isLossless = offlineDone.isLossless;
        target.codecLabel = offlineDone.codecLabel || target.codecLabel;
        target.sampleRateHz = offlineDone.sampleRateHz || target.sampleRateHz;
        target.bitDepth = offlineDone.bitDepth || target.bitDepth;
      }

      if (offlineBlobUrlRef.current) {
        URL.revokeObjectURL(offlineBlobUrlRef.current);
        offlineBlobUrlRef.current = null;
      }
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

      const isAndroidNativeFileOrStream =
        isNativeApp() &&
        Boolean(
          target.safUri ||
            target.localObjectUrl?.startsWith('/api/local/') ||
            target.localObjectUrl?.startsWith('/api/downloads/') ||
            target.localObjectUrl?.startsWith('/api/lossless/'),
        );

      audioEngine.applySettings(audioLab);
      if (isAndroidNativeFileOrStream) {
        // Android NativeAudioService handles SAF content://, server local FLACs, downloads, and lossless streams directly
        audioEngine.pause();
        setActivePlaybackEngine('android_native');
        setCurrentTrackLoudnessDb(null);
      } else {
        audioEngine.loadAndPlay(target, triggerCrossmix, false);
        if (!target.youtubeVideoId || target.localObjectUrl) {
          setActivePlaybackEngine('web_audio_dual_deck');
          setCurrentTrackLoudnessDb(null);
        }
      }
      recordHistory(target);
      if (!target.localObjectUrl && !target.safUri && !target.synthSpec) {
        try {
          window.localStorage.setItem(STORAGE_KEYS.LAST_PLAYED, JSON.stringify({ ...target, lyrics: [] }));
        } catch {
          // ignore quota
        }
      }

      if (!target.localObjectUrl && !target.safUri && !target.synthSpec) {
        const tokenSnapshot = playbackTokenRef.current;
        const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
        if (!online) {
          void hasCachedTrackAudio(target.id).then(async (cached) => {
            if (!cached || playbackTokenRef.current !== tokenSnapshot) return;
            const blobUrl = await getCachedTrackBlobUrl(target.id);
            if (!blobUrl || playbackTokenRef.current !== tokenSnapshot) {
              if (blobUrl) URL.revokeObjectURL(blobUrl);
              return;
            }
            offlineBlobUrlRef.current = blobUrl;
            const offlineTrack: Track = { ...target, localObjectUrl: blobUrl, youtubeVideoId: undefined };
            setQueue((prev) => prev.map((t) => (t.id === target.id ? offlineTrack : t)));
            audioEngine.loadAndPlay(offlineTrack, triggerCrossmix, false);
          });
          return;
        }

        // Smart Lossless Matching when enabled with an authorized provider & lossless tier selected
        const isAndroidLowData = isNativeApp() && Boolean(appearanceRef.current.lowDataMode);
        const tier = audioLabRef.current.qualityTier || 'cd_lossless';
        const wantsLossless = tier === 'cd_lossless' || tier === 'hi_res' || tier === 'max';
        const hasEnabledLossless = losslessProvidersRef.current.some((p) => p.enabled && p.configured);
        if (
          !isAndroidLowData &&
          integrationsStatus.losslessEngine &&
          audioLabRef.current.autoLosslessMatch !== false &&
          wantsLossless &&
          hasEnabledLossless
        ) {
          void fetch('/api/lossless/resolve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: target.title,
              artist: target.artist,
              album: target.album,
              durationSec: target.durationSec,
              isrc: target.isrc,
              qualityTier: tier,
            }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((resolved: ResolvedAudioQuality | null) => {
              if (!resolved || playbackTokenRef.current !== tokenSnapshot) return;
              if (resolved.matched && resolved.proxyUrl) {
                const rateKhz = (resolved.sampleRateHz / 1000).toFixed(resolved.sampleRateHz % 1000 === 0 ? 0 : 1);
                const patchLossless = (t: Track): Track =>
                  t.id === target.id
                    ? {
                        ...t,
                        localObjectUrl: resolved.proxyUrl,
                        codecLabel: resolved.isLossless
                          ? `${resolved.codec} · ${resolved.bitDepth}-bit / ${rateKhz} kHz`
                          : `${resolved.codec} · ${resolved.bitrateKbps} kbps`,
                        sampleRateHz: resolved.sampleRateHz,
                        bitDepth: resolved.bitDepth,
                        channels: resolved.channels,
                        bitrateKbps: resolved.bitrateKbps,
                        isLossless: resolved.isLossless,
                        losslessProvider: resolved.provider,
                        losslessMatchScore: resolved.matchScore,
                        fallbackReason: resolved.downgradeNote,
                        artworkUrl: t.artworkUrl || resolved.coverArtUrl,
                      }
                    : t;
                setQueue((prev) => prev.map(patchLossless));
                setBaseTracks((prev) => prev.map(patchLossless));
                if (!isNativeApp()) {
                  const updatedTrack = patchLossless(target);
                  audioEngine.loadDirectStreamOnActiveDeck(updatedTrack, resolved.proxyUrl, { autoPlay: true });
                  setActivePlaybackEngine('web_audio_dual_deck');
                }
                return;
              }
              if (resolved.fallbackReason) {
                setQueue((prev) =>
                  prev.map((t) => (t.id === target.id ? { ...t, fallbackReason: resolved.fallbackReason } : t)),
                );
              }
            })
            .catch(() => {});
        }

        if (!target.youtubeVideoId) {
          void resolveSpotifyToYouTubeIfNeeded(target);
        }
      }
    },
    [audioLab, integrationsStatus.losslessEngine, integrationsStatus.serverDownloads, recordHistory, resolveSpotifyToYouTubeIfNeeded],
  );

  const seekTo = useCallback(
    (sec: number, opts?: { autoPlay?: boolean }) => {
      const active = queueRef.current[currentIndexRef.current];
      const maxDur = active?.durationSec && active.durationSec > 0 ? active.durationSec : 3600;
      const clamped = Math.max(0, Math.min(maxDur, sec));
      setPositionSec(clamped);
      positionSecRef.current = clamped;
      if (active?.youtubeVideoId && !active.localObjectUrl && !active.safUri && !audioEngine.isDirectProxyActive()) {
        seekSeqRef.current += 1;
        setExternalSeekRequest({ sec: clamped, seq: seekSeqRef.current, autoPlay: opts?.autoPlay });
      } else if (
        isNativeApp() &&
        (active?.safUri ||
          active?.localObjectUrl?.startsWith('/api/local/') ||
          active?.localObjectUrl?.startsWith('/api/downloads/') ||
          active?.localObjectUrl?.startsWith('/api/lossless/'))
      ) {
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
    const isAndroidManaged =
      isNativeApp() &&
      Boolean(
        currentTrack.safUri ||
          currentTrack.localObjectUrl?.startsWith('/api/local/') ||
          currentTrack.localObjectUrl?.startsWith('/api/downloads/') ||
          currentTrack.localObjectUrl?.startsWith('/api/lossless/') ||
          currentTrack.youtubeVideoId,
      );
    if (isAndroidManaged || (currentTrack.youtubeVideoId && !currentTrack.localObjectUrl && !audioEngine.isDirectProxyActive())) {
      hasLoadedEngineRef.current = true;
      audioEngine.pause();
      if (isPlaying && isNativeApp()) {
        (window as unknown as { CyanideAndroid?: { pauseNativeAudio?: () => void } }).CyanideAndroid?.pauseNativeAudio?.();
      }
      setIsPlaying((prev) => !prev);
      return;
    }
    if (!hasLoadedEngineRef.current) {
      if (currentTrack.youtubeVideoId) {
        hasLoadedEngineRef.current = true;
        setIsPlaying(true);
        return;
      }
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
    audioEngine.clearNextDeck();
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
      // Actual YouTube audio duration differs noticeably from metadata; re-fetch duration-matched lyrics.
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
    if (sleepTimerEndOfTrackRef.current) {
      sleepTimerEndOfTrackRef.current = false;
      setSleepTimerEndOfTrackState(false);
      audioEngine.pause();
      setIsPlaying(false);
      setExternalDeckPlaying(false);
      showToast('Sleep timer paused at end of track');
      return;
    }
    console.debug('[CyanidePlayback] track-ended -> advance', { token: playbackTokenRef.current });
    advanceTrack('ended');
  }, [advanceTrack, showToast]);

  const adoptPreloadedNextTrack = useCallback(
    (nextTrackId: string): boolean => {
      const q = queueRef.current;
      const cur = currentIndexRef.current;
      if (q.length === 0) return false;
      const nextIdx = cur + 1 < q.length ? cur + 1 : (repeatRef.current === 'all' && q.length > 1 ? 0 : -1);
      if (nextIdx < 0) return false;
      const target = q[nextIdx];
      if (!target || target.id !== nextTrackId) return false;

      hasLoadedEngineRef.current = true;
      playbackTokenRef.current += 1;
      completionGuardRef.current.begin(playbackTokenRef.current);
      ytRetryCountRef.current.delete(target.id);
      failedYtIdsRef.current.delete(target.id);
      currentIndexRef.current = nextIdx;
      setCurrentIndex(nextIdx);
      setPositionSec(0);
      positionSecRef.current = 0;
      setIsPlaying(true);
      setExternalDeckPlaying(true);
      recordHistory(target);
      if (!target.localObjectUrl && !target.synthSpec) {
        try {
          window.localStorage.setItem(STORAGE_KEYS.LAST_PLAYED, JSON.stringify({ ...target, lyrics: [] }));
        } catch {
          // ignore
        }
      }
      return true;
    },
    [recordHistory],
  );

  useEffect(() => {
    audioEngine.setPlaybackPolicy({ repeatMode, sleepEndOfTrack: sleepTimerEndOfTrack });
  }, [repeatMode, sleepTimerEndOfTrack]);

  // Preload upcoming local track on standby Web Audio deck cleanly
  useEffect(() => {
    if (!currentTrack || !upcomingTrack?.localObjectUrl) return;
    if (
      shouldPrepareNextTrack({
        positionSec,
        durationSec: currentTrack.durationSec,
        hasNextTrack: true,
        alreadyPrepared: audioEngine.getPreparedNextTrackId() === upcomingTrack.id,
        repeatMode,
        sleepTimerEndOfTrack,
      })
    ) {
      audioEngine.prepareNextDeck(upcomingTrack, upcomingTrack.localObjectUrl, null);
    }
  }, [currentTrack, upcomingTrack, positionSec, repeatMode, sleepTimerEndOfTrack]);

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
          preSleepVolumeRef.current = volumeRef.current;
        }
        const faded = Math.max(0.02, preSleepVolumeRef.current * (remainingMs / 3000));
        setVolumeState(faded);
        audioEngine.setVolume(faded);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [sleepTimerEndsAt, showToast]);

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

  useEffect(() => {
    audioEngine.setCallbacks({
      onTimeUpdate: (pos) => {
        positionSecRef.current = pos;
        setPositionSec(pos);
      },
      onDurationChange: (dur) => syncExternalDuration(dur),
      onPlayingChange: (playing) => {
        if (audioEngine.isDirectProxyActive()) {
          setExternalDeckPlaying(playing);
        }
      },
      onEnded: () => handleExternalTrackEnded(),
      onError: (failedTrack, streamUrl) => {
        if (streamUrl?.includes('/api/youtube/audio-proxy/') || audioEngine.isDirectProxyActive()) {
          audioEngine.stopDirectProxy();
          if (failedTrack.youtubeVideoId) {
            window.dispatchEvent(
              new CustomEvent('cyanide:direct-proxy-error', {
                detail: { videoId: failedTrack.youtubeVideoId, trackId: failedTrack.id },
              }),
            );
            return;
          }
        }
        if (failedTrack.youtubeVideoId) {
          handleExternalPlaybackError(failedTrack.youtubeVideoId);
        }
      },
      onDeckTransitioned: (nextTrack) => {
        if (!adoptPreloadedNextTrack(nextTrack.id)) {
          handleExternalTrackEnded();
        }
      },
    });
  }, [handleExternalTrackEnded, syncExternalDuration, handleExternalPlaybackError, adoptPreloadedNextTrack]);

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
        playbackRate: Math.max(0.5, Math.min(2.0, audioLab.tempo || 1)),
      });
    } catch {
      // ignore invalid state during track changes
    }
  }, [currentTrack, positionWholeSec, audioLab.tempo]);

  // Desktop: resize the real window when entering / leaving the mini player
  useEffect(() => {
    window.yumaDesktop?.setMiniMode?.(miniWindowMode);
  }, [miniWindowMode]);

  // Android: single authoritative notification + lock screen controls (stops cleanly when queue cleared)
  const [nativeSessionResyncTick, setNativeSessionResyncTick] = useState(0);
  useEffect(() => {
    if (!isNativeApp()) return;
    const onResync = () => setNativeSessionResyncTick((t) => t + 1);
    window.addEventListener('cyanide:native-session-resync', onResync);
    return () => window.removeEventListener('cyanide:native-session-resync', onResync);
  }, []);

  useEffect(() => {
    if (!isNativeApp()) return;
    if (!currentTrack) {
      void stopNativeMediaSession();
      return;
    }
    const playlistNames = playlists.map((p) => p.name);
    void updateNativeMediaSession({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: sanitizeAlbumName(currentTrack.album, playlistNames),
      artworkUrl: currentTrack.artworkUrl,
      playing: isPlaying,
      positionSec: positionSecRef.current,
      durationSec: currentTrack.durationSec,
      liked: likedTrackIds.includes(currentTrack.id),
      repeatMode,
    });
  }, [currentTrack, isPlaying, activePlaybackEngine, nativeSessionResyncTick, externalSeekRequest?.seq, likedTrackIds, repeatMode, playlists]);

  const albumResolvedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!currentTrack || !currentTrack.youtubeVideoId) return;
    const plNames = playlists.map((p) => p.name);
    if (sanitizeAlbumName(currentTrack.album, plNames)) return;
    if (albumResolvedRef.current.has(currentTrack.id)) return;
    albumResolvedRef.current.add(currentTrack.id);

    let cancelled = false;
    const q = `${currentTrack.title} ${currentTrack.artist}`.trim();
    if (!q) return;
    void fetch(`/api/catalog/search?q=${encodeURIComponent(q)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            tracks?: Array<{ youtubeVideoId?: string; title?: string; artist?: string; album?: string }>;
          } | null,
        ) => {
          if (cancelled || !data?.tracks?.length) return;
          const vid = currentTrack.youtubeVideoId;
          const exactTitle = currentTrack.title.trim().toLowerCase();
          const match =
            data.tracks.find((t) => t.youtubeVideoId && t.youtubeVideoId === vid && sanitizeAlbumName(t.album, plNames)) ||
            data.tracks.find((t) => t.title?.trim().toLowerCase() === exactTitle && sanitizeAlbumName(t.album, plNames));
          const realAlbum = sanitizeAlbumName(match?.album, plNames);
          if (!realAlbum) return;
          const patch = (t: Track): Track => (t.id === currentTrack.id ? { ...t, album: realAlbum } : t);
          setQueue((prev) => prev.map(patch));
          setBaseTracks((prev) => prev.map(patch));
        },
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.youtubeVideoId, currentTrack?.album, currentTrack?.title, currentTrack?.artist, playlists]);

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
      setSleepTimerEndOfTrackState(false);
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

  const setSleepTimerEndOfTrack = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        setSleepTimerEndsAt(null);
        setSleepTimerEndOfTrackState(true);
        showToast('Sleep timer: will pause after current track');
      } else {
        setSleepTimerEndOfTrackState(false);
        showToast('Sleep timer cancelled');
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

  const applyDownloadState = useCallback((data: { downloadDir?: string; tasks?: DownloadTaskState[] } | null) => {
    if (!data) return;
    if (typeof data.downloadDir === 'string') setDownloadDir(data.downloadDir);
    if (Array.isArray(data.tasks)) {
      setDownloadTasks(data.tasks);
      const completedIds = data.tasks.filter((t) => t.status === 'completed').map((t) => t.trackId);
      setDownloadedTrackIds((prev) => {
        const merged = new Set([...completedIds, ...prev.filter((id) => !data.tasks!.some((t) => t.trackId === id && t.status !== 'completed'))]);
        return Array.from(merged);
      });
    }
  }, []);

  const mergeServerLocalTracks = useCallback((scannedTracks: Track[], folders: LocalFolderEntry[]) => {
    setLocalFolders((prev) => {
      const safOnly = prev.filter((f) => f.platform === 'android_saf');
      return [...folders, ...safOnly];
    });
    setBaseTracks((prev) => {
      const nonServerLocal = prev.filter((t) => !(t.source === 'local' && t.localFilePath));
      const scannedMap = new Map(scannedTracks.map((t) => [t.id, t]));
      return [...scannedTracks, ...nonServerLocal.filter((t) => !scannedMap.has(t.id))];
    });
  }, []);

  const scanAndroidSafFolders = useCallback(async () => {
    if (!isNativeApp()) return;
    const bridge = (window as unknown as {
      CyanideAndroid?: {
        scanSafFolders?: () => string;
        readSafHeaderBase64?: (uri: string, maxBytes: number) => string;
      };
    }).CyanideAndroid;
    if (!bridge?.scanSafFolders) return;

    setLocalScanning(true);
    try {
      const parsed = JSON.parse(bridge.scanSafFolders() || '{}') as {
        folders?: { uri: string; name: string; addedAt?: number; available?: boolean }[];
        files?: { folderUri: string; uri: string; name: string; mimeType?: string; size?: number }[];
      };
      const files = Array.isArray(parsed.files) ? parsed.files : [];
      const seenFingerprints = new Set<string>();
      const countByFolder = new Map<string, number>();
      const importedSaf: Track[] = [];

      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        let metaBytes = new Uint8Array(0);
        try {
          const b64 = bridge.readSafHeaderBase64?.(f.uri, 262144) || '';
          if (b64) {
            const bin = atob(b64);
            metaBytes = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j += 1) metaBytes[j] = bin.charCodeAt(j);
          }
        } catch {
          // fallback to filename metadata
        }
        const meta = parseAudioMetadata(metaBytes, f.name, f.size || metaBytes.length);
        const fingerprint = `${f.size || 0}:${(meta.title || f.name).toLowerCase()}:${(meta.artist || '').toLowerCase()}`;
        if (seenFingerprints.has(fingerprint)) continue;
        seenFingerprints.add(fingerprint);
        countByFolder.set(f.folderUri, (countByFolder.get(f.folderUri) || 0) + 1);

        importedSaf.push({
          id: `saf-${btoa(unescape(encodeURIComponent(f.uri))).replace(/[^a-zA-Z0-9]/g, '').slice(-16)}`,
          title: meta.title || f.name.replace(/\.[^.]+$/, ''),
          artist: meta.artist || 'Device Music',
          album: meta.album || 'Device Folder',
          year: meta.year || new Date().getFullYear(),
          durationSec: Math.max(1, meta.durationSec || 180),
          bpm: 120,
          musicalKey: meta.isLossless ? 'Lossless' : 'Local',
          genre: meta.genre || 'Local Audio',
          moods: ['All'],
          source: 'local',
          codecLabel: meta.codecLabel,
          sampleRateHz: meta.sampleRateHz,
          bitDepth: meta.bitDepth,
          channels: meta.channels,
          bitrateKbps: meta.bitrateKbps,
          isLossless: meta.isLossless,
          isrc: meta.isrc,
          trackNumber: meta.trackNumber,
          discNumber: meta.discNumber,
          accentColor: meta.isLossless ? '#22d3ee' : '#818cf8',
          secondaryColor: meta.isLossless ? '#10b981' : '#38bdf8',
          artworkStyle: meta.isLossless ? 'prism' : 'aurora',
          artworkUrl: meta.artworkDataUrl,
          safUri: f.uri,
          folderId: f.folderUri,
          fileSizeBytes: f.size,
          lyrics: [],
          lrcLyrics: meta.lyrics,
        });
      }

      const safFolders: LocalFolderEntry[] = (parsed.folders || []).map((fld) => ({
        id: fld.uri,
        path: fld.uri,
        name: fld.name || 'Android Folder',
        platform: 'android_saf',
        trackCount: countByFolder.get(fld.uri) || 0,
        addedAt: fld.addedAt || Date.now(),
        lastScannedAt: Date.now(),
        available: fld.available !== false,
        error: fld.available === false ? 'Folder permission revoked or drive unavailable.' : undefined,
      }));

      setLocalFolders((prev) => [...prev.filter((f) => f.platform !== 'android_saf'), ...safFolders]);
      setBaseTracks((prev) => {
        const keep = prev.filter((t) => !t.safUri);
        return [...importedSaf, ...keep];
      });
    } catch {
      // ignore invalid SAF JSON
    } finally {
      setLocalScanning(false);
    }
  }, []);

  // Load persisted server local library, lossless providers, and downloads on capability readiness
  useEffect(() => {
    if (integrationsStatus.localLibrary) {
      fetch('/api/local/library')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { folders?: LocalFolderEntry[]; tracks?: Track[] } | null) => {
          if (data?.tracks && data?.folders) mergeServerLocalTracks(data.tracks, data.folders);
        })
        .catch(() => {});
    }
    if (integrationsStatus.losslessEngine) {
      fetch('/api/lossless/providers')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { providers?: LosslessProviderStatus[] } | null) => {
          if (data?.providers) setLosslessProviders(data.providers);
        })
        .catch(() => {});
    }
    if (integrationsStatus.serverDownloads) {
      fetch('/api/downloads')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { downloadDir?: string; tasks?: DownloadTaskState[] } | null) => applyDownloadState(data))
        .catch(() => {});
    }
  }, [integrationsStatus.localLibrary, integrationsStatus.losslessEngine, integrationsStatus.serverDownloads, mergeServerLocalTracks, applyDownloadState]);

  // Android SAF initial scan + picker listener
  useEffect(() => {
    if (!isNativeApp()) return;
    void scanAndroidSafFolders();
    const onSafPicked = () => {
      void scanAndroidSafFolders();
      showToast('Music folder imported');
    };
    window.addEventListener('cyanide:saf-folder-picked', onSafPicked);
    return () => window.removeEventListener('cyanide:saf-folder-picked', onSafPicked);
  }, [scanAndroidSafFolders, showToast]);

  // Poll active server downloads until idle
  const hasActiveDownloads = downloadTasks.some((t) => t.status === 'downloading' || t.status === 'queued');
  useEffect(() => {
    if (!integrationsStatus.serverDownloads || !hasActiveDownloads) return;
    const id = window.setInterval(() => {
      fetch('/api/downloads')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { downloadDir?: string; tasks?: DownloadTaskState[] } | null) => applyDownloadState(data))
        .catch(() => {});
    }, 800);
    return () => window.clearInterval(id);
  }, [integrationsStatus.serverDownloads, hasActiveDownloads, applyDownloadState]);

  const importLocalFolders = useCallback(
    async (manualPaths?: string[]) => {
      if (isNativeApp()) {
        const bridge = (window as unknown as { CyanideAndroid?: { pickSafMusicFolder?: () => void } }).CyanideAndroid;
        if (bridge?.pickSafMusicFolder) {
          bridge.pickSafMusicFolder();
          return;
        }
      }
      let paths = manualPaths && manualPaths.length > 0 ? manualPaths : [];
      if (paths.length === 0 && window.yumaDesktop?.pickMusicFolders) {
        paths = await window.yumaDesktop.pickMusicFolders();
      }
      if (paths.length === 0) return;

      setLocalScanning(true);
      try {
        const res = await fetch('/api/local/folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          folders?: LocalFolderEntry[];
          tracks?: Track[];
        } | null;
        if (!res.ok || !data?.ok) {
          showToast(data?.error || 'Could not import folder');
          return;
        }
        if (data.tracks && data.folders) mergeServerLocalTracks(data.tracks, data.folders);
        showToast(`Imported ${paths.length} music folder${paths.length > 1 ? 's' : ''}`);
      } finally {
        setLocalScanning(false);
      }
    },
    [mergeServerLocalTracks, showToast],
  );

  const importDesktopLocalFiles = useCallback(async () => {
    if (!window.yumaDesktop?.pickMusicFiles) return;
    const paths = await window.yumaDesktop.pickMusicFiles();
    if (!paths || paths.length === 0) return;
    setLocalScanning(true);
    try {
      const res = await fetch('/api/local/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        summary?: { added: number; skippedDuplicates: number };
        folders?: LocalFolderEntry[];
        tracks?: Track[];
      } | null;
      if (res.ok && data?.ok && data.tracks && data.folders) {
        mergeServerLocalTracks(data.tracks, data.folders);
        const dupMsg = data.summary?.skippedDuplicates ? ` (${data.summary.skippedDuplicates} duplicates skipped)` : '';
        showToast(`Added ${data.summary?.added ?? paths.length} audio file(s)${dupMsg}`);
      }
    } finally {
      setLocalScanning(false);
    }
  }, [mergeServerLocalTracks, showToast]);

  const rescanLocalFolders = useCallback(async () => {
    setLocalScanning(true);
    try {
      if (isNativeApp()) {
        await scanAndroidSafFolders();
        showToast('Rescanned Android music folders');
        return;
      }
      const res = await fetch('/api/local/rescan', { method: 'POST' });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        summary?: { added: number; updated: number; removed: number };
        folders?: LocalFolderEntry[];
        tracks?: Track[];
      } | null;
      if (res.ok && data?.ok && data.tracks && data.folders) {
        mergeServerLocalTracks(data.tracks, data.folders);
        showToast(
          `Rescan complete (+${data.summary?.added ?? 0} added, ${data.summary?.removed ?? 0} removed)`,
        );
      }
    } finally {
      setLocalScanning(false);
    }
  }, [mergeServerLocalTracks, scanAndroidSafFolders, showToast]);

  const removeLocalFolder = useCallback(
    async (folderId: string) => {
      if (isNativeApp() && folderId.startsWith('content://')) {
        const bridge = (window as unknown as { CyanideAndroid?: { removeSafFolder?: (uri: string) => boolean } }).CyanideAndroid;
        bridge?.removeSafFolder?.(folderId);
        setLocalFolders((prev) => prev.filter((f) => f.id !== folderId));
        setBaseTracks((prev) => prev.filter((t) => t.folderId !== folderId));
        showToast('Removed Android music folder');
        return;
      }
      const res = await fetch(`/api/local/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => null)) as { folders?: LocalFolderEntry[]; tracks?: Track[] } | null;
      if (data?.tracks && data?.folders) {
        mergeServerLocalTracks(data.tracks, data.folders);
        showToast('Removed folder from library');
      }
    },
    [mergeServerLocalTracks, showToast],
  );

  const refreshLosslessProviders = useCallback(async () => {
    const res = await fetch('/api/lossless/providers').catch(() => null);
    if (res?.ok) {
      const data = (await res.json().catch(() => null)) as { providers?: LosslessProviderStatus[] } | null;
      if (data?.providers) setLosslessProviders(data.providers);
    }
  }, []);

  const configureLosslessProvider = useCallback(
    async (id: LosslessProviderId, payload: Record<string, unknown>) => {
      const res = await fetch(`/api/lossless/providers/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        providers?: LosslessProviderStatus[];
      } | null;
      if (data?.providers) setLosslessProviders(data.providers);
      return { ok: Boolean(res?.ok && data?.ok), error: data?.error };
    },
    [],
  );

  const reorderLosslessProviders = useCallback(async (order: LosslessProviderId[]) => {
    const res = await fetch('/api/lossless/providers/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { providers?: LosslessProviderStatus[] } | null;
    if (data?.providers) setLosslessProviders(data.providers);
  }, []);

  const testLosslessProvider = useCallback(async (id: LosslessProviderId) => {
    const res = await fetch(`/api/lossless/providers/${encodeURIComponent(id)}/test`, { method: 'POST' }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as {
      ok?: boolean;
      message?: string;
      providers?: LosslessProviderStatus[];
    } | null;
    if (data?.providers) setLosslessProviders(data.providers);
    return { ok: Boolean(data?.ok), message: data?.message || 'Test request failed' };
  }, []);

  const clearLosslessProviderCredentials = useCallback(async (id: LosslessProviderId) => {
    const res = await fetch(`/api/lossless/providers/${encodeURIComponent(id)}/credentials`, { method: 'DELETE' }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { providers?: LosslessProviderStatus[] } | null;
    if (data?.providers) setLosslessProviders(data.providers);
  }, []);

  const cancelDownload = useCallback(async (trackId: string) => {
    const res = await fetch(`/api/downloads/${encodeURIComponent(trackId)}/cancel`, { method: 'POST' }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { downloadDir?: string; tasks?: DownloadTaskState[] } | null;
    applyDownloadState(data);
  }, [applyDownloadState]);

  const retryDownload = useCallback(async (trackId: string) => {
    const res = await fetch(`/api/downloads/${encodeURIComponent(trackId)}/retry`, { method: 'POST' }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { downloadDir?: string; tasks?: DownloadTaskState[] } | null;
    applyDownloadState(data);
  }, [applyDownloadState]);

  const selectDownloadDir = useCallback(
    async (manualDir?: string) => {
      const next = manualDir || (await window.yumaDesktop?.pickDownloadDir?.());
      if (!next) return;
      const res = await fetch('/api/downloads/directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directory: next }),
      }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as {
        ok?: boolean;
        downloadDir?: string;
        tasks?: DownloadTaskState[];
        error?: string;
      } | null;
      if (res?.ok && data?.ok) {
        applyDownloadState(data);
        showToast(`Downloads folder set to ${data.downloadDir}`);
      } else {
        showToast(data?.error || 'Could not update downloads folder');
      }
    },
    [applyDownloadState, showToast],
  );

  const toggleDownload = useCallback(
    (trackId: string) => {
      const hasServerTask = downloadTasksRef.current.some((t) => t.trackId === trackId && t.status === 'completed');
      if (downloadedTrackIds.includes(trackId) || hasServerTask) {
        if (integrationsStatus.serverDownloads) {
          void fetch(`/api/downloads/${encodeURIComponent(trackId)}`, { method: 'DELETE' })
            .then((r) => (r.ok ? r.json() : null))
            .then((data: { downloadDir?: string; tasks?: DownloadTaskState[] } | null) => applyDownloadState(data))
            .catch(() => {});
        }
        void removeCachedTrackAudio(trackId);
        setDownloadedTrackIds((prev) => prev.filter((id) => id !== trackId));
        showToast('Removed offline download');
        return;
      }
      if (downloadingTrackIds.includes(trackId)) {
        showToast('Download already in progress…');
        return;
      }

      const candidate =
        queueRef.current.find((t) => t.id === trackId) ||
        baseTracks.find((t) => t.id === trackId) ||
        liveTrendingTracks.find((t) => t.id === trackId);
      if (!candidate) {
        showToast('Track unavailable for download');
        return;
      }

      setDownloadingTrackIds((prev) => (prev.includes(trackId) ? prev : [...prev, trackId]));
      showToast(`Preparing download for "${candidate.title}"…`);

      void (async () => {
        try {
          let sourceUrl = candidate.localObjectUrl || '';
          let codecLabel = candidate.codecLabel;
          let sampleRateHz = candidate.sampleRateHz;
          let bitDepth = candidate.bitDepth;
          let channels = candidate.channels || 2;
          let isLossless = Boolean(candidate.isLossless);
          let providerName = candidate.losslessProvider || 'YouTube Audio';

          const tier = audioLabRef.current.qualityTier || 'cd_lossless';
          const wantsLossless = tier === 'cd_lossless' || tier === 'hi_res' || tier === 'max';
          const hasEnabledLossless = losslessProvidersRef.current.some((p) => p.enabled && p.configured);

          if (!sourceUrl && integrationsStatus.losslessEngine && wantsLossless && hasEnabledLossless) {
            const lRes = await fetch('/api/lossless/resolve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                title: candidate.title,
                artist: candidate.artist,
                album: candidate.album,
                durationSec: candidate.durationSec,
                isrc: candidate.isrc,
                qualityTier: tier,
              }),
            }).catch(() => null);
            const resolved = (await lRes?.json().catch(() => null)) as ResolvedAudioQuality | null;
            if (resolved?.matched && resolved.proxyUrl) {
              sourceUrl = resolved.proxyUrl;
              const rateKhz = (resolved.sampleRateHz / 1000).toFixed(resolved.sampleRateHz % 1000 === 0 ? 0 : 1);
              codecLabel = resolved.isLossless
                ? `${resolved.codec} · ${resolved.bitDepth}-bit / ${rateKhz} kHz`
                : `${resolved.codec} · ${resolved.bitrateKbps} kbps`;
              sampleRateHz = resolved.sampleRateHz;
              bitDepth = resolved.bitDepth;
              channels = resolved.channels;
              isLossless = resolved.isLossless;
              providerName = resolved.provider;
            }
          }

          if (!sourceUrl) {
            let videoId = candidate.youtubeVideoId;
            if (!videoId) {
              const params = new URLSearchParams({
                title: candidate.title,
                artist: candidate.artist,
                durationSec: String(Math.round(candidate.durationSec || 0)),
              });
              const res = await fetch(`${LOCAL_SERVER}/api/youtube/resolve?${params.toString()}`).catch(() => null);
              if (res?.ok) {
                const resolved = (await res.json().catch(() => null)) as { youtubeVideoId?: string } | null;
                if (resolved?.youtubeVideoId) videoId = resolved.youtubeVideoId;
              }
            }
            if (videoId) {
              sourceUrl = `/api/youtube/audio-proxy/${encodeURIComponent(videoId)}`;
              isLossless = false;
              codecLabel = 'AAC · 256 kbps (Compressed)';
              sampleRateHz = 44100;
              bitDepth = 16;
              providerName = 'YouTube Music';
            }
          }

          if (integrationsStatus.serverDownloads && sourceUrl && !sourceUrl.startsWith('blob:')) {
            const startRes = await fetch('/api/downloads/start', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                trackId: candidate.id,
                title: candidate.title,
                artist: candidate.artist,
                album: candidate.album,
                artworkUrl: candidate.artworkUrl,
                sourceUrl,
                codecLabel,
                sampleRateHz,
                bitDepth,
                channels,
                isLossless,
                qualityLabel: isLossless ? `Lossless · ${codecLabel}` : `Compressed · ${codecLabel}`,
                provider: providerName,
              }),
            });
            const data = (await startRes.json().catch(() => null)) as {
              ok?: boolean;
              duplicate?: boolean;
              error?: string;
              downloadDir?: string;
              tasks?: DownloadTaskState[];
            } | null;
            applyDownloadState(data);
            if (!startRes.ok || !data?.ok) {
              showToast(data?.error || 'Could not start download');
            } else if (data.duplicate) {
              showToast('Already downloaded or queued');
            }
            return;
          }

          if (!isOfflineCacheSupported()) {
            showToast('Offline storage is unavailable in this environment');
            return;
          }
          const cacheUrl =
            sourceUrl.startsWith('/') && isNativeApp() ? `${LOCAL_SERVER}${sourceUrl}` : sourceUrl;
          const result = await cacheTrackAudio(candidate, cacheUrl);
          if (result.ok) {
            setDownloadedTrackIds((prev) => (prev.includes(trackId) ? prev : [trackId, ...prev]));
            const sizeLabel = result.bytes ? ` (${formatBytes(result.bytes)})` : '';
            showToast(`Saved "${candidate.title}" offline${sizeLabel}`);
          } else {
            showToast(result.error || `Could not cache "${candidate.title}" offline`);
          }
        } finally {
          setDownloadingTrackIds((prev) => prev.filter((id) => id !== trackId));
        }
      })();
    },
    [
      downloadedTrackIds,
      downloadingTrackIds,
      baseTracks,
      liveTrendingTracks,
      integrationsStatus.serverDownloads,
      integrationsStatus.losslessEngine,
      applyDownloadState,
      showToast,
    ],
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
      const list = Array.from(files).filter((f) => isSupportedAudioFile(f.name, f.type));
      if (list.length === 0) {
        showToast('No supported audio files found (supports FLAC, ALAC, WAV, AIFF, MP3, AAC/M4A, OGG/Opus, WMA)');
        return;
      }

      const palettePairs: [string, string, Track['artworkStyle']][] = [
        ['#22d3ee', '#10b981', 'prism'],
        ['#6c8cff', '#38bdf8', 'aurora'],
        ['#f472b6', '#fb923c', 'horizon'],
        ['#eab308', '#f97316', 'vinyl'],
      ];

      const existingKeys = new Set(
        baseTracks
          .filter((t) => t.source === 'local')
          .map((t) => `${t.fileSizeBytes || 0}:${t.title.toLowerCase()}:${t.artist.toLowerCase()}`),
      );

      let skippedDuplicates = 0;
      const imported: Track[] = [];

      for (let idx = 0; idx < list.length; idx += 1) {
        const file = list[idx];
        let metaBytes = new Uint8Array(0);
        try {
          const headLen = Math.min(file.size, 512 * 1024);
          const headBuf = new Uint8Array(await file.slice(0, headLen).arrayBuffer());
          if (file.size > headLen) {
            const tailLen = Math.min(64 * 1024, file.size - headLen);
            const tailBuf = new Uint8Array(await file.slice(file.size - tailLen, file.size).arrayBuffer());
            metaBytes = new Uint8Array(headBuf.length + tailBuf.length);
            metaBytes.set(headBuf, 0);
            metaBytes.set(tailBuf, headBuf.length);
          } else {
            metaBytes = headBuf;
          }
        } catch {
          // fallback cleanly
        }

        const meta = parseAudioMetadata(metaBytes, file.name, file.size);
        const dupKey = `${file.size}:${(meta.title || file.name).toLowerCase()}:${(meta.artist || 'Local Library').toLowerCase()}`;
        if (existingKeys.has(dupKey)) {
          skippedDuplicates += 1;
          continue;
        }
        existingKeys.add(dupKey);

        const objectUrl = URL.createObjectURL(file);
        let durationSec = meta.durationSec;
        if (!durationSec || durationSec <= 0) {
          durationSec = await new Promise<number>((resolve) => {
            const probe = new Audio();
            probe.preload = 'metadata';
            probe.src = objectUrl;
            probe.onloadedmetadata = () => resolve(Number.isFinite(probe.duration) ? Math.round(probe.duration) : 180);
            probe.onerror = () => resolve(180);
          });
        }

        const [accent, secondary, style] = palettePairs[idx % palettePairs.length];
        imported.push({
          id: `local-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          title: meta.title || file.name.replace(/\.[^.]+$/, ''),
          artist: meta.artist || 'Local Library',
          album: meta.album || 'Local Audio Files',
          year: meta.year || new Date().getFullYear(),
          durationSec,
          bpm: 120,
          musicalKey: meta.isLossless ? 'Lossless' : 'Local',
          genre: meta.genre || 'Local Audio',
          moods: ['All'],
          source: 'local',
          codecLabel: meta.codecLabel,
          sampleRateHz: meta.sampleRateHz,
          bitDepth: meta.bitDepth,
          channels: meta.channels,
          bitrateKbps:
            meta.bitrateKbps > 0
              ? meta.bitrateKbps
              : Math.max(128, Math.round((file.size * 8) / Math.max(1, durationSec) / 1000)),
          isLossless: meta.isLossless,
          isrc: meta.isrc,
          trackNumber: meta.trackNumber,
          discNumber: meta.discNumber,
          accentColor: accent,
          secondaryColor: secondary,
          artworkStyle: style,
          artworkUrl: meta.artworkDataUrl,
          localObjectUrl: objectUrl,
          fileSizeBytes: file.size,
          lyrics: [],
          lrcLyrics: meta.lyrics,
        });
      }

      if (imported.length === 0) {
        showToast(skippedDuplicates > 0 ? `Skipped ${skippedDuplicates} duplicate file(s)` : 'No new files imported');
        return;
      }

      setBaseTracks((prev) => [...imported, ...prev]);
      const dupSuffix = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate skipped)` : '';
      showToast(`Imported ${imported.length} local track${imported.length > 1 ? 's' : ''}${dupSuffix}`);
      if (imported[0]) {
        playTrack(imported[0], [...imported, ...queueRef.current]);
      }
    },
    [baseTracks, playTrack, showToast],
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
      .slice(0, 2500)
      .map(compactTrackForCloud);
    const { lowDataMode: _omitLowData, ...syncedAppearance } = appearance;
    return {
      v: 2,
      likedTrackIds,
      playlists,
      history: history.slice(0, 400),
      scrobbles: scrobbles.slice(0, 500),
      followedArtists: getFollowedArtistsSnapshot(),
      searchHistory: searchHistory.slice(0, 40),
      appearance: syncedAppearance,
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
        setPlaylists((prev) => mergeCloudPlaylists(prev, incomingPls));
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
          setAppearance((prev) => ({
            ...prev,
            ...(snapshot.appearance as Partial<AppearanceSettings>),
            lowDataMode: prev.lowDataMode,
          }));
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

  // Android: complete pending Google/Spotify/Last.fm OAuth if the OS recreated WebView on deep-link return
  useEffect(() => {
    if (!isNativeApp()) return;
    const pending = consumePendingNativeProviderOAuth();
    if (!pending || pending.error || (!pending.code && !pending.token)) return;
    let cancelled = false;
    (async () => {
      try {
        await waitForLocalServer();
        const res = await fetch(`/api/auth/${pending.provider}/exchange`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: pending.code, token: pending.token, state: pending.state ?? '' }),
        });
        if (!res.ok || cancelled) return;
        await refreshConnectedAccounts();
        window.dispatchEvent(new CustomEvent('cyanide:linked-account-changed', { detail: { provider: pending.provider, action: 'connected' } }));
        if (pending.provider === 'google' || pending.provider === 'spotify') {
          await syncPlaylistsFromProvider(pending.provider);
        }
      } catch {
        // ignore cold-start exchange failure; user can retry in Settings
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshConnectedAccounts, syncPlaylistsFromProvider]);

  // Automatic Last.fm / .fmbot Now Playing & Scrobble pipeline (requires signed-in Last.fm + enabled toggle)
  const lastfmSessionRef = useRef<{
    trackId: string;
    startedAtSec: number;
    nowPlayingSent: boolean;
    scrobbled: boolean;
  } | null>(null);

  useEffect(() => {
    const enabled = Boolean(connectedAccounts.lastfm?.connected) && appearance.lastfmScrobbleEnabled !== false;
    if (!currentTrack || !enabled) {
      if (!currentTrack) lastfmSessionRef.current = null;
      return;
    }

    if (!lastfmSessionRef.current || lastfmSessionRef.current.trackId !== currentTrack.id) {
      lastfmSessionRef.current = {
        trackId: currentTrack.id,
        startedAtSec: Math.floor(Date.now() / 1000),
        nowPlayingSent: false,
        scrobbled: false,
      };
    }

    if (!isPlaying) return;

    const sess = lastfmSessionRef.current;
    if (!sess.nowPlayingSent) {
      sess.nowPlayingSent = true;
      void fetch('/api/lastfm/now-playing', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          artist: currentTrack.artist,
          track: currentTrack.title,
          album: currentTrack.album,
          durationSec: currentTrack.durationSec,
        }),
      }).catch(() => {});
    }

    const dur = Number(currentTrack.durationSec) || 0;
    const threshold = Math.min(240, Math.max(30, dur * 0.5));
    if (!sess.scrobbled && dur >= 30 && positionSec >= threshold) {
      sess.scrobbled = true;
      void fetch('/api/lastfm/scrobble', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          artist: currentTrack.artist,
          track: currentTrack.title,
          album: currentTrack.album,
          durationSec: dur,
          timestamp: sess.startedAtSec,
        }),
      }).catch(() => {});
    }
  }, [
    connectedAccounts.lastfm?.connected,
    appearance.lastfmScrobbleEnabled,
    currentTrack,
    isPlaying,
    positionSec,
  ]);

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

  const selectLyricsCandidate = useCallback(
    (index: number) => {
      const active = queueRef.current[currentIndexRef.current];
      if (!active) return;
      const cand = lyricsCandidates[index];
      if (!cand) return;

      if (cand.syncedLyrics) {
        const parsed = parseLrc(cand.syncedLyrics);
        if (parsed.length > 0) {
          updateTrackLyrics(active.id, parsed);
          setLyricsAutoStatus('synced');
          setActiveLyricsProvider(cand.provider);
          lyricsCandidatesByTrackRef.current.set(active.id, {
            candidates: lyricsCandidates,
            activeProvider: cand.provider,
          });
          showToast(`Switched lyrics source to ${cand.provider}`);
          return;
        }
      }
      if (cand.plainLyrics) {
        const rawLines = cand.plainLyrics.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const stepMs = Math.max(
          2400,
          Math.floor((Math.max(30, active.durationSec) * 1000) / Math.max(1, rawLines.length)),
        );
        updateTrackLyrics(
          active.id,
          rawLines.map((text, idx) => ({
            timeMs: idx * stepMs,
            endMs: (idx + 1) * stepMs - 100,
            text: text.trim(),
          })),
        );
        setLyricsAutoStatus('plain');
        setActiveLyricsProvider(cand.provider);
        lyricsCandidatesByTrackRef.current.set(active.id, {
          candidates: lyricsCandidates,
          activeProvider: cand.provider,
        });
        showToast(`Switched lyrics source to ${cand.provider}`);
      }
    },
    [lyricsCandidates, updateTrackLyrics, showToast],
  );

  // Proactive stream + lyrics prefetching for the upcoming queue track (paused on Android Low Data Mode)
  useEffect(() => {
    if (!currentTrack) return;
    if (isNativeApp() && appearance.lowDataMode) return;
    const upcoming =
      queue[currentIndex + 1] ?? (repeatMode === 'all' && queue.length > 1 ? queue[0] : null);
    if (!upcoming || upcoming.id === currentTrack.id) return;

    if (upcoming.youtubeVideoId && !prefetchedVideoIdsRef.current.has(upcoming.youtubeVideoId)) {
      if (prefetchedVideoIdsRef.current.size > 100) prefetchedVideoIdsRef.current.clear();
      prefetchedVideoIdsRef.current.add(upcoming.youtubeVideoId);
      const preferParam = isNativeApp() ? 'mp4' : 'opus';
      const prefix = isNativeApp() ? LOCAL_SERVER : '';
      void fetch(`${prefix}/api/youtube/prefetch/${encodeURIComponent(upcoming.youtubeVideoId)}?prefer=${preferParam}`).catch(() => {});
    } else if (!upcoming.youtubeVideoId && !upcoming.localObjectUrl && !upcoming.synthSpec) {
      void resolveSpotifyToYouTubeIfNeeded(upcoming);
    }

    const hasUpcomingLyrics =
      (upcoming.lyrics?.length ?? 0) > 0 || Boolean(upcoming.lrcLyrics) || Boolean(customLyricsMap[upcoming.id]?.length);
    if (!hasUpcomingLyrics && upcoming.title && !preloadedLyricsRef.current.has(upcoming.id)) {
      const controller = new AbortController();
      const params = new URLSearchParams({
        title: upcoming.title,
        artist: upcoming.artist,
        durationSec: String(Math.round(upcoming.durationSec)),
      });
      if (upcoming.youtubeVideoId) params.set('videoId', upcoming.youtubeVideoId);
      fetch(`/api/lyrics/auto?${params.toString()}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: AutoLyricsResponse | null) => {
          if (controller.signal.aborted || !data?.found) return;
          if (preloadedLyricsRef.current.size >= 20) {
            const oldest = preloadedLyricsRef.current.keys().next().value;
            if (oldest) preloadedLyricsRef.current.delete(oldest);
          }
          preloadedLyricsRef.current.set(upcoming.id, {
            data,
            durationSec: Math.round(upcoming.durationSec),
          });
        })
        .catch(() => {});
      return () => controller.abort();
    }
  }, [currentTrack?.id, currentIndex, queue, repeatMode, customLyricsMap, appearance.lowDataMode, resolveSpotifyToYouTubeIfNeeded]);

  // Auto-fetch duration-matched synced lyrics whenever the active track or its real YouTube duration updates
  useEffect(() => {
    if (!currentTrack) {
      setLyricsAutoStatus('idle');
      setLyricsCandidates([]);
      setActiveLyricsProvider(null);
      return;
    }

    const storedCands = lyricsCandidatesByTrackRef.current.get(currentTrack.id);
    if (storedCands) {
      setLyricsCandidates(storedCands.candidates);
      setActiveLyricsProvider(storedCands.activeProvider);
    } else {
      setLyricsCandidates([]);
      setActiveLyricsProvider(null);
    }

    const applyAutoLyricsData = (data: AutoLyricsResponse): boolean => {
      const cands = Array.isArray(data.candidates) ? data.candidates : [];
      const activeProv = data.provider || cands[0]?.provider || null;
      if (cands.length > 0 || activeProv) {
        lyricsCandidatesByTrackRef.current.set(currentTrack.id, {
          candidates: cands,
          activeProvider: activeProv,
        });
        setLyricsCandidates(cands);
        setActiveLyricsProvider(activeProv);
      }

      if (data.syncedLyrics) {
        const parsed = parseLrc(data.syncedLyrics);
        if (parsed.length > 0) {
          updateTrackLyrics(currentTrack.id, parsed);
          setLyricsAutoStatus('synced');
          return true;
        }
      }
      if (data.plainLyrics) {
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
        return true;
      }
      return false;
    };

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

    const preloaded = preloadedLyricsRef.current.get(currentTrack.id);
    if (preloaded && Math.abs(preloaded.durationSec - currentTrack.durationSec) <= 6) {
      preloadedLyricsRef.current.delete(currentTrack.id);
      if (applyAutoLyricsData(preloaded.data)) return;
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
    if (currentTrack.youtubeVideoId) {
      params.set('videoId', currentTrack.youtubeVideoId);
    }

    fetch(`/api/lyrics/auto?${params.toString()}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: AutoLyricsResponse | null) => {
        if (controller.signal.aborted) return;
        if (data && applyAutoLyricsData(data)) return;
        setLyricsAutoStatus('not_found');
      })
      .catch(() => {
        if (!controller.signal.aborted) setLyricsAutoStatus('not_found');
      });

    return () => controller.abort();
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.durationSec, currentTrack?.youtubeVideoId, updateTrackLyrics]);

  const [artworkPalette, setArtworkPalette] = useState<ArtworkPalette | null>(null);

  useEffect(() => {
    if (!appearance.dynamicTheme || !currentTrack?.artworkUrl) {
      setArtworkPalette(null);
      return;
    }
    const artUrl = currentTrack.artworkUrl;
    const cached = getCachedArtworkPalette(artUrl);
    if (cached) {
      setArtworkPalette(cached);
      return;
    }
    let cancelled = false;
    void extractArtworkPalette(artUrl, currentTrack.id).then((pal) => {
      if (!cancelled) setArtworkPalette(pal);
    });
    return () => {
      cancelled = true;
    };
  }, [appearance.dynamicTheme, currentTrack?.id, currentTrack?.artworkUrl]);

  const activeAccentColor = useMemo(() => {
    if (appearance.dynamicTheme && currentTrack) {
      return artworkPalette?.primary || currentTrack.accentColor;
    }
    return '#22d3ee';
  }, [appearance.dynamicTheme, currentTrack, artworkPalette]);

  const activeSecondaryColor = useMemo(() => {
    if (appearance.dynamicTheme && currentTrack) {
      return artworkPalette?.secondary || currentTrack.secondaryColor;
    }
    return '#38bdf8';
  }, [appearance.dynamicTheme, currentTrack, artworkPalette]);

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
    lyricsCandidates,
    activeLyricsProvider,
    selectLyricsCandidate,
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
    downloadingTrackIds,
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
    localFolders,
    localScanning,
    importLocalFolders,
    importDesktopLocalFiles,
    rescanLocalFolders,
    removeLocalFolder,
    losslessProviders,
    refreshLosslessProviders,
    configureLosslessProvider,
    reorderLosslessProviders,
    testLosslessProvider,
    clearLosslessProviderCredentials,
    downloadTasks,
    downloadDir,
    cancelDownload,
    retryDownload,
    selectDownloadDir,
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
    sleepTimerEndOfTrack,
    upcomingTrack,
    activePlaybackEngine,
    audioCapabilities,
    reportActiveAudioEngine,
    reportTabCaptureActive,
    adoptPreloadedNextTrack,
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
    setSleepTimerEndOfTrack,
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
