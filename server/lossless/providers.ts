import crypto from 'node:crypto';
import type { AudioQualityTier } from '../../src/types/music';
import type { ProviderSecretBundle } from './credentialVault';
import { findBestTrackMatch, type MatchCandidate, type MatchQuery } from './trackMatcher';

export interface ProviderResolveResult {
  matched: boolean;
  url?: string;
  headers?: Record<string, string>;
  codec: string;
  sampleRateHz: number;
  bitDepth: number;
  channels: number;
  bitrateKbps: number;
  isLossless: boolean;
  qualityTier: AudioQualityTier;
  matchScore: number;
  coverArtUrl?: string;
  downgradeNote?: string;
  reason?: string;
}

export interface ProviderHealthResult {
  ok: boolean;
  health: 'healthy' | 'degraded' | 'error';
  message: string;
}

function md5Hex(input: string): string {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

function mapQualityTierToQobuzFormat(tier: AudioQualityTier): number {
  switch (tier) {
    case 'standard':
    case 'high':
      return 5; // MP3 320
    case 'cd_lossless':
      return 6; // FLAC 16-bit / 44.1 kHz
    case 'hi_res':
      return 7; // FLAC 24-bit / <=96 kHz
    case 'max':
      return 27; // FLAC 24-bit / <=192 kHz
  }
}

function tierFromAudioSpecs(isLossless: boolean, sampleRateHz: number, bitDepth: number): AudioQualityTier {
  if (!isLossless) return 'high';
  if (sampleRateHz > 96000) return 'max';
  if (bitDepth >= 24 || sampleRateHz > 48000) return 'hi_res';
  return 'cd_lossless';
}

function sanitizeBaseUrl(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/\/+$/, '');
}

function normalizeSuffixCodec(suffix: string | undefined): { codec: string; isLossless: boolean } {
  const s = (suffix || '').trim().toUpperCase();
  if (s === 'FLAC') return { codec: 'FLAC', isLossless: true };
  if (s === 'ALAC') return { codec: 'ALAC', isLossless: true };
  if (s === 'WAV' || s === 'WAVE') return { codec: 'WAV', isLossless: true };
  if (s === 'AIF' || s === 'AIFF') return { codec: 'AIFF', isLossless: true };
  if (s === 'OPUS') return { codec: 'OPUS', isLossless: false };
  if (s === 'AAC' || s === 'M4A') return { codec: 'AAC', isLossless: false };
  if (s === 'MP3') return { codec: 'MP3', isLossless: false };
  return { codec: s || 'AUDIO', isLossless: false };
}

