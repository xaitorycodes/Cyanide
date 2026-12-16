import React, { useEffect, useMemo, useState } from 'react';
import { BadgeCheck, Clock3, Loader2, Play, Shuffle } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav, type CatalogRoute } from '../context/CatalogNavContext';
import {
  catalogPaths,
  catalogSongToTrack,
  hiResArtwork,
  useArtworkColor,
  useCatalogResource,
  type CatalogAlbum,
  type CatalogArtist,
  type CatalogItem,
  type CatalogPlaylist,
} from '../hooks/useCatalog';
import { CatalogArt, CatalogShelf, CatalogSongRow, FollowButton, idxStyle } from '../components/CatalogViews';
import { formatDuration } from '../utils/format';
import { ProfileScreen } from './ProfileScreen';
import { LocalPlaylistScreen } from './LocalPlaylistScreen';
import type { Track } from '../types/music';

/* ------------------------------------------------------------------ */
/* Shared bits                                                          */
/* ------------------------------------------------------------------ */

const shuffled = <T,>(list: T[]): T[] => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const totalDuration = (items: CatalogItem[]) => {
  const sec = items.reduce((sum, t) => sum + (t.durationSec ?? 0), 0);
  if (sec <= 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h > 0 ? `${h} hr ${m} min` : `${m} min`;
};

const LoadingState: React.FC = () => (
  <div className="py-32 flex items-center justify-center gap-3 text-sm text-white/60">
    <Loader2 className="w-5 h-5 animate-spin text-cyan-300" />
    Loading…
  </div>
);

const ErrorState: React.FC<{ message: string }> = ({ message }) => {
  const { back } = useCatalogNav();
  return (
    <div className="py-32 text-center space-y-4">
      <p className="text-lg font-display font-bold text-white">Couldn't load this page</p>
      <p className="text-sm text-white/50">{message}</p>
      <button type="button" onClick={back} className="btn-ghost h-10 px-5 text-sm">
        Go back
      </button>
    </div>
  );
};

/** Gradient wash that bleeds behind the page header, tinted from artwork. */
const HeaderWash: React.FC<{ color: string; height?: number }> = ({ color, height = 520 }) => (
  <div
    aria-hidden
    className="pointer-events-none absolute -top-8 -left-4 -right-4 sm:-left-6 sm:-right-6 lg:-left-8 lg:-right-8 transition-[background] duration-700"
    style={{
      height,
      background: `linear-gradient(180deg, ${color} 0%, ${color}cc 34%, ${color}40 68%, transparent 100%)`,
    }}
  />
);

const ActionBar: React.FC<{
  onPlay: () => void;
  onShuffle: () => void;
  disabled?: boolean;
  label: string;
  children?: React.ReactNode;
}> = ({ onPlay, onShuffle, disabled, label, children }) => (
  <div className="flex items-center gap-5 py-6">
    <button
      type="button"
      onClick={onPlay}
      disabled={disabled}
      className="play-fab is-visible !w-14 !h-14 disabled:opacity-40"
      aria-label={`Play ${label}`}
      title={`Play ${label}`}
    >
      <Play className="w-6 h-6 fill-current ml-0.5" />
    </button>
    <button
      type="button"
      onClick={onShuffle}
      disabled={disabled}
      className="w-11 h-11 rounded-full flex items-center justify-center text-white/65 hover:text-white hover:scale-110 transition disabled:opacity-40"
      aria-label={`Shuffle ${label}`}
      title="Shuffle play"
    >
      <Shuffle className="w-6 h-6" />
    </button>
    {children}
  </div>
);

const TrackListHeader: React.FC<{ showAlbum: boolean }> = ({ showAlbum }) => (
  <div className="flex items-center gap-3 px-3 pb-2 mb-2 border-b border-white/[0.08] text-[12px] font-semibold uppercase tracking-wider text-white/45">
    <span className="w-6 text-center">#</span>
    <span className="flex-1">Title</span>
    {showAlbum && <span className="hidden lg:block w-[28%]">Album</span>}
    <span className="w-8" />
    <span className="hidden sm:flex w-11 justify-end">
      <Clock3 className="w-4 h-4" />
    </span>
    <span className="w-8" />
  </div>
);

function useSetNavTitle(title: string | undefined) {
  const { setTitle } = useCatalogNav();
  useEffect(() => {
    setTitle(title ?? '');
  }, [title, setTitle]);
}

/* ------------------------------------------------------------------ */
/* Album & playlist                                                     */
/* ------------------------------------------------------------------ */

const CollectionPage: React.FC<{ kind: 'album' | 'playlist'; id: string }> = ({ kind, id }) => {
  const { playQueue } = useYuma();
  const nav = useCatalogNav();
  const path = kind === 'album' ? catalogPaths.album(id) : catalogPaths.playlist(id);
  const { data, loading, error } = useCatalogResource<CatalogAlbum & CatalogPlaylist>(path);
  const color = useArtworkColor(data?.artworkUrl, id);
  const [descOpen, setDescOpen] = useState(false);
  useSetNavTitle(data?.title);

  const songs = useMemo(() => (data?.tracks ?? []).filter((t) => t.id), [data]);
  const fallback = useMemo(
    () => (kind === 'album' && data ? { album: data.title, artworkUrl: data.artworkUrl } : undefined),
    [kind, data],
  );
  const tracks: Track[] = useMemo(() => songs.map((s) => catalogSongToTrack(s, fallback)), [songs, fallback]);

  if (loading && !data) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? 'Not found'} />;

  // "Album • 2018 • 18 songs • 1 hour" → keep the year/type bits for the meta line
  const subtitleParts = (data.subtitle || '').split(/\s*\u2022\s*/).filter(Boolean);
  const typeLabel = subtitleParts[0] && subtitleParts[0].length < 16 ? subtitleParts[0] : kind === 'album' ? 'Album' : 'Playlist';
  const year = subtitleParts.find((p) => /^\d{4}$/.test(p));
  const owner = kind === 'playlist' ? subtitleParts.find((p, i) => i > 0 && !/\d/.test(p)) : undefined;
  const description = kind === 'playlist' ? data.description?.trim() : '';
  const titleSize =
    data.title.length > 40 ? 'text-3xl sm:text-5xl' : data.title.length > 22 ? 'text-4xl sm:text-6xl' : 'text-5xl sm:text-7xl xl:text-8xl';

  return (
    <div className="relative pb-10">
      <HeaderWash color={color} />
      <div className="relative">
        <header className="flex flex-col sm:flex-row sm:items-end gap-6 pt-10 animate-fade-up">
          <CatalogArt
            src={hiResArtwork(data.artworkUrl, 600)}
            alt={data.title}
            roundedClass="rounded-lg"
            className="w-44 h-44 sm:w-56 sm:h-56 shrink-0 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.75)]"
          />
          <div className="min-w-0 flex-1 space-y-3">
            <p className="text-[13px] font-bold text-white/90">{typeLabel}</p>
            <h1 className={`font-display ${titleSize} font-black tracking-tight text-white leading-[0.95] break-words`}>
              {data.title}
            </h1>
            {description && (
              <button
                type="button"
                onClick={() => setDescOpen((v) => !v)}
                className={`block text-left text-sm text-white/65 max-w-3xl whitespace-pre-line ${descOpen ? '' : 'line-clamp-2'}`}
              >
                {description}
              </button>
            )}
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-white/75">
              {kind === 'album' && data.artist && (
                <>
                  {data.artistId ? (
                    <button
                      type="button"
                      onClick={() => nav.openArtist(data.artistId!)}
                      className="font-bold text-white hover:underline"
                    >
                      {data.artist}
                    </button>
                  ) : (
                    <span className="font-bold text-white">{data.artist}</span>
                  )}
                </>
              )}
              {owner && <span className="font-bold text-white">{owner}</span>}
              {year && <span>• {year}</span>}
              {songs.length > 0 && (
                <span>
                  • {songs.length} song{songs.length === 1 ? '' : 's'}
                  {totalDuration(songs) && <span className="text-white/55">, {totalDuration(songs)}</span>}
                </span>
              )}
            </p>
          </div>
        </header>

        <ActionBar
          label={data.title}
          disabled={tracks.length === 0}
          onPlay={() => playQueue(tracks, 0)}
          onShuffle={() => playQueue(shuffled(tracks), 0)}
        />

        <TrackListHeader showAlbum={kind === 'playlist'} />
        <div className="space-y-0.5 stagger">
          {songs.map((song, i) => (
            <div key={`${song.id}-${i}`} style={idxStyle(Math.min(i, 14))}>
              <CatalogSongRow
                item={song}
                index={i}
                showArtwork={kind === 'playlist'}
                showAlbum={kind === 'playlist'}
                fallback={fallback}
                onPlay={() => playQueue(tracks, i)}
              />
            </div>
          ))}
          {songs.length === 0 && <p className="py-10 text-center text-sm text-white/45">No playable songs here.</p>}
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Artist                                                               */
/* ------------------------------------------------------------------ */

const ArtistPage: React.FC<{ id: string }> = ({ id }) => {
  const { playQueue } = useYuma();
  const { data, loading, error } = useCatalogResource<CatalogArtist>(catalogPaths.artist(id));
  const color = useArtworkColor(data?.artworkUrl, id);
  const [showMore, setShowMore] = useState(false);
  const [bioOpen, setBioOpen] = useState(false);
  useSetNavTitle(data?.name);

  const topSongs = useMemo(() => (data?.topSongs ?? []).filter((t) => t.id), [data]);
  const topTracks = useMemo(() => topSongs.map((s) => catalogSongToTrack(s)), [topSongs]);

  useEffect(() => {
    setShowMore(false);
    setBioOpen(false);
  }, [id]);

  if (loading && !data) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? 'Not found'} />;

  const hero = hiResArtwork(data.artworkUrl, 1400);
  const description = data.description?.trim() ?? '';
  const visibleSongs = showMore ? topSongs : topSongs.slice(0, 5);
  const nameSize = data.name.length > 24 ? 'text-5xl sm:text-6xl' : 'text-6xl sm:text-7xl xl:text-8xl';

  return (
    <div className="relative pb-10">
      {/* Hero */}
      <div className="relative -mx-4 sm:-mx-6 lg:-mx-8 -mt-8 h-[340px] sm:h-[400px] overflow-hidden">
        {hero ? (
          <img
            src={hero}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-[50%_25%] animate-ambient-in"
          />
        ) : (
          <div className="absolute inset-0" style={{ background: color }} />
        )}
        <div
          className="absolute inset-0"
          style={{ background: `linear-gradient(180deg, transparent 0%, ${color}33 45%, rgba(12,12,17,0.94) 100%)` }}
        />
        <div className="absolute inset-x-0 bottom-0 px-4 sm:px-6 lg:px-8 pb-6 space-y-2 animate-fade-up">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-white">
            <BadgeCheck className="w-5 h-5 text-sky-400 fill-sky-400/25" />
            Artist
          </p>
          <h1 className={`font-display ${nameSize} font-black tracking-tight text-white leading-[0.95] drop-shadow-[0_4px_24px_rgba(0,0,0,0.5)]`}>
            {data.name}
          </h1>
          {data.subtitle && <p className="text-sm font-medium text-white/85">{data.subtitle}</p>}
        </div>
      </div>

      <div className="relative">
        <div
          aria-hidden
          className="pointer-events-none absolute top-0 -left-4 -right-4 sm:-left-6 sm:-right-6 lg:-left-8 lg:-right-8 h-56"
          style={{ background: `linear-gradient(180deg, ${color}30, transparent)` }}
        />
        <div className="relative">
          <ActionBar
            label={data.name}
            disabled={topTracks.length === 0}
            onPlay={() => playQueue(topTracks, 0)}
            onShuffle={() => playQueue(shuffled(topTracks), 0)}
          >
            <FollowButton artist={{ id: data.id || id, name: data.name, artworkUrl: data.artworkUrl }} />
          </ActionBar>

          <div className="space-y-10">
            {topSongs.length > 0 && (
              <section className="space-y-3 animate-fade-up">
                <h2 className="section-title">Popular</h2>
                <div className="space-y-0.5 max-w-5xl">
                  {visibleSongs.map((song, i) => (
                    <CatalogSongRow key={song.id} item={song} index={i} onPlay={() => playQueue(topTracks, i)} />
                  ))}
                </div>
                {topSongs.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowMore((v) => !v)}
                    className="px-3 text-[13px] font-bold text-white/55 hover:text-white transition"
                  >
                    {showMore ? 'Show less' : 'See more'}
                  </button>
                )}
              </section>
            )}

            <CatalogShelf title="Discography" items={data.albums ?? []} limit={20} />
            <CatalogShelf title={`Featuring ${data.name}`} items={data.playlists ?? []} />
            <CatalogShelf title="Fans also like" items={data.related ?? []} />

            {description && (
              <section className="space-y-3 animate-fade-up">
                <h2 className="section-title">About</h2>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setBioOpen((v) => !v)}
                  onKeyDown={(e) => e.key === 'Enter' && setBioOpen((v) => !v)}
                  className="group relative max-w-3xl overflow-hidden rounded-2xl cursor-pointer card-lift"
                >
                  {hero && (
                    <img
                      src={hero}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover object-[50%_25%] opacity-45 transition-transform duration-700 group-hover:scale-105"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/60 to-black/20" />
                  <div className="relative p-6 sm:p-8 pt-40 sm:pt-56 space-y-3">
                    {data.subtitle && <p className="font-display text-lg font-bold text-white">{data.subtitle}</p>}
                    <p className={`text-sm leading-relaxed text-white/85 whitespace-pre-line ${bioOpen ? '' : 'line-clamp-3'}`}>
                      {description}
                    </p>
                    <span className="inline-block text-[13px] font-bold text-white/70 group-hover:text-white">
                      {bioOpen ? 'Show less' : 'Read more'}
                    </span>
                  </div>
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */

export const CatalogDetailScreen: React.FC<{ route: CatalogRoute }> = ({ route }) => {
  if (route.kind === 'profile') return <ProfileScreen key={route.id} username={route.id} />;
  if (route.kind === 'local-playlist') return <LocalPlaylistScreen key={route.id} id={route.id} />;
  if (route.kind === 'artist') return <ArtistPage key={route.id} id={route.id} />;
  return <CollectionPage key={`${route.kind}-${route.id}`} kind={route.kind} id={route.id} />;
};

export { formatDuration };
