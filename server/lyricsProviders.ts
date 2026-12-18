/*
 * Cyanide (2026) | GPL-3.0-or-later
 * Multi-provider lyrics adapters adapted from YumaPlayer (MuwMix, GPL-3.0)
 * and ArchiveTune (© Rukamori, GPL-3.0).
 */

/**
 * Multi-source synced lyrics fetcher (free, no keys):
 *   1. LyricsPlus (Apple Music -> LyricsPlus -> Musixmatch -> Spotify, syllable/word-level ms)
 *   2. BetterLyrics / Boidu (Apple Music TTML, word-level ms)
 *   3. Unison (unison.boidu.dev, videoId or metadata LRC / TTML)
 *   4. SimpMusic (api-lyrics.simpmusic.org/v1/<videoId>)
 *   5. KuGou (lyrics.kugou.com LRC)
 *   6. Falls back to LRCLIB in server.ts when none has the track.
 */

export interface SyncedLyricsResult {
  provider: string;
  synced: boolean;
  wordTimed: boolean;
  syncedLyrics: string;
  plainLyrics: string;
  trackName?: string;
  artistName?: string;
  durationSec?: number;
}

const SYNCED_LRC_LINE_REGEX = /^\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/;
const ENHANCED_WORD_REGEX = /<\d{1,2}:\d{2}(?:\.\d{1,3})?>/;
const KUGOU_CREDIT_REGEX = /^\[\d{1,2}:\d{2}(?:\.\d{1,3})?\].+[:：].+/;

function fmtLrcMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const min = Math.floor(clamped / 60_000);
  const sec = Math.floor((clamped % 60_000) / 1000);
  const milli = clamped % 1000;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseTtmlTimeMs(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  if (s.endsWith('ms')) return Math.round(parseFloat(s));
  if (s.endsWith('s')) return Math.round(parseFloat(s) * 1000);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  return Math.round(parts[0] * 1000);
}

function lrcToPlain(lrc: string): string {
  return lrc
    .split(/\r?\n/)
    .map((line) => line.replace(/^\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, '').trim())
    .filter(Boolean)
    .join('\n');
}

interface LyricsPlusSyllable {
  time?: number;
  duration?: number;
  text?: string;
  isBackground?: boolean;
}

interface LyricsPlusLine {
  time?: number;
  duration?: number;
  text?: string;
  syllabus?: LyricsPlusSyllable[];
}

/** Merge syllable chunks ("Ten", "nes", "see ") into whole words so there are no mid-word spaces. */
function syllablesToEnhancedBody(syllabus: LyricsPlusSyllable[], lineStartMs: number): string {
  const words: Array<{ startMs: number; text: string }> = [];
  let curText = '';
  let curStart = lineStartMs;

  const flush = () => {
    const cleaned = curText.trim();
    if (cleaned) words.push({ startMs: curStart, text: cleaned });
    curText = '';
  };

  for (const syl of syllabus) {
    if (syl.isBackground) continue;
    const raw = syl.text ?? '';
    if (!raw) continue;
    const t = typeof syl.time === 'number' && Number.isFinite(syl.time) ? syl.time : curStart;
    if (!curText) curStart = t;
    curText += raw;
    if (/\s$/.test(raw)) flush();
  }
  flush();

  if (words.length < 2) return '';
  return words.map((w) => `<${fmtLrcMs(w.startMs)}>${w.text}`).join(' ');
}