export async function loginQobuzWithCredentials(opts: {
  baseUrl?: string;
  appId: string;
  email: string;
  password: string;
}): Promise<{ ok: boolean; userAuthToken?: string; message: string }> {
  const base = sanitizeBaseUrl(opts.baseUrl) || 'https://www.qobuz.com';
  const params = new URLSearchParams({
    email: opts.email.trim(),
    password: md5Hex(opts.password),
    app_id: opts.appId.trim(),
  });
  try {
    const res = await fetch(`${base}/api.json/0.2/user/login?${params.toString()}`, {
      headers: {
        'X-App-Id': opts.appId.trim(),
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    });
    const body = (await res.json().catch(() => null)) as { user_auth_token?: string; message?: string } | null;
    if (!res.ok || !body?.user_auth_token) {
      return {
        ok: false,
        message: body?.message || `Qobuz login rejected (${res.status}). Check your App ID, email, and password.`,
      };
    }
    return {
      ok: true,
      userAuthToken: body.user_auth_token,
      message: 'Signed in with Qobuz.',
    };
  } catch (err) {
    return { ok: false, message: `Qobuz login failed: ${err instanceof Error ? err.message : 'network error'}` };
  }
}

export async function testQobuzProvider(
  baseUrl: string | undefined,
  secrets: ProviderSecretBundle,
): Promise<ProviderHealthResult> {
  const base = sanitizeBaseUrl(baseUrl) || 'https://www.qobuz.com';
  if (!secrets.appId || !secrets.appSecret || !secrets.userAuthToken) {
    return {
      ok: false,
      health: 'error',
      message: 'Qobuz requires App ID, App Secret, and an authorized User Auth Token.',
    };
  }
  try {
    const res = await fetch(`${base}/api.json/0.2/track/search?query=test&limit=1&app_id=${encodeURIComponent(secrets.appId)}`, {
      headers: {
        'X-App-Id': secrets.appId,
        'X-User-Auth-Token': secrets.userAuthToken,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        ok: false,
        health: 'error',
        message: `Qobuz returned HTTP ${res.status}. Verify credentials and subscription.`,
      };
    }
    return { ok: true, health: 'healthy', message: 'Qobuz API reachable with credentials.' };
  } catch (err) {
    return {
      ok: false,
      health: 'error',
      message: `Qobuz unreachable: ${err instanceof Error ? err.message : 'network error'}`,
    };
  }
}

export async function resolveFromQobuz(
  query: MatchQuery,
  requestedTier: AudioQualityTier,
  baseUrl: string | undefined,
  secrets: ProviderSecretBundle,
): Promise<ProviderResolveResult> {
  const base = sanitizeBaseUrl(baseUrl) || 'https://www.qobuz.com';
  if (!secrets.appId || !secrets.appSecret || !secrets.userAuthToken) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: 'Qobuz credentials missing.',
    };
  }

  const searchQ = query.isrc ? query.isrc : `${query.artist} ${query.title}`;
  const searchUrl = `${base}/api.json/0.2/track/search?query=${encodeURIComponent(searchQ)}&limit=12&app_id=${encodeURIComponent(secrets.appId)}`;
  const searchRes = await fetch(searchUrl, {
    headers: {
      'X-App-Id': secrets.appId,
      'X-User-Auth-Token': secrets.userAuthToken,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(9000),
  }).catch(() => null);

  if (!searchRes || !searchRes.ok) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: `Qobuz search failed (${searchRes?.status ?? 'network error'})`,
    };
  }

  interface QobuzSearchTrack {
    id?: number | string;
    title?: string;
    duration?: number;
    isrc?: string;
    parental_warning?: boolean;
    performer?: { name?: string };
    album?: { title?: string; image?: { large?: string; thumbnail?: string } };
    maximum_bit_depth?: number;
    maximum_sampling_rate?: number;
  }

  const searchJson = (await searchRes.json().catch(() => null)) as {
    tracks?: { items?: QobuzSearchTrack[] };
  } | null;
  const items = searchJson?.tracks?.items || [];

  interface QobuzCandidate extends MatchCandidate {
    raw: QobuzSearchTrack;
  }
  const candidates: QobuzCandidate[] = items
    .filter((it) => it.id && it.title)
    .map((it) => ({
      id: String(it.id),
      title: it.title!,
      artist: it.performer?.name || query.artist,
      album: it.album?.title,
      durationSec: it.duration,
      isrc: it.isrc,
      explicit: it.parental_warning,
      raw: it,
    }));

  const best = findBestTrackMatch(query, candidates);
  if (!best) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: 'No confident non-remix/version match found on Qobuz.',
    };
  }

  const formatId = mapQualityTierToQobuzFormat(requestedTier);
  const reqTs = String(Math.floor(Date.now() / 1000));
  const sigInput = `trackgetFileUrlformat_id${formatId}intentstreamtrack_id${best.candidate.id}${reqTs}${secrets.appSecret}`;
  const sig = md5Hex(sigInput);

  const fileUrl = `${base}/api.json/0.2/track/getFileUrl?track_id=${encodeURIComponent(best.candidate.id)}&format_id=${formatId}&intent=stream&request_ts=${reqTs}&request_sig=${sig}&app_id=${encodeURIComponent(secrets.appId)}`;
  const fileRes = await fetch(fileUrl, {
    headers: {
      'X-App-Id': secrets.appId,
      'X-User-Auth-Token': secrets.userAuthToken,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(9000),
  }).catch(() => null);

  if (!fileRes || !fileRes.ok) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: best.score,
      reason: `Qobuz getFileUrl failed (${fileRes?.status ?? 'network error'})`,
    };
  }

  const fileJson = (await fileRes.json().catch(() => null)) as {
    url?: string;
    mime_type?: string;
    sampling_rate?: number;
    bit_depth?: number;
    format_id?: number;
    sample?: boolean;
  } | null;

  if (!fileJson?.url || fileJson.sample) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: best.score,
      reason: fileJson?.sample
        ? 'Qobuz returned a 30s preview sample only (active paid Qobuz subscription required).'
        : 'Qobuz did not return a playable stream URL.',
    };
  }

  const srRaw = Number(fileJson.sampling_rate) || 44.1;
  const sampleRateHz = srRaw < 1000 ? Math.round(srRaw * 1000) : Math.round(srRaw);
  const bitDepth = Number(fileJson.bit_depth) || (formatId === 5 ? 16 : 16);
  const returnedFmt = Number(fileJson.format_id) || formatId;
  const isLossless = returnedFmt >= 6 && !/mpeg|mp3/i.test(fileJson.mime_type || '');
  const codec = isLossless ? 'FLAC' : 'MP3';
  const bitrateKbps = isLossless ? Math.round((sampleRateHz * bitDepth * 2 * 0.65) / 1000) : 320;
  const actualTier = tierFromAudioSpecs(isLossless, sampleRateHz, bitDepth);

  let downgradeNote: string | undefined;
  if ((requestedTier === 'hi_res' || requestedTier === 'max') && actualTier === 'cd_lossless') {
    downgradeNote = `Master file is 16-bit/${(sampleRateHz / 1000).toFixed(1)} kHz CD lossless; Hi-Res unavailable for this release.`;
  } else if (
    (requestedTier === 'cd_lossless' || requestedTier === 'hi_res' || requestedTier === 'max') &&
    !isLossless
  ) {
    downgradeNote = 'Provider returned 320 kbps lossy stream instead of lossless FLAC.';
  }

  return {
    matched: true,
    url: fileJson.url,
    codec,
    sampleRateHz,
    bitDepth,
    channels: 2,
    bitrateKbps,
    isLossless,
    qualityTier: actualTier,
    matchScore: best.score,
    coverArtUrl: best.candidate.raw.album?.image?.large || best.candidate.raw.album?.image?.thumbnail,
    downgradeNote,
  };
}

