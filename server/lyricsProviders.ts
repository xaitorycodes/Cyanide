/**
 * Multi-source synced lyrics fetcher (free, no keys):
 *   1. LyricsPlus (Apple Music -> LyricsPlus -> Musixmatch -> Spotify, syllable/word-level ms)
 *   2. BetterLyrics / Boidu (Apple Music TTML, word-level ms)
 *   3. Falls back to LRCLIB in server.ts when neither has the track.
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
    headers: { 'User-Agent': 'Cyanide/1.3.0' },
    signal: AbortSignal.timeout(5500),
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
function ttmlToEnhancedLrc(ttml: string): { syncedLyrics: string; plainLyrics: string; wordTimed: boolean } | null {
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
      if (/x-bg/i.test(sAttrs)) continue; // skip background vocal spans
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
      headers: { 'User-Agent': 'Cyanide/1.3.0' },
      signal: AbortSignal.timeout(4500),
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

export async function fetchExactSyncedLyrics(
  title: string,
  artist: string,
  durationSec: number,
): Promise<SyncedLyricsResult | null> {
  if (!title || !artist) return null;

  // Race LyricsPlus and BetterLyrics together; prefer whichever returns real word-level timing
  const [lp, bl] = await Promise.all([
    fetchFromLyricsPlus(title, artist, durationSec).catch(() => null),
    fetchFromBetterLyrics(title, artist).catch(() => null),
  ]);

  if (lp?.wordTimed) return lp;
  if (bl?.wordTimed) return bl;
  return lp || bl;
}