/** Tier 1: LyricsPlus (Apple Music / Musixmatch / Spotify word-timed JSON) */
async function fetchFromLyricsPlus(
  title: string,
  artist: string,
  durationSec: number,
): Promise<SyncedLyricsResult | null> {
  const params = new URLSearchParams({
    title,
    artist,
    source: 'apple,lyricsplus,musixmatch,spotify',
  });
  if (durationSec > 10) params.set('duration', String(Math.round(durationSec)));

  const res = await fetch(`https://lyricsplus.binimum.org/v2/lyrics/get?${params.toString()}`, {
    headers: { 'User-Agent': 'Cyanide/1.4.0' },
    signal: AbortSignal.timeout(4500),
  }).catch(() => null);
  if (!res?.ok) return null;

  const data = (await res.json().catch(() => null)) as {
    type?: string;
    metadata?: { source?: string; title?: string; artist?: string; duration?: number };
    lyrics?: LyricsPlusLine[];
  } | null;

  const lines = data?.lyrics;
  if (!Array.isArray(lines) || lines.length < 2) return null;

  const lrcLines: string[] = [];
  const plainLines: string[] = [];
  let hasWords = false;

  for (const line of lines) {
    const startMs = typeof line.time === 'number' && Number.isFinite(line.time) ? line.time : -1;
    const text = (line.text ?? '').replace(/\s+/g, ' ').trim();
    if (startMs < 0 || !text) continue;
    plainLines.push(text);

    const enhanced =
      Array.isArray(line.syllabus) && line.syllabus.length > 0
        ? syllablesToEnhancedBody(line.syllabus, startMs)
        : '';
    if (enhanced) {
      hasWords = true;
      lrcLines.push(`[${fmtLrcMs(startMs)}]${enhanced}`);
    } else {
      lrcLines.push(`[${fmtLrcMs(startMs)}]${text}`);
    }
  }

  if (lrcLines.length < 2) return null;
  const src = (data?.metadata?.source || 'lyricsplus').toLowerCase();
  return {
    provider: `lyricsplus-${src}`,
    synced: true,
    wordTimed: hasWords,
    syncedLyrics: lrcLines.join('\n'),
    plainLyrics: plainLines.join('\n'),
    trackName: data?.metadata?.title || title,
    artistName: data?.metadata?.artist || artist,
    durationSec: data?.metadata?.duration ? Math.round(data.metadata.duration / 1000) : durationSec,
  };
}