function buildSubsonicAuthParams(secrets: ProviderSecretBundle): URLSearchParams {
  const salt = crypto.randomBytes(6).toString('hex');
  const token = md5Hex(`${secrets.password || ''}${salt}`);
  return new URLSearchParams({
    u: secrets.username || '',
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'Cyanide',
    f: 'json',
  });
}

export async function testSubsonicProvider(
  baseUrl: string | undefined,
  secrets: ProviderSecretBundle,
): Promise<ProviderHealthResult> {
  const base = sanitizeBaseUrl(baseUrl);
  if (!base || !secrets.username || !secrets.password) {
    return {
      ok: false,
      health: 'error',
      message: 'OpenSubsonic / Navidrome requires Server URL, username, and password.',
    };
  }
  const params = buildSubsonicAuthParams(secrets);
  try {
    const res = await fetch(`${base}/rest/ping.view?${params.toString()}`, {
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json().catch(() => null)) as {
      'subsonic-response'?: { status?: string; error?: { message?: string }; serverVersion?: string };
    } | null;
    const sr = body?.['subsonic-response'];
    if (!res.ok || sr?.status !== 'ok') {
      return {
        ok: false,
        health: 'error',
        message: sr?.error?.message || `Subsonic server error (${res.status}).`,
      };
    }
    return {
      ok: true,
      health: 'healthy',
      message: `Connected to OpenSubsonic server${sr.serverVersion ? ` (${sr.serverVersion})` : ''}.`,
    };
  } catch (err) {
    return {
      ok: false,
      health: 'error',
      message: `Subsonic unreachable: ${err instanceof Error ? err.message : 'network error'}`,
    };
  }
}

export async function resolveFromSubsonic(
  query: MatchQuery,
  requestedTier: AudioQualityTier,
  baseUrl: string | undefined,
  secrets: ProviderSecretBundle,
): Promise<ProviderResolveResult> {
  const base = sanitizeBaseUrl(baseUrl);
  if (!base || !secrets.username || !secrets.password) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: 'OpenSubsonic credentials or URL missing.',
    };
  }

  const params = buildSubsonicAuthParams(secrets);
  params.set('query', `${query.artist} ${query.title}`);
  params.set('songCount', '12');
  params.set('artistCount', '0');
  params.set('albumCount', '0');

  const res = await fetch(`${base}/rest/search3.view?${params.toString()}`, {
    signal: AbortSignal.timeout(9000),
  }).catch(() => null);
  if (!res || !res.ok) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: `Subsonic search failed (${res?.status ?? 'network error'})`,
    };
  }

  interface SubsonicSong {
    id?: string | number;
    title?: string;
    artist?: string;
    album?: string;
    duration?: number;
    suffix?: string;
    bitRate?: number;
    samplingRate?: number;
    bitDepth?: number;
    channelCount?: number;
    coverArt?: string;
  }

  const body = (await res.json().catch(() => null)) as {
    'subsonic-response'?: { status?: string; searchResult3?: { song?: SubsonicSong[] } };
  } | null;
  const songs = body?.['subsonic-response']?.searchResult3?.song || [];

  interface SubsonicCand extends MatchCandidate {
    raw: SubsonicSong;
  }
  const cands: SubsonicCand[] = songs
    .filter((s) => s.id && s.title)
    .map((s) => ({
      id: String(s.id),
      title: s.title!,
      artist: s.artist || query.artist,
      album: s.album,
      durationSec: s.duration,
      raw: s,
    }));

  const best = findBestTrackMatch(query, cands);
  if (!best) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: 'No matching track found on OpenSubsonic server.',
    };
  }

  const s = best.candidate.raw;
  const { codec, isLossless } = normalizeSuffixCodec(s.suffix);
  const sampleRateHz = s.samplingRate || 44100;
  const bitDepth = s.bitDepth || 16;
  const channels = s.channelCount || 2;
  const bitrateKbps = s.bitRate || (isLossless ? Math.round((sampleRateHz * bitDepth * channels * 0.65) / 1000) : 256);

  const streamParams = buildSubsonicAuthParams(secrets);
  streamParams.set('id', String(s.id));
  if (requestedTier === 'standard') {
    streamParams.set('maxBitRate', '128');
  } else if (requestedTier === 'high') {
    streamParams.set('maxBitRate', '320');
  } else {
    streamParams.set('format', 'raw');
  }

  const actualIsLossless = isLossless && requestedTier !== 'standard' && requestedTier !== 'high';
  const coverParams = buildSubsonicAuthParams(secrets);
  coverParams.set('id', String(s.coverArt || ''));
  const coverArtUrl = s.coverArt ? `${base}/rest/getCoverArt.view?${coverParams.toString()}` : undefined;

  return {
    matched: true,
    url: `${base}/rest/stream.view?${streamParams.toString()}`,
    codec: actualIsLossless ? codec : requestedTier === 'standard' || requestedTier === 'high' ? 'TRANSCODED' : codec,
    sampleRateHz,
    bitDepth,
    channels,
    bitrateKbps,
    isLossless: actualIsLossless,
    qualityTier: tierFromAudioSpecs(actualIsLossless, sampleRateHz, bitDepth),
    matchScore: best.score,
    coverArtUrl,
    downgradeNote:
      (requestedTier === 'cd_lossless' || requestedTier === 'hi_res' || requestedTier === 'max') && !actualIsLossless
        ? `Library file is ${codec} (${bitrateKbps} kbps), which is lossy.`
        : undefined,
  };
}

