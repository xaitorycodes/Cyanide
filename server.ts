import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteProviderSession,
  getCloudApiUrl,
  getCookieOptions,
  getGoogleRedirectUri,
  getProviderSession,
  getRedirectUri,
  getSpotifyRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveProviderSession,
} from './server/oauthHelpers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

// Lazy shared Gemini client (server-side only; re-initializes if key changes)
let cachedGemini: GoogleGenAI | null = null;
let cachedGeminiKey = '';
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';
  if (!apiKey) return null;
  if (!cachedGemini || cachedGeminiKey !== apiKey) {
    cachedGeminiKey = apiKey;
    cachedGemini = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedGemini;
}

// Cached public config from f00lish.xyz Cloudflare Worker (allows public .exe builds with zero local secrets)
interface CloudPublicConfig {
  geminiConfigured?: boolean;
  spotifyConfigured?: boolean;
  googleConfigured?: boolean;
  spotifyClientId?: string;
  googleClientId?: string;
  discordClientId?: string;
}
let cloudConfigCache: { data: CloudPublicConfig; fetchedAt: number } | null = null;
async function getCloudPublicConfig(force = false): Promise<CloudPublicConfig> {
  if (!force && cloudConfigCache && Date.now() - cloudConfigCache.fetchedAt < 120_000) {
    return cloudConfigCache.data;
  }
  try {
    const res = await fetch(`${getCloudApiUrl()}/api/cyanide/config`, {
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const data = (await res.json()) as CloudPublicConfig;
      cloudConfigCache = { data, fetchedAt: Date.now() };
      return data;
    }
  } catch {
    // Cloud Worker unreachable or not yet deployed
  }
  return cloudConfigCache?.data ?? {};
}

// Spotify Client Credentials token cache
let spotifyTokenCache: { token: string; expiresAt: number } | null = null;
async function getSpotifyAppToken(): Promise<string | null> {
  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  if (spotifyTokenCache && Date.now() < spotifyTokenCache.expiresAt - 30_000) {
    return spotifyTokenCache.token;
  }

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  spotifyTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return data.access_token;
}

// Music Together in-memory room store (capped to prevent unbounded memory growth)
interface TogetherMessage {
  id: string;
  sender: string;
  text: string;
  sentAt: number;
}

interface TogetherRoom {
  code: string;
  name: string;
  host: string;
  participants: string[];
  trackId: string;
  trackTitle: string;
  trackArtist: string;
  isPlaying: boolean;
  positionSec: number;
  updatedAt: number;
  messages: TogetherMessage[];
}

const rooms = new Map<string, TogetherRoom>();
const MAX_ROOMS = 200;

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

function sanitizeShortText(input: unknown, maxLen: number): string {
  if (typeof input !== 'string') return '';
  return input.trim().slice(0, maxLen);
}

const ROOM_CODE_REGEX = /^[A-Z0-9]{4,8}$/;
const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));
  app.use(cookieParser());

  // 1. Read-only integration readiness status (never exposes key values)
  app.get('/api/integrations/status', async (_req: Request, res: Response) => {
    const cloudCfg = await getCloudPublicConfig();
    const hasSpotify =
      Boolean(process.env.SPOTIFY_CLIENT_ID?.trim() && process.env.SPOTIFY_CLIENT_SECRET?.trim()) ||
      Boolean(cloudCfg.spotifyConfigured);
    const hasGoogle =
      Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()) ||
      Boolean(cloudCfg.googleConfigured);
    res.json({
      gemini: Boolean(process.env.GEMINI_API_KEY?.trim()) || Boolean(cloudCfg.geminiConfigured),
      spotify: hasSpotify,
      spotifyOAuth: hasSpotify,
      googleOAuth: hasGoogle,
      discord: Boolean(process.env.DISCORD_CLIENT_ID?.trim()) || Boolean(cloudCfg.discordClientId),
      listenbrainz: Boolean(process.env.LISTENBRAINZ_TOKEN?.trim()),
      yumaScrobbler: true,
      trackInsights: true,
      lrclib: true,
      sponsorblock: true,
      musicTogether: true,
    });
  });

  // 2. Gemini Server-Side AI Lyrics Translation & Romanization (uses local key or f00lish.xyz Worker)
  app.post('/api/ai/translate-lyrics', async (req: Request, res: Response) => {
    const body = req.body as {
      lines?: unknown;
      targetLanguage?: unknown;
      trackTitle?: unknown;
      artist?: unknown;
    };

    if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 80) {
      res.status(400).json({ error: 'Provide between 1 and 80 lyric lines to translate.' });
      return;
    }

    const cleanLines = body.lines
      .map((l) => (typeof l === 'string' ? l.trim().slice(0, 220) : ''))
      .filter((l) => l.length > 0);

    if (cleanLines.length === 0) {
      res.status(400).json({ error: 'No non-empty lyric lines provided.' });
      return;
    }

    const targetLanguage = sanitizeShortText(body.targetLanguage, 40) || 'English';
    const trackTitle = sanitizeShortText(body.trackTitle, 120) || 'Unknown Track';
    const artist = sanitizeShortText(body.artist, 120) || 'Unknown Artist';

    const ai = getGeminiClient();
    if (!ai) {
      // Fallback to public f00lish.xyz Worker AI proxy so public .exe builds work with zero local keys
      try {
        const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/ai/translate-lyrics`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: cleanLines, targetLanguage, trackTitle, artist }),
          signal: AbortSignal.timeout(18_000),
        });
        const cloudData = (await cloudRes.json()) as {
          targetLanguage?: string;
          items?: Array<{ index: number; romanized?: string; translation?: string }>;
          error?: string;
        };
        if (cloudRes.ok && Array.isArray(cloudData.items)) {
          res.json({ targetLanguage: cloudData.targetLanguage || targetLanguage, items: cloudData.items });
          return;
        }
        res.status(cloudRes.status === 429 ? 429 : 503).json({
          error: cloudData.error || 'Gemini API key is not configured yet on local .env or f00lish.xyz Worker.',
        });
        return;
      } catch {
        res.status(503).json({
          error: 'Gemini API key is not configured yet. Deploy the f00lish.xyz Worker or set GEMINI_API_KEY in .env.',
        });
        return;
      }
    }

    try {
      const prompt = [
        `Song: "${trackTitle}" by ${artist}`,
        `Target translation language: ${targetLanguage}`,
        `Translate each lyric line naturally while preserving poetic rhythm and provide a phonetic romanization if the source line uses non-Latin script (otherwise repeat a clean pronunciation or empty string).`,
        `Return exactly ${cleanLines.length} items in the exact same order:`,
        ...cleanLines.map((line, i) => `${i}: ${line}`),
      ].join('\n');

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: prompt,
        system_instruction:
          'You are YumaPlayer AI Lyrics Translator. Return concise, faithful poetic translations and romanizations in strict JSON matching the schema.',
        store: false,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    index: { type: 'integer' },
                    romanized: { type: 'string' },
                    translation: { type: 'string' },
                  },
                  required: ['index', 'romanized', 'translation'],
                },
              },
            },
            required: ['items'],
          },
        },
      });

      const rawJson = interaction.output_text?.trim();
      if (!rawJson) {
        res.status(502).json({ error: 'Gemini returned an empty response.' });
        return;
      }

      const parsed = JSON.parse(rawJson) as {
        items?: Array<{ index: number; romanized?: string; translation?: string }>;
      };

      res.json({
        targetLanguage,
        items: Array.isArray(parsed.items) ? parsed.items : [],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to translate lyrics';
      res.status(502).json({ error: message });
    }
  });

  // 3. Real LRCLIB Synced Lyrics Search Proxy (fixed allowlisted host)
  app.get('/api/lyrics/search', async (req: Request, res: Response) => {
    const title = sanitizeShortText(req.query.title, 120);
    const artist = sanitizeShortText(req.query.artist, 120);
    if (!title) {
      res.status(400).json({ error: 'Missing track title' });
      return;
    }

    try {
      const params = new URLSearchParams();
      params.set('track_name', title);
      if (artist) params.set('artist_name', artist);

      const upstream = await fetch(`https://lrclib.net/api/search?${params.toString()}`, {
        headers: { 'User-Agent': 'YumaPlayer-Web/1.2.0' },
      });

      if (!upstream.ok) {
        res.status(502).json({ error: `LRCLIB responded with ${upstream.status}` });
        return;
      }

      const data = (await upstream.json()) as Array<{
        id: number;
        trackName: string;
        artistName: string;
        albumName: string;
        duration: number;
        syncedLyrics: string | null;
        plainLyrics: string | null;
      }>;

      res.json({
        results: (Array.isArray(data) ? data : []).slice(0, 6).map((item) => ({
          id: item.id,
          trackName: item.trackName,
          artistName: item.artistName,
          albumName: item.albumName,
          duration: item.duration,
          syncedLyrics: item.syncedLyrics,
          plainLyrics: item.plainLyrics,
        })),
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach LRCLIB service.' });
    }
  });

  // 4. Real SponsorBlock Segment Lookup (fixed allowlisted host)
  app.get('/api/sponsorblock/segments', async (req: Request, res: Response) => {
    const videoId = sanitizeShortText(req.query.videoId, 20);
    if (!VIDEO_ID_REGEX.test(videoId)) {
      res.status(400).json({ error: 'Invalid YouTube video ID format.' });
      return;
    }

    try {
      const url = `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=["music_offtopic","sponsor","intro","outro"]`;
      const upstream = await fetch(url);
      if (upstream.status === 404) {
        res.json({ segments: [] });
        return;
      }
      if (!upstream.ok) {
        res.status(502).json({ error: 'SponsorBlock upstream error' });
        return;
      }
      const data = await upstream.json();
      res.json({ segments: Array.isArray(data) ? data : [] });
    } catch {
      res.status(502).json({ error: 'Unable to reach SponsorBlock.' });
    }
  });

  // 5. Free Combined Track Insights (MusicBrainz + iTunes Search API — zero keys required, allowlisted hosts)
  app.get('/api/metadata/track-info', async (req: Request, res: Response) => {
    const title = sanitizeShortText(req.query.title, 120);
    const artist = sanitizeShortText(req.query.artist, 120);
    if (!title) {
      res.status(400).json({ error: 'Provide a track title.' });
      return;
    }

    const safeTitle = title.replace(/"/g, '');
    const safeArtist = artist.replace(/"/g, '');
    const term = safeArtist ? `${safeTitle} ${safeArtist}` : safeTitle;

    const [mbResult, itunesResult] = await Promise.allSettled([
      (async () => {
        const luceneQuery = safeArtist
          ? `recording:"${safeTitle}" AND artist:"${safeArtist}"`
          : `recording:"${safeTitle}"`;
        const params = new URLSearchParams({ query: luceneQuery, fmt: 'json', limit: '2' });
        const upstream = await fetch(`https://musicbrainz.org/ws/2/recording/?${params.toString()}`, {
          headers: {
            'User-Agent': 'YumaPlayer-Windows/1.2.0 (https://github.com/MuwMix/YumaPlayer)',
            Accept: 'application/json',
          },
        });
        if (!upstream.ok) return null;
        const data = (await upstream.json()) as {
          recordings?: Array<{
            id: string;
            title: string;
            length?: number;
            score?: number;
            'artist-credit'?: Array<{ name?: string }>;
            releases?: Array<{ title?: string; date?: string; country?: string }>;
            tags?: Array<{ name?: string; count?: number }>;
          }>;
        };
        return data.recordings?.[0] ?? null;
      })(),
      (async () => {
        const params = new URLSearchParams({ term, media: 'music', entity: 'song', limit: '2' });
        const upstream = await fetch(`https://itunes.apple.com/search?${params.toString()}`);
        if (!upstream.ok) return null;
        const data = (await upstream.json()) as {
          results?: Array<{
            trackName?: string;
            artistName?: string;
            collectionName?: string;
            releaseDate?: string;
            primaryGenreName?: string;
            country?: string;
            trackTimeMillis?: number;
          }>;
        };
        return data.results?.[0] ?? null;
      })(),
    ]);

    const mb = mbResult.status === 'fulfilled' ? mbResult.value : null;
    const itunes = itunesResult.status === 'fulfilled' ? itunesResult.value : null;

    if (!mb && !itunes) {
      res.json({ found: false });
      return;
    }

    const mbTags = (mb?.tags ?? [])
      .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
      .map((t) => t.name)
      .filter((x): x is string => Boolean(x));
    const mergedTags = Array.from(
      new Set([itunes?.primaryGenreName, ...mbTags].filter((x): x is string => Boolean(x))),
    ).slice(0, 5);

    const releaseDate =
      mb?.releases?.[0]?.date ??
      (itunes?.releaseDate ? itunes.releaseDate.slice(0, 10) : null);

    res.json({
      found: true,
      source: mb && itunes ? 'MusicBrainz + Apple Catalog' : mb ? 'MusicBrainz' : 'Apple Catalog',
      title: mb?.title ?? itunes?.trackName ?? title,
      artist:
        (mb?.['artist-credit']?.map((a) => a.name).filter(Boolean).join(', ') || itunes?.artistName) ??
        artist,
      album: mb?.releases?.[0]?.title ?? itunes?.collectionName ?? null,
      releaseDate,
      country: mb?.releases?.[0]?.country ?? itunes?.country ?? null,
      durationSec: mb?.length
        ? Math.round(mb.length / 1000)
        : itunes?.trackTimeMillis
          ? Math.round(itunes.trackTimeMillis / 1000)
          : null,
      tags: mergedTags,
    });
  });

  // 5b. Free MusicBrainz Track Metadata Lookup (no API key required, fixed allowlisted host)
  app.get('/api/musicbrainz/track-info', async (req: Request, res: Response) => {
    const title = sanitizeShortText(req.query.title, 120);
    const artist = sanitizeShortText(req.query.artist, 120);
    if (!title) {
      res.status(400).json({ error: 'Provide a track title.' });
      return;
    }

    try {
      const safeTitle = title.replace(/"/g, '');
      const safeArtist = artist.replace(/"/g, '');
      const luceneQuery = safeArtist
        ? `recording:"${safeTitle}" AND artist:"${safeArtist}"`
        : `recording:"${safeTitle}"`;
      const params = new URLSearchParams({
        query: luceneQuery,
        fmt: 'json',
        limit: '3',
      });

      const upstream = await fetch(`https://musicbrainz.org/ws/2/recording/?${params.toString()}`, {
        headers: {
          'User-Agent': 'YumaPlayer-Windows/1.2.0 (https://github.com/MuwMix/YumaPlayer)',
          Accept: 'application/json',
        },
      });
      if (!upstream.ok) {
        res.status(502).json({ error: `MusicBrainz responded with ${upstream.status}` });
        return;
      }

      const data = (await upstream.json()) as {
        recordings?: Array<{
          id: string;
          title: string;
          length?: number;
          score?: number;
          'artist-credit'?: Array<{ name?: string }>;
          releases?: Array<{ title?: string; date?: string; country?: string }>;
          tags?: Array<{ name?: string; count?: number }>;
        }>;
      };

      const best = data.recordings?.[0];
      if (!best) {
        res.json({ found: false });
        return;
      }

      const release = best.releases?.[0];
      const artistCredits = (best['artist-credit'] ?? [])
        .map((a) => a.name)
        .filter((x): x is string => Boolean(x))
        .join(', ');
      const tags = (best.tags ?? [])
        .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
        .map((t) => t.name)
        .filter((x): x is string => Boolean(x))
        .slice(0, 5);

      res.json({
        found: true,
        mbid: best.id,
        title: best.title,
        artist: artistCredits || artist,
        album: release?.title || null,
        releaseDate: release?.date || null,
        country: release?.country || null,
        durationSec: best.length ? Math.round(best.length / 1000) : null,
        score: best.score ?? null,
        tags,
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach MusicBrainz.' });
    }
  });

  // 5c. Free ListenBrainz Scrobbling Proxy (fixed allowlisted host)
  app.post('/api/listenbrainz/scrobble', async (req: Request, res: Response) => {
    const token = process.env.LISTENBRAINZ_TOKEN?.trim();
    if (!token) {
      res.status(503).json({
        error: 'ListenBrainz token not configured. Add LISTENBRAINZ_TOKEN (free from listenbrainz.org/settings) in Settings > Secrets.',
      });
      return;
    }

    const body = req.body as {
      title?: unknown;
      artist?: unknown;
      album?: unknown;
      durationSec?: unknown;
      listenType?: unknown;
    };
    const title = sanitizeShortText(body.title, 120);
    const artist = sanitizeShortText(body.artist, 120);
    const album = sanitizeShortText(body.album, 120);
    if (!title || !artist) {
      res.status(400).json({ error: 'Provide track title and artist to scrobble.' });
      return;
    }

    const listenType = body.listenType === 'playing_now' ? 'playing_now' : 'single';
    const trackMeta: Record<string, unknown> = {
      artist_name: artist,
      track_name: title,
    };
    if (album) trackMeta.release_name = album;
    if (typeof body.durationSec === 'number' && Number.isFinite(body.durationSec) && body.durationSec > 0) {
      trackMeta.additional_info = { duration_ms: Math.round(body.durationSec * 1000), media_player: 'YumaPlayer' };
    }

    const payloadEntry: Record<string, unknown> = { track_metadata: trackMeta };
    if (listenType === 'single') {
      payloadEntry.listened_at = Math.floor(Date.now() / 1000);
    }

    try {
      const upstream = await fetch('https://api.listenbrainz.org/1/submit-listens', {
        method: 'POST',
        headers: {
          Authorization: `Token ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          listen_type: listenType,
          payload: [payloadEntry],
        }),
      });
      if (!upstream.ok) {
        res.status(502).json({ error: `ListenBrainz rejected scrobble (${upstream.status}). Check LISTENBRAINZ_TOKEN.` });
        return;
      }
      res.json({ ok: true, listenType });
    } catch {
      res.status(502).json({ error: 'Unable to reach ListenBrainz.' });
    }
  });

  // Helper: Parse duration string like "3:22" or "1:04:12" to seconds
  function parseDurationLabel(label: string): number {
    const parts = label.split(':').map((p) => Number.parseInt(p, 10));
    if (parts.some((n) => !Number.isFinite(n))) return 200;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 200;
  }

  const ALLOWED_ARTWORK_HOSTS = new Set([
    'yt3.googleusercontent.com',
    'lh3.googleusercontent.com',
    'i.ytimg.com',
  ]);

  function upgradeThumbUrl(url: string | undefined, videoId: string): string {
    if (!url) return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    let resolved = url;
    try {
      const parsed = new URL(url);
      const proxiedHost = parsed.searchParams.get('host');
      if (proxiedHost && ALLOWED_ARTWORK_HOSTS.has(proxiedHost)) {
        resolved = `https://${proxiedHost}${parsed.pathname}`;
      }
    } catch {
      // Keep original URL if parsing fails
    }
    if (resolved.includes('googleusercontent.com') && /=w\d+-h\d+/.test(resolved)) {
      return resolved.replace(/=w\d+-h\d+[^&]*/, '=w544-h544-l90-rj');
    }
    return resolved;
  }

  interface LiveTrackResult {
    id: string;
    title: string;
    artist: string;
    album: string;
    durationSec: number;
    artworkUrl: string;
    youtubeVideoId?: string;
    previewUrl?: string | null;
    popularity?: number;
    year?: number;
    source: 'yt_music' | 'spotify';
  }

  // Score search candidates so popular official studio versions always rank ahead of covers/remixes/karaoke
  function computeTrackRankScore(item: LiveTrackResult, query: string): number {
    const qLower = query.toLowerCase();
    const titleLower = item.title.toLowerCase();
    const artistLower = item.artist.toLowerCase();
    let score = typeof item.popularity === 'number' ? item.popularity : 55;

    if (titleLower === qLower || `${artistLower} ${titleLower}`.includes(qLower)) score += 18;
    else if (titleLower.includes(qLower) || artistLower.includes(qLower)) score += 10;

    // Penalize unofficial variants unless explicitly requested in the query
    const noiseTerms = ['karaoke', 'tribute', 'cover', 'sped up', 'slowed', 'nightcore', '8d audio', 'instrumental', 'piano version', 'ringtone', 'chipmunk'];
    for (const term of noiseTerms) {
      if (titleLower.includes(term) && !qLower.includes(term)) {
        score -= 38;
      }
    }
    if (/(official\s*music\s*video|live\s+at|live\s+from)/i.test(item.title) && !/(live|video)/i.test(qLower)) {
      score -= 10;
    }
    return score;
  }

  async function searchYouTubeMusicDirect(query: string, limit: number): Promise<LiveTrackResult[]> {
    const upstream = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://music.youtube.com',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20250317.01.00',
            hl: 'en',
            gl: 'US',
          },
        },
        query,
        params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!upstream.ok) return [];
    const data = (await upstream.json()) as Record<string, unknown>;
    const results: LiveTrackResult[] = [];
    const seen = new Set<string>();

    function walk(node: unknown) {
      if (!node || typeof node !== 'object' || results.length >= limit) return;
      const obj = node as Record<string, unknown>;
      if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
        const r = obj.musicResponsiveListItemRenderer as Record<string, unknown>;
        const playlistItemData = r.playlistItemData as { videoId?: string } | undefined;
        const overlay = r.overlay as {
          musicItemThumbnailOverlayRenderer?: {
            content?: {
              musicPlayButtonRenderer?: {
                playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
              };
            };
          };
        } | undefined;
        const vid =
          playlistItemData?.videoId ||
          overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint
            ?.watchEndpoint?.videoId;

        if (vid && VIDEO_ID_REGEX.test(vid) && !seen.has(vid)) {
          seen.add(vid);
          const thumbs =
            (
              r.thumbnail as {
                musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
              }
            )?.musicThumbnailRenderer?.thumbnail?.thumbnails ?? [];
          const bestThumb = thumbs[thumbs.length - 1]?.url;

          const cols = (r.flexColumns as Array<{
            musicResponsiveListItemFlexColumnRenderer?: {
              text?: { runs?: Array<{ text?: string }> };
            };
          }>) ?? [];

          const title =
            cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
              ?.map((x) => x.text ?? '')
              .join('')
              .trim() ?? '';

          const metaParts = (
            cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
              ?.map((x) => x.text ?? '')
              .join('') ?? ''
          )
            .split('•')
            .map((s) => s.trim())
            .filter(Boolean);

          const cleanParts = metaParts.filter((p) => !/^(Song|Video|Single|EP)$/i.test(p));
          const lastPart = cleanParts[cleanParts.length - 1] ?? '';
          const hasDuration = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(lastPart);
          const durationSec = hasDuration ? parseDurationLabel(lastPart) : 205;
          const withoutDur = hasDuration ? cleanParts.slice(0, -1) : cleanParts;
          const artist = withoutDur[0] || 'YouTube Music';
          const album = withoutDur[1] || title;

          if (title) {
            results.push({
              id: `ytm-${vid}`,
              youtubeVideoId: vid,
              title,
              artist,
              album,
              durationSec,
              artworkUrl: upgradeThumbUrl(bestThumb, vid),
              source: 'yt_music',
            });
          }
        }
      }
      for (const val of Object.values(obj)) {
        if (results.length >= limit) break;
        walk(val);
      }
    }

    walk(data);
    return results;
  }

  async function searchYouTubeMusicPiped(
    query: string,
    limit: number,
    filter: 'music_songs' | 'music_videos' = 'music_songs',
  ): Promise<LiveTrackResult[]> {
    const upstream = await fetch(
      `https://api.piped.private.coffee/search?q=${encodeURIComponent(query)}&filter=${filter}`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!upstream.ok) return [];
    const data = (await upstream.json()) as {
      items?: Array<{
        url?: string;
        title?: string;
        thumbnail?: string;
        uploaderName?: string;
        duration?: number;
      }>;
    };
    const results: LiveTrackResult[] = [];
    const seen = new Set<string>();
    for (const item of data.items ?? []) {
      if (results.length >= limit) break;
      const match = item.url?.match(/[?&]v=([A-Za-z0-9_-]{11})/);
      const vid = match?.[1];
      if (!vid || !VIDEO_ID_REGEX.test(vid) || seen.has(vid) || !item.title) continue;
      seen.add(vid);
      results.push({
        id: `ytm-${vid}`,
        youtubeVideoId: vid,
        title: item.title.trim(),
        artist: (item.uploaderName || 'YouTube Music').replace(/\s*-\s*Topic$/i, '').trim(),
        album: item.title.trim(),
        durationSec: typeof item.duration === 'number' && item.duration > 0 ? item.duration : 205,
        artworkUrl: upgradeThumbUrl(item.thumbnail, vid),
        source: 'yt_music',
      });
    }
    return results;
  }

  async function searchYouTubeMusic(query: string, limit = 18): Promise<LiveTrackResult[]> {
    const capped = Math.max(1, Math.min(25, limit));
    try {
      const direct = await searchYouTubeMusicDirect(query, capped);
      if (direct.length > 0) return direct;
    } catch {
      // Fall through to Piped YouTube Music mirror
    }
    try {
      const songs = await searchYouTubeMusicPiped(query, capped, 'music_songs');
      if (songs.length >= Math.min(6, capped)) return songs;
      // Supplement with music_videos for remixes, live versions, or underground uploads
      const videos = await searchYouTubeMusicPiped(query, capped, 'music_videos').catch(() => []);
      const seen = new Set(songs.map((s) => s.youtubeVideoId));
      const combined = [...songs];
      for (const v of videos) {
        if (combined.length >= capped) break;
        if (!seen.has(v.youtubeVideoId)) {
          seen.add(v.youtubeVideoId);
          combined.push(v);
        }
      }
      return combined;
    } catch {
      return [];
    }
  }

  async function searchSpotifyCatalog(
    q: string,
    limit = 18,
  ): Promise<{ items: LiveTrackResult[]; provider: string; note?: string }> {
    const capped = Math.max(1, Math.min(25, limit));
    const token = await getSpotifyAppToken();
    if (token) {
      try {
        const upstream = await fetch(
          `https://api.spotify.com/v1/search?type=track&limit=${capped}&market=US&q=${encodeURIComponent(q)}`,
          { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4500) },
        );
        if (upstream.ok) {
          const data = (await upstream.json()) as {
            tracks?: {
              items?: Array<{
                id: string;
                name: string;
                duration_ms: number;
                popularity?: number;
                artists: Array<{ name: string }>;
                album: { name: string; release_date?: string; images?: Array<{ url: string }> };
                preview_url: string | null;
              }>;
            };
          };
          const items: LiveTrackResult[] = (data.tracks?.items ?? []).map((t) => ({
            id: `sp-${t.id}`,
            title: t.name,
            artist: t.artists.map((a) => a.name).join(', '),
            album: t.album.name,
            durationSec: Math.round(t.duration_ms / 1000),
            artworkUrl: t.album.images?.[0]?.url ?? '',
            previewUrl: null,
            popularity: typeof t.popularity === 'number' ? t.popularity : 60,
            year: t.album.release_date ? Number.parseInt(t.album.release_date.slice(0, 4), 10) || undefined : undefined,
            source: 'spotify',
          }));
          if (items.length > 0) {
            items.sort((a, b) => computeTrackRankScore(b, q) - computeTrackRankScore(a, q));
            return { items, provider: 'spotify' };
          }
        }
      } catch {
        // Fall through to resilient high-res catalog bridge
      }
    }

    const [deezerRes, itunesRes] = await Promise.all([
      fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=${capped}`, {
        signal: AbortSignal.timeout(4500),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=${capped}`, {
        signal: AbortSignal.timeout(4500),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    const merged: LiveTrackResult[] = [];
    const seenKeys = new Set<string>();
    const addUnique = (item: LiveTrackResult) => {
      const k = `${item.title.toLowerCase().replace(/[^a-z0-9]/g, '')}::${item.artist.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      if (!seenKeys.has(k) && merged.length < capped) {
        seenKeys.add(k);
        merged.push(item);
      }
    };

    const dzList = (deezerRes as {
      data?: Array<{
        id: number;
        title?: string;
        duration?: number;
        rank?: number;
        preview?: string;
        artist?: { name?: string };
        album?: { title?: string; cover_xl?: string; cover_big?: string };
      }>;
    } | null)?.data ?? [];

    // Sort Deezer hits by real popularity rank descending first
    const sortedDz = [...dzList].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0));

    for (const d of sortedDz) {
      if (!d.title) continue;
      const pop = d.rank ? Math.max(15, Math.min(100, Math.round((d.rank / 1_000_000) * 100))) : 55;
      addUnique({
        id: `sp-dz-${d.id}`,
        title: d.title,
        artist: d.artist?.name ?? 'Unknown Artist',
        album: d.album?.title ?? d.title,
        durationSec: d.duration && d.duration > 0 ? d.duration : 200,
        artworkUrl: d.album?.cover_xl || d.album?.cover_big || '',
        previewUrl: null,
        popularity: pop,
        source: 'spotify',
      });
    }

    const itunesList = (itunesRes as {
      results?: Array<{
        trackId: number;
        trackName: string;
        artistName: string;
        collectionName?: string;
        trackTimeMillis?: number;
        artworkUrl100?: string;
        previewUrl?: string;
        releaseDate?: string;
      }>;
    } | null)?.results ?? [];

    for (let i = 0; i < itunesList.length; i++) {
      const t = itunesList[i];
      addUnique({
        id: `sp-cat-${t.trackId}`,
        title: t.trackName,
        artist: t.artistName,
        album: t.collectionName ?? t.trackName,
        durationSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : 200,
        artworkUrl: t.artworkUrl100 ? t.artworkUrl100.replace('100x100bb', '600x600bb') : '',
        previewUrl: null,
        popularity: Math.max(35, 82 - i * 3),
        year: t.releaseDate ? Number.parseInt(t.releaseDate.slice(0, 4), 10) || undefined : undefined,
        source: 'spotify',
      });
    }

    merged.sort((a, b) => computeTrackRankScore(b, q) - computeTrackRankScore(a, q));

    return {
      items: merged,
      provider: 'catalog-bridge',
      note: token
        ? 'Spotify API is in Development Mode (403) — bridged via HD catalog + YouTube full-track playback.'
        : 'Bridged via HD catalog + YouTube full-track playback.',
    };
  }

  // 6a. Live YouTube Music Search (real songs + high-res square album covers + videoId)
  app.get('/api/youtube/search', async (req: Request, res: Response) => {
    const q = sanitizeShortText(req.query.q, 140);
    const limit = Math.max(1, Math.min(25, Number(req.query.limit) || 18));
    if (!q) {
      res.status(400).json({ error: 'Missing search query' });
      return;
    }
    try {
      const items = await searchYouTubeMusic(q, limit);
      res.json({ items });
    } catch {
      res.status(502).json({ error: 'Unable to reach YouTube Music search.' });
    }
  });

  // Helper: tokenize normalized words for strict title/artist matching so wrong songs are never pulled
  function extractMatchTokens(raw: string): string[] {
    const stop = new Set(['the', 'and', 'for', 'with', 'feat', 'ft', 'official', 'audio', 'video', 'music', 'song', 'version', 'remastered', 'remaster', 'explicit']);
    return raw
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !stop.has(w));
  }

  // 6b. Strictly resolve a track to the exact studio YouTube Music videoId + cover (never unrelated songs)
  async function resolveBestYouTubeAudio(
    title: string,
    artist: string,
    expectedDurationSec = 0,
    excludeVideoIds: string | string[] = '',
  ): Promise<LiveTrackResult | null> {
    const cleanTitle = cleanTrackQueryTitle(title) || title;
    const cleanArtist = cleanArtistQuery(artist) || artist;
    const q = cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle;

    const excludedSet = new Set(
      (Array.isArray(excludeVideoIds) ? excludeVideoIds : excludeVideoIds.split(','))
        .map((id) => id.trim())
        .filter((id) => VIDEO_ID_REGEX.test(id)),
    );

    // Search official YouTube Music Songs first; also query Topic / audio when recovering from an embed error
    const [primary, secondary] = await Promise.all([
      searchYouTubeMusic(q, 10).catch(() => [] as LiveTrackResult[]),
      excludedSet.size > 0
        ? searchYouTubeMusic(`${q} topic`, 6).catch(() => [] as LiveTrackResult[])
        : Promise.resolve([] as LiveTrackResult[]),
    ]);

    const pool: LiveTrackResult[] = [];
    const seen = new Set<string>();
    const addCandidate = (c: LiveTrackResult) => {
      if (!c.youtubeVideoId || excludedSet.has(c.youtubeVideoId) || seen.has(c.youtubeVideoId)) return;
      seen.add(c.youtubeVideoId);
      pool.push(c);
    };
    primary.forEach(addCandidate);
    secondary.forEach(addCandidate);

    if (pool.length === 0) {
      const alt = await searchYouTubeMusic(`${q} official audio`, 6).catch(() => [] as LiveTrackResult[]);
      alt.forEach(addCandidate);
    }

    if (pool.length === 0) return null;

    const titleLow = cleanTitle.toLowerCase();
    const artistLow = cleanArtist.toLowerCase();
    const titleTokens = extractMatchTokens(cleanTitle);
    const artistTokens = extractMatchTokens(cleanArtist);

    let best: LiveTrackResult | null = null;
    let bestScore = -1e9;

    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      const cTitleClean = cleanTrackQueryTitle(c.title).toLowerCase();
      const cTitle = c.title.toLowerCase();
      const cArtist = c.artist.toLowerCase();
      const combined = `${cTitle} ${cArtist}`;

      let score = 60 - i * 3;

      // Strict title match scoring
      if (cTitleClean === titleLow || cTitle === titleLow) {
        score += 70;
      } else if (cTitle.includes(titleLow)) {
        score += 45;
      } else if (titleTokens.length > 0) {
        const matchedTitleTokens = titleTokens.filter((t) => cTitle.includes(t));
        const ratio = matchedTitleTokens.length / titleTokens.length;
        if (ratio === 0) {
          // Reject candidates with ZERO matching title words so Cyanide never pulls the wrong song
          score -= 140;
        } else {
          score += Math.round(ratio * 42);
        }
      }

      // Strict artist match scoring
      if (artistLow) {
        if (cArtist === artistLow || cArtist.includes(artistLow)) {
          score += 45;
        } else if (cTitle.includes(artistLow)) {
          score += 28;
        } else if (artistTokens.length > 0) {
          const matchedArtistTokens = artistTokens.filter((t) => combined.includes(t));
          const ratio = matchedArtistTokens.length / artistTokens.length;
          if (ratio === 0) {
            score -= 65;
          } else {
            score += Math.round(ratio * 32);
          }
        }
      }

      // Strongly match studio album duration so LRC timestamps align from 0:00
      if (expectedDurationSec > 20 && c.durationSec > 20) {
        const diff = Math.abs(c.durationSec - expectedDurationSec);
        if (diff <= 3) score += 45;
        else if (diff <= 8) score += 25;
        else if (diff <= 15) score += 8;
        else score -= Math.min(70, diff * 1.6);
      }

      // Penalize official music videos (often have 15-45s skits/intros) & covers/remixes unless requested
      if (/official\s*(music\s*)?video|mv\b/i.test(c.title) && !/video|mv/i.test(titleLow)) score -= 24;
      if (
        /(cover|karaoke|slowed|sped up|nightcore|live|8d|reaction|tribute|instrumental|remix|mashup)/i.test(c.title) &&
        !/(cover|live|remix|slowed|sped|instrumental|mashup|nightcore)/i.test(titleLow)
      ) {
        score -= 55;
      }

      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    // Refuse wildly mismatched garbage results
    if (!best || bestScore < 10) return null;
    return best;
  }

  // Always bridge Spotify Liked Songs & Playlists to strict full-length YouTube Music playback
  async function attachYouTubePlaybackToSpotifyTracks(
    tracks: LiveTrackResult[],
    maxPreResolve = 8,
  ): Promise<LiveTrackResult[]> {
    const out = tracks.map((t) => ({ ...t, previewUrl: null }));
    const targets: number[] = [];
    for (let i = 0; i < out.length && targets.length < maxPreResolve; i++) {
      if (!out[i].youtubeVideoId) targets.push(i);
    }
    if (targets.length === 0) return out;

    await Promise.all(
      targets.map(async (idx) => {
        const item = out[idx];
        const yt = await resolveBestYouTubeAudio(item.title, item.artist, item.durationSec).catch(() => null);
        if (yt?.youtubeVideoId) {
          out[idx] = {
            ...item,
            youtubeVideoId: yt.youtubeVideoId,
            durationSec: yt.durationSec || item.durationSec,
            artworkUrl: item.artworkUrl || yt.artworkUrl,
            previewUrl: null,
          };
        }
      }),
    );
    return out;
  }

  app.get('/api/youtube/resolve', async (req: Request, res: Response) => {
    const title = sanitizeShortText(req.query.title, 120);
    const artist = sanitizeShortText(req.query.artist, 120);
    const durationSec = Number(req.query.durationSec) || 0;
    const excludeVideoIds =
      sanitizeShortText(req.query.excludeVideoIds, 240) ||
      sanitizeShortText(req.query.excludeVideoId, 20);
    if (!title) {
      res.status(400).json({ error: 'Missing track title' });
      return;
    }
    try {
      const best = await resolveBestYouTubeAudio(title, artist, durationSec, excludeVideoIds);
      if (!best?.youtubeVideoId) {
        res.status(404).json({ error: 'No matching YouTube Music studio track found' });
        return;
      }
      res.json({
        youtubeVideoId: best.youtubeVideoId,
        artworkUrl: best.artworkUrl,
        durationSec: best.durationSec,
      });
    } catch {
      res.status(502).json({ error: 'Unable to resolve YouTube Music stream.' });
    }
  });

  // 6c. Live Popular Global Top Charts Feed (cached 10 minutes, real popular songs first + full YouTube playback)
  let trendingCache: { items: LiveTrackResult[]; fetchedAt: number } | null = null;
  app.get('/api/music/trending', async (_req: Request, res: Response) => {
    if (trendingCache && Date.now() - trendingCache.fetchedAt < 600_000) {
      res.json({ items: trendingCache.items });
      return;
    }
    try {
      const chartRes = await fetch('https://api.deezer.com/chart/0/tracks?limit=16', {
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);

      type ChartTrack = {
        id: number;
        title?: string;
        duration?: number;
        rank?: number;
        preview?: string;
        artist?: { name?: string };
        album?: { title?: string; cover_xl?: string; cover_big?: string };
      };

      const chartJson = chartRes?.ok ? ((await chartRes.json()) as { data?: ChartTrack[] }) : null;
      const chartList = (chartJson?.data ?? []).filter((t) => Boolean(t.title));

      if (chartList.length > 0) {
        // Resolve the top 12 popular chart hits to exact duration-matched YouTube studio audio in parallel
        const resolved = await Promise.all(
          chartList.slice(0, 12).map(async (t, idx) => {
            const title = t.title ?? 'Track';
            const artist = t.artist?.name ?? 'Unknown Artist';
            const dur = t.duration && t.duration > 0 ? t.duration : 200;
            const yt = await resolveBestYouTubeAudio(title, artist, dur).catch(() => null);
            return {
              id: yt?.youtubeVideoId ? `ytm-${yt.youtubeVideoId}` : `sp-dz-${t.id}`,
              title,
              artist,
              album: t.album?.title || title,
              durationSec: yt?.durationSec || dur,
              artworkUrl: t.album?.cover_xl || t.album?.cover_big || yt?.artworkUrl || '',
              youtubeVideoId: yt?.youtubeVideoId,
              previewUrl: null,
              popularity: Math.max(70, 100 - idx * 2),
              source: yt?.youtubeVideoId ? ('yt_music' as const) : ('spotify' as const),
            };
          }),
        );
        const deduped: LiveTrackResult[] = [];
        const seen = new Set<string>();
        for (const item of resolved) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            deduped.push(item);
          }
        }
        if (deduped.length > 0) {
          trendingCache = { items: deduped, fetchedAt: Date.now() };
          res.json({ items: deduped });
          return;
        }
      }

      // Fallback if charts API unreachable
      const fallbackQueries = ['The Weeknd Blinding Lights', 'Billie Eilish Birds of a Feather', 'Bruno Mars Die With A Smile'];
      const batches = await Promise.all(fallbackQueries.map((q) => searchYouTubeMusic(q, 4).catch(() => [])));
      const merged: LiveTrackResult[] = [];
      const seen = new Set<string>();
      for (const batch of batches) {
        for (const item of batch) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
      }
      if (merged.length > 0) {
        trendingCache = { items: merged.slice(0, 12), fetchedAt: Date.now() };
      }
      res.json({ items: merged.slice(0, 12) });
    } catch {
      res.json({ items: [] });
    }
  });

  // 6d. Spotify Catalog Search Proxy (always bridged to YouTube Music full-length playback)
  app.get('/api/spotify/search', async (req: Request, res: Response) => {
    const q = sanitizeShortText(req.query.q, 140);
    const limit = Math.max(1, Math.min(25, Number(req.query.limit) || 18));
    if (!q) {
      res.status(400).json({ error: 'Missing search query' });
      return;
    }
    try {
      const result = await searchSpotifyCatalog(q, limit);
      const bridgedItems = await attachYouTubePlaybackToSpotifyTracks(result.items, 8);
      res.json({
        ...result,
        items: bridgedItems,
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach Spotify or fallback music catalog.' });
    }
  });

  // 6e. Strict YouTube Music Search (popular official studio songs ranked first, zero Spotify search mixing)
  app.get('/api/music/search', async (req: Request, res: Response) => {
    const q = sanitizeShortText(req.query.q, 140);
    const limit = Math.max(4, Math.min(25, Number(req.query.limit) || 20));
    if (!q) {
      res.status(400).json({ error: 'Missing search query' });
      return;
    }
    try {
      const ytRaw = await searchYouTubeMusic(q, limit).catch(() => [] as LiveTrackResult[]);

      // Give YouTube Music results position-weighted popularity scores & rank popular official studio songs first
      const ytItems = ytRaw
        .map((item, idx) => ({
          ...item,
          previewUrl: null,
          popularity: item.popularity ?? Math.max(40, 96 - idx * 3),
        }))
        .sort((a, b) => computeTrackRankScore(b, q) - computeTrackRankScore(a, q));

      res.json({
        allItems: ytItems.slice(0, limit),
        youtubeItems: ytItems.slice(0, limit),
        spotifyItems: [],
      });
    } catch {
      res.status(502).json({ error: 'YouTube Music search failed.' });
    }
  });

  // 6f. Smart Auto-Fetch Synced Lyrics (cleaned title/artist + duration-matched LRCLIB lookup)
  function cleanTrackQueryTitle(raw: string): string {
    return raw
      .replace(/\s*[\(\[](?:feat\.?|ft\.?|official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|remaster(?:ed)?|explicit|bonus\s*track|radio\s*edit|visualizer|hd|4k)[^\)\]]*[\)\]]/gi, '')
      .replace(/\s*-\s*(?:remaster(?:ed)?|single\s*version|radio\s*edit).*$/i, '')
      .trim();
  }

  function cleanArtistQuery(raw: string): string {
    return raw
      .split(/,|&|feat\.?|ft\.?|x\s/i)[0]
      .replace(/\s*-\s*Topic$/i, '')
      .trim();
  }

  app.get('/api/lyrics/auto', async (req: Request, res: Response) => {
    const rawTitle = sanitizeShortText(req.query.title, 140);
    const rawArtist = sanitizeShortText(req.query.artist, 140);
    const durationSec = Number(req.query.durationSec) || 0;
    if (!rawTitle) {
      res.status(400).json({ error: 'Missing track title' });
      return;
    }

    const cleanTitle = cleanTrackQueryTitle(rawTitle) || rawTitle;
    const cleanArtist = cleanArtistQuery(rawArtist);

    type LrcCandidate = {
      id: number;
      trackName: string;
      artistName: string;
      albumName: string;
      duration: number;
      syncedLyrics: string | null;
      plainLyrics: string | null;
    };

    try {
      // 1. Try exact LRCLIB /api/get first when we have title + artist
      if (cleanArtist) {
        const getParams = new URLSearchParams({
          track_name: cleanTitle,
          artist_name: cleanArtist,
        });
        if (durationSec > 0) getParams.set('duration', String(Math.round(durationSec)));
        const exactRes = await fetch(`https://lrclib.net/api/get?${getParams.toString()}`, {
          headers: { 'User-Agent': 'Cyanide-Windows/2.0.0' },
          signal: AbortSignal.timeout(4500),
        }).catch(() => null);
        if (exactRes?.ok) {
          const exact = (await exactRes.json()) as LrcCandidate;
          if (exact?.syncedLyrics) {
            res.json({
              found: true,
              synced: true,
              provider: 'lrclib-exact',
              durationSec: exact.duration || durationSec,
              trackName: exact.trackName,
              artistName: exact.artistName,
              syncedLyrics: exact.syncedLyrics,
              plainLyrics: exact.plainLyrics,
            });
            return;
          }
        }
      }

      // 2. Fallback to broad LRCLIB search and score heavily on synced availability + tight duration match
      const queries = [
        cleanArtist ? `track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}` : `q=${encodeURIComponent(cleanTitle)}`,
        `q=${encodeURIComponent(cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle)}`,
      ];

      let best: LrcCandidate | null = null;
      let bestScore = -1e9;

      for (const qs of queries) {
        const upstream = await fetch(`https://lrclib.net/api/search?${qs}`, {
          headers: { 'User-Agent': 'Cyanide-Windows/2.0.0' },
          signal: AbortSignal.timeout(4500),
        }).catch(() => null);
        if (!upstream?.ok) continue;
        const list = (await upstream.json()) as LrcCandidate[];
        if (!Array.isArray(list)) continue;

        for (const item of list.slice(0, 12)) {
          if (!item.syncedLyrics && !item.plainLyrics) continue;
          let score = item.syncedLyrics ? 120 : 15;
          if (durationSec > 15 && item.duration > 15) {
            const diff = Math.abs(item.duration - durationSec);
            if (diff <= 2) score += 70;
            else if (diff <= 5) score += 45;
            else if (diff <= 10) score += 15;
            else score -= Math.min(80, diff * 1.5);
          }
          if (cleanArtist && item.artistName?.toLowerCase().includes(cleanArtist.toLowerCase())) {
            score += 30;
          }
          if (item.trackName?.toLowerCase() === cleanTitle.toLowerCase()) {
            score += 30;
          } else if (item.trackName?.toLowerCase().includes(cleanTitle.toLowerCase())) {
            score += 18;
          }
          if (score > bestScore) {
            bestScore = score;
            best = item;
          }
        }
        if (best?.syncedLyrics && bestScore >= 180) break;
      }

      if (!best) {
        res.json({ found: false, synced: false });
        return;
      }

      res.json({
        found: true,
        synced: Boolean(best.syncedLyrics),
        provider: 'lrclib-search',
        durationSec: best.duration || durationSec,
        trackName: best.trackName,
        artistName: best.artistName,
        syncedLyrics: best.syncedLyrics,
        plainLyrics: best.plainLyrics,
      });
    } catch {
      res.status(502).json({ error: 'Unable to auto-fetch lyrics right now.' });
    }
  });

  // 6g. Gemini AI Similar Songs Discovery Engine (with live related-artist sonic graph fallback)
  async function findRelatedArtistSimilarTracks(
    title: string,
    artist: string,
    vibe: string,
    exclude: string[],
  ): Promise<{ vibeSummary: string; items: Array<LiveTrackResult & { aiReason: string }> }> {
    const cleanArtist = cleanArtistQuery(artist) || artist || title;
    const excludeSet = new Set([
      title.toLowerCase(),
      ...exclude.map((t) => t.toLowerCase()),
    ]);

    type DzArtist = { id: number; name: string };
    type DzTrack = {
      id: number;
      title: string;
      duration: number;
      preview?: string;
      artist?: { name?: string };
      album?: { title?: string; cover_xl?: string; cover_big?: string };
    };

    const candidates: Array<{ title: string; artist: string; album: string; cover: string; durationSec: number; previewUrl?: string; reason: string }> = [];

    // 1. Resolve artist ID on Deezer and pull related artists + their top tracks
    try {
      const aRes = await fetch(
        `https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanArtist)}&limit=2`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (aRes.ok) {
        const aJson = (await aRes.json()) as { data?: DzArtist[] };
        const artistId = aJson.data?.[0]?.id;
        if (artistId) {
          const relRes = await fetch(
            `https://api.deezer.com/artist/${artistId}/related?limit=10`,
            { signal: AbortSignal.timeout(4500) },
          );
          if (relRes.ok) {
            const relJson = (await relRes.json()) as { data?: DzArtist[] };
            const relatedArtists = (relJson.data ?? []).slice(0, 8);
            const topBatches = await Promise.all(
              relatedArtists.map(async (ra) => {
                const tRes = await fetch(
                  `https://api.deezer.com/artist/${ra.id}/top?limit=4`,
                  { signal: AbortSignal.timeout(4000) },
                ).catch(() => null);
                if (!tRes?.ok) return [] as Array<{ track: DzTrack; artistName: string }>;
                const tJson = (await tRes.json()) as { data?: DzTrack[] };
                return (tJson.data ?? []).map((t) => ({ track: t, artistName: ra.name }));
              }),
            );

            // Pick diverse songs across related artists (adjusting offset by vibe hint for variety)
            const vibeOffset = /hidden|deep/i.test(vibe) ? 2 : /chill|late/i.test(vibe) ? 1 : 0;
            for (const batch of topBatches) {
              const picked = batch[vibeOffset] ?? batch[0];
              if (!picked?.track?.title) continue;
              const lowerTitle = picked.track.title.toLowerCase();
              if (excludeSet.has(lowerTitle)) continue;
              excludeSet.add(lowerTitle);
              candidates.push({
                title: picked.track.title,
                artist: picked.track.artist?.name || picked.artistName,
                album: picked.track.album?.title || picked.artistName,
                cover: picked.track.album?.cover_xl || picked.track.album?.cover_big || '',
                durationSec: picked.track.duration || 210,
                previewUrl: picked.track.preview || undefined,
                reason: `Closely linked to ${cleanArtist}'s sonic style & listener graph (${vibe.toLowerCase()}).`,
              });
            }
          }
        }
      }
    } catch {
      // Fall through to YouTube Music search supplement
    }

    // 2. Resolve top candidates to playable full-length YouTube Music videoIds in parallel (preserving HD covers)
    const resolvedFromGraph = await Promise.all(
      candidates.slice(0, 8).map(async (c) => {
        const best = await resolveBestYouTubeAudio(c.title, c.artist, c.durationSec).catch(() => null);
        if (best?.youtubeVideoId) {
          return {
            ...best,
            title: c.title,
            artist: c.artist,
            album: c.album || best.album,
            artworkUrl: c.cover || best.artworkUrl,
            previewUrl: null,
            aiReason: c.reason,
          };
        }
        return {
          id: `sp-rec-${Buffer.from(`${c.title}-${c.artist}`).toString('base64url').slice(0, 14)}`,
          title: c.title,
          artist: c.artist,
          album: c.album,
          durationSec: c.durationSec,
          artworkUrl: c.cover,
          previewUrl: null,
          source: 'spotify' as const,
          codecLabel: 'Hi-Res Stream',
          aiReason: c.reason,
        };
      }),
    );

    let items = resolvedFromGraph.filter((x) => Boolean(x.title));

    // 3. If graph returned fewer than 4 tracks, supplement via YouTube Music vibe query
    if (items.length < 4) {
      const ytExtra = await searchYouTubeMusic(`${cleanArtist} ${vibe} mix`, 8).catch(() => []);
      for (const t of ytExtra) {
        if (items.length >= 8) break;
        if (excludeSet.has(t.title.toLowerCase())) continue;
        excludeSet.add(t.title.toLowerCase());
        items.push({
          ...t,
          aiReason: `Matched to the texture and energy of "${title}" (${vibe.toLowerCase()}).`,
        });
      }
    }

    return {
      vibeSummary: `Sonic neighbors & related-artist matches for "${title}" by ${cleanArtist}`,
      items: items.slice(0, 8),
    };
  }

  app.post('/api/ai/similar-tracks', async (req: Request, res: Response) => {
    const body = req.body as {
      title?: unknown;
      artist?: unknown;
      album?: unknown;
      genre?: unknown;
      vibe?: unknown;
      excludeTitles?: unknown;
    };

    const title = sanitizeShortText(body.title, 120);
    const artist = sanitizeShortText(body.artist, 120);
    const album = sanitizeShortText(body.album, 120);
    const genre = sanitizeShortText(body.genre, 60);
    const vibe = sanitizeShortText(body.vibe, 60) || 'Sonic & mood twin';
    const exclude = Array.isArray(body.excludeTitles)
      ? body.excludeTitles
          .filter((x): x is string => typeof x === 'string')
          .map((s) => s.trim().slice(0, 80))
          .slice(0, 12)
      : [];

    if (!title) {
      res.status(400).json({ error: 'Provide the currently playing track title.' });
      return;
    }

    const ai = getGeminiClient();

    if (ai) {
      try {
        const prompt = [
          `Currently playing track: "${title}" by ${artist || 'Unknown Artist'}${album ? ` (Album: ${album})` : ''}${genre ? ` [Genre: ${genre}]` : ''}.`,
          `Discovery direction: ${vibe}.`,
          exclude.length > 0 ? `Do NOT suggest any of these already-seen titles: ${exclude.join(', ')}.` : '',
          `Recommend 8 real, widely available songs from diverse artists (at most 1 from the same artist) that match the tempo, production texture, harmonic mood, and emotional energy of this track.`,
          `For each recommendation, provide a concise, specific 1-sentence reason (max 14 words) explaining the sonic connection.`,
        ]
          .filter(Boolean)
          .join('\n');

        const interaction = await ai.interactions.create({
          model: 'gemini-4-hydrogen',
          input: prompt,
          system_instruction:
            'You are Cyanide AI Music Curator, an expert musicologist and DJ. Always recommend real, accurate existing songs that stream on YouTube Music and Spotify. Output strict JSON matching the schema.',
          store: false,
          generation_config: {
            thinking_level: 'low',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                vibeSummary: {
                  type: 'string',
                  description: 'Short 6-12 word description of the sonic DNA of the seed track.',
                },
                recommendations: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      title: { type: 'string' },
                      artist: { type: 'string' },
                      reason: { type: 'string' },
                    },
                    required: ['title', 'artist', 'reason'],
                  },
                },
              },
              required: ['vibeSummary', 'recommendations'],
            },
          },
        });

        const rawJson = interaction.output_text?.trim();
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as {
            vibeSummary?: string;
            recommendations?: Array<{ title: string; artist: string; reason: string }>;
          };

          const recs = (parsed.recommendations ?? []).slice(0, 8);
          const resolved = await Promise.all(
            recs.map(async (rec) => {
              const best = await resolveBestYouTubeAudio(rec.title, rec.artist).catch(() => null);
              if (best?.youtubeVideoId) {
                return {
                  ...best,
                  title: rec.title || best.title,
                  artist: rec.artist || best.artist,
                  previewUrl: null,
                  aiReason: rec.reason,
                };
              }
              return null;
            }),
          );

          const items = resolved.filter((x): x is NonNullable<typeof x> => Boolean(x));
          if (items.length > 0) {
            res.json({
              vibeSummary: parsed.vibeSummary || `Similar sonic matches for ${title}`,
              items,
              engine: 'gemini',
            });
            return;
          }
        }
      } catch (err) {
        console.warn('[Cyanide Gemini Similar Tracks] Upstream error, falling back to sonic-graph:', err instanceof Error ? err.message : err);
      }
    } else {
      // No local GEMINI_API_KEY: call public f00lish.xyz Worker Gemini proxy so public .exe builds get real Gemini AI matching
      try {
        const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/ai/similar-tracks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, artist, album, genre, vibe, excludeTitles: exclude }),
          signal: AbortSignal.timeout(15_000),
        });
        if (cloudRes.ok) {
          const parsed = (await cloudRes.json()) as {
            vibeSummary?: string;
            recommendations?: Array<{ title: string; artist: string; reason: string }>;
          };
          const recs = (parsed.recommendations ?? []).slice(0, 8);
          const resolved = await Promise.all(
            recs.map(async (rec) => {
              const best = await resolveBestYouTubeAudio(rec.title, rec.artist).catch(() => null);
              if (best?.youtubeVideoId) {
                return {
                  ...best,
                  title: rec.title || best.title,
                  artist: rec.artist || best.artist,
                  previewUrl: null,
                  aiReason: rec.reason,
                };
              }
              return null;
            }),
          );
          const items = resolved.filter((x): x is NonNullable<typeof x> => Boolean(x));
          if (items.length > 0) {
            res.json({
              vibeSummary: parsed.vibeSummary || `Similar sonic matches for ${title}`,
              items,
              engine: 'gemini',
            });
            return;
          }
        }
      } catch {
        // Fall through cleanly to sonic-graph if Worker is offline/unconfigured
      }
    }

    try {
      const fallback = await findRelatedArtistSimilarTracks(title, artist, vibe, exclude);
      res.json({
        vibeSummary: fallback.vibeSummary,
        items: fallback.items,
        engine: 'sonic-graph',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI song discovery failed';
      res.status(502).json({ error: message });
    }
  });

  // 6h. Account OAuth (Google / YouTube Playlists & Spotify Liked Songs + Playlists) + Safe Public Playlist URL Importer
  app.get('/api/auth/status', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const googleSession = getProviderSession(sid, 'google');
    const spotifySession = getProviderSession(sid, 'spotify');
    const cloudCfg = await getCloudPublicConfig();

    res.json({
      google: {
        connected: Boolean(googleSession?.accessToken),
        configured:
          Boolean(process.env['GOOGLE_CLIENT_ID']?.trim() && process.env['GOOGLE_CLIENT_SECRET']?.trim()) ||
          Boolean(cloudCfg.googleConfigured),
        displayName: googleSession?.displayName,
        avatarUrl: googleSession?.avatarUrl,
        email: googleSession?.email,
      },
      spotify: {
        connected: Boolean(spotifySession?.accessToken),
        configured:
          Boolean(process.env['SPOTIFY_CLIENT_ID']?.trim() && process.env['SPOTIFY_CLIENT_SECRET']?.trim()) ||
          Boolean(cloudCfg.spotifyConfigured),
        displayName: spotifySession?.displayName,
        avatarUrl: spotifySession?.avatarUrl,
        email: spotifySession?.email,
      },
    });
  });

  function extractOAuthParamsFromUrl(rawUrl: string): { code?: string; state?: string; error?: string } {
    try {
      const outer = new URL(rawUrl.trim());
      const nestedReturn = outer.searchParams.get('return_url');
      const target = nestedReturn ? new URL(nestedReturn) : outer;
      return {
        code: target.searchParams.get('code') || undefined,
        state: target.searchParams.get('state') || undefined,
        error: target.searchParams.get('error') || undefined,
      };
    } catch {
      return {};
    }
  }

  async function completeGoogleCodeExchange(req: Request, res: Response, code: string) {
    const localClientId = process.env['GOOGLE_CLIENT_ID']?.trim() || '';
    const localClientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim() || '';
    const useCloudProxy = !(localClientId && localClientSecret);
    const redirectUri = getGoogleRedirectUri(useCloudProxy);

    let tokenData: {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!useCloudProxy) {
      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: localClientId,
          client_secret: localClientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      tokenData = (await tokenResp.json()) as typeof tokenData;
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Google token exchange failed');
      }
    } else {
      const tokenResp = await fetch(`${getCloudApiUrl()}/api/cyanide/oauth/google/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, redirectUri }),
        signal: AbortSignal.timeout(10_000),
      });
      tokenData = (await tokenResp.json()) as typeof tokenData;
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error || 'Google cloud token exchange failed');
      }
    }

    let displayName = 'Google User';
    let avatarUrl: string | undefined;
    let email: string | undefined;
    try {
      const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(4000),
      });
      if (profileRes.ok) {
        const profile = (await profileRes.json()) as { name?: string; picture?: string; email?: string };
        if (profile.name) displayName = profile.name;
        avatarUrl = profile.picture;
        email = profile.email;
      }
    } catch {
      // Profile info optional
    }

    const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const sid = saveProviderSession(existingSid, 'google', {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      tokenExpiresAt: Date.now() + (tokenData.expires_in ?? 3600) * 1000,
      displayName,
      avatarUrl,
      email,
    });
    res.cookie(SESSION_COOKIE_NAME, sid, getCookieOptions('/', 7 * 24 * 60 * 60 * 1000));
    return { displayName, email };
  }

  async function completeSpotifyCodeExchange(req: Request, res: Response, code: string) {
    const localClientId = process.env['SPOTIFY_CLIENT_ID']?.trim() || '';
    const localClientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim() || '';
    const useCloudProxy = !(localClientId && localClientSecret);
    const redirectUri = getSpotifyRedirectUri();

    let tokenData: {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!useCloudProxy) {
      const basic = Buffer.from(`${localClientId}:${localClientSecret}`).toString('base64');
      const tokenResp = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      tokenData = (await tokenResp.json()) as typeof tokenData;
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Spotify token exchange failed');
      }
    } else {
      const tokenResp = await fetch(`${getCloudApiUrl()}/api/cyanide/oauth/spotify/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, redirectUri }),
        signal: AbortSignal.timeout(10_000),
      });
      tokenData = (await tokenResp.json()) as typeof tokenData;
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error || 'Spotify cloud token exchange failed');
      }
    }

    let displayName = 'Spotify User';
    let avatarUrl: string | undefined;
    try {
      const meRes = await fetch('https://api.spotify.com/v1/me', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(4000),
      });
      if (meRes.ok) {
        const me = (await meRes.json()) as { display_name?: string; images?: Array<{ url?: string }> };
        if (me.display_name) displayName = me.display_name;
        avatarUrl = me.images?.[0]?.url;
      }
    } catch {
      // Profile info optional
    }

    const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const sid = saveProviderSession(existingSid, 'spotify', {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      tokenExpiresAt: Date.now() + (tokenData.expires_in ?? 3600) * 1000,
      displayName,
      avatarUrl,
    });
    res.cookie(SESSION_COOKIE_NAME, sid, getCookieOptions('/', 7 * 24 * 60 * 60 * 1000));
    return { displayName };
  }

  // Google OAuth URL (YouTube read-only + basic profile; supports local .env OR f00lish.xyz Worker)
  app.get('/api/auth/google/url', async (_req: Request, res: Response) => {
    const localClientId = process.env['GOOGLE_CLIENT_ID']?.trim();
    const hasLocal = Boolean(localClientId && process.env['GOOGLE_CLIENT_SECRET']?.trim());
    const cloudCfg = hasLocal ? {} : await getCloudPublicConfig(true);
    const clientId = hasLocal ? localClientId : cloudCfg.googleClientId;

    if (!clientId) {
      res.status(400).json({
        error: 'Google OAuth is not configured yet on local .env or f00lish.xyz Worker, or paste a public YouTube playlist URL below.',
      });
      return;
    }
    const localCallbackUrl = getRedirectUri('/auth/google/callback');
    const googleRedirectUri = getGoogleRedirectUri(!hasLocal);
    const needsRelay = googleRedirectUri !== localCallbackUrl;
    const { state, nonce } = createOAuthState('google', needsRelay ? localCallbackUrl : undefined);
    res.cookie(STATE_COOKIE_NAME, nonce, getCookieOptions('/', 10 * 60 * 1000));

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: googleRedirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: 'openid profile email https://www.googleapis.com/auth/youtube.readonly',
      state,
    });
    res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  });

  app.get(['/auth/google/callback', '/auth/google/callback/'], async (req: Request, res: Response) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (error || !code || !consumeOAuthState('google', state, stateNonce)) {
      res.status(400).type('html').send(renderOAuthCallbackHtml('google', false, error || 'Invalid OAuth state'));
      return;
    }

    try {
      await completeGoogleCodeExchange(req, res, code);
      res.type('html').send(renderOAuthCallbackHtml('google', true));
    } catch {
      res.status(500).type('html').send(renderOAuthCallbackHtml('google', false, 'Google token exchange failed'));
    }
  });

  app.post('/api/auth/google/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const isEmpty = deleteProviderSession(sid, 'google');
    if (isEmpty) res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions('/'));
    res.json({ ok: true });
  });

  // Spotify OAuth URL (routed through f00lish.xyz/auth/spotify/callback relay back to Cyanide)
  app.get('/api/auth/spotify/url', async (_req: Request, res: Response) => {
    const localClientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
    const hasLocal = Boolean(localClientId && process.env['SPOTIFY_CLIENT_SECRET']?.trim());
    const cloudCfg = hasLocal ? {} : await getCloudPublicConfig(true);
    const clientId = hasLocal ? localClientId : cloudCfg.spotifyClientId;

    if (!clientId) {
      res.status(400).json({
        error: 'Spotify OAuth is not configured yet on local .env or f00lish.xyz Worker, or paste a public Spotify playlist URL below.',
      });
      return;
    }
    const localCallbackUrl = getRedirectUri('/auth/spotify/callback');
    const spotifyRedirectUri = getSpotifyRedirectUri();
    const needsRelay = spotifyRedirectUri !== localCallbackUrl;
    const { state, nonce } = createOAuthState('spotify', needsRelay ? localCallbackUrl : undefined);
    res.cookie(STATE_COOKIE_NAME, nonce, getCookieOptions('/', 10 * 60 * 1000));

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: spotifyRedirectUri,
      response_type: 'code',
      scope: 'playlist-read-private playlist-read-collaborative user-library-read user-top-read',
      state,
      show_dialog: 'true',
    });
    res.json({ url: `https://accounts.spotify.com/authorize?${params.toString()}` });
  });

  app.get(['/auth/spotify/callback', '/auth/spotify/callback/'], async (req: Request, res: Response) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (error || !code || !consumeOAuthState('spotify', state, stateNonce)) {
      res.status(400).type('html').send(renderOAuthCallbackHtml('spotify', false, error || 'Invalid OAuth state'));
      return;
    }

    try {
      await completeSpotifyCodeExchange(req, res, code);
      res.type('html').send(renderOAuthCallbackHtml('spotify', true));
    } catch {
      res.status(500).type('html').send(renderOAuthCallbackHtml('spotify', false, 'Spotify token exchange failed'));
    }
  });

  // Fallback completion route for AI Studio preview multi-account (/u/N/) applet-auth-bridge 403 popups
  app.post('/api/auth/:provider/complete', async (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const provider = req.params['provider'];
    if (provider !== 'google' && provider !== 'spotify') {
      res.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    const callbackUrl = typeof req.body?.callbackUrl === 'string' ? req.body.callbackUrl.trim() : '';
    if (!callbackUrl) {
      res.status(400).json({ error: 'Paste the full URL from the popup address bar first.' });
      return;
    }

    const { code, state, error } = extractOAuthParamsFromUrl(callbackUrl);
    if (error) {
      res.status(400).json({ error: `Provider returned an error: ${error}` });
      return;
    }
    if (!code || !state) {
      res.status(400).json({
        error: 'Could not find a sign-in code in that link. Make sure you copied the full URL from the 403 popup after clicking Allow.',
      });
      return;
    }

    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (!consumeOAuthState(provider, state, stateNonce)) {
      res.status(400).json({
        error: 'That sign-in link expired or belongs to an older attempt. Click Sign in again, then paste the new popup URL.',
      });
      return;
    }

    try {
      const profile =
        provider === 'google'
          ? await completeGoogleCodeExchange(req, res, code)
          : await completeSpotifyCodeExchange(req, res, code);
      res.json({ ok: true, ...profile });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Token exchange failed';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/auth/spotify/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const isEmpty = deleteProviderSession(sid, 'spotify');
    if (isEmpty) res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions('/'));
    res.json({ ok: true });
  });

  // Fetch authenticated user's real YouTube / YouTube Music playlists + tracks
  app.get('/api/youtube/user-playlists', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getProviderSession(sid, 'google');
    if (!session?.accessToken) {
      res.status(401).json({ error: 'Sign in with Google first to sync your YouTube playlists.' });
      return;
    }

    try {
      const plRes = await fetch(
        'https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=12',
        { headers: { Authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(6000) },
      );
      if (!plRes.ok) {
        res.status(plRes.status === 401 ? 401 : 502).json({ error: 'Could not read YouTube playlists. Make sure YouTube Data API v3 is enabled in Google Cloud.' });
        return;
      }
      const plJson = (await plRes.json()) as {
        items?: Array<{
          id: string;
          snippet?: { title?: string; description?: string; thumbnails?: { high?: { url?: string }; medium?: { url?: string } } };
        }>;
      };

      const rawPlaylists = (plJson.items ?? []).slice(0, 8);
      const imported = await Promise.all(
        rawPlaylists.map(async (pl) => {
          const itemsRes = await fetch(
            `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(pl.id)}&maxResults=25`,
            { headers: { Authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(5500) },
          ).catch(() => null);
          const itemsJson = itemsRes?.ok
            ? ((await itemsRes.json()) as {
                items?: Array<{
                  snippet?: {
                    title?: string;
                    videoOwnerChannelTitle?: string;
                    thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
                    resourceId?: { videoId?: string };
                  };
                }>;
              })
            : null;

          const tracks: LiveTrackResult[] = (itemsJson?.items ?? [])
            .map((it) => {
              const vid = it.snippet?.resourceId?.videoId;
              const t = it.snippet?.title?.trim() || '';
              if (!vid || !VIDEO_ID_REGEX.test(vid) || !t || t === 'Deleted video' || t === 'Private video') return null;
              const artist = (it.snippet?.videoOwnerChannelTitle || 'YouTube').replace(/\s*-\s*Topic$/i, '').trim();
              const thumb = it.snippet?.thumbnails?.high?.url || it.snippet?.thumbnails?.medium?.url;
              return {
                id: `ytm-${vid}`,
                youtubeVideoId: vid,
                title: t,
                artist,
                album: pl.snippet?.title || 'YouTube Playlist',
                durationSec: 210,
                artworkUrl: upgradeThumbUrl(thumb, vid),
                source: 'yt_music' as const,
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));

          return {
            externalId: `yt-${pl.id}`,
            name: pl.snippet?.title || 'YouTube Playlist',
            description: pl.snippet?.description || 'Synced from your Google / YouTube account',
            source: 'yt_music' as const,
            artworkUrl: pl.snippet?.thumbnails?.high?.url || pl.snippet?.thumbnails?.medium?.url || tracks[0]?.artworkUrl,
            tracks,
          };
        }),
      );

      res.json({ playlists: imported.filter((p) => p.tracks.length > 0) });
    } catch {
      res.status(502).json({ error: 'Unable to fetch your YouTube playlists right now.' });
    }
  });

  // Fetch authenticated user's Spotify Liked Songs (/v1/me/tracks) AND Spotify Playlists (/v1/me/playlists) — all forwarded strictly to YouTube Music playback
  app.get('/api/spotify/user-playlists', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getProviderSession(sid, 'spotify');
    if (!session?.accessToken) {
      res.status(401).json({ error: 'Sign in with Spotify first to sync your Spotify Liked Songs & playlists.' });
      return;
    }

    type SpotifyTrackObj = {
      id?: string;
      name?: string;
      duration_ms?: number;
      popularity?: number;
      artists?: Array<{ name: string }>;
      album?: { name?: string; images?: Array<{ url: string }> };
    };

    try {
      const [likedRes, plRes] = await Promise.all([
        fetch('https://api.spotify.com/v1/me/tracks?limit=50', {
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(6000),
        }).catch(() => null),
        fetch('https://api.spotify.com/v1/me/playlists?limit=10', {
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(6000),
        }),
      ]);

      if (!plRes.ok) {
        res.status(plRes.status === 401 ? 401 : 502).json({ error: 'Could not load Spotify playlists.' });
        return;
      }

      const likedJson = likedRes?.ok
        ? ((await likedRes.json()) as { items?: Array<{ track?: SpotifyTrackObj }> })
        : null;

      const likedRawTracks: LiveTrackResult[] = (likedJson?.items ?? [])
        .map((entry) => {
          const tr = entry.track;
          if (!tr?.id || !tr.name) return null;
          return {
            id: `sp-${tr.id}`,
            title: tr.name,
            artist: tr.artists?.map((a) => a.name).join(', ') || 'Spotify Artist',
            album: tr.album?.name || 'Spotify Liked Songs',
            durationSec: tr.duration_ms ? Math.round(tr.duration_ms / 1000) : 200,
            artworkUrl: tr.album?.images?.[0]?.url || '',
            previewUrl: null,
            popularity: tr.popularity ?? 85,
            source: 'spotify' as const,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      const plJson = (await plRes.json()) as {
        items?: Array<{
          id: string;
          name: string;
          description?: string;
          images?: Array<{ url: string }>;
        }>;
      };

      const rawPlaylists = (plJson.items ?? []).slice(0, 8);
      const importedPlaylists = await Promise.all(
        rawPlaylists.map(async (pl) => {
          const tRes = await fetch(
            `https://api.spotify.com/v1/playlists/${encodeURIComponent(pl.id)}/tracks?limit=25`,
            { headers: { Authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(5500) },
          ).catch(() => null);
          const tJson = tRes?.ok
            ? ((await tRes.json()) as { items?: Array<{ track?: SpotifyTrackObj }> })
            : null;

          const rawTracks: LiveTrackResult[] = (tJson?.items ?? [])
            .map((entry) => {
              const tr = entry.track;
              if (!tr?.id || !tr.name) return null;
              return {
                id: `sp-${tr.id}`,
                title: tr.name,
                artist: tr.artists?.map((a) => a.name).join(', ') || 'Spotify Artist',
                album: tr.album?.name || pl.name,
                durationSec: tr.duration_ms ? Math.round(tr.duration_ms / 1000) : 200,
                artworkUrl: tr.album?.images?.[0]?.url || pl.images?.[0]?.url || '',
                previewUrl: null,
                popularity: tr.popularity ?? 75,
                source: 'spotify' as const,
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));

          const tracks = await attachYouTubePlaybackToSpotifyTracks(rawTracks, 5);

          return {
            externalId: `sp-${pl.id}`,
            name: pl.name,
            description: pl.description || 'Synced from Spotify (played on YouTube Music)',
            source: 'spotify' as const,
            artworkUrl: pl.images?.[0]?.url || tracks[0]?.artworkUrl,
            tracks,
          };
        }),
      );

      const finalPlaylists = importedPlaylists.filter((p) => p.tracks.length > 0);
      if (likedRawTracks.length > 0) {
        const likedResolved = await attachYouTubePlaybackToSpotifyTracks(likedRawTracks, 8);
        finalPlaylists.unshift({
          externalId: 'sp-liked-songs',
          name: 'Spotify Liked Songs',
          description: 'Your Spotify Liked Songs forwarded to YouTube Music playback',
          source: 'spotify' as const,
          artworkUrl: likedResolved[0]?.artworkUrl,
          tracks: likedResolved,
        });
      }

      res.json({ playlists: finalPlaylists });
    } catch {
      res.status(502).json({ error: 'Unable to fetch your Spotify Liked Songs & playlists right now.' });
    }
  });

  // Safe Public YouTube / Spotify Playlist URL Quick-Importer (strict allowlisted host & ID extraction)
  const PLAYLIST_ID_REGEX = /^[A-Za-z0-9_-]{10,64}$/;
  app.post('/api/playlists/import-url', async (req: Request, res: Response) => {
    const rawUrl = sanitizeShortText((req.body as { url?: unknown }).url, 300);
    if (!rawUrl) {
      res.status(400).json({ error: 'Paste a public YouTube or Spotify playlist link.' });
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ error: 'Invalid URL format.' });
      return;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      res.status(400).json({ error: 'Only https:// playlist URLs are supported.' });
      return;
    }

    const host = parsed.hostname.toLowerCase();

    // 1. Public YouTube / YouTube Music playlist URL
    if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'music.youtube.com' || host === 'm.youtube.com') {
      const listId = parsed.searchParams.get('list') || '';
      if (!PLAYLIST_ID_REGEX.test(listId)) {
        res.status(400).json({ error: 'Could not find a valid YouTube playlist ID (?list=...) in that URL.' });
        return;
      }
      try {
        const up = await fetch(`https://api.piped.private.coffee/playlists/${encodeURIComponent(listId)}`, {
          signal: AbortSignal.timeout(7000),
        });
        if (!up.ok) {
          res.status(404).json({ error: 'Playlist not found or set to Private. Make sure it is Public or Unlisted.' });
          return;
        }
        const data = (await up.json()) as {
          name?: string;
          thumbnailUrl?: string;
          relatedStreams?: Array<{ url?: string; title?: string; uploaderName?: string; thumbnail?: string; duration?: number }>;
        };
        const tracks: LiveTrackResult[] = (data.relatedStreams ?? [])
          .slice(0, 40)
          .map((s) => {
            const vid = s.url?.match(/[?&]v=([A-Za-z0-9_-]{11})/)?.[1];
            if (!vid || !s.title) return null;
            return {
              id: `ytm-${vid}`,
              youtubeVideoId: vid,
              title: s.title.trim(),
              artist: (s.uploaderName || 'YouTube Music').replace(/\s*-\s*Topic$/i, '').trim(),
              album: data.name || 'Imported YouTube Playlist',
              durationSec: typeof s.duration === 'number' && s.duration > 0 ? s.duration : 205,
              artworkUrl: upgradeThumbUrl(s.thumbnail, vid),
              source: 'yt_music' as const,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        if (tracks.length === 0) {
          res.status(404).json({ error: 'No playable tracks found in that YouTube playlist.' });
          return;
        }
        res.json({
          playlist: {
            externalId: `yt-${listId}`,
            name: data.name || 'Imported YouTube Playlist',
            description: 'Imported from YouTube playlist link',
            source: 'yt_music',
            artworkUrl: tracks[0]?.artworkUrl,
            tracks,
          },
        });
        return;
      } catch {
        res.status(502).json({ error: 'Could not reach YouTube playlist service right now.' });
        return;
      }
    }

    // 2. Public Spotify playlist URL
    if (host === 'open.spotify.com') {
      const m = parsed.pathname.match(/\/playlist\/([A-Za-z0-9]{15,30})/);
      const spId = m?.[1];
      if (!spId) {
        res.status(400).json({ error: 'Could not find a valid Spotify playlist ID in that URL.' });
        return;
      }
      try {
        const embedRes = await fetch(`https://open.spotify.com/embed/playlist/${encodeURIComponent(spId)}`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
          signal: AbortSignal.timeout(7000),
        });
        if (!embedRes.ok) {
          res.status(404).json({ error: 'Spotify playlist could not be read. Ensure it is Public.' });
          return;
        }
        const html = await embedRes.text();
        const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
        if (!nextMatch?.[1]) {
          res.status(404).json({ error: 'Unable to parse public Spotify playlist tracks.' });
          return;
        }
        const nextJson = JSON.parse(nextMatch[1]) as {
          props?: {
            pageProps?: {
              state?: {
                data?: {
                  entity?: {
                    name?: string;
                    coverArt?: { sources?: Array<{ url?: string }> };
                    trackList?: Array<{
                      uri?: string;
                      title?: string;
                      subtitle?: string;
                      duration?: number;
                    }>;
                  };
                };
              };
            };
          };
        };
        const entity = nextJson.props?.pageProps?.state?.data?.entity;
        const plCover = entity?.coverArt?.sources?.[0]?.url || '';
        const list = (entity?.trackList ?? []).slice(0, 35);
        const rawTracks: LiveTrackResult[] = list
          .filter((t) => Boolean(t.title))
          .map((t, i) => ({
            id: `sp-${(t.uri || `${spId}-${i}`).split(':').pop()}`,
            title: t.title || 'Track',
            artist: t.subtitle || 'Spotify Artist',
            album: entity?.name || 'Spotify Playlist',
            durationSec: t.duration ? Math.round(t.duration / 1000) : 200,
            artworkUrl: plCover,
            previewUrl: null,
            source: 'spotify' as const,
            popularity: 85,
          }));

        if (rawTracks.length === 0) {
          res.status(404).json({ error: 'No tracks found inside that Spotify playlist.' });
          return;
        }
        const tracks = await attachYouTubePlaybackToSpotifyTracks(rawTracks, 8);
        res.json({
          playlist: {
            externalId: `sp-${spId}`,
            name: entity?.name || 'Imported Spotify Playlist',
            description: 'Imported from public Spotify playlist link (YouTube Music playback)',
            source: 'spotify',
            artworkUrl: plCover,
            tracks,
          },
        });
        return;
      } catch {
        res.status(502).json({ error: 'Unable to import that Spotify playlist right now.' });
        return;
      }
    }

    res.status(400).json({ error: 'Paste a YouTube (youtube.com / music.youtube.com) or Spotify (open.spotify.com) playlist URL.' });
  });

  // 7. Music Together Live Listening Rooms
  app.post('/api/together/rooms', (req: Request, res: Response) => {
    if (rooms.size >= MAX_ROOMS) {
      const oldestKey = rooms.keys().next().value;
      if (oldestKey) rooms.delete(oldestKey);
    }

    const body = req.body as {
      name?: unknown;
      host?: unknown;
      trackId?: unknown;
      trackTitle?: unknown;
      trackArtist?: unknown;
      isPlaying?: unknown;
      positionSec?: unknown;
    };

    const host = sanitizeShortText(body.host, 40) || 'Host';
    const name = sanitizeShortText(body.name, 60) || `${host}'s Listening Room`;
    const code = generateRoomCode();

    const room: TogetherRoom = {
      code,
      name,
      host,
      participants: [host],
      trackId: sanitizeShortText(body.trackId, 80) || 'room-seed',
      trackTitle: sanitizeShortText(body.trackTitle, 120) || 'Cyanide Live Session',
      trackArtist: sanitizeShortText(body.trackArtist, 120) || 'Cyanide',
      isPlaying: Boolean(body.isPlaying),
      positionSec: typeof body.positionSec === 'number' && Number.isFinite(body.positionSec) ? body.positionSec : 0,
      updatedAt: Date.now(),
      messages: [
        {
          id: `msg-${Date.now()}`,
          sender: 'System',
          text: `${host} started the listening room.`,
          sentAt: Date.now(),
        },
      ],
    };

    rooms.set(code, room);
    res.status(201).json(room);
  });

  app.get('/api/together/rooms/:code', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toUpperCase();
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Invalid room code.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    res.json(room);
  });

  app.post('/api/together/rooms/:code/join', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toUpperCase();
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Invalid room code.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const guest = sanitizeShortText((req.body as { guest?: unknown }).guest, 40) || 'Listener';
    if (!room.participants.includes(guest)) {
      room.participants = [...room.participants.slice(0, 24), guest];
      room.messages = [
        ...room.messages.slice(-40),
        {
          id: `msg-${Date.now()}`,
          sender: 'System',
          text: `${guest} joined the session.`,
          sentAt: Date.now(),
        },
      ];
    }
    room.updatedAt = Date.now();
    res.json(room);
  });

  app.post('/api/together/rooms/:code/sync', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const body = req.body as {
      trackId?: unknown;
      trackTitle?: unknown;
      trackArtist?: unknown;
      isPlaying?: unknown;
      positionSec?: unknown;
    };
    if (typeof body.trackId === 'string') room.trackId = sanitizeShortText(body.trackId, 80);
    if (typeof body.trackTitle === 'string') room.trackTitle = sanitizeShortText(body.trackTitle, 120);
    if (typeof body.trackArtist === 'string') room.trackArtist = sanitizeShortText(body.trackArtist, 120);
    if (typeof body.isPlaying === 'boolean') room.isPlaying = body.isPlaying;
    if (typeof body.positionSec === 'number' && Number.isFinite(body.positionSec)) {
      room.positionSec = Math.max(0, body.positionSec);
    }
    room.updatedAt = Date.now();
    res.json(room);
  });

  app.post('/api/together/rooms/:code/chat', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const body = req.body as { sender?: unknown; text?: unknown };
    const sender = sanitizeShortText(body.sender, 40) || 'Listener';
    const text = sanitizeShortText(body.text, 240);
    if (!text) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }
    room.messages = [
      ...room.messages.slice(-49),
      {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        sender,
        text,
        sentAt: Date.now(),
      },
    ];
    room.updatedAt = Date.now();
    res.json(room);
  });

  // Mount Vite dev middleware in development or static dist in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.YUMA_DIST_DIR
      ? path.resolve(process.env.YUMA_DIST_DIR)
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const listenHost = process.env.YUMA_HOST || HOST;
  app.listen(PORT, listenHost, () => {
    console.log(`YumaPlayer server listening on http://${listenHost}:${PORT}`);
  });
}

void startServer();
