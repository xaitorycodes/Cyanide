import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteProviderSession,
  exportProviderSessions,
  getCloudApiUrl,
  getCookieOptions,
  getGoogleRedirectUri,
  getLastFmRedirectUri,
  getProviderSession,
  getRedirectUri,
  getSpotifyRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  restoreProviderSession,
  saveProviderSession,
  type ProviderTokenRecord,
} from './server/oauthHelpers.ts';
import { isOfficialMusicVideoTitle, pickBestMatch } from './server/trackMatcher.ts';
import {
  getAlbum,
  getArtist,
  getAuthenticatedLibraryPlaylists,
  getPlaylist,
  getPlaylistAllTracks,
  getSearchSuggestions,
  searchCatalog,
  searchEverything,
} from './server/ytmCatalog.ts';
import {
  mergeDiscoveredPlaylists,
  runWithConcurrency,
  shouldKeepPlaylistVideo,
  type DiscoveredYouTubePlaylist,
} from './server/playlistSync.ts';
import { fetchAllSyncedLyricsCandidates, rankLyricsCandidates, type SyncedLyricsResult } from './server/lyricsProviders.ts';
import { translateLyricsFree } from './server/lyricsTranslator.ts';
import { describeSpotifyError, describeYouTubeError, getFreshAccessToken } from './server/providerApi.ts';
import { attachLosslessRoutes } from './server/lossless/routes.ts';
import { selectDirectAudioFormat } from './server/streamQuality.ts';
import {
  sanitizeLastFmAlbum,
  sanitizeLastFmArtist,
  sanitizeLastFmTrack,
  signLastFmParams,
} from './server/lastfm.ts';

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
    cachedGemini = new GoogleGenAI({ apiKey });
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
  auddConfigured?: boolean;
  lastfmConfigured?: boolean;
  lastfmApiKey?: string;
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

