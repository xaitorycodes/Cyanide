import React, { useEffect, useMemo, useState } from 'react';
import { Heart, Pause, Play, Search, Shuffle, Trash2, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import type { Track } from '../types/music';
import { ArtworkTile } from '../components/ArtworkTile';
import { TrackRow } from '../components/TrackRow';
import { SpotifyLogo, YouTubeMusicLogo } from '../components/BrandIcons';
import { formatDuration } from '../utils/format';

interface LocalPlaylistScreenProps {
  /** Playlist id, or 'liked' for Liked Songs */
  id: string;
}

export const LocalPlaylistScreen: React.FC<LocalPlaylistScreenProps> = ({ id }) => {
  const {
    playlists,
    allTracks,
    likedTrackIds,
    currentTrack,
    isPlaying,
    playQueue,
    togglePlayPause,
    removeTrackFromPlaylist,
    showToast,
  } = useYuma();
  const { setTitle } = useCatalogNav();
  const [filter, setFilter] = useState('');

  const isLiked = id === 'liked';
  const playlist = useMemo(() => (isLiked ? null : playlists.find((p) => p.id === id) ?? null), [id, isLiked, playlists]);

  const trackMap = useMemo(() => {
    const m = new Map<string, Track>();
    allTracks.forEach((t) => m.set(t.id, t));
    return m;
  }, [allTracks]);

  const tracks = useMemo(() => {
    const ids = isLiked ? likedTrackIds : (playlist?.trackIds ?? []);
    return ids.map((tid) => trackMap.get(tid)).filter((t): t is Track => Boolean(t));
  }, [isLiked, likedTrackIds, playlist, trackMap]);

  const filteredTracks = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q),
    );
  }, [tracks, filter]);

  const title = isLiked ? 'Liked Songs' : (playlist?.name ?? 'Playlist');
  const subtitle = isLiked
    ? 'Songs you liked in Cyanide'
    : playlist?.description ||
      (playlist?.source === 'yt_music'
        ? 'Synced from YouTube Music'
        : playlist?.source === 'spotify'
          ? 'Synced from Spotify'
          : 'Playlist');

  useEffect(() => {
    setTitle(title);
  }, [title, setTitle]);

  const totalSec = useMemo(() => tracks.reduce((sum, t) => sum + (t.durationSec || 0), 0), [tracks]);
  const totalLabel = useMemo(() => {
    const mins = Math.round(totalSec / 60);
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return `${h} hr ${m} min`;
    }
    return `${mins} min`;
  }, [totalSec]);

  const accent = isLiked ? '#22e3ff' : (playlist?.accentColor || '#22e3ff');
  const secondary = isLiked ? '#a855f7' : (playlist?.secondaryColor || '#6366f1');
  const heroArt = isLiked ? undefined : (playlist?.artworkUrl || tracks[0]?.artworkUrl);

  const isPlayingFromHere = Boolean(currentTrack && tracks.some((t) => t.id === currentTrack.id));

  const handlePlay = () => {
    if (tracks.length === 0) return;
    if (isPlayingFromHere) {
      togglePlayPause();
    } else {
      playQueue(tracks, 0);
    }
  };

  const handleShuffle = () => {
    if (tracks.length === 0) return;
    const shuffled = [...tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    playQueue(shuffled, 0);
    showToast(`Shuffling ${title}`);
  };

  if (!isLiked && !playlist) {
    return (
      <div className="py-20 text-center space-y-2">
        <p className="font-display text-xl font-bold text-white">Playlist not found</p>
        <p className="text-sm text-white/55">This playlist may have been deleted.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12 animate-fade-up">
      {/* Spotify-style gradient hero */}
      <section
        className="relative rounded-3xl p-6 sm:p-8 overflow-hidden border border-white/10"
        style={{
          background: `linear-gradient(155deg, ${accent}40 0%, ${secondary}28 45%, rgba(12,12,17,0.85) 100%)`,
        }}
      >
        <div className="flex flex-col sm:flex-row sm:items-end gap-6">
          {isLiked ? (
            <div className="w-40 h-40 sm:w-48 sm:h-48 rounded-2xl bg-signature flex items-center justify-center shadow-2xl shrink-0">
              <Heart className="w-20 h-20 text-white fill-white" />
            </div>
          ) : (
            <ArtworkTile
              artworkUrl={heroArt}
              accentColor={accent}
              secondaryColor={secondary}
              styleVariant="prism"
              title={title}
              className="w-40 h-40 sm:w-48 sm:h-48 shadow-2xl shrink-0"
              roundedClass="rounded-2xl"
            />
          )}

          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-xs font-bold uppercase tracking-widest text-white/70 flex items-center gap-2">
              {playlist?.source === 'yt_music' && <YouTubeMusicLogo className="w-4 h-4" />}
              {playlist?.source === 'spotify' && <SpotifyLogo className="w-4 h-4" />}
              {isLiked
                ? 'Playlist'
                : playlist?.source === 'yt_music'
                  ? 'YouTube Music Playlist'
                  : playlist?.source === 'spotify'
                    ? 'Spotify Playlist'
                    : 'Playlist'}
            </p>
            <h1 className="font-display text-3xl sm:text-5xl font-extrabold text-white tracking-tight leading-tight break-words">
              {title}
            </h1>
            {subtitle && <p className="text-sm text-white/70 line-clamp-2 max-w-2xl">{subtitle}</p>}
            <p className="text-xs text-white/60 font-medium pt-1">
              <span className="text-white font-semibold">{tracks.length}</span> {tracks.length === 1 ? 'song' : 'songs'}
              {tracks.length > 0 && ` · ${totalLabel}`}
            </p>
          </div>
        </div>

        {/* Actions row */}
        <div className="flex flex-wrap items-center justify-between gap-4 mt-6 pt-5 border-t border-white/10">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handlePlay}
              disabled={tracks.length === 0}
              className="btn-primary h-12 px-7 text-sm disabled:opacity-40"
            >
              {isPlayingFromHere && isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
              {isPlayingFromHere && isPlaying ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              onClick={handleShuffle}
              disabled={tracks.length < 2}
              className="btn-ghost h-11 px-5 text-sm disabled:opacity-40"
            >
              <Shuffle className="w-4 h-4" />
              Shuffle
            </button>
          </div>

          {tracks.length > 5 && (
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter in playlist…"
                className="w-full h-9 pl-9 pr-8 rounded-full bg-black/35 border border-white/12 text-xs text-white placeholder:text-white/45 focus:outline-none focus:border-white/35"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  className="w-6 h-6 rounded-full hover:bg-white/10 flex items-center justify-center text-white/55 hover:text-white absolute right-1.5 top-1/2 -translate-y-1/2"
                  aria-label="Clear filter"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Song List */}
      {tracks.length === 0 ? (
        <div className="surface-card rounded-2xl p-12 text-center space-y-2">
          <p className="font-display text-lg font-bold text-white">No songs here yet</p>
          <p className="text-sm text-white/55">
            {isLiked ? 'Tap the heart on any song to save it here.' : 'Add songs from Search or any track menu.'}
          </p>
        </div>
      ) : filteredTracks.length === 0 ? (
        <p className="text-sm text-white/55 text-center py-10">No songs match &ldquo;{filter}&rdquo;.</p>
      ) : (
        <section className="space-y-1">
          <div className="hidden md:grid grid-cols-[2rem_1fr_1fr_4.5rem] gap-3 px-4 pb-2 border-b border-white/[0.08] text-[11px] font-semibold uppercase tracking-wider text-white/40">
            <span className="text-center">#</span>
            <span>Title</span>
            <span>Album</span>
            <span className="text-right">Time</span>
          </div>

          <div className="space-y-0.5 stagger">
            {filteredTracks.map((track, idx) => (
              <div key={`${track.id}-${idx}`} className="group/row relative flex items-center gap-1">
                <div className="flex-1 min-w-0">
                  <TrackRow track={track} queueContext={filteredTracks} index={idx + 1} />
                </div>
                {playlist && playlist.source === 'local' && (
                  <button
                    type="button"
                    onClick={() => removeTrackFromPlaylist(playlist.id, track.id)}
                    className="opacity-0 group-hover/row:opacity-100 w-8 h-8 rounded-full hover:bg-red-500/15 text-white/40 hover:text-red-300 flex items-center justify-center transition shrink-0"
                    title="Remove from playlist"
                    aria-label={`Remove ${track.title} from playlist`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <p className="text-xs text-white/40 pt-4 px-2">
            {tracks.length} {tracks.length === 1 ? 'song' : 'songs'} · {formatDuration(totalSec)} total
          </p>
        </section>
      )}
    </div>
  );
};
