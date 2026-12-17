export type AudioSourceKind = 'flac' | 'yt_music' | 'spotify' | 'local';

export type RepeatMode = 'off' | 'all' | 'one';

export type TransitionMode = 'off' | 'crossfade' | 'automix' | 'crossmix';

export type NavTab =
  | 'home'
  | 'search'
  | 'library'
  | 'audiolab'
  | 'together'
  | 'recognize'
  | 'stats'
  | 'profile'
  | 'settings';

export type HomeFeedMode = 'yuma' | 'spotify';

export type HomeMoodChip = 'All' | 'Relax' | 'Focus' | 'Energize' | 'Workout' | 'Commute';

export interface LyricsWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface LyricsLine {
  timeMs: number;
  endMs?: number;
  text: string;
  words?: LyricsWord[];
  romanized?: string;
  translation?: string;
  isInstrumental?: boolean;
}

export interface SynthTrackSpec {
  bpm: number;
  rootMidi: number;
  scaleIntervals: number[];
  chordProgression: number[][];
  waveform: OscillatorType;
  bassWaveform: OscillatorType;
  padDetune: number;
  kickPattern: number[];
  hatPattern: number[];
  arpPattern: number[];
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  year: number;
  durationSec: number;
  bpm: number;
  musicalKey: string;
  genre: string;
  moods: HomeMoodChip[];
  source: AudioSourceKind;
  codecLabel: string;
  sampleRateHz: number;
  bitDepth: number;
  bitrateKbps: number;
  accentColor: string;
  secondaryColor: string;
  artworkStyle: 'aurora' | 'vinyl' | 'prism' | 'noir' | 'horizon' | 'neon' | 'mist' | 'ember';
  artworkUrl?: string;
  youtubeVideoId?: string;
  previewUrl?: string | null;
  popularity?: number;
  aiReason?: string;
  lrcLyrics?: string;
  lyrics?: LyricsLine[];
  synthSpec?: SynthTrackSpec;
  localObjectUrl?: string;
  fileSizeBytes?: number;
  isAiGenerated?: boolean;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  source: 'local' | 'spotify' | 'yt_music';
  externalId?: string;
  artworkUrl?: string;
  accentColor: string;
  secondaryColor: string;
  tags: string[];
  trackIds: string[];
  createdAt: number;
}

export interface HistoryEntry {
  id: string;
  trackId: string;
  playedAt: number;
  durationListenedSec: number;
}

export interface ScrobbleEntry {
  id: string;
  trackId: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  scrobbledAt: number;
  durationSec: number;
  mode: 'auto' | 'manual';
}

export interface EqPreset {
  id: string;
  name: string;
  gainsDb: [number, number, number, number, number];
  preampDb: number;
  isCustom?: boolean;
}

export interface SoundProfile {
  id: string;
  name: string;
  subtitle: string;
  eqPresetId: string;
  reverbMix: number;
  spatialWidth: number;
  loudnessDb: number;
  eightDEnabled: boolean;
}

export interface StageSource {
  id: string;
  label: string;
  x: number;
  y: number;
  gain: number;
  color: string;
}

export interface AudioLabSettings {
  bypassed: boolean;
  eqEnabled: boolean;
  activePresetId: string;
  bandGainsDb: [number, number, number, number, number];
  preampDb: number;
  reverbEnabled: boolean;
  reverbMix: number;
  spatialEnabled: boolean;
  spatialWidth: number;
  loudnessEnabled: boolean;
  loudnessDb: number;
  eightDEnabled: boolean;
  eightDSpeedHz: number;
  tempo: number;
  pitchSemitones: number;
  transitionMode: TransitionMode;
  crossfadeDurationSec: number;
  crossmixStyleId: string;
  losslessEnabled: boolean;
  audioQuality: 'auto' | 'highest' | 'high' | 'low';
  providerOrder: string[];
  customEqPresets: EqPreset[];
  stageEnabled: boolean;
  stagePreset: 'studio' | 'wide_hall' | 'intimate' | 'surround';
  stageSources: StageSource[];
  lyricsSyncOffsetMs: number;
}