export async function testCustomHttpProvider(
  baseUrl: string | undefined,
  secrets: ProviderSecretBundle,
): Promise<ProviderHealthResult> {
  const base = sanitizeBaseUrl(baseUrl);
  if (!base) {
    return {
      ok: false,
      health: 'error',
      message: 'Custom lossless endpoint requires a valid HTTP/HTTPS Base URL.',
    };
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (secrets.apiKey) headers.Authorization = `Bearer ${secrets.apiKey}`;
  try {
    const res = await fetch(`${base}/health`, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      return { ok: false, health: 'error', message: `Endpoint returned HTTP ${res.status} at /health.` };
    }
    return { ok: true, health: 'healthy', message: 'Custom lossless endpoint reachable.' };
  } catch (err) {
    return {
      ok: false,
      health: 'error',
      message: `Custom endpoint unreachable: ${err instanceof Error ? err.message : 'network error'}`,
    };
  }
}

export async function resolveFromCustomHttp(
  query: MatchQuery,
  requestedTier: AudioQualityTier,
  baseUrl: string | undefined,
  secrets: ProviderSecretBundle,
): Promise<ProviderResolveResult> {
  const base = sanitizeBaseUrl(baseUrl);
  if (!base) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: 'Custom endpoint URL is not configured.',
    };
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (secrets.apiKey) headers.Authorization = `Bearer ${secrets.apiKey}`;

  const params = new URLSearchParams({
    q: `${query.artist} ${query.title}`,
    title: query.title,
    artist: query.artist,
  });
  if (query.isrc) params.set('isrc', query.isrc);

  const searchRes = await fetch(`${base}/search?${params.toString()}`, {
    headers,
    signal: AbortSignal.timeout(9000),
  }).catch(() => null);
  if (!searchRes || !searchRes.ok) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: `Custom endpoint search failed (${searchRes?.status ?? 'network error'})`,
    };
  }

  interface CustomItem {
    id?: string | number;
    title?: string;
    artist?: string;
    album?: string;
    durationSec?: number;
    isrc?: string;
    explicit?: boolean;
  }
  const searchJson = (await searchRes.json().catch(() => null)) as { items?: CustomItem[]; tracks?: CustomItem[] } | CustomItem[] | null;
  const list = Array.isArray(searchJson) ? searchJson : searchJson?.items || searchJson?.tracks || [];
  const cands = list
    .filter((x) => x.id && x.title)
    .map((x) => ({
      id: String(x.id),
      title: x.title!,
      artist: x.artist || query.artist,
      album: x.album,
      durationSec: x.durationSec,
      isrc: x.isrc,
      explicit: x.explicit,
    }));

  const best = findBestTrackMatch(query, cands);
  if (!best) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: 0,
      reason: 'No accurate match returned by custom endpoint.',
    };
  }

  const streamRes = await fetch(
    `${base}/stream?id=${encodeURIComponent(best.candidate.id)}&quality=${encodeURIComponent(requestedTier)}`,
    { headers, signal: AbortSignal.timeout(9000) },
  ).catch(() => null);
  if (!streamRes || !streamRes.ok) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: best.score,
      reason: `Custom endpoint stream resolution failed (${streamRes?.status ?? 'network error'})`,
    };
  }

  const streamJson = (await streamRes.json().catch(() => null)) as {
    url?: string;
    codec?: string;
    sampleRateHz?: number;
    bitDepth?: number;
    channels?: number;
    bitrateKbps?: number;
    isLossless?: boolean;
    coverArtUrl?: string;
  } | null;

  if (!streamJson?.url) {
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      qualityTier: requestedTier,
      matchScore: best.score,
      reason: 'Custom endpoint returned no stream URL.',
    };
  }

  const codec = (streamJson.codec || 'FLAC').toUpperCase();
  const isLossless =
    typeof streamJson.isLossless === 'boolean'
      ? streamJson.isLossless
      : codec === 'FLAC' || codec === 'ALAC' || codec === 'WAV' || codec === 'AIFF';
  const sampleRateHz = streamJson.sampleRateHz || 44100;
  const bitDepth = streamJson.bitDepth || 16;

  return {
    matched: true,
    url: streamJson.url,
    headers: secrets.apiKey ? { Authorization: `Bearer ${secrets.apiKey}` } : undefined,
    codec,
    sampleRateHz,
    bitDepth,
    channels: streamJson.channels || 2,
    bitrateKbps: streamJson.bitrateKbps || Math.round((sampleRateHz * bitDepth * 2 * 0.65) / 1000),
    isLossless,
    qualityTier: tierFromAudioSpecs(isLossless, sampleRateHz, bitDepth),
    matchScore: best.score,
    coverArtUrl: streamJson.coverArtUrl,
  };
}
