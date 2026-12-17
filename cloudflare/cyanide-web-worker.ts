/**
 * Cyanide Web Worker — serves the Cyanide Web App & Edge Music API at https://f00lish.xyz/cyanide
 *
 * Routes:
 *   - f00lish.xyz/cyanide
 *   - f00lish.xyz/cyanide/*
 *
 * Bindings:
 *   - ASSETS_BUCKET (R2: cyanide-web-assets) — static web bundle built with CYANIDE_BASE=/cyanide/
 */

import {
  getAlbum,
  getArtist,
  getPlaylist,
  getSearchSuggestions,
  searchCatalog,
  searchEverything,
} from '../server/ytmCatalog.ts';
import { fetchExactSyncedLyrics } from '../server/lyricsProviders.ts';
import { pickBestMatch } from '../server/trackMatcher.ts';

interface R2ObjectBody {
  body: ReadableStream;
  httpMetadata?: { contentType?: string };
  httpEtag?: string;
}

interface R2BucketLike {
  get(key: string): Promise<R2ObjectBody | null>;
}

interface Env {
  ASSETS_BUCKET: R2BucketLike;
}

const PREFIX = '/cyanide';

function json(data: unknown, status = 200, cacheControl = 'no-store'): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    },
  });
}

function cleanParam(val: string | null, max = 140): string {
  return (val || '').trim().slice(0, max);
}

