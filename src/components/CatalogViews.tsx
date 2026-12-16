import React, { useCallback, useState } from 'react';
import { Check, Heart, ListPlus, Loader2, Pause, Play, UserCheck, UserPlus } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { useSocial } from '../context/SocialContext';
import { useFollowedArtists } from '../hooks/useFollowedArtists';
import {
  catalogPaths,
  catalogSongToTrack,
  fetchCatalog,
  kindLabel,
  type CatalogAlbum,
  type CatalogArtist,
  type CatalogItem,
  type CatalogPlaylist,
} from '../hooks/useCatalog';
import { formatDuration } from '../utils/format';

export const idxStyle = (i: number) => ({ ['--i' as string]: i }) as React.CSSProperties;

/* ------------------------------------------------------------------ */

export const ExplicitBadge: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    title="Explicit"
    aria-label="Explicit"
    className={`inline-flex items-center justify-center shrink-0 w-[15px] h-[15px] rounded-[3px] bg-white/60 text-black text-[9px] font-extrabold leading-none ${className}`}
  >
    E
  </span>
);

/** Artwork image with a soft gradient placeholder when missing / broken. */
export const CatalogArt: React.FC<{
  src?: string;
  alt?: string;
  round?: boolean;
  className?: string;
  roundedClass?: string;
}> = ({ src, alt = '', round, className = '', roundedClass = 'rounded-md' }) => {
  const [broken, setBroken] = useState(false);
  const shape = round ? 'rounded-full' : roundedClass;
  if (!src || broken) {
    return (
      <div
        aria-hidden
        className={`${shape} ${className} bg-gradient-to-br from-white/15 to-white/[0.03] flex items-center justify-center text-white/40 font-display font-extrabold`}
      >
        {alt.charAt(0).toUpperCase()}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className={`${shape} ${className} object-cover bg-white/[0.05]`}
    />
  );
};

/* ------------------------------------------------------------------ */
/* Playing catalog items                                               */
/* ------------------------------------------------------------------ */

/** Returns a function that plays any catalog item (song → radio, others → their tracks). */
export function usePlayCatalogItem() {
  const { playTrackWithRadio, playQueue, showToast } = useYuma();
  const [busyId, setBusyId] = useState<string | null>(null);

  const play = useCallback(
    async (item: CatalogItem) => {
      if (item.kind === 'song') {
        playTrackWithRadio(catalogSongToTrack(item));
        return;
      }
      setBusyId(item.id);
      try {
        let songs: CatalogItem[] = [];
        let fallback: { album?: string; artworkUrl?: string } | undefined;
        if (item.kind === 'album') {
          const data = await fetchCatalog<CatalogAlbum>(catalogPaths.album(item.id));
          songs = data.tracks ?? [];
          fallback = { album: data.title, artworkUrl: data.artworkUrl };
        } else if (item.kind === 'playlist') {
          const data = await fetchCatalog<CatalogPlaylist>(catalogPaths.playlist(item.id));
          songs = data.tracks ?? [];
        } else {
          const data = await fetchCatalog<CatalogArtist>(catalogPaths.artist(item.id));
          songs = data.topSongs ?? [];
        }
        const tracks = songs.filter((s) => s.id).map((s) => catalogSongToTrack(s, fallback));
        if (tracks.length === 0) showToast('Nothing to play here');
        else playQueue(tracks, 0);
      } catch {
        showToast(`Couldn't load ${kindLabel(item.kind).toLowerCase()}`);
      } finally {
        setBusyId(null);
      }
    },
    [playQueue, playTrackWithRadio, showToast],
  );

  return { play, busyId };
}

/** Opens the detail page for a non-song catalog item. */
export function useOpenCatalogItem() {
  const nav = useCatalogNav();
  return useCallback(
    (item: CatalogItem) => {
      if (item.kind === 'album') nav.openAlbum(item.id);
      else if (item.kind === 'artist') nav.openArtist(item.id);
      else if (item.kind === 'playlist') nav.openPlaylist(item.id);
      else if (item.albumId) nav.openAlbum(item.albumId);
    },
    [nav],
  );
}

/* ------------------------------------------------------------------ */
/* Song row                                                            */
/* ------------------------------------------------------------------ */

interface CatalogSongRowProps {
  item: CatalogItem;
  index?: number;
  /** Custom play handler (e.g. play the whole album from this row). Defaults to radio. */
  onPlay?: () => void;
  showArtwork?: boolean;
  showAlbum?: boolean;
  /** Fallbacks used for album pages where rows omit album/artwork */
  fallback?: { album?: string; artworkUrl?: string };
}

export const CatalogSongRow: React.FC<CatalogSongRowProps> = ({
  item,
  index,
  onPlay,
  showArtwork = true,
  showAlbum = true,
  fallback,
}) => {
  const {
    currentTrack,
    isPlaying,
    togglePlayPause,
    playTrackWithRadio,
    likedTrackIds,
    toggleLike,
    registerLiveTracks,
    addToQueueEnd,
  } = useYuma();
  const nav = useCatalogNav();

  const trackId = `ytm-${item.id}`;
  const isCurrent = Boolean(currentTrack && (currentTrack.id === trackId || currentTrack.youtubeVideoId === item.id));
  const isLiked = likedTrackIds.includes(trackId);

  const handlePlay = () => {
    if (isCurrent) {
      togglePlayPause();
      return;
    }
    if (onPlay) onPlay();
    else playTrackWithRadio(catalogSongToTrack(item, fallback));
  };

  const handleLike = () => {
    const track = catalogSongToTrack(item, fallback);
    registerLiveTracks([track]);
    toggleLike(track.id);
  };

  return (
    <div
      onDoubleClick={handlePlay}
      className={`group relative flex items-center gap-3 px-3 py-2 rounded-lg transition-colors duration-150 ${
        isCurrent ? 'bg-white/[0.08]' : 'hover:bg-white/[0.06]'
      }`}
    >
      {typeof index === 'number' && (
        <button
          type="button"
          onClick={handlePlay}
          className="relative w-6 h-6 shrink-0 flex items-center justify-center"
          aria-label={isCurrent && isPlaying ? 'Pause' : `Play ${item.title}`}
        >
          {isCurrent && isPlaying ? (
            <span className="eq-bars text-cyan-300 group-hover:hidden" aria-hidden>
              <span />
              <span />
              <span />
              <span />
            </span>
          ) : (
            <span
              className={`text-sm font-mono-tech tabular-nums group-hover:hidden ${isCurrent ? 'text-cyan-300' : 'text-white/45'}`}
            >
              {index + 1}
            </span>
          )}
          {isCurrent && isPlaying ? (
            <Pause className="w-4 h-4 text-white fill-current hidden group-hover:block" />
          ) : (
            <Play className="w-4 h-4 text-white fill-current hidden group-hover:block" />
          )}
        </button>
      )}

      {showArtwork && (
        <button type="button" onClick={handlePlay} className="relative shrink-0" aria-label={`Play ${item.title}`}>
          <CatalogArt src={item.artworkUrl ?? fallback?.artworkUrl} alt={item.title} className="w-10 h-10" />
          {typeof index !== 'number' && (
            <span className="absolute inset-0 rounded-md bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
              {isCurrent && isPlaying ? (
                <Pause className="w-4 h-4 text-white fill-current" />
              ) : (
                <Play className="w-4 h-4 text-white fill-current ml-0.5" />
              )}
            </span>
          )}
        </button>
      )}

      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={handlePlay}
          className={`block max-w-full text-left text-[15px] font-medium truncate ${isCurrent ? 'text-cyan-300' : 'text-white'}`}
        >
          {item.title}
        </button>
        <p className="flex items-center gap-1.5 min-w-0 text-[13px] text-white/55">
          {item.explicit && <ExplicitBadge />}
          {item.artistId ? (
            <button
              type="button"
              onClick={() => nav.openArtist(item.artistId!)}
              className="truncate hover:text-white hover:underline transition-colors"
            >
              {item.artist}
            </button>
          ) : (
            <span className="truncate">{item.artist}</span>
          )}
        </p>
      </div>

      {showAlbum && (
        <div className="hidden lg:block w-[28%] min-w-0 text-[13px] text-white/50">
          {item.albumId ? (
            <button
              type="button"
              onClick={() => nav.openAlbum(item.albumId!)}
              className="block max-w-full truncate text-left hover:text-white hover:underline transition-colors"
            >
              {item.album}
            </button>
          ) : (
            <span className="block truncate">{item.album}</span>
          )}
        </div>
      )}

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={handleLike}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition active:scale-75 ${
            isLiked ? 'text-cyan-300' : 'text-white/45 opacity-0 group-hover:opacity-100 hover:text-white hover:scale-110'
          }`}
          aria-label={isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          title={isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
        >
          <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
        </button>
        <span className="hidden sm:inline-block w-11 text-right text-xs font-mono-tech text-white/45">
          {item.durationSec ? formatDuration(item.durationSec) : ''}
        </span>
        <button
          type="button"
          onClick={() => addToQueueEnd(catalogSongToTrack(item, fallback))}
          className="w-8 h-8 rounded-full flex items-center justify-center text-white/45 opacity-0 group-hover:opacity-100 hover:text-white hover:bg-white/10 transition"
          aria-label="Add to queue"
          title="Add to queue"
        >
          <ListPlus className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

interface CatalogCardProps {
  item: CatalogItem;
  index?: number;
  onPlay: (item: CatalogItem) => void;
  busy?: boolean;
}

export const CatalogCard: React.FC<CatalogCardProps> = ({ item, index = 0, onPlay, busy }) => {
  const open = useOpenCatalogItem();
  const round = item.kind === 'artist';
  const sub =
    item.kind === 'artist'
      ? 'Artist'
      : item.kind === 'album'
        ? [item.year, item.artist].filter(Boolean).join(' \u2022 ') || item.subtitle
        : item.subtitle;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => open(item)}
      onKeyDown={(e) => e.key === 'Enter' && open(item)}
      style={idxStyle(Math.min(index, 12))}
      className="group relative rounded-xl p-3 card-lift cursor-pointer hover:bg-white/[0.06] text-left min-w-0"
    >
      <div className="relative">
        <CatalogArt
          src={item.artworkUrl}
          alt={item.title}
          round={round}
          roundedClass="rounded-lg"
          className="w-full aspect-square shadow-[0_12px_30px_-12px_rgba(0,0,0,0.85)]"
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onPlay(item);
          }}
          className={`play-fab absolute bottom-2 right-2 ${busy ? 'is-visible' : ''}`}
          aria-label={`Play ${item.title}`}
        >
          {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
        </button>
      </div>
      <p className={`text-[15px] font-semibold text-white truncate mt-3 ${round ? 'text-center' : ''}`}>{item.title}</p>
      <p className={`text-[13px] text-white/50 truncate mt-0.5 ${round ? 'text-center' : ''}`}>{sub}</p>
    </div>
  );
};

/** Section header + horizontally scrolling shelf of cards. */
export const CatalogShelf: React.FC<{
  title: string;
  items: CatalogItem[];
  onShowAll?: () => void;
  limit?: number;
}> = ({ title, items, onShowAll, limit = 12 }) => {
  const { play, busyId } = usePlayCatalogItem();
  if (items.length === 0) return null;
  return (
    <section className="space-y-1 animate-fade-up">
      <div className="flex items-end justify-between gap-4">
        <h2 className="section-title">{title}</h2>
        {onShowAll && items.length > 0 && (
          <button
            type="button"
            onClick={onShowAll}
            className="text-[13px] font-bold text-white/55 hover:text-white hover:underline transition"
          >
            Show all
          </button>
        )}
      </div>
      <div className="shelf stagger -mx-3">
        {items.slice(0, limit).map((item, i) => (
          <CatalogCard key={`${item.kind}-${item.id}`} item={item} index={i} onPlay={play} busy={busyId === item.id} />
        ))}
      </div>
    </section>
  );
};

/** Responsive grid of cards (used by type-filtered views). */
export const CatalogGrid: React.FC<{ items: CatalogItem[] }> = ({ items }) => {
  const { play, busyId } = usePlayCatalogItem();
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2 stagger -mx-3">
      {items.map((item, i) => (
        <CatalogCard key={`${item.kind}-${item.id}`} item={item} index={i} onPlay={play} busy={busyId === item.id} />
      ))}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Follow button                                                       */
/* ------------------------------------------------------------------ */

export const FollowButton: React.FC<{
  artist: { id: string; name: string; artworkUrl?: string };
  size?: 'sm' | 'md';
  compact?: boolean;
  className?: string;
}> = ({ artist, size = 'md', compact = false, className = '' }) => {
  const { isFollowing, toggleFollow } = useFollowedArtists();
  const { syncArtistFollow } = useSocial();
  const { showToast } = useYuma();
  const following = isFollowing(artist.id);
  const small = compact || size === 'sm';
  const h = small ? 'h-8 px-3.5 text-xs' : 'h-9 px-5 text-sm';
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        toggleFollow(artist);
        syncArtistFollow(artist, !following);
        showToast(following ? `Unfollowed ${artist.name}` : `Following ${artist.name}`);
      }}
      aria-pressed={following}
      className={`${h} rounded-full font-bold flex items-center gap-1.5 border transition active:scale-95 hover:scale-[1.04] ${
        following
          ? 'border-white/40 text-white bg-white/[0.06] hover:border-white'
          : 'border-white/30 text-white hover:border-white'
      } ${className}`}
    >
      {following ? (
        small ? <Check className="w-3.5 h-3.5" /> : <UserCheck className="w-4 h-4" />
      ) : (
        <UserPlus className={small ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
      )}
      {following ? 'Following' : 'Follow'}
    </button>
  );
};