export interface AppearanceSettings {
  dynamicTheme: boolean;
  pureBlack: boolean;
  glassBlur: boolean;
  canvasBackdrop: boolean;
  homeFeedMode: HomeFeedMode;
  showLyricsRomanization: boolean;
  showLyricsTranslation: boolean;
  sponsorBlockEnabled: boolean;
  skipSilence: boolean;
  aiContentFilterEnabled: boolean;
  autoScrobbleEnabled: boolean;
  discordRpcEnabled: boolean;
  discordPresenceEnabled: boolean;
}

export interface IntegrationsStatus {
  gemini: boolean;
  spotify: boolean;
  googleOAuth?: boolean;
  spotifyOAuth?: boolean;
  /** Spotify rejects this app's API calls (developer account has no Premium) */
  spotifyBlocked?: boolean;
  discord: boolean;
  listenbrainz: boolean;
  yumaScrobbler: boolean;
  trackInsights: boolean;
  lrclib: boolean;
  sponsorblock: boolean;
  musicTogether: boolean;
}

export interface ConnectedAccountProfile {
  connected: boolean;
  configured: boolean;
  displayName?: string;
  avatarUrl?: string;
  email?: string;
}

export interface DiscordPresencePayload {
  isPlaying: boolean;
  title?: string;
  artist?: string;
  album?: string;
  artworkUrl?: string;
  videoId?: string;
  positionSec?: number;
  durationSec?: number;
}

export interface DiscordDesktopStatus {
  connected: boolean;
  running: boolean;
  username?: string | null;
  reason?: string | null;
}

export interface YumaDesktopBridge {
  platform: string;
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  onMediaKey: (callback: (key: 'play-pause' | 'next' | 'prev') => void) => () => void;
  updateDiscordPresence?: (payload: DiscordPresencePayload | null) => Promise<{ ok: boolean; queued?: boolean }>;
  getDiscordStatus?: () => Promise<DiscordDesktopStatus>;
  onDiscordStatus?: (callback: (status: DiscordDesktopStatus) => void) => () => void;
  setDiscordEnabled?: (enabled: boolean) => Promise<DiscordDesktopStatus>;
  connectDiscord?: () => Promise<DiscordDesktopStatus>;
  disconnectDiscord?: () => Promise<DiscordDesktopStatus>;
  getDiscordDiagnostics?: () => Promise<Record<string, unknown> | null>;
  getSecureAuth?: () => Promise<string | null>;
  setSecureAuth?: (json: string) => Promise<{ ok: boolean; backend: string }>;
  clearSecureAuth?: () => Promise<boolean>;
  getSecureAuthBackend?: () => Promise<string>;
  updateThumbar?: (state: { hasTrack: boolean; isPlaying: boolean }) => void;
  applyDesktopDsp?: (settings: AudioLabSettings) => void;
  onDesktopFft?: (callback: (bins: number[]) => void) => () => void;
  setMiniMode?: (enabled: boolean) => void;
  onMiniModeChanged?: (callback: (enabled: boolean) => void) => () => void;
  startOAuth?: (provider: 'google' | 'spotify' | 'discord', url: string) => Promise<OAuthWindowResult>;
  checkForUpdates?: () => Promise<AppUpdateState>;
  getUpdateState?: () => Promise<AppUpdateState>;
  installUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  onUpdateStatus?: (callback: (status: AppUpdateState) => void) => () => void;
}

export interface AppUpdateState {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'up-to-date' | 'error';
  currentVersion: string;
  latestVersion?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  downloadUrl?: string;
  assetName?: string;
  progress?: number;
  error?: string;
}

export interface OAuthWindowResult {
  type: 'success' | 'error' | 'closed';
  provider?: 'google' | 'spotify' | 'discord';
  token?: string;
  refreshToken?: string;
  error?: string;
}

declare global {
  interface Window {
    yumaDesktop?: YumaDesktopBridge;
  }
}
