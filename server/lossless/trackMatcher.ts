/**
 * YumaPlayer (2026) | Original work by MuwMix / GPL-3.0 License
 * Ported to TypeScript for Cyanide Lossless Audio Matching.
 */

export interface MatchQuery {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  isrc?: string;
  explicit?: boolean;
}

export interface MatchCandidate {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  isrc?: string;
  explicit?: boolean;
}

export interface ScoredCandidate<T extends MatchCandidate> {
  candidate: T;
  score: number;
  matchedByIsrc: boolean;
  rejectedReasons: string[];
}

const VERSION_WORDS = [
  'remix',
  'live',
  'acoustic',
  'instrumental',
  'karaoke',
  'sped up',
  'speed up',
  'slowed',
  'nightcore',
  'demo',
  'cover',
  'remaster',
  'remastered',
  'edit',
  'mix',
  'version',
  'unplugged',
  'orchestral',
  'piano',
  'acapella',
  'a cappella',
  'mashup',
  'reverb',
  '8d',
  'lofi',
  'lo-fi',
  'stripped',
  'commentary',
  'interview',
  'intro',
  'outro',
  'skit',
  'extended',
  'radio edit',
];

const VERSION_PATTERNS = VERSION_WORDS.map((w) => ({
  word: w,
  regex: new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
}));

const EDITION_WORDS = ['clean', 'explicit', 'censored', 'single', 'deluxe'];
const EDITION_PATTERNS = EDITION_WORDS.map((w) => ({
  word: w,
  regex: new RegExp(`\\b${w}\\b`, 'i'),
}));

const STOP_WORDS = new Set(['the', 'and', 'a', 'an']);

function foldText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function coreTitle(title: string): string {
  let t = title
    .replace(/[([]\s*(?:feat|ft|featuring|with)\.?[^)\]]*[)\]]/gi, ' ')
    .replace(/\b(?:feat|ft|featuring)\.?\s+.+$/i, ' ');
  for (const w of VERSION_WORDS) {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t
      .replace(new RegExp(`[([]\\s*[^)\\]]*\\b${escaped}\\b[^)\\]]*[)\\]]`, 'gi'), ' ')
      .replace(new RegExp(`\\s*-\\s*[^-]*\\b${escaped}\\b.*$`, 'gi'), ' ');
  }
  return foldText(t);
}

function tokenize(text: string): string[] {
  return foldText(text)
    .split(' ')
    .filter((tok) => tok.length > 0 && !STOP_WORDS.has(tok));
}

function diceBigrams(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      bigramsA.set(bg, count - 1);
      matches += 1;
    }
  }
  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

function titleSimilarity(qCore: string, sCore: string): number {
  if (!qCore || !sCore) return 0;
  if (qCore === sCore) return 1;
  const qTokens = new Set(tokenize(qCore));
  const sTokens = new Set(tokenize(sCore));
  let overlap = 0;
  for (const tok of qTokens) {
    if (sTokens.has(tok)) overlap += 1;
  }
  const union = new Set([...qTokens, ...sTokens]).size || 1;
  const jaccard = overlap / union;
  const dice = diceBigrams(qCore, sCore);
  return Math.max(jaccard, 0.55 * dice + 0.45 * jaccard);
}

function splitArtists(artistStr: string): Set<string> {
  const parts = artistStr
    .split(/\s*(?:,|&|\+|\/|×|\bx\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\band\b)\s*/i)
    .map((p) => foldText(p))
    .filter(Boolean);
  const tokens = new Set<string>(parts);
  for (const p of parts) {
    for (const w of p.split(' ')) {
      if (w.length > 1 && !STOP_WORDS.has(w)) tokens.add(w);
    }
  }
  return tokens;
}

