import { useEffect, useState } from 'react';
import type { Track } from '../types/music';
import { livePayloadToTrack } from '../utils/liveTrack';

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

const colorCache = new Map<string, string>();
const FALLBACKS = ['#2b6cb0', '#7c3aed', '#be185d', '#0f766e', '#b45309', '#4338ca', '#0e7490'];

function fallbackColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return FALLBACKS[h % FALLBACKS.length];
}

/** Average (saturation-weighted) colour of an image; falls back to a seeded palette colour. */
export function useArtworkColor(url: string | undefined, seed = ''): string {
  const fb = fallbackColor(seed || url || 'x');
  const [color, setColor] = useState<string>(() => (url && colorCache.get(url)) || fb);

  useEffect(() => {
    if (!url) {
      setColor(fb);
      return;
    }
    const cached = colorCache.get(url);
    if (cached) {
      setColor(cached);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 24;
        c.height = 24;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('no ctx');
        ctx.drawImage(img, 0, 0, 24, 24);
        const px = ctx.getImageData(0, 0, 24, 24).data;
        let r = 0;
        let g = 0;
        let b = 0;
        let w = 0;
        for (let i = 0; i < px.length; i += 4) {
          const max = Math.max(px[i], px[i + 1], px[i + 2]);
          const min = Math.min(px[i], px[i + 1], px[i + 2]);
          const weight = 1 + (max - min) / 32 + (max > 40 ? 1 : 0);
          r += px[i] * weight;
          g += px[i + 1] * weight;
          b += px[i + 2] * weight;
          w += weight;
        }
        r /= w;
        g /= w;
        b /= w;
        // keep it rich but dark enough for white text
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const scale = lum > 150 ? 150 / lum : lum < 50 ? Math.min(2.2, 70 / Math.max(lum, 1)) : 1;
        const hex = `#${[r, g, b]
          .map((v) => Math.round(Math.min(255, v * scale)).toString(16).padStart(2, '0'))
          .join('')}`;
        colorCache.set(url, hex);
        if (!cancelled) setColor(hex);
      } catch {
        if (!cancelled) setColor(fb);
      }
    };
    img.onerror = () => {
      if (!cancelled) setColor(fb);
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  return color;
}
