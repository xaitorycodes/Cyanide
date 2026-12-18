import type { DiscordActivityLayout, DiscordPresencePayload, DiscordStatusDisplayMode } from '../types/music';

export const NOW_PLAYING_STALE_MS = 3 * 60 * 1000;

export interface DiscordPresenceDisplayOptions {
  statusDisplay?: DiscordStatusDisplayMode;
  activityLayout?: DiscordActivityLayout;
  showAlbum?: boolean;
  showTimestamps?: boolean;
  showButton?: boolean;
}

export interface LocalTrackPresenceInput {
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  youtubeVideoId?: string;
  durationSec?: number;
}

export interface RemoteNowPlayingInput {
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

export type EffectivePresenceResult =
  | { source: 'none'; payload: null }
  | { source: 'local' | 'remote'; payload: DiscordPresencePayload };

/**
 * Selects which track Cyanide Desktop should publish to Discord Rich Presence:
 * 1. Actively playing local track on this PC always wins.
 * 2. Otherwise, if another signed-in device (e.g. Android) is actively playing a fresh track
 *    with Listening Status enabled, relay that track to Discord Desktop IPC.
 * 3. Otherwise, show a paused status only if this PC actively played in the current session.
 */
export function resolveEffectiveDiscordPresence(opts: {
  rpcEnabled: boolean;
  presenceEnabled: boolean;
  localTrack: LocalTrackPresenceInput | null;
  localIsPlaying: boolean;
  localPositionSec: number;
  localHasPlayedThisSession: boolean;
  remoteNowPlaying: RemoteNowPlayingInput | null;
  nowMs?: number;
  displayOptions?: DiscordPresenceDisplayOptions;
}): EffectivePresenceResult {
  if (!opts.rpcEnabled || !opts.presenceEnabled) {
    return { source: 'none', payload: null };
  }

  const displayFields: DiscordPresenceDisplayOptions = {
    statusDisplay: opts.displayOptions?.statusDisplay ?? 'artist',
    activityLayout: opts.displayOptions?.activityLayout ?? 'artist_first',
    showAlbum: opts.displayOptions?.showAlbum !== false,
    showTimestamps: opts.displayOptions?.showTimestamps !== false,
    showButton: opts.displayOptions?.showButton !== false,
  };

  if (opts.localTrack && opts.localIsPlaying) {
    return {
      source: 'local',
      payload: {
        title: opts.localTrack.title,
        artist: opts.localTrack.artist,
        album: opts.localTrack.album || 'Cyanide',
        artworkUrl: opts.localTrack.artworkUrl,
        videoId: opts.localTrack.youtubeVideoId,
        durationSec: opts.localTrack.durationSec || 0,
        positionSec: Math.max(0, opts.localPositionSec || 0),
        isPlaying: true,
        ...displayFields,
      },
    };
  }

  const remote = opts.remoteNowPlaying;
  if (remote && remote.isPlaying && remote.title) {
    const now = opts.nowMs ?? Date.now();
    if (now - remote.updatedAt <= NOW_PLAYING_STALE_MS) {
      const dur = Math.max(0, remote.durationSec || 0);
      const rawPos = Math.max(0, remote.positionSec || 0);
      const pos = dur > 0 ? Math.min(dur, rawPos) : rawPos;
      return {
        source: 'remote',
        payload: {
          title: remote.title,
          artist: remote.artist,
          album: remote.album || 'Cyanide',
          artworkUrl: remote.artworkUrl ?? undefined,
          videoId: remote.videoId,
          durationSec: dur,
          positionSec: pos,
          isPlaying: true,
          ...displayFields,
        },
      };
    }
  }

  if (opts.localTrack && opts.localHasPlayedThisSession) {
    return {
      source: 'local',
      payload: {
        title: opts.localTrack.title,
        artist: opts.localTrack.artist,
        album: opts.localTrack.album || 'Cyanide',
        artworkUrl: opts.localTrack.artworkUrl,
        videoId: opts.localTrack.youtubeVideoId,
        durationSec: opts.localTrack.durationSec || 0,
        positionSec: Math.max(0, opts.localPositionSec || 0),
        isPlaying: false,
        ...displayFields,
      },
    };
  }

  return { source: 'none', payload: null };
}

/**
 * Decides whether the current device should push to `/me/now-playing`.
 * Prevents a cold-opened / idle / paused PC from overwriting or deleting active Android playback.
 */
export function shouldPushLocalNowPlaying(opts: {
  signedIn: boolean;
  listeningAllowed: boolean;
  prevListeningAllowed: boolean;
  localIsPlaying: boolean;
  wasLocalPlaying: boolean;
  hasVideoId: boolean;
}): 'put' | 'delete' | 'noop' {
  if (!opts.signedIn) return 'noop';
  if (!opts.listeningAllowed) {
    return opts.prevListeningAllowed ? 'delete' : 'noop';
  }
  if (opts.localIsPlaying) {
    return opts.hasVideoId ? 'put' : 'noop';
  }
  if (opts.wasLocalPlaying) {
    return opts.hasVideoId ? 'put' : 'delete';
  }
  return 'noop';
}