// Spotify now rejects Web API calls from apps whose owner has no Premium subscription.
let spotifyBlockCache: { blocked: boolean; checkedAt: number } | null = null;
async function isSpotifyWebApiBlocked(): Promise<boolean> {
  if (spotifyBlockCache && Date.now() - spotifyBlockCache.checkedAt < 30 * 60 * 1000) return spotifyBlockCache.blocked;
  const token = await getSpotifyAppToken().catch(() => null);
  if (!token) return false;
  try {
    const r = await fetch('https://api.spotify.com/v1/search?q=a&type=track&limit=1', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    spotifyBlockCache = { blocked: r.status === 403, checkedAt: Date.now() };
  } catch {
    return spotifyBlockCache?.blocked ?? false;
  }
  return spotifyBlockCache.blocked;
}

// Music Together in-memory room store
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
  app.use(express.json({ limit: '4mb' }));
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
      spotifyBlocked: hasSpotify ? await isSpotifyWebApiBlocked() : false,
      audd: Boolean(process.env.AUDD_API_KEY?.trim()) || Boolean(cloudCfg.auddConfigured),
      lastfm:
        Boolean(process.env.LASTFM_API_KEY?.trim() && process.env.LASTFM_SHARED_SECRET?.trim()) ||
        Boolean(cloudCfg.lastfmConfigured),
      googleOAuth: hasGoogle,
      discord: Boolean(process.env.DISCORD_CLIENT_ID?.trim()) || Boolean(cloudCfg.discordClientId),
      listenbrainz: Boolean(process.env.LISTENBRAINZ_TOKEN?.trim()),
      yumaScrobbler: true,
      trackInsights: true,
      lrclib: true,
      sponsorblock: true,
      musicTogether: true,
      directAudioProxy: true,
      localLibrary: true,
      losslessEngine: true,
      serverDownloads: true,
    });
  });

  // 1b. Acoustic song recognition via AudD (local AUDD_API_KEY or f00lish.xyz Worker proxy)
  app.post('/api/recognize', async (req: Request, res: Response) => {
    const body = req.body as { audioBase64?: unknown };
    const raw = typeof body?.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const base64 = raw.includes(',') ? raw.split(',')[1] || '' : raw;
    if (!base64 || base64.length < 1000) {
      res.status(400).json({ error: 'Audio clip is too short to analyze.' });
      return;
    }
    // ~2.5 MB decoded cap (~3.4 MB base64)
    if (base64.length > 3_500_000) {
      res.status(413).json({ error: 'Audio clip exceeds 2.5 MB limit.' });
      return;
    }

    const apiKey = process.env.AUDD_API_KEY?.trim();
    if (!apiKey) {
      try {
        const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/recognize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audioBase64: base64 }),
          signal: AbortSignal.timeout(16_000),
        });
        const cloudBody = await cloudRes.json().catch(() => ({}));
        res.status(cloudRes.status).json(cloudBody);
      } catch {
        res.status(502).json({ error: 'Unable to reach acoustic recognition service.' });
      }
      return;
    }

    try {
      const form = new URLSearchParams();
      form.set('api_token', apiKey);
      form.set('audio', base64);
      form.set('return', 'spotify,apple_music');

      const auddRes = await fetch('https://api.audd.io/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(12_000),
      });
      if (!auddRes.ok) {
        res.status(502).json({ error: `Recognition provider error (${auddRes.status}).` });
        return;
      }

      const data = (await auddRes.json()) as {
        status?: string;
        error?: { error_message?: string };
        result?: {
          title?: string;
          artist?: string;
          album?: string;
          release_date?: string;
          song_link?: string;
          spotify?: { album?: { images?: Array<{ url?: string }> } };
          apple_music?: { artwork?: { url?: string } };
        } | null;
      };

      if (data.status === 'error') {
        res.status(502).json({ error: data.error?.error_message || 'Recognition request rejected.' });
        return;
      }

      const r = data.result;
      if (!r || !r.title) {
        res.json({ configured: true, found: false });
        return;
      }

      const appleArt = r.apple_music?.artwork?.url?.replace('{w}', '544').replace('{h}', '544');
      const spotifyArt = r.spotify?.album?.images?.[0]?.url;
      res.json({
        configured: true,
        found: true,
        title: r.title,
        artist: r.artist || 'Unknown Artist',
        album: r.album || '',
        releaseDate: r.release_date || '',
        artworkUrl: spotifyArt || appleArt || '',
        songLink: r.song_link || '',
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach acoustic recognition service.' });
    }
  });

  // 2. Lyrics Translation & Romanization (Gemini when configured, automatic free keyless fallback)
  async function handleTranslateLyrics(req: Request, res: Response) {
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
    if (ai) {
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
            'You are Cyanide Lyrics Translator. Return concise, faithful poetic translations and romanizations in strict JSON matching the schema.',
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
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as {
            items?: Array<{ index: number; romanized?: string; translation?: string }>;
          };
          if (Array.isArray(parsed.items) && parsed.items.length > 0) {
            res.json({
              targetLanguage,
              provider: 'gemini',
              items: parsed.items,
            });
            return;
          }
        }
      } catch {
        // Fall through to free translator
      }
    } else {
      try {
        const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/ai/translate-lyrics`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: cleanLines, targetLanguage, trackTitle, artist }),
          signal: AbortSignal.timeout(8_000),
        });
        const cloudData = (await cloudRes.json().catch(() => null)) as {
          targetLanguage?: string;
          items?: Array<{ index: number; romanized?: string; translation?: string }>;
        } | null;
        if (cloudRes.ok && Array.isArray(cloudData?.items) && cloudData.items.length > 0) {
          res.json({
            targetLanguage: cloudData.targetLanguage || targetLanguage,
            provider: 'cloud',
            items: cloudData.items,
          });
          return;
        }
      } catch {
        // Fall through to free keyless translator
      }
    }

    const freeItems = await translateLyricsFree(cleanLines, targetLanguage);
    if (freeItems && freeItems.length > 0) {
      res.json({
        targetLanguage,
        provider: 'free-translate',
        items: freeItems,
      });
      return;
    }

    res.status(502).json({ error: 'Unable to reach translation services right now.' });
  }

  app.post('/api/ai/translate-lyrics', handleTranslateLyrics);
  app.post('/api/lyrics/translate', handleTranslateLyrics);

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
  // Real genre lookup via iTunes Search API (free, no key, cached 24h)
  const genreCache = new Map<string, { genre: string; at: number }>();
  app.get('/api/metadata/genre', async (req: Request, res: Response) => {
    const rawTitle = sanitizeShortText(req.query.title, 120);
    const rawArtist = sanitizeShortText(req.query.artist, 120);
    if (!rawTitle) {
      res.status(400).json({ error: 'Missing title' });
      return;
    }
    const cleanTitle = cleanTrackQueryTitle(rawTitle) || rawTitle;
    const cleanArtist = cleanArtistQuery(rawArtist);
    const key = `${cleanArtist.toLowerCase()}::${cleanTitle.toLowerCase()}`;
    const hit = genreCache.get(key);
    if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) {
      res.json({ genre: hit.genre });
      return;
    }
    try {
      const term = cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle;
      const upstream = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=6`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (!upstream.ok) {
        res.json({ genre: '' });
        return;
      }
      const data = (await upstream.json()) as {
        results?: Array<{ trackName?: string; artistName?: string; primaryGenreName?: string }>;
      };
      const results = data.results ?? [];
      const aLow = cleanArtist.toLowerCase();
      const tLow = cleanTitle.toLowerCase();
      const match =
        results.find((r) => aLow && r.artistName?.toLowerCase().includes(aLow) && r.trackName?.toLowerCase().includes(tLow)) ||
        results.find((r) => aLow && r.artistName?.toLowerCase().includes(aLow)) ||
        results[0];
      const genre = (match?.primaryGenreName || '').trim();
      if (genre) {
        genreCache.set(key, { genre, at: Date.now() });
        if (genreCache.size > 1000) genreCache.delete(genreCache.keys().next().value as string);
      }
      res.json({ genre });
    } catch {
      res.json({ genre: '' });
    }
  });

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
    musicVideoType?: string;
    isTopic?: boolean;
    channelName?: string;
    isVideoResult?: boolean;
  }

  const YTM_FILTER_SONGS = 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV';
  const YTM_FILTER_VIDEOS = 'EgWKAQIQAWoMEAMQBBAJEAoQBRAV';

  function isMusicVideoCandidate(item: Pick<LiveTrackResult, 'title' | 'musicVideoType' | 'isVideoResult'>): boolean {
    return (
      item.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ||
      Boolean(item.isVideoResult) ||
      isOfficialMusicVideoTitle(item.title)
    );
  }

  // Score search candidates so popular official Topic / studio versions always rank ahead of covers/remixes/music videos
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
    const queryWantsVideo = /(official\s*video|music\s*video|\bmv\b|\blive\b)/i.test(qLower);
    if (!queryWantsVideo) {
      if (item.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' || item.isTopic) {
        score += 30;
      }
      if (isMusicVideoCandidate(item)) {
        score -= 70;
      } else if (/(live\s+at|live\s+from)/i.test(item.title)) {
        score -= 15;
      }
    }
    return score;
  }

  async function searchYouTubeMusicDirect(
    query: string,
    limit: number,
    filterParams: string = YTM_FILTER_SONGS,
  ): Promise<LiveTrackResult[]> {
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
        params: filterParams,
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
                playNavigationEndpoint?: {
                  watchEndpoint?: {
                    videoId?: string;
                    watchEndpointMusicSupportedConfigs?: {
                      watchEndpointMusicConfig?: { musicVideoType?: string };
                    };
                  };
                };
              };
            };
          };
        } | undefined;
        const watchEp =
          overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint
            ?.watchEndpoint;
        const vid = playlistItemData?.videoId || watchEp?.videoId;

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
              text?: {
                runs?: Array<{
                  text?: string;
                  navigationEndpoint?: {
                    watchEndpoint?: {
                      watchEndpointMusicSupportedConfigs?: {
                        watchEndpointMusicConfig?: { musicVideoType?: string };
                      };
                    };
                  };
                }>;
              };
            };
          }>) ?? [];

          const col0Runs = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
          const title = col0Runs
            .map((x) => x.text ?? '')
            .join('')
            .trim();

          const metaParts = (
            cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
              ?.map((x) => x.text ?? '')
              .join('') ?? ''
          )
            .split('•')
            .map((s) => s.trim())
            .filter(Boolean);

          const musicVideoType =
            watchEp?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ||
            col0Runs[0]?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs
              ?.watchEndpointMusicConfig?.musicVideoType ||
            '';
          const isVideoLabel = metaParts.some((p) => /^Video$/i.test(p));
          const cleanParts = metaParts.filter((p) => !/^(Song|Video|Single|EP)$/i.test(p));
          const lastPart = cleanParts[cleanParts.length - 1] ?? '';
          const hasDuration = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(lastPart);
          const durationSec = hasDuration ? parseDurationLabel(lastPart) : 205;
          const withoutDur = hasDuration ? cleanParts.slice(0, -1) : cleanParts;
          const rawArtist = withoutDur[0] || 'YouTube Music';
          const isTopic =
            musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' || /\s*-\s*topic$/i.test(rawArtist);
          const artist = rawArtist.replace(/\s*-\s*topic$/i, '').trim() || 'YouTube Music';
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
              musicVideoType: musicVideoType || undefined,
              isTopic,
              channelName: rawArtist,
              isVideoResult: filterParams === YTM_FILTER_VIDEOS || isVideoLabel || musicVideoType === 'MUSIC_VIDEO_TYPE_OMV',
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
    if (filterParams === YTM_FILTER_SONGS) {
      const cleanSongs = results.filter((item) => !isMusicVideoCandidate(item));
      const pool = cleanSongs.length > 0 ? cleanSongs : results;
      return [...pool].sort((a, b) => {
        const ra = a.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' || a.isTopic ? 0 : 1;
        const rb = b.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' || b.isTopic ? 0 : 1;
        return ra - rb;
      });
    }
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
      const rawUploader = item.uploaderName || 'YouTube Music';
      const isTopic = /\s*-\s*topic$/i.test(rawUploader);
      results.push({
        id: `ytm-${vid}`,
        youtubeVideoId: vid,
        title: item.title.trim(),
        artist: rawUploader.replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube Music',
        album: item.title.trim(),
        durationSec: typeof item.duration === 'number' && item.duration > 0 ? item.duration : 205,
        artworkUrl: upgradeThumbUrl(item.thumbnail, vid),
        source: 'yt_music',
        isTopic,
        channelName: rawUploader,
        isVideoResult: filter === 'music_videos',
      });
    }
    return results;
  }

  async function searchYouTubeMusic(query: string, limit = 18): Promise<LiveTrackResult[]> {
    const capped = Math.max(1, Math.min(25, limit));
    const wantsVideo = /(official\s*video|music\s*video|\bmv\b)/i.test(query);
    try {
      const direct = await searchYouTubeMusicDirect(query, capped, YTM_FILTER_SONGS);
      if (direct.length > 0) {
        if (wantsVideo) return direct;
        const clean = direct.filter((item) => !isMusicVideoCandidate(item));
        return clean.length > 0 ? clean : direct;
      }
    } catch {
      // Fall through to Piped YouTube Music mirror
    }
    try {
      const songs = await searchYouTubeMusicPiped(query, capped, 'music_songs');
      if (songs.length > 0) {
        const clean = wantsVideo ? songs : songs.filter((item) => !isMusicVideoCandidate(item));
        return clean.length > 0 ? clean : songs;
      }
      // Only fall back to music_videos when music_songs returned zero results
      return await searchYouTubeMusicPiped(query, capped, 'music_videos').catch(() => []);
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

  // Resolve a catalog track to the matching YouTube Music upload (see server/trackMatcher.ts)
  async function resolveBestYouTubeAudio(
    title: string,
    artist: string,
    expectedDurationSec = 0,
    excludeVideoIds: string | string[] = '',
  ): Promise<LiveTrackResult | null> {
    const excludedSet = new Set(
      (Array.isArray(excludeVideoIds) ? excludeVideoIds : excludeVideoIds.split(','))
        .map((id) => id.trim())
        .filter((id) => VIDEO_ID_REGEX.test(id)),
    );
    const target = { title, artist, durationSec: expectedDurationSec };
    const cleanTitle = cleanTrackQueryTitle(title) || title;
    const primaryArtist = cleanArtistQuery(artist) || artist;
    const baseQuery = primaryArtist ? `${cleanTitle} ${primaryArtist}` : cleanTitle;

    const seen = new Set<string>();
    const accept = (list: LiveTrackResult[]) =>
      list.filter((c) => {
        if (!c.youtubeVideoId || excludedSet.has(c.youtubeVideoId) || seen.has(c.youtubeVideoId)) return false;
        seen.add(c.youtubeVideoId);
        return true;
      });

    let fallbackOmv: LiveTrackResult | null = null;
    const considerPool = (pool: LiveTrackResult[]) => {
      const best = pickBestMatch(target, pool);
      if (!best) return null;
      if (!isMusicVideoCandidate(best.candidate)) {
        return best.candidate;
      }
      if (!fallbackOmv) fallbackOmv = best.candidate;
      return null;
    };

    // 1) Songs (official Topic / ATV audio uploads with clean song titles & album metadata)
    const songs = accept(await searchYouTubeMusicDirect(baseQuery, 14, YTM_FILTER_SONGS).catch(() => []));
    const clean1 = considerPool(songs);
    if (clean1) return clean1;

    // 2) Songs search with the full artist string (collaborations)
    if (artist && artist !== primaryArtist) {
      const more = accept(await searchYouTubeMusicDirect(`${cleanTitle} ${artist}`, 10, YTM_FILTER_SONGS).catch(() => []));
      const clean2 = considerPool(more);
      if (clean2) return clean2;
    }

    // 3) Explicit Topic audio lookup before ever touching music videos
    const topicSongs = accept(
      await searchYouTubeMusicDirect(`${baseQuery} topic`, 10, YTM_FILTER_SONGS).catch(() => []),
    );
    const clean3 = considerPool(topicSongs);
    if (clean3) return clean3;

    // 4) Piped music_songs mirror fallback for clean audio uploads
    const mirror = accept(await searchYouTubeMusicPiped(baseQuery, 10, 'music_songs').catch(() => []));
    const clean4 = considerPool(mirror);
    if (clean4) return clean4;

    if (fallbackOmv) return fallbackOmv;

    // 5) Absolute last resort: Videos (only if no Topic/song audio upload exists anywhere)
    const videos = accept(await searchYouTubeMusicDirect(baseQuery, 10, YTM_FILTER_VIDEOS).catch(() => []));
    const bestVid = pickBestMatch(target, videos);
    if (bestVid) return bestVid.candidate;

    return null;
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

  // "Up next" radio: YouTube Music's own similar-songs mix for a seed track
  async function fetchYouTubeMusicRadio(seedVideoId: string, limit: number): Promise<LiveTrackResult[]> {
    const upstream = await fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://music.youtube.com',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250317.01.00', hl: 'en', gl: 'US' } },
        videoId: seedVideoId,
        playlistId: `RDAMVM${seedVideoId}`,
        isAudioOnly: true,
        params: 'wAEB',
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) return [];
    const data = (await upstream.json()) as unknown;
    const cleanResults: LiveTrackResult[] = [];
    const fallbackResults: LiveTrackResult[] = [];
    const seen = new Set<string>([seedVideoId]);
    type Runs = { runs?: Array<{ text?: string }> };
    const text = (r?: Runs) => (r?.runs ?? []).map((x) => x.text ?? '').join('').trim();

    (function walk(node: unknown) {
      if (!node || typeof node !== 'object' || cleanResults.length >= limit) return;
      const obj = node as Record<string, unknown>;
      const r = obj.playlistPanelVideoRenderer as
        | {
            videoId?: string;
            title?: Runs;
            longBylineText?: Runs;
            lengthText?: Runs;
            thumbnail?: { thumbnails?: Array<{ url?: string }> };
            navigationEndpoint?: {
              watchEndpoint?: {
                watchEndpointMusicSupportedConfigs?: {
                  watchEndpointMusicConfig?: { musicVideoType?: string };
                };
              };
            };
          }
        | undefined;
      if (r?.videoId && VIDEO_ID_REGEX.test(r.videoId) && !seen.has(r.videoId)) {
        seen.add(r.videoId);
        const title = text(r.title);
        const parts = text(r.longBylineText).split('\u2022').map((s) => s.trim()).filter(Boolean);
        const rawArtist = parts[0] || 'YouTube Music';
        const isTopic =
          r.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig
            ?.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' || /\s*-\s*topic$/i.test(rawArtist);
        const artist = rawArtist.replace(/\s*-\s*topic$/i, '').trim() || 'YouTube Music';
        const albumPart = parts[1] && !/\bviews?\b|\blikes?\b/i.test(parts[1]) ? parts[1] : title;
        const yearPart = parts.find((s) => /^\d{4}$/.test(s));
        const len = text(r.lengthText);
        const thumbs = r.thumbnail?.thumbnails ?? [];
        const musicVideoType =
          r.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig
            ?.musicVideoType ?? '';
        const isOmv = musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' || isOfficialMusicVideoTitle(title);
        if (title) {
          const item: LiveTrackResult = {
            id: `ytm-${r.videoId}`,
            youtubeVideoId: r.videoId,
            title,
            artist,
            album: albumPart,
            durationSec: /^\d{1,2}:\d{2}(:\d{2})?$/.test(len) ? parseDurationLabel(len) : 205,
            artworkUrl: upgradeThumbUrl(thumbs[thumbs.length - 1]?.url, r.videoId),
            year: yearPart ? Number(yearPart) : undefined,
            source: 'yt_music',
            musicVideoType: musicVideoType || undefined,
            isTopic,
            isVideoResult: isOmv,
          };
          if (isOmv) {
            if (fallbackResults.length < limit) fallbackResults.push(item);
          } else {
            cleanResults.push(item);
          }
        }
      }
      for (const v of Object.values(obj)) {
        if (cleanResults.length >= limit) break;
        walk(v);
      }
    })(data);
    return cleanResults.length >= 3 ? cleanResults : [...cleanResults, ...fallbackResults].slice(0, limit);
  }

  // Catalog search & pages (YouTube Music; podcasts excluded)
  const catalogCache = new Map<string, { at: number; data: unknown }>();
  async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = catalogCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data as T;
    const data = await load();
    if (data) {
      catalogCache.set(key, { at: Date.now(), data });
      if (catalogCache.size > 300) catalogCache.delete(catalogCache.keys().next().value as string);
    }
    return data;
  }

  // Direct audio-only stream resolver + Range proxy for cross-platform Dual-Deck & Android background playback
  const streamUrlCache = new Map<
    string,
    {
      at: number;
      url: string;
      mimeType: string;
      durationSec: number;
      userAgent: string;
      loudnessDb?: number;
      bitrateKbps?: number;
    }
  >();
  async function resolveDirectAudioStream(
    videoId: string,
    forceRefresh = false,
    prefer: 'mp4' | 'opus' = 'mp4',
    quality: 'standard' | 'low' = 'standard',
  ): Promise<{
    url: string;
    mimeType: string;
    durationSec: number;
    userAgent: string;
    loudnessDb?: number;
    bitrateKbps?: number;
  } | null> {
    const cacheKey = `${videoId}:${prefer}:${quality}`;
    if (!forceRefresh) {
      const hit = streamUrlCache.get(cacheKey);
      if (hit && Date.now() - hit.at < 45 * 60 * 1000) {
        return {
          url: hit.url,
          mimeType: hit.mimeType,
          durationSec: hit.durationSec,
          userAgent: hit.userAgent,
          loudnessDb: hit.loudnessDb,
          bitrateKbps: hit.bitrateKbps,
        };
      }
    }
    const clients = [
      {
        host: 'https://www.youtube.com',
        headers: {
          'User-Agent': 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
          'X-YouTube-Client-Name': '28',
          'X-YouTube-Client-Version': '1.65.10',
        },
        client: {
          clientName: 'ANDROID_VR',
          clientVersion: '1.65.10',
          deviceMake: 'Oculus',
          deviceModel: 'Quest 3',
          osName: 'Android',
          osVersion: '12L',
          androidSdkVersion: 32,
          hl: 'en',
          gl: 'US',
        },
      },
      {
        host: 'https://www.youtube.com',
        headers: {
          'User-Agent': 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
          'X-YouTube-Client-Name': '5',
          'X-YouTube-Client-Version': '20.10.4',
        },
        client: {
          clientName: 'IOS',
          clientVersion: '20.10.4',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          osName: 'iPhone',
          osVersion: '18.3.2.22D82',
          hl: 'en',
          gl: 'US',
        },
      },
      {
        host: 'https://music.youtube.com',
        headers: {
          'User-Agent': 'com.google.android.apps.youtube.music/7.27.52 (Linux; U; Android 14) gzip',
          'X-YouTube-Client-Name': '21',
          'X-YouTube-Client-Version': '7.27.52',
        },
        client: {
          clientName: 'ANDROID_MUSIC',
          clientVersion: '7.27.52',
          androidSdkVersion: 34,
          hl: 'en',
          gl: 'US',
        },
      },
    ];

    for (const c of clients) {
      try {
        const res = await fetch(`${c.host}/youtubei/v1/player?prettyPrint=false`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...c.headers },
          body: JSON.stringify({
            videoId,
            context: { client: c.client },
            contentCheckOk: true,
            racyCheckOk: true,
          }),
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          playabilityStatus?: { status?: string };
          videoDetails?: { lengthSeconds?: string };
          playerConfig?: { audioConfig?: { loudnessDb?: number; perceptualLoudnessDb?: number } };
          streamingData?: {
            adaptiveFormats?: Array<{
              url?: string;
              mimeType?: string;
              bitrate?: number;
              approxDurationMs?: string;
              loudnessDb?: number;
            }>;
          };
        };
        if (data?.playabilityStatus?.status !== 'OK') continue;
        const formats = (data.streamingData?.adaptiveFormats ?? []).filter(
          (f) => typeof f.url === 'string' && f.url.startsWith('https://') && typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/'),
        );
        if (formats.length === 0) continue;
        // Prefer audio/webm (Opus) when requested (Electron open-source Chromium lacks proprietary AAC),
        // or audio/mp4 (AAC/m4a) for universal Android MediaPlayer seeking & lowest battery.
        const best = selectDirectAudioFormat(data.streamingData?.adaptiveFormats ?? [], prefer, quality);
        if (!best?.url) continue;
        const durationSec =
          Number(data.videoDetails?.lengthSeconds || 0) ||
          Math.round(Number(best.approxDurationMs || 0) / 1000) ||
          0;
        const rawLoudness =
          data.playerConfig?.audioConfig?.loudnessDb ??
          data.playerConfig?.audioConfig?.perceptualLoudnessDb ??
          best.loudnessDb;
        const loudnessDb = typeof rawLoudness === 'number' && Number.isFinite(rawLoudness) ? rawLoudness : undefined;
        const bitrateKbps =
          typeof best.bitrate === 'number' && Number.isFinite(best.bitrate) && best.bitrate > 0
            ? Math.round(best.bitrate / 1000)
            : undefined;
        const result = {
          url: best.url,
          mimeType: best.mimeType || (prefer === 'opus' ? 'audio/webm; codecs="opus"' : 'audio/mp4'),
          durationSec,
          userAgent: c.headers['User-Agent'],
          loudnessDb,
          bitrateKbps,
        };
        streamUrlCache.set(cacheKey, { at: Date.now(), ...result });
        if (streamUrlCache.size > 150) streamUrlCache.delete(streamUrlCache.keys().next().value as string);
        return result;
      } catch {
        // try next client
      }
    }
    return null;
  }

  app.get('/api/youtube/stream', async (req: Request, res: Response) => {
    const videoId = sanitizeShortText(req.query.videoId, 20);
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      res.status(400).json({ error: 'Invalid videoId' });
      return;
    }
    const force = req.query.refresh === '1';
    const prefer: 'mp4' | 'opus' = req.query.prefer === 'opus' ? 'opus' : 'mp4';
    const quality: 'standard' | 'low' = req.query.quality === 'low' || req.query.lowData === '1' ? 'low' : 'standard';
    const resolved = await resolveDirectAudioStream(videoId, force, prefer, quality);
    if (!resolved) {
      res.status(404).json({ error: 'Direct audio stream unavailable' });
      return;
    }
    res.json(resolved);
  });

  app.post('/api/youtube/prefetch', (req: Request, res: Response) => {
    const body = req.body as { videoIds?: unknown; prefer?: unknown; quality?: unknown } | undefined;
    const raw = body?.videoIds;
    const prefer: 'mp4' | 'opus' = body?.prefer === 'opus' || req.query.prefer === 'opus' ? 'opus' : 'mp4';
    const quality: 'standard' | 'low' =
      body?.quality === 'low' || req.query.quality === 'low' || req.query.lowData === '1' ? 'low' : 'standard';
    const ids = Array.isArray(raw)
      ? raw
          .map((x) => sanitizeShortText(x, 20))
          .filter((id) => VIDEO_ID_REGEX.test(id))
          .slice(0, 3)
      : [];
    for (const id of ids) {
      void resolveDirectAudioStream(id, false, prefer, quality).catch(() => null);
    }
    res.json({ prefetched: ids, prefer, quality });
  });

  app.get('/api/youtube/prefetch/:videoId', (req: Request, res: Response) => {
    const videoId = sanitizeShortText(req.params.videoId, 20);
    if (!VIDEO_ID_REGEX.test(videoId)) {
      res.status(400).json({ error: 'Invalid videoId' });
      return;
    }
    const prefer: 'mp4' | 'opus' = req.query.prefer === 'opus' ? 'opus' : 'mp4';
    const quality: 'standard' | 'low' = req.query.quality === 'low' || req.query.lowData === '1' ? 'low' : 'standard';
    void resolveDirectAudioStream(videoId, false, prefer, quality).catch(() => null);
    res.json({ prefetched: [videoId], prefer, quality });
  });

  app.get('/api/youtube/audio-proxy/:videoId', async (req: Request, res: Response) => {
    const videoId = sanitizeShortText(req.params.videoId, 20);
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      res.status(400).json({ error: 'Invalid videoId' });
      return;
    }
    const forceInitialRefresh = req.query.refresh === '1';
    const prefer: 'mp4' | 'opus' = req.query.prefer === 'opus' ? 'opus' : 'mp4';
    const quality: 'standard' | 'low' = req.query.quality === 'low' || req.query.lowData === '1' ? 'low' : 'standard';
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const abortCtrl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortCtrl.abort();
    });

    const fetchUpstream = async (forceRefresh: boolean) => {
      const resolved = await resolveDirectAudioStream(videoId, forceRefresh, prefer, quality);
      if (!resolved) return null;
      const upstreamHeaders: Record<string, string> = {
        'User-Agent': resolved.userAgent,
      };
      if (rangeHeader) upstreamHeaders['Range'] = rangeHeader;
      const upstream = await fetch(resolved.url, {
        headers: upstreamHeaders,
        signal: abortCtrl.signal,
      });
      return { resolved, upstream };
    };

    try {
      let attempt = await fetchUpstream(forceInitialRefresh);
      if (!forceInitialRefresh && attempt && (attempt.upstream.status === 403 || attempt.upstream.status === 410)) {
        try {
          await attempt.upstream.body?.cancel();
        } catch {
          // ignore
        }
        attempt = await fetchUpstream(true);
      }
      if (!attempt || !attempt.upstream.ok || !attempt.upstream.body) {
        const status = attempt?.upstream?.status === 416 ? 416 : 502;
        res.status(status).end();
        return;
      }

      const { resolved, upstream } = attempt;
      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || resolved.mimeType.split(';')[0] || 'audio/mp4');
      const contentLen = upstream.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      const exposedHeaders: string[] = [];
      if (typeof resolved.loudnessDb === 'number' && Number.isFinite(resolved.loudnessDb)) {
        res.setHeader('X-Cyanide-Loudness-Db', String(resolved.loudnessDb));
        exposedHeaders.push('X-Cyanide-Loudness-Db');
      }
      if (typeof resolved.bitrateKbps === 'number' && Number.isFinite(resolved.bitrateKbps)) {
        res.setHeader('X-Cyanide-Bitrate-Kbps', String(resolved.bitrateKbps));
        exposedHeaders.push('X-Cyanide-Bitrate-Kbps');
      }
      if (exposedHeaders.length > 0) {
        res.setHeader('Access-Control-Expose-Headers', exposedHeaders.join(', '));
      }

      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.destroy();
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (!abortCtrl.signal.aborted && !res.headersSent) {
        console.error('[audio-proxy] stream error', err);
        res.status(502).end();
      }
    }
  });

  app.get('/api/catalog/suggest', async (req: Request, res: Response) => {
    const q = sanitizeShortText(req.query.q, 140);
    if (!q) {
      res.json({ queries: [], items: [] });
      return;
    }
    try {
      res.json(await cached(`suggest:${q.toLowerCase()}`, () => getSearchSuggestions(q)));
    } catch {
      res.json({ queries: [], items: [] });
    }
  });

  app.get('/api/catalog/search', async (req: Request, res: Response) => {
    const q = sanitizeShortText(req.query.q, 140);
    const type = String(req.query.type || 'all');
    if (!q) {
      res.status(400).json({ error: 'Missing search query' });
      return;
    }
    try {
      if (type === 'all') {
        res.json(await cached(`all:${q}`, () => searchEverything(q)));
        return;
      }
      if (!['songs', 'albums', 'artists', 'playlists'].includes(type)) {
        res.status(400).json({ error: 'Unknown search type' });
        return;
      }
      const items = await cached(`${type}:${q}`, () =>
        searchCatalog(q, type as 'songs' | 'albums' | 'artists' | 'playlists', 40),
      );
      res.json({ items });
    } catch {
      res.status(502).json({ error: 'Search is unavailable right now.' });
    }
  });

  const BROWSE_ID_REGEX = /^[A-Za-z0-9_-]{2,80}$/;
  for (const [kind, loader] of [
    ['album', getAlbum],
    ['artist', getArtist],
    ['playlist', getPlaylist],
  ] as const) {
    app.get(`/api/catalog/${kind}/:id`, async (req: Request, res: Response) => {
      const id = String(req.params['id'] || '');
      if (!BROWSE_ID_REGEX.test(id)) {
        res.status(400).json({ error: 'Invalid id' });
        return;
      }
      try {
        const data = await cached(`${kind}:${id}`, () => (loader as (id: string) => Promise<unknown>)(id));
        if (!data) {
          res.status(404).json({ error: 'Not found' });
          return;
        }
        res.json(data);
      } catch {
        res.status(502).json({ error: 'Could not load this page right now.' });
      }
    });
  }

  app.get('/api/youtube/radio', async (req: Request, res: Response) => {
    let seed = sanitizeShortText(req.query.videoId, 20);
    const limit = Math.max(5, Math.min(50, Number(req.query.limit) || 25));
    try {
      if (!VIDEO_ID_REGEX.test(seed)) {
        const title = sanitizeShortText(req.query.title, 120);
        const artist = sanitizeShortText(req.query.artist, 120);
        if (!title) {
          res.status(400).json({ error: 'Missing seed track' });
          return;
        }
        const resolved = await resolveBestYouTubeAudio(title, artist, Number(req.query.durationSec) || 0);
        if (!resolved?.youtubeVideoId) {
          res.status(404).json({ error: 'Could not find the seed track' });
          return;
        }
        seed = resolved.youtubeVideoId;
      }
      const items = await fetchYouTubeMusicRadio(seed, limit);
      res.json({ seedVideoId: seed, items });
    } catch {
      res.status(502).json({ error: 'Unable to load similar songs right now.' });
    }
  });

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
    const rawVideoId = sanitizeShortText(req.query.videoId, 20);
    const videoId = VIDEO_ID_REGEX.test(rawVideoId) ? rawVideoId : undefined;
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

    const fetchLrcLibBest = async (): Promise<SyncedLyricsResult | null> => {
      if (cleanArtist) {
        const getParams = new URLSearchParams({
          track_name: cleanTitle,
          artist_name: cleanArtist,
        });
        if (durationSec > 0) getParams.set('duration', String(Math.round(durationSec)));
        const exactRes = await fetch(`https://lrclib.net/api/get?${getParams.toString()}`, {
          headers: { 'User-Agent': 'Cyanide/1.4.0' },
          signal: AbortSignal.timeout(4000),
        }).catch(() => null);
        if (exactRes?.ok) {
          const exact = (await exactRes.json().catch(() => null)) as LrcCandidate | null;
          if (exact?.syncedLyrics) {
            return {
              provider: 'lrclib-exact',
              synced: true,
              wordTimed: /<\d{1,2}:\d{2}(?:\.\d{1,3})?>/.test(exact.syncedLyrics),
              syncedLyrics: exact.syncedLyrics,
              plainLyrics: exact.plainLyrics || '',
              trackName: exact.trackName,
              artistName: exact.artistName,
              durationSec: exact.duration || durationSec,
            };
          }
        }
      }

      const queries = [
        cleanArtist
          ? `track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}`
          : `q=${encodeURIComponent(cleanTitle)}`,
        `q=${encodeURIComponent(cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle)}`,
      ];

      let best: LrcCandidate | null = null;
      let bestScore = -1e9;

      for (const qs of queries) {
        const upstream = await fetch(`https://lrclib.net/api/search?${qs}`, {
          headers: { 'User-Agent': 'Cyanide/1.4.0' },
          signal: AbortSignal.timeout(4000),
        }).catch(() => null);
        if (!upstream?.ok) continue;
        const list = (await upstream.json().catch(() => null)) as LrcCandidate[] | null;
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

      if (!best) return null;
      return {
        provider: 'lrclib-search',
        synced: Boolean(best.syncedLyrics),
        wordTimed: Boolean(best.syncedLyrics && /<\d{1,2}:\d{2}(?:\.\d{1,3})?>/.test(best.syncedLyrics)),
        syncedLyrics: best.syncedLyrics || '',
        plainLyrics: best.plainLyrics || '',
        trackName: best.trackName,
        artistName: best.artistName,
        durationSec: best.duration || durationSec,
      };
    };

    try {
      const [multiCandidates, lrcCandidate] = await Promise.all([
        fetchAllSyncedLyricsCandidates(cleanTitle, cleanArtist, durationSec, videoId).catch(() => []),
        fetchLrcLibBest().catch(() => null),
      ]);

      const merged = rankLyricsCandidates(
        lrcCandidate ? [...multiCandidates, lrcCandidate] : multiCandidates,
        durationSec,
      );

      const best = merged[0];
      if (!best) {
        res.json({ found: false, synced: false, candidates: [] });
        return;
      }

      res.json({
        found: true,
        synced: best.synced,
        wordTimed: best.wordTimed,
        provider: best.provider,
        durationSec: best.durationSec || durationSec,
        trackName: best.trackName || cleanTitle,
        artistName: best.artistName || cleanArtist,
        syncedLyrics: best.syncedLyrics || null,
        plainLyrics: best.plainLyrics || null,
        candidates: merged.slice(0, 5).map((c, idx) => ({
          id: `${c.provider}-${idx}`,
          provider: c.provider,
          synced: c.synced,
          wordTimed: c.wordTimed,
          syncedLyrics: c.syncedLyrics || null,
          plainLyrics: c.plainLyrics || null,
          durationSec: c.durationSec || durationSec,
          trackName: c.trackName || cleanTitle,
          artistName: c.artistName || cleanArtist,
        })),
      });
    } catch {
      res.status(502).json({ error: 'Unable to auto-fetch lyrics right now.' });
    }
  });

  // 6g. Similar songs (Gemini when configured, related-artist fallback)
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
      // No local GEMINI_API_KEY: use the f00lish.xyz Worker proxy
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

  // 6h. Account OAuth (Google / YouTube Playlists, Spotify & Last.fm / .fmbot) + Safe Public Playlist URL Importer
  app.get('/api/auth/status', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const googleSession = getProviderSession(sid, 'google');
    const spotifySession = getProviderSession(sid, 'spotify');
    const lastfmSession = getProviderSession(sid, 'lastfm');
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
      lastfm: {
        connected: Boolean(lastfmSession?.accessToken),
        configured:
          Boolean(process.env['LASTFM_API_KEY']?.trim() && process.env['LASTFM_SHARED_SECRET']?.trim()) ||
          Boolean(cloudCfg.lastfmConfigured),
        displayName: lastfmSession?.displayName,
      },
    });
  });

  async function completeLastFmTokenExchange(req: Request, res: Response, token: string) {
    const localKey = process.env['LASTFM_API_KEY']?.trim() || '';
    const localSecret = process.env['LASTFM_SHARED_SECRET']?.trim() || '';
    let sessionKey = '';
    let username = 'Last.fm User';

    if (localKey && localSecret) {
      const params: Record<string, string> = {
        method: 'auth.getSession',
        api_key: localKey,
        token,
      };
      params.api_sig = signLastFmParams(params, localSecret);
      params.format = 'json';
      const lfmRes = await fetch('https://ws.audioscrobbler.com/2.0/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await lfmRes.json().catch(() => ({}))) as {
        session?: { key?: string; name?: string };
        message?: string;
      };
      if (!lfmRes.ok || !data.session?.key) {
        throw new Error(data.message || 'Last.fm authorization failed');
      }
      sessionKey = data.session.key;
      username = data.session.name || 'Last.fm User';
    } else {
      const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/lastfm/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await cloudRes.json().catch(() => ({}))) as {
        sessionKey?: string;
        username?: string;
        error?: string;
      };
      if (!cloudRes.ok || !data.sessionKey) {
        throw new Error(data.error || 'Last.fm cloud session exchange failed');
      }
      sessionKey = data.sessionKey;
      username = data.username || 'Last.fm User';
    }

    const existingSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const sid = saveProviderSession(existingSid, 'lastfm', {
      accessToken: sessionKey,
      tokenExpiresAt: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
      displayName: username,
    });
    res.cookie(SESSION_COOKIE_NAME, sid, getCookieOptions('/', 90 * 24 * 60 * 60 * 1000));
    return { displayName: username };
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
    res.cookie(SESSION_COOKIE_NAME, sid, getCookieOptions('/', 90 * 24 * 60 * 60 * 1000));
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
    res.cookie(SESSION_COOKIE_NAME, sid, getCookieOptions('/', 90 * 24 * 60 * 60 * 1000));
    return { displayName };
  }

  // Google OAuth URL (YouTube read-only + basic profile; supports local .env OR f00lish.xyz Worker)
  app.get('/api/auth/google/url', async (req: Request, res: Response) => {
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
    const isNativeRelay = req.query['native'] === '1';
    const localCallbackUrl = isNativeRelay ? 'cyanide://oauth/google' : getRedirectUri('/auth/google/callback');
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

  // Receives the redirect from f00lish.xyz/api/social/auth/discord/callback
  // Local disk backup for library/history/settings across WebView origin updates
  const getUserStateFile = () => {
    const dir = process.env['YUMA_DATA_DIR']?.trim() || path.join(os.homedir(), '.cyanide');
    return path.join(dir, 'cyanide-user-state.json');
  };

  attachLosslessRoutes(app, process.env['YUMA_DATA_DIR']?.trim() || path.join(os.homedir(), '.cyanide'));

  const isLoopbackRequest = (req: Request): boolean => {
    const ip = req.ip || '';
    const raw = req.socket?.remoteAddress || '';
    const isLoop = (v: string) => v === '127.0.0.1' || v === '::1' || v === '::ffff:127.0.0.1';
    return isLoop(ip) && isLoop(raw);
  };

  app.get('/api/local/user-state', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    try {
      const file = getUserStateFile();
      if (!fs.existsSync(file)) {
        res.json({ state: null });
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      res.json({ state: parsed });
    } catch {
      res.json({ state: null });
    }
  });

  app.put('/api/local/user-state', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const body = req.body as { state?: unknown };
    if (!body || typeof body.state !== 'object' || body.state === null) {
      res.status(400).json({ error: 'Invalid user state payload' });
      return;
    }
    try {
      const file = getUserStateFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(body.state), { encoding: 'utf8', mode: 0o600 });
      try {
        fs.renameSync(tmp, file);
      } catch {
        fs.writeFileSync(file, JSON.stringify(body.state), { encoding: 'utf8', mode: 0o600 });
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('[local/user-state] write failed', err);
      res.status(500).json({ error: 'Failed to persist local user state' });
    }
  });

  // Android: the system browser lands here, so the app polls for the token instead of postMessage
  let pendingSocialAuth: { token: string | null; refreshToken: string | null; error: string | null; at: number } | null = null;
  app.get('/api/local/social-token', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const p = pendingSocialAuth && Date.now() - pendingSocialAuth.at < 10 * 60 * 1000 ? pendingSocialAuth : null;
    pendingSocialAuth = null;
    res.json({ token: p?.token ?? null, refreshToken: p?.refreshToken ?? null, error: p?.error ?? null });
  });

  app.get('/social/callback', (req: Request, res: Response) => {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : '';
    const refreshToken = typeof req.query['refresh'] === 'string' ? req.query['refresh'] : '';
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : '';
    if (process.env['CYANIDE_SINGLE_USER'] === '1') {
      pendingSocialAuth = {
        token: token && !error ? token : null,
        refreshToken: token && refreshToken && !error ? refreshToken : null,
        error: error || (token ? null : 'Sign-in cancelled'),
        at: Date.now(),
      };
    }
    const payload = token && !error
      ? { type: 'SOCIAL_AUTH_SUCCESS', token, ...(refreshToken ? { refreshToken } : {}) }
      : { type: 'SOCIAL_AUTH_ERROR', error: error || 'Sign-in cancelled' };
    const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
    res.type('html').send(`<!doctype html><html><body style="background:#07070b;color:#fff;font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0"><script>(function(){var m=${safeJson};try{if(window.opener)window.opener.postMessage(m,window.location.origin)}catch(e){}try{var bc=new BroadcastChannel('cyanide-social');bc.postMessage(m);bc.close()}catch(e){}setTimeout(function(){window.close()},250)})();</script><p>${token && !error ? 'Signed in to Cyanide. You can close this window.' : 'Could not sign in. You can close this window.'}</p></body></html>`);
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

  app.post('/api/auth/google/exchange', async (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const body = req.body as { code?: string; state?: string } | undefined;
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const state = typeof body?.state === 'string' ? body.state.trim() : '';
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (!code || !consumeOAuthState('google', state, stateNonce)) {
      res.status(400).json({ error: 'Invalid or expired sign-in state. Please try again.' });
      return;
    }
    try {
      const result = await completeGoogleCodeExchange(req, res, code);
      res.json({ ok: true, ...result });
    } catch {
      res.status(500).json({ error: 'Google token exchange failed' });
    }
  });

  app.get('/api/auth/export-linked', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    res.json(exportProviderSessions(sid));
  });

  app.post('/api/auth/restore-linked', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const body = (req.body || {}) as {
      google?: Partial<ProviderTokenRecord> | null;
      spotify?: Partial<ProviderTokenRecord> | null;
      lastfm?: Partial<ProviderTokenRecord> | null;
    };
    let sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const restored: Array<'google' | 'spotify' | 'lastfm'> = [];

    for (const provider of ['google', 'spotify', 'lastfm'] as const) {
      const rec = body[provider];
      if (!rec || typeof rec.accessToken !== 'string' || !rec.accessToken.trim()) continue;
      const result = restoreProviderSession(sid, provider, {
        accessToken: rec.accessToken,
        refreshToken: typeof rec.refreshToken === 'string' ? rec.refreshToken : undefined,
        tokenExpiresAt: Number(rec.tokenExpiresAt) || 0,
        displayName: typeof rec.displayName === 'string' ? rec.displayName : undefined,
        avatarUrl: typeof rec.avatarUrl === 'string' ? rec.avatarUrl : undefined,
        email: typeof rec.email === 'string' ? rec.email : undefined,
      });
      sid = result.sid;
      if (result.restored) restored.push(provider);
    }

    if (sid) {
      res.cookie(SESSION_COOKIE_NAME, sid, getCookieOptions('/', 90 * 24 * 60 * 60 * 1000));
    }
    res.json({ ok: true, restored });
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
  app.get('/api/auth/spotify/url', async (req: Request, res: Response) => {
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
    const isNativeRelay = req.query['native'] === '1';
    const localCallbackUrl = isNativeRelay ? 'cyanide://oauth/spotify' : getRedirectUri('/auth/spotify/callback');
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

  app.post('/api/auth/spotify/exchange', async (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const body = req.body as { code?: string; state?: string } | undefined;
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const state = typeof body?.state === 'string' ? body.state.trim() : '';
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (!code || !consumeOAuthState('spotify', state, stateNonce)) {
      res.status(400).json({ error: 'Invalid or expired sign-in state. Please try again.' });
      return;
    }
    try {
      const result = await completeSpotifyCodeExchange(req, res, code);
      res.json({ ok: true, ...result });
    } catch {
      res.status(500).json({ error: 'Spotify token exchange failed' });
    }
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

  // Last.fm / .fmbot OAuth + Now Playing + Scrobble routes
  app.get('/api/auth/lastfm/url', async (req: Request, res: Response) => {
    const localKey = process.env['LASTFM_API_KEY']?.trim();
    const hasLocal = Boolean(localKey && process.env['LASTFM_SHARED_SECRET']?.trim());
    const cloudCfg = hasLocal ? {} : await getCloudPublicConfig(true);
    const apiKey = hasLocal ? localKey : cloudCfg.lastfmApiKey;

    if (!apiKey) {
      res.status(400).json({
        error: 'Last.fm API keys are not configured yet on local .env or f00lish.xyz Worker.',
      });
      return;
    }

    const isNativeRelay = req.query['native'] === '1';
    const localCallbackUrl = isNativeRelay ? 'cyanide://oauth/lastfm' : getRedirectUri('/auth/lastfm/callback');
    const relayBase = getLastFmRedirectUri(!hasLocal || isNativeRelay);
    const needsRelay = relayBase !== localCallbackUrl;
    const { state, nonce } = createOAuthState('lastfm', needsRelay ? localCallbackUrl : undefined);
    res.cookie(STATE_COOKIE_NAME, nonce, getCookieOptions('/', 10 * 60 * 1000));

    const cbUrl = `${relayBase}?state=${encodeURIComponent(state)}`;
    res.json({ url: `https://www.last.fm/api/auth/?api_key=${encodeURIComponent(apiKey)}&cb=${encodeURIComponent(cbUrl)}` });
  });

  app.get(['/auth/lastfm/callback', '/auth/lastfm/callback/'], async (req: Request, res: Response) => {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (!token || !consumeOAuthState('lastfm', state, stateNonce)) {
      res.status(400).type('html').send(renderOAuthCallbackHtml('lastfm', false, 'Invalid Last.fm sign-in state'));
      return;
    }

    try {
      await completeLastFmTokenExchange(req, res, token);
      res.type('html').send(renderOAuthCallbackHtml('lastfm', true));
    } catch {
      res.status(500).type('html').send(renderOAuthCallbackHtml('lastfm', false, 'Last.fm session exchange failed'));
    }
  });

  app.post('/api/auth/lastfm/exchange', async (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Loopback access only' });
      return;
    }
    const body = req.body as { token?: string; code?: string; state?: string } | undefined;
    const token = typeof body?.token === 'string' ? body.token.trim() : typeof body?.code === 'string' ? body.code.trim() : '';
    const state = typeof body?.state === 'string' ? body.state.trim() : '';
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions('/'));

    if (!token || !consumeOAuthState('lastfm', state, stateNonce)) {
      res.status(400).json({ error: 'Invalid or expired Last.fm sign-in state. Please try again.' });
      return;
    }
    try {
      const result = await completeLastFmTokenExchange(req, res, token);
      res.json({ ok: true, ...result });
    } catch {
      res.status(500).json({ error: 'Last.fm session exchange failed' });
    }
  });

  app.post('/api/auth/lastfm/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const isEmpty = deleteProviderSession(sid, 'lastfm');
    if (isEmpty) res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions('/'));
    res.json({ ok: true });
  });

  app.post('/api/lastfm/now-playing', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getProviderSession(sid, 'lastfm');
    if (!session?.accessToken) {
      res.status(401).json({ error: 'Sign in with Last.fm to update Now Playing for .fmbot.' });
      return;
    }
    const body = req.body as { artist?: unknown; track?: unknown; album?: unknown; durationSec?: unknown };
    const artist = sanitizeLastFmArtist(typeof body?.artist === 'string' ? body.artist : '');
    const track = sanitizeLastFmTrack(typeof body?.track === 'string' ? body.track : '');
    const album = sanitizeLastFmAlbum(typeof body?.album === 'string' ? body.album : '');
    const durationSec = typeof body?.durationSec === 'number' && body.durationSec > 0 ? Math.round(body.durationSec) : 0;
    if (!artist || !track) {
      res.status(400).json({ error: 'Artist and track title are required.' });
      return;
    }

    const localKey = process.env['LASTFM_API_KEY']?.trim();
    const localSecret = process.env['LASTFM_SHARED_SECRET']?.trim();
    try {
      if (localKey && localSecret) {
        const params: Record<string, string> = {
          method: 'track.updateNowPlaying',
          api_key: localKey,
          sk: session.accessToken,
          artist,
          track,
          ...(album ? { album } : {}),
          ...(durationSec > 0 ? { duration: String(durationSec) } : {}),
        };
        params.api_sig = signLastFmParams(params, localSecret);
        params.format = 'json';
        const lfmRes = await fetch('https://ws.audioscrobbler.com/2.0/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(params).toString(),
          signal: AbortSignal.timeout(8000),
        });
        const data = (await lfmRes.json().catch(() => ({}))) as { error?: number; message?: string };
        if (data.error) {
          res.status(400).json({ error: data.message || 'Last.fm Now Playing update failed.' });
          return;
        }
        res.json({ ok: true });
        return;
      }

      const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/lastfm/now-playing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionKey: session.accessToken, artist, track, album, durationSec }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await cloudRes.json().catch(() => ({}));
      res.status(cloudRes.status).json(data);
    } catch {
      res.status(502).json({ error: 'Unable to reach Last.fm service.' });
    }
  });

  app.post('/api/lastfm/scrobble', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getProviderSession(sid, 'lastfm');
    if (!session?.accessToken) {
      res.status(401).json({ error: 'Sign in with Last.fm to scrobble to .fmbot.' });
      return;
    }
    const body = req.body as {
      artist?: unknown;
      track?: unknown;
      album?: unknown;
      durationSec?: unknown;
      timestamp?: unknown;
    };
    const artist = sanitizeLastFmArtist(typeof body?.artist === 'string' ? body.artist : '');
    const track = sanitizeLastFmTrack(typeof body?.track === 'string' ? body.track : '');
    const album = sanitizeLastFmAlbum(typeof body?.album === 'string' ? body.album : '');
    const durationSec = typeof body?.durationSec === 'number' && body.durationSec > 0 ? Math.round(body.durationSec) : 0;
    const rawTs = typeof body?.timestamp === 'number' && body.timestamp > 0 ? body.timestamp : Date.now();
    const tsSec = Math.floor(rawTs > 1e12 ? rawTs / 1000 : rawTs);
    if (!artist || !track) {
      res.status(400).json({ error: 'Artist and track title are required.' });
      return;
    }

    const localKey = process.env['LASTFM_API_KEY']?.trim();
    const localSecret = process.env['LASTFM_SHARED_SECRET']?.trim();
    try {
      if (localKey && localSecret) {
        const params: Record<string, string> = {
          method: 'track.scrobble',
          api_key: localKey,
          sk: session.accessToken,
          artist,
          track,
          timestamp: String(tsSec),
          ...(album ? { album } : {}),
          ...(durationSec > 0 ? { duration: String(durationSec) } : {}),
        };
        params.api_sig = signLastFmParams(params, localSecret);
        params.format = 'json';
        const lfmRes = await fetch('https://ws.audioscrobbler.com/2.0/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(params).toString(),
          signal: AbortSignal.timeout(8000),
        });
        const data = (await lfmRes.json().catch(() => ({}))) as { error?: number; message?: string };
        if (data.error) {
          res.status(400).json({ error: data.message || 'Last.fm scrobble failed.' });
          return;
        }
        res.json({ ok: true });
        return;
      }

      const cloudRes = await fetch(`${getCloudApiUrl()}/api/cyanide/lastfm/scrobble`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionKey: session.accessToken, artist, track, album, durationSec, timestamp: tsSec }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await cloudRes.json().catch(() => ({}));
      res.status(cloudRes.status).json(data);
    } catch {
      res.status(502).json({ error: 'Unable to reach Last.fm service.' });
    }
  });

  // Fetch authenticated user's real YouTube / YouTube Music playlists + tracks
  // Drop non-music uploads (vlogs, shorts, gaming…) using strict filter on general Liked Videos (LL) and flexible filter on music playlists
  async function keepOnlyMusic(
    tracks: LiveTrackResult[],
    accessToken: string,
    opts: { strict?: boolean } = {},
  ): Promise<LiveTrackResult[]> {
    if (tracks.length === 0) return tracks;
    const strict = opts.strict !== false;
    const meta = new Map<string, { categoryId?: string; channelTitle?: string; durationSec: number }>();
    for (let i = 0; i < tracks.length; i += 50) {
      const ids = tracks.slice(i, i + 50).map((t) => t.youtubeVideoId).filter(Boolean).join(',');
      if (!ids) continue;
      try {
        const r = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${ids}&maxResults=50`,
          { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8000) },
        );
        if (!r.ok) return tracks; // can't verify, keep everything rather than dropping music
        const j = (await r.json()) as {
          items?: Array<{ id: string; snippet?: { categoryId?: string; channelTitle?: string }; contentDetails?: { duration?: string } }>;
        };
        for (const v of j.items ?? []) {
          const m = (v.contentDetails?.duration ?? '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
          const durationSec = m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
          meta.set(v.id, { categoryId: v.snippet?.categoryId, channelTitle: v.snippet?.channelTitle, durationSec });
        }
      } catch {
        return tracks;
      }
    }
    return tracks
      .filter((t) => {
        const m = meta.get(t.youtubeVideoId ?? '');
        if (!m) return !strict;
        return shouldKeepPlaylistVideo({
          strict,
          categoryId: m.categoryId,
          channelTitle: m.channelTitle,
          durationSec: m.durationSec,
        });
      })
      .map((t) => {
        const m = meta.get(t.youtubeVideoId ?? '');
        return m && m.durationSec > 0 ? { ...t, durationSec: m.durationSec } : t;
      });
  }

  app.get('/api/youtube/user-playlists', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const accessToken = await getFreshAccessToken(sid, 'google');
    if (!accessToken) {
      res.status(401).json({ error: 'Sign in with Google first to sync your YouTube playlists.' });
      return;
    }
    const session = { accessToken };

    type YtPlaylist = {
      id: string;
      snippet?: { title?: string; description?: string; thumbnails?: { high?: { url?: string }; medium?: { url?: string } } };
    };

    try {
      const fetchAllDataApiPlaylists = async (): Promise<{
        items: DiscoveredYouTubePlaylist[];
        problem: { kind: string; message: string } | null;
      }> => {
        const items: DiscoveredYouTubePlaylist[] = [];
        let pageToken: string | undefined = undefined;
        for (let page = 0; page < 10; page++) {
          const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
          const plRes = await fetch(
            `https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=50${tokenParam}`,
            { headers: { Authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(8000) },
          ).catch(() => null);
          if (!plRes) {
            return { items, problem: page === 0 ? { kind: 'upstream', message: 'Unable to reach YouTube Data API.' } : null };
          }
          if (!plRes.ok) {
            const problem = await describeYouTubeError(plRes);
            return { items, problem };
          }
          const json = (await plRes.json()) as { items?: YtPlaylist[]; nextPageToken?: string };
          for (const pl of json.items ?? []) {
            if (!pl.id) continue;
            items.push({
              id: pl.id,
              title: pl.snippet?.title?.trim() || 'YouTube Playlist',
              description: pl.snippet?.description?.trim() || 'Synced from your Google / YouTube account',
              artworkUrl: pl.snippet?.thumbnails?.high?.url || pl.snippet?.thumbnails?.medium?.url,
              sourceKind: 'owned',
            });
          }
          if (!json.nextPageToken) break;
          pageToken = json.nextPageToken;
        }
        return { items, problem: null };
      };

      const [dataApiRes, innerTubeLibrary] = await Promise.all([
        fetchAllDataApiPlaylists(),
        getAuthenticatedLibraryPlaylists(session.accessToken, 15).catch(() => [] as DiscoveredYouTubePlaylist[]),
      ]);

      if (dataApiRes.problem && dataApiRes.problem.kind === 'auth' && innerTubeLibrary.length === 0) {
        res.status(401).json({ error: dataApiRes.problem.message });
        return;
      }
      if (
        dataApiRes.problem &&
        dataApiRes.problem.kind !== 'no-channel' &&
        dataApiRes.items.length === 0 &&
        innerTubeLibrary.length === 0
      ) {
        res.status(502).json({ error: dataApiRes.problem.message });
        return;
      }

      const likedPlaylist: DiscoveredYouTubePlaylist = {
        id: 'LL',
        title: 'Liked Music',
        description: 'Songs you liked on YouTube Music',
        sourceKind: 'liked',
      };
      const allPlaylists = mergeDiscoveredPlaylists(likedPlaylist, dataApiRes.items, innerTubeLibrary);

      type YtPlaylistItem = {
        snippet?: {
          title?: string;
          videoOwnerChannelTitle?: string;
          thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
          resourceId?: { videoId?: string };
        };
      };

      let remainingOmvUpgrades = 24;
      const imported = await runWithConcurrency(allPlaylists, 5, async (pl) => {
        const fetchPlaylistItemsPaginated = async (playlistId: string): Promise<{ ok: boolean; items: YtPlaylistItem[] }> => {
          const all: YtPlaylistItem[] = [];
          let pageToken: string | undefined = undefined;
          for (let page = 0; page < 10; page++) {
            const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const r = await fetch(
              `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(playlistId)}&maxResults=50${tokenParam}`,
              { headers: { Authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(8000) },
            ).catch(() => null);
            if (!r?.ok) {
              return { ok: page > 0 && all.length > 0, items: all };
            }
            const json = (await r.json()) as { items?: YtPlaylistItem[]; nextPageToken?: string };
            all.push(...(json.items ?? []));
            if (!json.nextPageToken) break;
            pageToken = json.nextPageToken;
          }
          return { ok: true, items: all };
        };

        let usedDedicatedLikedMusic = false;
        let apiResult: { ok: boolean; items: YtPlaylistItem[] } = { ok: false, items: [] };
        if (pl.id === 'LL') {
          apiResult = await fetchPlaylistItemsPaginated('LM');
          if (apiResult.ok && apiResult.items.length > 0) {
            usedDedicatedLikedMusic = true;
          } else {
            apiResult = await fetchPlaylistItemsPaginated('LL');
          }
        } else {
          apiResult = await fetchPlaylistItemsPaginated(pl.id);
        }

        let musicTracks: LiveTrackResult[] = [];
        let fromInnerTube = false;

        if (apiResult.ok && apiResult.items.length > 0) {
          const seenVids = new Set<string>();
          const tracks: LiveTrackResult[] = apiResult.items
            .map((it) => {
              const vid = it.snippet?.resourceId?.videoId;
              const t = it.snippet?.title?.trim() || '';
              if (!vid || !VIDEO_ID_REGEX.test(vid) || seenVids.has(vid) || !t || t === 'Deleted video' || t === 'Private video') {
                return null;
              }
              seenVids.add(vid);
              const rawChannel = it.snippet?.videoOwnerChannelTitle || 'YouTube';
              const isTopic = /\s*-\s*Topic$/i.test(rawChannel);
              const artist = rawChannel.replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube';
              const thumb = it.snippet?.thumbnails?.high?.url || it.snippet?.thumbnails?.medium?.url;
              return {
                id: `ytm-${vid}`,
                youtubeVideoId: vid,
                title: t,
                artist,
                album: '',
                durationSec: 210,
                artworkUrl: upgradeThumbUrl(thumb, vid),
                source: 'yt_music' as const,
                isTopic,
                channelName: rawChannel,
                isVideoResult: !isTopic && isOfficialMusicVideoTitle(t),
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));

          const strictFilter = pl.id === 'LL' && !usedDedicatedLikedMusic;
          musicTracks = await keepOnlyMusic(tracks, session.accessToken, { strict: strictFilter });
        }

        if (musicTracks.length === 0) {
          const ytmBrowseId = pl.id === 'LL' ? 'LM' : pl.id;
          const ytmPl = await getPlaylistAllTracks(ytmBrowseId, session.accessToken, 10).catch(() => null);
          if (ytmPl && ytmPl.tracks.length > 0) {
            fromInnerTube = true;
            musicTracks = ytmPl.tracks.map((tr) => ({
              id: `ytm-${tr.id}`,
              youtubeVideoId: tr.id,
              title: tr.title,
              artist: tr.artist || 'YouTube Music',
              album: tr.album || '',
              durationSec: tr.durationSec || 210,
              artworkUrl: upgradeThumbUrl(tr.artworkUrl, tr.id),
              source: 'yt_music' as const,
              isTopic: tr.videoType === 'atv',
              isVideoResult: tr.videoType === 'omv',
            }));
          }
        }

        if (musicTracks.length > 0 && remainingOmvUpgrades > 0) {
          const upgradeBudget = Math.min(remainingOmvUpgrades, fromInnerTube ? 4 : 6);
          const omvIndices = musicTracks
            .map((tr, idx) => (!tr.isTopic && isOfficialMusicVideoTitle(tr.title) ? idx : -1))
            .filter((idx) => idx >= 0)
            .slice(0, upgradeBudget);
          if (omvIndices.length > 0) {
            remainingOmvUpgrades = Math.max(0, remainingOmvUpgrades - omvIndices.length);
            await Promise.all(
              omvIndices.map(async (idx) => {
                const orig = musicTracks[idx];
                const cleanTitle = cleanTrackQueryTitle(orig.title) || orig.title;
                const topicAlt = await Promise.race([
                  resolveBestYouTubeAudio(cleanTitle, orig.artist, orig.durationSec, orig.youtubeVideoId ?? ''),
                  new Promise<null>((r) => setTimeout(() => r(null), 2500)),
                ]).catch(() => null);
                if (topicAlt?.youtubeVideoId && !isMusicVideoCandidate(topicAlt)) {
                  musicTracks[idx] = {
                    ...orig,
                    id: `ytm-${topicAlt.youtubeVideoId}`,
                    youtubeVideoId: topicAlt.youtubeVideoId,
                    title: topicAlt.title || cleanTitle,
                    artist: topicAlt.artist || orig.artist,
                    album: topicAlt.album || orig.album,
                    artworkUrl: topicAlt.artworkUrl || orig.artworkUrl,
                    durationSec: topicAlt.durationSec || orig.durationSec,
                    isTopic: topicAlt.isTopic ?? true,
                    isVideoResult: false,
                  };
                }
              }),
            );
          }
        }

        return {
          externalId: `yt-${pl.id}`,
          name: pl.title,
          description: pl.description || 'Synced from your Google / YouTube account',
          source: 'yt_music' as const,
          artworkUrl: pl.artworkUrl || musicTracks[0]?.artworkUrl,
          tracks: musicTracks,
        };
      });

      const finalPlaylists = imported.filter((p) => p.tracks.length > 0);
      res.json({ playlists: finalPlaylists, totalDiscovered: allPlaylists.length });
    } catch {
      res.status(502).json({ error: 'Unable to fetch your YouTube playlists right now.' });
    }
  });

  // Fetch authenticated user's Spotify Liked Songs (/v1/me/tracks) AND all Spotify Playlists (/v1/me/playlists) — all forwarded strictly to YouTube Music playback
  app.get('/api/spotify/user-playlists', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const accessToken = await getFreshAccessToken(sid, 'spotify');
    if (!accessToken) {
      res.status(401).json({ error: 'Sign in with Spotify first to sync your Spotify Liked Songs & playlists.' });
      return;
    }
    const session = { accessToken };

    type SpotifyTrackObj = {
      id?: string;
      name?: string;
      duration_ms?: number;
      popularity?: number;
      artists?: Array<{ name: string }>;
      album?: { name?: string; images?: Array<{ url: string }> };
    };
    type SpotifyPlaylistObj = {
      id: string;
      name: string;
      description?: string;
      images?: Array<{ url: string }>;
    };

    try {
      const fetchAllLikedSongs = async () => {
        const all: Array<{ track?: SpotifyTrackObj }> = [];
        let nextUrl: string | null = 'https://api.spotify.com/v1/me/tracks?limit=50';
        for (let page = 0; page < 10 && nextUrl; page++) {
          const r = await fetch(nextUrl, {
            headers: { Authorization: `Bearer ${session.accessToken}` },
            signal: AbortSignal.timeout(6000),
          }).catch(() => null);
          if (!r?.ok) break;
          const j = (await r.json()) as { items?: Array<{ track?: SpotifyTrackObj }>; next?: string | null };
          all.push(...(j.items ?? []));
          nextUrl = j.next && j.next.startsWith('https://api.spotify.com/') ? j.next : null;
        }
        return all;
      };

      const fetchAllSpotifyPlaylists = async (): Promise<{
        items: SpotifyPlaylistObj[];
        errorStatus?: number;
        errorMessage?: string;
      }> => {
        const all: SpotifyPlaylistObj[] = [];
        let nextUrl: string | null = 'https://api.spotify.com/v1/me/playlists?limit=50';
        for (let page = 0; page < 10 && nextUrl; page++) {
          const r = await fetch(nextUrl, {
            headers: { Authorization: `Bearer ${session.accessToken}` },
            signal: AbortSignal.timeout(6000),
          }).catch(() => null);
          if (!r) {
            return { items: all, errorStatus: page === 0 ? 502 : undefined, errorMessage: 'Unable to reach Spotify.' };
          }
          if (!r.ok) {
            if (page === 0) {
              const message = await describeSpotifyError(r);
              return { items: [], errorStatus: r.status === 401 ? 401 : 502, errorMessage: message };
            }
            break;
          }
          const j = (await r.json()) as { items?: SpotifyPlaylistObj[]; next?: string | null };
          all.push(...(j.items ?? []));
          nextUrl = j.next && j.next.startsWith('https://api.spotify.com/') ? j.next : null;
        }
        return { items: all };
      };

      const [likedEntries, plResult] = await Promise.all([fetchAllLikedSongs(), fetchAllSpotifyPlaylists()]);
      if (plResult.errorStatus) {
        res.status(plResult.errorStatus).json({ error: plResult.errorMessage });
        return;
      }

      const likedRawTracks: LiveTrackResult[] = likedEntries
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

      const rawPlaylists = plResult.items;
      const preResolveCap = rawPlaylists.length > 10 ? 2 : 5;
      const importedPlaylists = await runWithConcurrency(rawPlaylists, 4, async (pl) => {
        const fetchEntriesPaginated = async (suffix: 'items' | 'tracks') => {
          const all: Array<{ track?: SpotifyTrackObj }> = [];
          let nextUrl: string | null = `https://api.spotify.com/v1/playlists/${encodeURIComponent(pl.id)}/${suffix}?limit=100`;
          for (let page = 0; page < 5 && nextUrl; page++) {
            const tRes = await fetch(nextUrl, {
              headers: { Authorization: `Bearer ${session.accessToken}` },
              signal: AbortSignal.timeout(6000),
            }).catch(() => null);
            if (!tRes?.ok) {
              return { ok: page > 0 && all.length > 0, items: all };
            }
            const tRaw = (await tRes.json()) as {
              items?: Array<{ track?: SpotifyTrackObj; item?: SpotifyTrackObj }>;
              next?: string | null;
            };
            all.push(...(tRaw.items ?? []).map((e) => ({ track: e.track ?? e.item })));
            nextUrl = tRaw.next && tRaw.next.startsWith('https://api.spotify.com/') ? tRaw.next : null;
          }
          return { ok: true, items: all };
        };

        let entriesRes = await fetchEntriesPaginated('items');
        if (!entriesRes.ok) entriesRes = await fetchEntriesPaginated('tracks');

        const rawTracks: LiveTrackResult[] = entriesRes.items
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

        const tracks = await attachYouTubePlaybackToSpotifyTracks(rawTracks, preResolveCap);

        return {
          externalId: `sp-${pl.id}`,
          name: pl.name,
          description: pl.description || 'Synced from Spotify (played on YouTube Music)',
          source: 'spotify' as const,
          artworkUrl: pl.images?.[0]?.url || tracks[0]?.artworkUrl,
          tracks,
        };
      });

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
