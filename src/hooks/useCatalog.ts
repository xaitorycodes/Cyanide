import { useEffect, useState } from 'react';
import type { Track } from '../types/music';
import { livePayloadToTrack } from '../utils/liveTrack';
import { extractArtworkPalette, fallbackArtworkPalette, getCachedArtworkPalette } from '../utils/artworkPalette';

/* ------------------------------------------------------------------ */
/* Catalog types (mirror server/ytmCatalog.ts)                         */
/* ------------------------------------------------------------------ */

export type CatalogKind = 'song' | 'album' | 'artist' | 'playlist';

export interface CatalogItem {
  kind: CatalogKind;
  id: string;
  title: string;
  subtitle: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  year?: number;
  durationSec?: number;
  artworkUrl?: string;
  explicit?: boolean;
}

export interface CatalogSearchAll {
  top: CatalogItem | null;
  songs: CatalogItem[];
  albums: CatalogItem[];
  artists: CatalogItem[];
  playlists: CatalogItem[];
  relatedQueries?: string[];
}

export interface CatalogSuggestions {
  queries: string[];
  items: CatalogItem[];
}

export interface CatalogAlbum {
  id: string;
  title: string;
  subtitle: string;
  artist?: string;
  artistId?: string;
  artworkUrl?: string;
  tracks: CatalogItem[];
}

export interface CatalogPlaylist {
  id: string;
  title: string;
  subtitle: string;
  description?: string;
  artworkUrl?: string;
  tracks: CatalogItem[];
}

export interface CatalogArtist {
  id: string;
  name: string;
  subtitle: string;
  description?: string;
  artworkUrl?: string;
  topSongs: CatalogItem[];
  albums: CatalogItem[];
  related: CatalogItem[];
  playlists: CatalogItem[];
}

/* ------------------------------------------------------------------ */
/* Fetching with a small in-memory cache                               */
/* ------------------------------------------------------------------ */

const cache = new Map<string, { at: number; data: unknown }>();
const inflight = new Map<string, Promise<unknown>>();
const TTL_MS = 10 * 60 * 1000;

export async function fetchCatalog<T>(path: string, signal?: AbortSignal): Promise<T> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data as T;

  let p = inflight.get(path) as Promise<T> | undefined;
  if (!p) {
    p = (async () => {
      const res = await fetch(path);
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
      cache.set(path, { at: Date.now(), data });
      if (cache.size > 200) cache.delete(cache.keys().next().value as string);
      return data as T;
    })();
    inflight.set(path, p);
    p.finally(() => inflight.delete(path)).catch(() => undefined);
  }

  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    p!.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export const catalogPaths = {
  suggest: (q: string) => `/api/catalog/suggest?q=${encodeURIComponent(q)}`,
  searchAll: (q: string) => `/api/catalog/search?q=${encodeURIComponent(q)}&type=all`,
  searchType: (q: string, type: 'songs' | 'albums' | 'artists' | 'playlists') =>
    `/api/catalog/search?q=${encodeURIComponent(q)}&type=${type}`,
  album: (id: string) => `/api/catalog/album/${encodeURIComponent(id)}`,
  artist: (id: string) => `/api/catalog/artist/${encodeURIComponent(id)}`,
  playlist: (id: string) => `/api/catalog/playlist/${encodeURIComponent(id)}`,
};

export interface CatalogResource<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

/** Fetches a catalog endpoint; pass `null` to skip. */
export function useCatalogResource<T>(path: string | null): CatalogResource<T> {
  const [state, setState] = useState<CatalogResource<T>>({ data: null, loading: Boolean(path), error: null });

  useEffect(() => {
    if (!path) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    const cached = cache.get(path);
    if (cached && Date.now() - cached.at < TTL_MS) {
      setState({ data: cached.data as T, loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    setState((s) => ({ data: s.data, loading: true, error: null }));
    fetchCatalog<T>(path, controller.signal)
      .then((data) => setState({ data, loading: false, error: null }))
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState({ data: null, loading: false, error: err instanceof Error ? err.message : 'Something went wrong' });
      });
    return () => controller.abort();
  }, [path]);

  return state;
}

/* ------------------------------------------------------------------ */
/* Conversions                                                         */
/* ------------------------------------------------------------------ */

export function catalogSongToTrack(item: CatalogItem, fallback?: { album?: string; artworkUrl?: string }): Track {
  return livePayloadToTrack({
    id: `ytm-${item.id}`,
    youtubeVideoId: item.id,
    title: item.title,
    artist: item.artist ?? '',
    album: item.album ?? fallback?.album ?? '',
    durationSec: item.durationSec ?? 0,
    artworkUrl: item.artworkUrl ?? fallback?.artworkUrl,
    year: item.year,
    source: 'yt_music',
  });
}

export const kindLabel = (kind: CatalogKind) =>
  kind === 'song' ? 'Song' : kind === 'album' ? 'Album' : kind === 'artist' ? 'Artist' : 'Playlist';

/** Upscale Google-hosted artwork URLs (=w544-h544 → bigger) for hero images. */
export function hiResArtwork(url: string | undefined, size = 1200): string | undefined {
  if (!url) return url;
  return url.replace(/=w\d+-h\d+/, `=w${size}-h${size}`).replace(/=s\d+(?=$|-)/, `=s${size}`);
}

/* ------------------------------------------------------------------ */
/* Artwork colour                                                       */
/* ------------------------------------------------------------------ */

/** Average (saturation-weighted) colour of an image; falls back to a seeded palette colour. */
export function useArtworkColor(url: string | undefined, seed = ''): string {
  const fb = fallbackArtworkPalette(seed || url || 'x').primary;
  const [color, setColor] = useState<string>(() => getCachedArtworkPalette(url)?.primary || fb);

  useEffect(() => {
    if (!url) {
      setColor(fb);
      return;
    }
    const cached = getCachedArtworkPalette(url)?.primary;
    if (cached) {
      setColor(cached);
      return;
    }
    let cancelled = false;
    void extractArtworkPalette(url, seed).then((palette) => {
      if (!cancelled) setColor(palette.primary);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  return color;
}
