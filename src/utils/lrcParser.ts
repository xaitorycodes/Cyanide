import type { LyricsLine, LyricsWord } from '../types/music';

const LINE_REGEX = /^((\[\d{1,3}:\d{2}(?:[.:]\d{2,3})?\]\s*)+)(.*)$/;
const TIME_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{2,3}))?\]/g;
const WORD_TAG_REGEX = /<(\d{1,3}):(\d{2})(?:[.:](\d{2,3}))?>/g;

function toMs(minStr: string, secStr: string, fracStr?: string): number {
  const minutes = Number.parseInt(minStr, 10);
  const seconds = Number.parseInt(secStr, 10);
  const f = fracStr ?? '0';
  let ms = Number.parseInt(f, 10) || 0;
  if (f.length === 1) ms *= 100;
  else if (f.length === 2) ms *= 10;
  return minutes * 60_000 + seconds * 1_000 + ms;
}

/**
 * Parse enhanced word-timed LRC tags like `<00:12.40>Hello <00:12.90>world`
 */
function parseEnhancedWords(rawBody: string, lineStartMs: number): LyricsWord[] | undefined {
  WORD_TAG_REGEX.lastIndex = 0;
  const matches: Array<{ index: number; endIndex: number; timeMs: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = WORD_TAG_REGEX.exec(rawBody)) !== null) {
    matches.push({
      index: m.index,
      endIndex: m.index + m[0].length,
      timeMs: toMs(m[1], m[2], m[3]),
    });
  }
  if (matches.length < 2) return undefined;

  const words: LyricsWord[] = [];
  for (let i = 0; i < matches.length; i++) {
    const startIdx = matches[i].endIndex;
    const endIdx = i + 1 < matches.length ? matches[i + 1].index : rawBody.length;
    const seg = rawBody.slice(startIdx, endIdx).trim();
    if (!seg) continue;
    const startMs = Math.max(lineStartMs, matches[i].timeMs);
    const nextMs = i + 1 < matches.length ? matches[i + 1].timeMs : startMs + 420;
    words.push({
      text: seg,
      startMs,
      endMs: Math.max(startMs + 120, nextMs),
    });
  }
  return words.length > 0 ? words : undefined;
}

/**
 * Estimate smooth Apple Music-style word timing across a line when only line-level LRC timestamps exist.
 * Weights each word by spoken syllable/character length and punctuation breath pauses.
 */
export function buildLineWords(line: LyricsLine, nextLineMs?: number, trackDurationMs?: number): LyricsWord[] {
  if (line.words && line.words.length > 0) return line.words;
  const trimmed = line.text.trim();
  if (!trimmed || line.isInstrumental) return [];

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const lineStart = line.timeMs;
  const fallbackSpan = Math.max(1800, Math.min(5800, trimmed.length * 95));
  const rawEnd =
    line.endMs ??
    (typeof nextLineMs === 'number' && nextLineMs > lineStart
      ? nextLineMs - 90
      : typeof trackDurationMs === 'number' && trackDurationMs > lineStart
        ? Math.min(trackDurationMs, lineStart + fallbackSpan)
        : lineStart + fallbackSpan);

  // Cap active singing span so long instrumental gaps after a line don't stretch words unnaturally
  const naturalMax = Math.max(2400, tokens.length * 680 + trimmed.length * 65);
  const effectiveSpan = Math.max(600, Math.min(rawEnd - lineStart, naturalMax));

  const weights = tokens.map((tok) => {
    const cleanLen = Math.max(1, tok.replace(/[^\p{L}\p{N}]/gu, '').length);
    const vowels = (tok.match(/[aeiouyáéíóúàèìòùäëïöü]+/gi) ?? []).length;
    const punctBonus = /[,;:—–-]$/.test(tok) ? 1.8 : /[.!?]$/.test(tok) ? 2.4 : 0;
    return Math.max(1.6, cleanLen * 0.65 + vowels * 0.9 + punctBonus);
  });

  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = lineStart;

  return tokens.map((tok, i) => {
    const dur = (weights[i] / totalWeight) * effectiveSpan;
    const startMs = cursor;
    const endMs = i === tokens.length - 1 ? lineStart + effectiveSpan : cursor + dur;
    cursor = endMs;
    return { text: tok, startMs, endMs: Math.max(startMs + 80, endMs) };
  });
}

/**
 * Parses standard LRC, enhanced word-timed LRC, and multi-tier timestamp-merged lines.
 */
export function parseLrc(raw: string): LyricsLine[] {
  const byTime = new Map<number, LyricsLine>();

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const match = LINE_REGEX.exec(trimmed);
    if (!match) continue;

    const timesPart = match[1];
    const bodyRaw = match[3];
    const cleanText = bodyRaw.replace(WORD_TAG_REGEX, '').replace(/\s+/g, ' ').trim();

    TIME_REGEX.lastIndex = 0;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = TIME_REGEX.exec(timesPart)) !== null) {
      const timeMs = toMs(tMatch[1], tMatch[2], tMatch[3]);
      const existing = byTime.get(timeMs);
      if (!existing) {
        const enhancedWords = parseEnhancedWords(bodyRaw, timeMs);
        byTime.set(timeMs, {
          timeMs,
          text: cleanText,
          words: enhancedWords,
          isInstrumental: cleanText.length === 0,
        });
      } else if (cleanText && cleanText.toLowerCase() !== existing.text.toLowerCase()) {
        if (!existing.romanized) {
          existing.romanized = cleanText;
        } else if (!existing.translation) {
          existing.translation = cleanText;
        }
      }
    }
  }

  const sorted = Array.from(byTime.values()).sort((a, b) => a.timeMs - b.timeMs);
  for (let i = 0; i < sorted.length; i++) {
    const next = sorted[i + 1];
    if (next && !sorted[i].endMs) {
      sorted[i].endMs = Math.max(sorted[i].timeMs + 500, next.timeMs - 80);
    }
  }
  return sorted;
}

/**
 * Binary search with gentle lead compensation for tight Apple Music-style line transitions.
 */
export function findCurrentLineIndex(
  lines: LyricsLine[],
  positionMs: number,
  leadMs = 140,
): number {
  if (lines.length === 0) return -1;

  const target = positionMs + leadMs;
  if (target < lines[0].timeMs) return -1;

  let low = 0;
  let high = lines.length - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (lines[mid].timeMs <= target) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return Math.max(0, Math.min(high, lines.length - 1));
}
