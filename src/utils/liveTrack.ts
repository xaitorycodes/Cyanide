import type { Track } from '../types/music';
import { sanitizeAlbumName } from './albumSanitizer';

export interface LiveTrackPayload {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  artworkUrl?: string;
  youtubeVideoId?: string;
  previewUrl?: string | null;
  popularity?: number;
  aiReason?: string;
  year?: number;
  source: 'yt_music' | 'spotify';
}

const ACCENT_PALETTE: [string, string, Track['artworkStyle']][] = [
  ['#22d3ee', '#38bdf8', 'aurora'],
  ['#06b6d4', '#6366f1', 'prism'],
  ['#f472b6', '#fb923c', 'horizon'],
  ['#38bdf8', '#818cf8', 'neon'],
  ['#10b981', '#22d3ee', 'vinyl'],
];

function hashIndex(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h % ACCENT_PALETTE.length;
}

export function livePayloadToTrack(item: LiveTrackPayload): Track {
  const [accent, secondary, style] = ACCENT_PALETTE[hashIndex(item.id + item.title)];
  const isSpotify = item.source === 'spotify';

  return {
    id: item.id,
    title: item.title,
    artist: item.artist,
    album: sanitizeAlbumName(item.album),
    year: item.year ?? new Date().getFullYear(),
    durationSec: item.durationSec > 0 ? item.durationSec : 200,
    bpm: 118,
    musicalKey: isSpotify ? 'Spotify' : 'YT Music',
    genre: '',
    moods: ['All'],
    source: item.source,
    codecLabel: isSpotify ? 'Spotify · Live Stream' : 'YouTube Music · Opus',
    sampleRateHz: 48000,
    bitDepth: 16,
    bitrateKbps: 256,
    accentColor: accent,
    secondaryColor: secondary,
    artworkStyle: style,
    artworkUrl: item.artworkUrl || undefined,
    youtubeVideoId: item.youtubeVideoId,
    previewUrl: item.previewUrl ?? null,
    popularity: item.popularity,
    aiReason: item.aiReason,
    lyrics: [],
  };
}