/** Parse Apple Music TTML (<p begin="..."><span begin="...">word</span></p>) into Enhanced LRC. */
export function ttmlToEnhancedLrc(
  ttml: string,
): { syncedLyrics: string; plainLyrics: string; wordTimed: boolean } | null {
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
  const attr = (attrs: string, name: string) => {
    const m = new RegExp(`\\b${name}=["']([^"']+)["']`, 'i').exec(attrs);
    return m ? m[1] : '';
  };

  const lrcLines: string[] = [];
  const plainLines: string[] = [];
  let hasWords = false;

  let pm: RegExpExecArray | null;
  while ((pm = pRegex.exec(ttml)) !== null) {
    const pAttrs = pm[1];
    const pInner = pm[2];
    const beginAttr = attr(pAttrs, 'begin');
    if (!beginAttr) continue;
    const lineStartMs = parseTtmlTimeMs(beginAttr);

    const words: Array<{ startMs: number; text: string }> = [];
    let curText = '';
    let curStart = lineStartMs;
    const flush = () => {
      const cleaned = curText.trim();
      if (cleaned) words.push({ startMs: curStart, text: cleaned });
      curText = '';
    };

    spanRegex.lastIndex = 0;
    let sm: RegExpExecArray | null;
    let lastEnd = 0;
    while ((sm = spanRegex.exec(pInner)) !== null) {
      const sAttrs = sm[1];
      if (/x-bg/i.test(sAttrs)) continue;
      const between = pInner.slice(lastEnd, sm.index);
      if (/\s/.test(between)) flush();
      lastEnd = sm.index + sm[0].length;

      const sBegin = attr(sAttrs, 'begin');
      const sText = decodeXmlEntities(sm[2].replace(/<[^>]+>/g, ''));
      if (!sText) continue;
      if (!curText) curStart = sBegin ? parseTtmlTimeMs(sBegin) : lineStartMs;
      curText += sText;
      if (/\s$/.test(sText)) flush();
    }
    flush();

    const plainText = decodeXmlEntities(pInner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (!plainText) continue;
    plainLines.push(plainText);

    if (words.length >= 2) {
      hasWords = true;
      lrcLines.push(`[${fmtLrcMs(lineStartMs)}]${words.map((w) => `<${fmtLrcMs(w.startMs)}>${w.text}`).join(' ')}`);
    } else {
      lrcLines.push(`[${fmtLrcMs(lineStartMs)}]${plainText}`);
    }
  }

  if (lrcLines.length < 2) return null;
  return { syncedLyrics: lrcLines.join('\n'), plainLyrics: plainLines.join('\n'), wordTimed: hasWords };
}

/** Tier 2: BetterLyrics / Boidu Apple Music TTML API */
async function fetchFromBetterLyrics(title: string, artist: string): Promise<SyncedLyricsResult | null> {
  const qs = new URLSearchParams({ s: title, a: artist }).toString();
  const hosts = ['https://api.betterlyrics.org', 'https://lyrics-api.boidu.dev'];

  for (const host of hosts) {
    const res = await fetch(`${host}/getLyrics?${qs}`, {
      headers: { 'User-Agent': 'Cyanide/1.4.0' },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    if (!res?.ok) continue;
    const data = (await res.json().catch(() => null)) as { ttml?: string } | null;
    if (!data?.ttml) continue;
    const parsed = ttmlToEnhancedLrc(data.ttml);
    if (parsed) {
      return {
        provider: 'apple-ttml',
        synced: true,
        wordTimed: parsed.wordTimed,
        syncedLyrics: parsed.syncedLyrics,
        plainLyrics: parsed.plainLyrics,
        trackName: title,
        artistName: artist,
      };
    }
  }
  return null;
}

/** Tier 3: Unison (unison.boidu.dev) — supports videoId and metadata */
async function fetchFromUnison(
  title: string,
  artist: string,
  durationSec: number,
  videoId?: string,
): Promise<SyncedLyricsResult | null> {
  const urls: string[] = [];
  if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    urls.push(`https://unison.boidu.dev/lyrics?v=${encodeURIComponent(videoId)}`);
  }
  const params = new URLSearchParams({ song: title, artist });
  if (durationSec > 10) params.set('duration', String(Math.round(durationSec)));
  urls.push(`https://unison.boidu.dev/lyrics?${params.toString()}`);

  for (const url of urls) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Cyanide/1.4.0' },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    if (!res?.ok) continue;
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      data?: { song?: string; artist?: string; lyrics?: string; format?: string; syncType?: string } | null;
    } | null;
    const entry = json?.success ? json.data : null;
    const rawLyrics = entry?.lyrics?.trim();
    if (!rawLyrics) continue;

    if (entry?.format?.toLowerCase() === 'ttml' || rawLyrics.includes('<p ')) {
      const parsed = ttmlToEnhancedLrc(rawLyrics);
      if (parsed) {
        return {
          provider: 'unison',
          synced: true,
          wordTimed: parsed.wordTimed,
          syncedLyrics: parsed.syncedLyrics,
          plainLyrics: parsed.plainLyrics,
          trackName: entry?.song || title,
          artistName: entry?.artist || artist,
          durationSec,
        };
      }
    }

    const syncedLines = rawLyrics
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => SYNCED_LRC_LINE_REGEX.test(l));

    if (syncedLines.length >= 2) {
      const syncedLyrics = syncedLines.join('\n');
      return {
        provider: 'unison',
        synced: true,
        wordTimed: ENHANCED_WORD_REGEX.test(syncedLyrics),
        syncedLyrics,
        plainLyrics: lrcToPlain(syncedLyrics),
        trackName: entry?.song || title,
        artistName: entry?.artist || artist,
        durationSec,
      };
    }

    return {
      provider: 'unison-plain',
      synced: false,
      wordTimed: false,
      syncedLyrics: '',
      plainLyrics: rawLyrics,
      trackName: entry?.song || title,
      artistName: entry?.artist || artist,
      durationSec,
    };
  }
  return null;
}

