import type { EqPreset, Playlist, SoundProfile, Track } from '../types/music';

export const STANDARD_EQ_FREQUENCIES = [60, 230, 910, 3600, 14000] as const;

export const DEFAULT_EQ_PRESETS: EqPreset[] = [
  { id: 'flat', name: 'Flat', gainsDb: [0, 0, 0, 0, 0], preampDb: 0 },
  { id: 'yuma_studio', name: 'Cyanide Studio', gainsDb: [2.4, 0.8, -0.5, 1.8, 2.6], preampDb: -0.5 },
  { id: 'deep_bass', name: 'Deep Bass', gainsDb: [6.0, 3.8, -0.8, 0.6, 1.5], preampDb: -2.0 },
  { id: 'vocal_clarity', name: 'Vocal Focus', gainsDb: [-1.5, 0.4, 3.6, 2.8, 1.2], preampDb: -0.8 },
  { id: 'electronic', name: 'Electronic', gainsDb: [4.5, 2.0, -1.2, 2.6, 4.2], preampDb: -1.5 },
  { id: 'acoustic', name: 'Acoustic', gainsDb: [1.5, 1.2, 1.8, 2.2, 1.6], preampDb: -0.5 },
  { id: 'late_night', name: 'Late Night', gainsDb: [2.8, 1.5, -1.8, -1.2, -2.5], preampDb: -1.0 },
];

export const SOUND_PROFILES: SoundProfile[] = [
  {
    id: 'reference',
    name: 'Studio Reference',
    subtitle: 'Transparent flat response',
    eqPresetId: 'flat',
    reverbMix: 0,
    spatialWidth: 1.0,
    loudnessDb: 0,
    eightDEnabled: false,
  },
  {
    id: 'audiophile_warm',
    name: 'Warm Hi-Fi',
    subtitle: 'Analog low-end & air',
    eqPresetId: 'yuma_studio',
    reverbMix: 0.14,
    spatialWidth: 1.25,
    loudnessDb: 1.2,
    eightDEnabled: false,
  },
  {
    id: 'club_sub',
    name: 'Club Sub',
    subtitle: 'Punchy bass & crisp tops',
    eqPresetId: 'deep_bass',
    reverbMix: 0.08,
    spatialWidth: 1.35,
    loudnessDb: 2.5,
    eightDEnabled: false,
  },
  {
    id: 'concert_hall',
    name: 'Concert Hall',
    subtitle: 'Wide ambient soundstage',
    eqPresetId: 'acoustic',
    reverbMix: 0.42,
    spatialWidth: 1.55,
    loudnessDb: 1.0,
    eightDEnabled: false,
  },
  {
    id: 'orbit_8d',
    name: '8D Orbit',
    subtitle: 'Rotating spatial field',
    eqPresetId: 'electronic',
    reverbMix: 0.28,
    spatialWidth: 1.6,
    loudnessDb: 1.5,
    eightDEnabled: true,
  },
];

// All music in Cyanide comes from real Spotify, YouTube Music, user-imported playlists, or local audio files.
export const INITIAL_TRACKS: Track[] = [];

export const INITIAL_PLAYLISTS: Playlist[] = [];

export const MOOD_GENRES = [
  { name: 'Pop Hits', color: '#22d3ee' },
  { name: 'Hip-Hop', color: '#f97316' },
  { name: 'R&B', color: '#818cf8' },
  { name: 'Electronic', color: '#7c6cf6' },
  { name: 'Rock', color: '#ef4444' },
  { name: 'Indie', color: '#10b981' },
  { name: 'Lo-Fi', color: '#38bdf8' },
  { name: 'Jazz', color: '#eab308' },
];