function contentTypeFor(key: string): string {
  if (key.endsWith('.html')) return 'text/html; charset=utf-8';
  if (key.endsWith('.js') || key.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (key.endsWith('.css')) return 'text/css; charset=utf-8';
  if (key.endsWith('.webmanifest') || key.endsWith('.json')) return 'application/manifest+json; charset=utf-8';
  if (key.endsWith('.png')) return 'image/png';
  if (key.endsWith('.ico')) return 'image/x-icon';
  if (key.endsWith('.svg')) return 'image/svg+xml';
  if (key.endsWith('.woff2')) return 'font/woff2';
  return 'application/octet-stream';
}

function catalogToLiveTrack(item: {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  artworkUrl?: string;
  year?: number;
}) {
  return {
    id: `ytm-${item.id}`,
    youtubeVideoId: item.id,
    title: item.title,
    artist: item.artist || 'Unknown Artist',
    album: item.album || 'Single',
    durationSec: item.durationSec || 210,
    artworkUrl: item.artworkUrl || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
    year: item.year || new Date().getFullYear(),
    source: 'yt_music',
  };
}

async function handleApi(apiPath: string, url: URL): Promise<Response> {
  try {
    if (apiPath === '/api/integrations/status') {
      return json({
        spotifyConfigured: false,
        googleConfigured: false,
        geminiConfigured: false,
        webMode: true,
      });
    }

    if (apiPath === '/api/auth/status') {
      return json({ spotify: null, google: null });
    }

    if (apiPath === '/api/catalog/suggest') {
      const q = cleanParam(url.searchParams.get('q'));
      if (!q) return json({ queries: [], items: [] });
      const data = await getSearchSuggestions(q);
      return json(data, 200, 'public, max-age=120');
    }

    if (apiPath === '/api/catalog/search') {
      const q = cleanParam(url.searchParams.get('q'));
      const type = cleanParam(url.searchParams.get('type'), 24) || 'all';
      if (!q) return json({ error: 'Missing search query' }, 400);
      if (type === 'all') {
        const data = await searchEverything(q);
        return json(data, 200, 'public, max-age=180');
      }
      if (!['songs', 'albums', 'artists', 'playlists'].includes(type)) {
        return json({ error: 'Unknown search type' }, 400);
      }
      const items = await searchCatalog(q, type as 'songs' | 'albums' | 'artists' | 'playlists', 36);
      return json({ items }, 200, 'public, max-age=180');
    }

    const detailMatch = apiPath.match(/^\/api\/catalog\/(album|artist|playlist)\/([A-Za-z0-9_-]{2,80})$/);
    if (detailMatch) {
      const [, kind, id] = detailMatch;
      const data =
        kind === 'album' ? await getAlbum(id) : kind === 'artist' ? await getArtist(id) : await getPlaylist(id);
      if (!data) return json({ error: 'Not found' }, 404);
      return json(data, 200, 'public, max-age=300');
    }

    if (apiPath === '/api/music/trending') {
      // Pull live top songs from YouTube Music Global Top Songs chart query
      const items = await searchCatalog('Top 100 Songs Global 2026', 'songs', 24);
      const tracks = items.map((item, idx) => ({
        ...catalogToLiveTrack(item),
        popularity: Math.max(40, 100 - idx * 2),
      }));
      return json({ tracks, source: 'yt_music' }, 200, 'public, max-age=600');
    }

    if (apiPath === '/api/music/search') {
      const q = cleanParam(url.searchParams.get('q'));
      const limit = Math.min(25, Math.max(1, Number(url.searchParams.get('limit') || 12)));
      if (!q) return json({ allItems: [] });
      const items = await searchCatalog(q, 'songs', limit);
      return json({ allItems: items.map(catalogToLiveTrack) }, 200, 'public, max-age=180');
    }

    if (apiPath === '/api/youtube/resolve') {
      const title = cleanParam(url.searchParams.get('title'));
      const artist = cleanParam(url.searchParams.get('artist'));
      const durationSec = Number(url.searchParams.get('durationSec') || 0);
      const exclude = new Set(
        (url.searchParams.get('exclude') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      if (!title) return json({ error: 'Missing title' }, 400);
      const candidates = await searchCatalog(`${title} ${artist}`.trim(), 'songs', 8);
      const filtered = candidates.filter((c) => !exclude.has(c.id));
      const best =
        pickBestMatch(
          { title, artist, durationSec },
          filtered.map((c) => ({
            id: c.id,
            title: c.title,
            artist: c.artist || '',
            durationSec: c.durationSec,
          })),
        )?.candidate ?? filtered[0];
      if (!best) return json({ error: 'No matching audio stream found' }, 404);
      const full = filtered.find((c) => c.id === best.id);
      return json(
        {
          videoId: best.id,
          title: full?.title || title,
          artist: full?.artist || artist,
          durationSec: full?.durationSec || durationSec || 210,
          artworkUrl: full?.artworkUrl || `https://i.ytimg.com/vi/${best.id}/hqdefault.jpg`,
        },
        200,
        'public, max-age=300',
      );
    }

    if (apiPath === '/api/youtube/radio') {
      const title = cleanParam(url.searchParams.get('title'));
      const artist = cleanParam(url.searchParams.get('artist'));
      const videoId = cleanParam(url.searchParams.get('videoId'), 20);
      const q = artist ? `${artist} similar songs` : title || 'popular music';
      const items = await searchCatalog(q, 'songs', 18);
      const tracks = items.filter((i) => i.id !== videoId).map(catalogToLiveTrack);
      return json({ items: tracks, tracks }, 200, 'public, max-age=300');
    }

    if (apiPath === '/api/lyrics/auto') {
      const title = cleanParam(url.searchParams.get('title'));
      const artist = cleanParam(url.searchParams.get('artist'));
      const album = cleanParam(url.searchParams.get('album'));
      const durationSec = Number(url.searchParams.get('durationSec') || 0);
      if (!title) return json({ found: false }, 400);
      const result = await fetchExactSyncedLyrics(title, artist, durationSec || 0);
      if (!result) return json({ found: false }, 200, 'public, max-age=300');
      return json(
        {
          found: true,
          source: result.provider,
          wordTimed: result.wordTimed,
          syncedLyrics: result.syncedLyrics,
          plainLyrics: result.plainLyrics,
        },
        200,
        'public, max-age=600',
      );
    }

    if (apiPath === '/api/sponsorblock/segments') {
      const videoId = cleanParam(url.searchParams.get('videoId'), 20);
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return json({ segments: [] });
      const sbRes = await fetch(
        `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${encodeURIComponent(
          JSON.stringify(['music_offtopic', 'intro']),
        )}`,
        { signal: AbortSignal.timeout(4000) },
      ).catch(() => null);
      if (!sbRes || !sbRes.ok) return json({ segments: [] }, 200, 'public, max-age=600');
      const raw = (await sbRes.json().catch(() => [])) as Array<{ category?: string; segment?: [number, number] }>;
      const segments = raw
        .filter((s) => Array.isArray(s.segment) && s.segment.length === 2)
        .map((s) => ({ category: s.category || 'intro', startSec: s.segment![0], endSec: s.segment![1] }));
      return json({ segments }, 200, 'public, max-age=600');
    }

    if (apiPath === '/api/metadata/genre' || apiPath === '/api/metadata/track-info') {
      const title = cleanParam(url.searchParams.get('title'));
      const artist = cleanParam(url.searchParams.get('artist'));
      if (!title) return json({ found: false });
      const itRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(`${title} ${artist}`.trim())}&entity=song&limit=3`,
        { signal: AbortSignal.timeout(5000) },
      ).catch(() => null);
      if (!itRes || !itRes.ok) return json({ found: false });
      const data = (await itRes.json().catch(() => null)) as {
        results?: Array<{
          trackName?: string;
          artistName?: string;
          collectionName?: string;
          primaryGenreName?: string;
          releaseDate?: string;
          country?: string;
        }>;
      } | null;
      const hit = data?.results?.[0];
      if (!hit) return json({ found: false });
      if (apiPath === '/api/metadata/genre') {
        return json({ found: true, genre: hit.primaryGenreName || 'Music' }, 200, 'public, max-age=3600');
      }
      return json(
        {
          found: true,
          source: 'Apple Music Catalog',
          title: hit.trackName || title,
          artist: hit.artistName || artist,
          album: hit.collectionName || '',
          releaseDate: hit.releaseDate ? hit.releaseDate.slice(0, 10) : '',
          country: hit.country || '',
          tags: hit.primaryGenreName ? [hit.primaryGenreName] : [],
        },
        200,
        'public, max-age=3600',
      );
    }

    return json({ error: 'Endpoint not available in web mode' }, 404);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Server error' }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    // Canonicalize /cyanide -> /cyanide/
    if (pathname === PREFIX) {
      return Response.redirect(`${url.origin}${PREFIX}/${url.search}`, 301);
    }

    const subPath = pathname.startsWith(`${PREFIX}/`) ? pathname.slice(PREFIX.length) : pathname;

    // Edge API routes under /cyanide/api/*
    if (subPath.startsWith('/api/')) {
      return handleApi(subPath, url);
    }

    // Static assets from R2
    let key = subPath.replace(/^\/+/, '');
    if (!key) key = 'index.html';

    let obj = await env.ASSETS_BUCKET.get(key);
    if (!obj && !key.includes('.')) {
      key = 'index.html';
      obj = await env.ASSETS_BUCKET.get(key);
    }
    if (!obj) {
      return new Response('Not Found', { status: 404 });
    }

    const isHashedAsset = key.startsWith('assets/');
    const headers = new Headers();
    headers.set('Content-Type', obj.httpMetadata?.contentType || contentTypeFor(key));
    headers.set(
      'Cache-Control',
      isHashedAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
    );
    if (obj.httpEtag) headers.set('ETag', obj.httpEtag);

    return new Response(obj.body, { status: 200, headers });
  },
};