/** Tier 4: SimpMusic Lyrics API (by YouTube videoId) */
async function fetchFromSimpMusic(
  title: string,
  artist: string,
  durationSec: number,
  videoId?: string,
): Promise<SyncedLyricsResult | null> {
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  const res = await fetch(`https://api-lyrics.simpmusic.org/v1/${encodeURIComponent(videoId)}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'SimpMusicLyrics/1.0' },
    signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  if (!res?.ok) return null;

  const body = (await res.json().catch(() => null)) as {
    type?: string;
    data?: Array<{
      songTitle?: string;
      artistName?: string;
      durationSeconds?: number;
      syncedLyrics?: string | null;
      plainLyric?: string | null;
    }>;
  } | null;

  if (body?.type !== 'success' || !Array.isArray(body.data) || body.data.length === 0) return null;

  const sorted = [...body.data].sort((a, b) => {
    const aSync = a.syncedLyrics ? 1 : 0;
    const bSync = b.syncedLyrics ? 1 : 0;
    if (aSync !== bSync) return bSync - aSync;
    if (durationSec > 10) {
      return Math.abs((a.durationSeconds ?? durationSec) - durationSec) -
        Math.abs((b.durationSeconds ?? durationSec) - durationSec);
    }
    return 0;
  });

  const best = sorted[0];
  const syncedLyrics = best?.syncedLyrics?.trim() || '';
  const plainLyrics = best?.plainLyric?.trim() || (syncedLyrics ? lrcToPlain(syncedLyrics) : '');
  if (!syncedLyrics && !plainLyrics) return null;

  return {
    provider: syncedLyrics ? 'simpmusic' : 'simpmusic-plain',
    synced: Boolean(syncedLyrics),
    wordTimed: ENHANCED_WORD_REGEX.test(syncedLyrics),
    syncedLyrics,
    plainLyrics,
    trackName: best?.songTitle || title,
    artistName: best?.artistName || artist,
    durationSec: best?.durationSeconds || durationSec,
  };
}

/** Normalize KuGou LRC output by stripping leading/trailing metadata header credit lines. */
export function normalizeKuGouLrc(rawLrc: string): string {
  const lines = rawLrc
    .replace(/&apos;/g, "'")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => SYNCED_LRC_LINE_REGEX.test(l));
  if (lines.length === 0) return '';

  let headCut = 0;
  const headWindow = Math.min(8, Math.floor(lines.length / 2));
  for (let i = headWindow - 1; i >= 0; i--) {
    if (KUGOU_CREDIT_REGEX.test(lines[i])) {
      headCut = i + 1;
      break;
    }
  }
  const stripped = lines.slice(headCut);
  let tailCut = 0;
  const tailWindow = Math.min(6, stripped.length);
  for (let i = 0; i < tailWindow; i++) {
    if (KUGOU_CREDIT_REGEX.test(stripped[stripped.length - 1 - i])) {
      tailCut = i + 1;
    } else {
      break;
    }
  }
  return stripped.slice(0, stripped.length - tailCut).join('\n');
}

/** Tier 5: KuGou LRC search + base64 LRC download */
async function fetchFromKuGou(
  title: string,
  artist: string,
  durationSec: number,
): Promise<SyncedLyricsResult | null> {
  const cleanTitle = title.replace(/\([^)]*\)/g, '').trim() || title;
  const cleanArtist = artist.replace(/\([^)]*\)/g, '').trim() || artist;
  const keyword = `${cleanTitle} - ${cleanArtist}`;

  const searchParams = new URLSearchParams({
    ver: '1',
    man: 'yes',
    client: 'pc',
    keyword,
  });
  if (durationSec > 10) searchParams.set('duration', String(Math.round(durationSec * 1000)));

  const searchRes = await fetch(`https://lyrics.kugou.com/search?${searchParams.toString()}`, {
    headers: { 'User-Agent': 'Cyanide/1.4.0' },
    signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  if (!searchRes?.ok) return null;

  const searchJson = (await searchRes.json().catch(() => null)) as {
    candidates?: Array<{ id?: string | number; accesskey?: string; duration?: number }>;
  } | null;

  const candidate = searchJson?.candidates?.[0];
  if (!candidate?.id || !candidate?.accesskey) return null;

  const dlParams = new URLSearchParams({
    fmt: 'lrc',
    charset: 'utf8',
    client: 'pc',
    ver: '1',
    id: String(candidate.id),
    accesskey: candidate.accesskey,
  });

  const dlRes = await fetch(`https://lyrics.kugou.com/download?${dlParams.toString()}`, {
    headers: { 'User-Agent': 'Cyanide/1.4.0' },
    signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  if (!dlRes?.ok) return null;

  const dlJson = (await dlRes.json().catch(() => null)) as { content?: string } | null;
  if (!dlJson?.content) return null;

  const decoded = Buffer.from(dlJson.content, 'base64').toString('utf8');
  const normalized = normalizeKuGouLrc(decoded);
  if (!normalized || normalized.split('\n').length < 3) return null;

  return {
    provider: 'kugou',
    synced: true,
    wordTimed: ENHANCED_WORD_REGEX.test(normalized),
    syncedLyrics: normalized,
    plainLyrics: lrcToPlain(normalized),
    trackName: title,
    artistName: artist,
    durationSec: candidate.duration ? Math.round(candidate.duration / 1000) : durationSec,
  };
}

export function rankLyricsCandidates(
  candidates: SyncedLyricsResult[],
  targetDurationSec: number,
): SyncedLyricsResult[] {
  const deduped: SyncedLyricsResult[] = [];
  const seenProviders = new Set<string>();
  for (const c of candidates) {
    if (!c.syncedLyrics && !c.plainLyrics) continue;
    if (seenProviders.has(c.provider)) continue;
    seenProviders.add(c.provider);
    deduped.push(c);
  }

  const score = (c: SyncedLyricsResult): number => {
    let s = c.wordTimed ? 300 : c.synced ? 200 : 50;
    if (targetDurationSec > 15 && c.durationSec && c.durationSec > 15) {
      const diff = Math.abs(c.durationSec - targetDurationSec);
      if (diff <= 3) s += 40;
      else if (diff <= 7) s += 20;
      else s -= Math.min(60, diff);
    }
    return s;
  };

  return deduped.sort((a, b) => score(b) - score(a));
}

export async function fetchAllSyncedLyricsCandidates(
  title: string,
  artist: string,
  durationSec: number,
  videoId?: string,
): Promise<SyncedLyricsResult[]> {
  if (!title) return [];

  const settled = await Promise.allSettled([
    artist ? fetchFromLyricsPlus(title, artist, durationSec) : Promise.resolve(null),
    artist ? fetchFromBetterLyrics(title, artist) : Promise.resolve(null),
    artist ? fetchFromUnison(title, artist, durationSec, videoId) : Promise.resolve(null),
    fetchFromSimpMusic(title, artist, durationSec, videoId),
    artist ? fetchFromKuGou(title, artist, durationSec) : Promise.resolve(null),
  ]);

  const raw: SyncedLyricsResult[] = [];
  for (const item of settled) {
    if (item.status === 'fulfilled' && item.value) {
      raw.push(item.value);
    }
  }
  return rankLyricsCandidates(raw, durationSec);
}

export async function fetchExactSyncedLyrics(
  title: string,
  artist: string,
  durationSec: number,
  videoId?: string,
): Promise<SyncedLyricsResult | null> {
  if (!title || !artist) return null;
  const ranked = await fetchAllSyncedLyricsCandidates(title, artist, durationSec, videoId);
  return ranked[0] ?? null;
}