function artistSimilarity(qArtist: string, sArtist: string): number {
  const qClean = foldText(qArtist);
  const sClean = foldText(sArtist);
  if (!qClean || !sClean) return 0;
  if (qClean === sClean || qClean.includes(sClean) || sClean.includes(qClean)) return 1;
  const qSet = splitArtists(qArtist);
  const sSet = splitArtists(sArtist);
  let hits = 0;
  for (const tok of qSet) {
    if (sSet.has(tok)) hits += 1;
  }
  const denom = Math.max(1, Math.min(qSet.size, sSet.size));
  return Math.min(1, hits / denom);
}

function durationScore(qSec?: number, sSec?: number): number {
  if (!qSec || qSec <= 0 || !sSec || sSec <= 0) return 0.65;
  const diff = Math.abs(qSec - sSec);
  if (diff <= 3) return 1.0;
  if (diff <= 8) return 0.85;
  if (diff <= 15) return 0.55;
  return Math.max(0, Math.exp(-diff / 20));
}

export function scoreTrackMatch<T extends MatchCandidate>(
  query: MatchQuery,
  candidate: T,
): ScoredCandidate<T> {
  const rejectedReasons: string[] = [];
  const qIsrc = query.isrc?.trim().toUpperCase();
  const cIsrc = candidate.isrc?.trim().toUpperCase();
  if (qIsrc && cIsrc && qIsrc === cIsrc) {
    return { candidate, score: 1, matchedByIsrc: true, rejectedReasons: [] };
  }

  const qCore = coreTitle(query.title);
  const sCore = coreTitle(candidate.title);
  const titleSim = titleSimilarity(qCore, sCore);
  if (titleSim < 0.52) {
    rejectedReasons.push(`title mismatch (${titleSim.toFixed(2)})`);
    return { candidate, score: 0, matchedByIsrc: false, rejectedReasons };
  }

  const artistSim = artistSimilarity(query.artist, candidate.artist);
  if (artistSim < 0.45) {
    rejectedReasons.push(`artist mismatch (${artistSim.toFixed(2)})`);
    return { candidate, score: 0, matchedByIsrc: false, rejectedReasons };
  }

  const durScore = durationScore(query.durationSec, candidate.durationSec);
  if (query.durationSec && candidate.durationSec && Math.abs(query.durationSec - candidate.durationSec) > 15) {
    rejectedReasons.push(`duration delta ${Math.abs(query.durationSec - candidate.durationSec)}s`);
  }

  let albumBonus = 0;
  if (query.album && candidate.album) {
    const qa = foldText(query.album);
    const sa = foldText(candidate.album);
    if (qa && sa && (qa === sa || qa.includes(sa) || sa.includes(qa))) albumBonus = 1;
  }

  const qRaw = foldText(query.title);
  const sRaw = foldText(candidate.title);
  let versionMismatches = 0;
  for (const { word, regex } of VERSION_PATTERNS) {
    if (regex.test(qRaw) !== regex.test(sRaw)) {
      versionMismatches += 1;
      rejectedReasons.push(`version mismatch: ${word}`);
    }
  }

  let editionMismatches = 0;
  for (const { regex } of EDITION_PATTERNS) {
    if (regex.test(qRaw) !== regex.test(sRaw)) {
      editionMismatches += 1;
    }
  }
  if (
    typeof query.explicit === 'boolean' &&
    typeof candidate.explicit === 'boolean' &&
    query.explicit !== candidate.explicit
  ) {
    editionMismatches += 1;
    rejectedReasons.push('explicit/clean mismatch');
  }

  const penalty = 0.24 * versionMismatches + 0.06 * editionMismatches;
  const base = 0.48 * titleSim + 0.3 * artistSim + 0.18 * durScore + 0.04 * albumBonus;
  const score = Math.max(0, Math.min(1, base - penalty));
  return { candidate, score, matchedByIsrc: false, rejectedReasons };
}

export function findBestTrackMatch<T extends MatchCandidate>(
  query: MatchQuery,
  candidates: T[],
  minThreshold = 0.68,
): ScoredCandidate<T> | null {
  const scored = candidates
    .map((c) => scoreTrackMatch(query, c))
    .filter((s) => s.score >= minThreshold)
    .sort((a, b) => b.score - a.score);
  return scored[0] ?? null;
}
