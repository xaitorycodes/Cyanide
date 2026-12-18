/**
 * Strict matching of a catalog track (Spotify / Deezer / iTunes metadata) to a
 * YouTube Music upload. A wrong song is worse than no song, so candidates must
 * pass hard gates on title, artist, version and duration before being scored.
 */

export interface MatchCandidate {
  youtubeVideoId?: string;
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  channelName?: string;
  isTopic?: boolean;
  musicVideoType?: string;
  isVideoResult?: boolean;
}

export function isOfficialMusicVideoTitle(title: string): boolean {
  if (!title) return false;
  if (
    /\b(official\s*(?:music\s*|hd\s*|4k\s*|animated\s*)?video|music\s*video|\bofficial\s*m\/?v\b|\bm\/?v\b|official\s*visualizer|video\s*clip)\b/i.test(
      title,
    )
  ) {
    return true;
  }
  return /[([][^)\]]*(?:official\s*video|music\s*video|\bvideo\b)[^)\]]*[)\]]/i.test(title);
}

export function isTopicAudioTrack(
  candidate: Pick<MatchCandidate, 'musicVideoType' | 'isTopic' | 'channelName' | 'artist'>,
): boolean {
  if (candidate.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV') return true;
  if (candidate.isTopic) return true;
  if (candidate.channelName && /\s*-\s*topic$/i.test(candidate.channelName)) return true;
  if (candidate.artist && /\s*-\s*topic$/i.test(candidate.artist)) return true;
  return false;
}

export interface MatchTarget {
  title: string;
  artist: string;
  durationSec?: number;
}

// Words that mark a different recording of the same song
const VARIANT_TERMS = [
  'live',
  'remix',
  'cover',
  'karaoke',
  'instrumental',
  'acoustic',
  'sped up',
  'speed up',
  'slowed',
  'reverb',
  'nightcore',
  '8d',
  'tribute',
  'reaction',
  'mashup',
  'demo',
  'piano version',
  'orchestral',
  'a cappella',
  'acapella',
  'lofi',
  'lo fi',
  'extended',
  'clean version',
  'chipmunk',
  'bass boosted',
];

const NOISE_TERMS = /\b(official|audio|video|music video|lyric video|lyrics|visualizer|hd|hq|4k|explicit|remaster(ed)?|\d{4} remaster(ed)?|mv|topic)\b/g;

export function normalizeText(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strips "(feat. X)", "[Official Video]", "- Remastered 2011" etc. */
export function coreTitle(raw: string): string {
  let t = raw
    .replace(/[([](?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, ' ')
    .replace(/[([][^)\]]*(?:official|audio|video|lyric|visuali[sz]er|remaster|explicit|clean|hd|4k|mv)[^)\]]*[)\]]/gi, ' ')
    .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?.*$/i, ' ')
    .replace(/\s+-\s+(?:single|radio|album)\s+(?:version|edit).*$/i, ' ')
    .replace(/\s(?:feat\.?|ft\.?|featuring)\s.*$/i, ' ');
  t = normalizeText(t).replace(NOISE_TERMS, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

export function splitArtists(raw: string): string[] {
  return raw
    .split(/,|&|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\band\b|\//i)
    .map((a) => normalizeText(a.replace(/\s*-\s*topic$/i, '')))
    .filter((a) => a.length > 0);
}

function tokens(s: string): string[] {
  return s.split(' ').filter(Boolean);
}

/** Dice coefficient over word tokens (order-insensitive). */
function tokenSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const t of tb) counts.set(t, (counts.get(t) ?? 0) + 1);
  let overlap = 0;
  for (const t of ta) {
    const n = counts.get(t) ?? 0;
    if (n > 0) {
      overlap++;
      counts.set(t, n - 1);
    }
  }
  return (2 * overlap) / (ta.length + tb.length);
}

function variantTermsIn(text: string): Set<string> {
  const norm = ` ${normalizeText(text)} `;
  const found = new Set<string>();
  for (const term of VARIANT_TERMS) {
    if (norm.includes(` ${term} `)) found.add(term);
  }
  return found;
}

export interface ScoredCandidate<T extends MatchCandidate> {
  candidate: T;
  score: number;
  reasons: string[];
}

/**
 * Returns null when the candidate is not the same recording.
 * Otherwise returns a score (higher is better).
 */
export function scoreCandidate<T extends MatchCandidate>(
  target: MatchTarget,
  candidate: T,
  position: number,
): ScoredCandidate<T> | null {
  const reasons: string[] = [];
  const wantTitle = coreTitle(target.title);
  const wantArtists = splitArtists(target.artist);
  const primaryArtist = wantArtists[0] ?? '';

  const candArtistNorm = normalizeText(candidate.artist);
  let candTitleRaw = candidate.title;
  // Many video uploads are titled "Artist - Song"; strip a leading artist part
  const dash = candTitleRaw.match(/^(.+?)\s[-–—]\s(.+)$/);
  let artistInTitle = false;
  if (dash) {
    const left = normalizeText(dash[1]);
    if (wantArtists.some((a) => left.includes(a) || a.includes(left))) {
      candTitleRaw = dash[2];
      artistInTitle = true;
    }
  }
  const candTitle = coreTitle(candTitleRaw);
  if (!wantTitle || !candTitle) return null;

  // --- Title gate ---
  let titleSim: number;
  if (candTitle === wantTitle) titleSim = 1;
  else {
    titleSim = tokenSimilarity(wantTitle, candTitle);
    // Allow short extra words like "pt 2" only if the core is fully contained
    if (titleSim < 0.75 && (candTitle.startsWith(wantTitle) || wantTitle.startsWith(candTitle))) {
      const lenRatio = Math.min(wantTitle.length, candTitle.length) / Math.max(wantTitle.length, candTitle.length);
      titleSim = Math.max(titleSim, 0.6 + lenRatio * 0.3);
    }
  }
  if (titleSim < 0.7) return null;
  reasons.push(`title ${titleSim.toFixed(2)}`);

  // --- Artist gate ---
  let artistScore = 0;
  if (primaryArtist) {
    const candTitleFull = normalizeText(candidate.title);
    const matchesPrimary =
      candArtistNorm.includes(primaryArtist) ||
      (candArtistNorm.length >= 3 && primaryArtist.includes(candArtistNorm)) ||
      artistInTitle ||
      candTitleFull.includes(primaryArtist);
    const matchesAny = wantArtists.some((a) => a.length >= 2 && (candArtistNorm.includes(a) || candTitleFull.includes(a)));
    if (matchesPrimary) artistScore = 45;
    else if (matchesAny) artistScore = 25;
    else return null;
    reasons.push(`artist +${artistScore}`);
  }

  // --- Version gate: live/remix/cover etc. must match the original request ---
  const wantVariants = variantTermsIn(target.title);
  const candVariants = variantTermsIn(`${candidate.title} ${candidate.album ?? ''}`);
  for (const v of candVariants) {
    if (!wantVariants.has(v)) return null;
  }
  for (const v of wantVariants) {
    if (!candVariants.has(v)) {
      reasons.push(`missing variant ${v}`);
      return null;
    }
  }

  // --- Duration gate ---
  let durationScore = 0;
  const wantDur = target.durationSec ?? 0;
  if (wantDur > 20 && candidate.durationSec > 20) {
    const diff = Math.abs(candidate.durationSec - wantDur);
    // Music videos can carry intros/outros; allow more slack but score lower
    if (diff > Math.max(25, wantDur * 0.15)) return null;
    if (diff <= 2) durationScore = 35;
    else if (diff <= 5) durationScore = 25;
    else if (diff <= 10) durationScore = 12;
    else durationScore = -Math.round(diff);
    reasons.push(`duration diff ${diff}s`);
  }

  // Penalise music videos (skits / intros) strongly and reward Topic / ATV audio uploads with clean song titles
  const targetWantsVideo = /\b(music\s*video|official\s*video|\bm\/?v\b)\b/i.test(target.title);
  const isTopic = isTopicAudioTrack(candidate);
  const isOmv =
    candidate.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ||
    Boolean(candidate.isVideoResult) ||
    isOfficialMusicVideoTitle(candidate.title);
  const hasCleanSongTitle =
    !artistInTitle &&
    !isOfficialMusicVideoTitle(candidate.title) &&
    !/\b(lyric\s*video|visualizer|official\s*audio)\b/i.test(candidate.title);

  const topicBonus = isTopic ? 55 : 0;
  const cleanTitleBonus = isTopic && hasCleanSongTitle ? 15 : hasCleanSongTitle ? 8 : 0;
  const videoPenalty =
    !targetWantsVideo && isOmv
      ? 80
      : !targetWantsVideo && /\b(lyric\s*video|visualizer)\b/i.test(candidate.title)
        ? 18
        : 0;

  if (topicBonus > 0) reasons.push(`topic +${topicBonus}`);
  if (cleanTitleBonus > 0) reasons.push(`clean +${cleanTitleBonus}`);
  if (videoPenalty > 0) reasons.push(`video -${videoPenalty}`);

  const score = Math.round(titleSim * 100) + artistScore + durationScore + topicBonus + cleanTitleBonus - videoPenalty - position * 2;
  return { candidate, score, reasons };
}

export function pickBestMatch<T extends MatchCandidate>(
  target: MatchTarget,
  pool: T[],
): ScoredCandidate<T> | null {
  const targetWantsVideo = /\b(music\s*video|official\s*video|\bm\/?v\b)\b/i.test(target.title);
  let bestClean: ScoredCandidate<T> | null = null;
  let bestAny: ScoredCandidate<T> | null = null;
  pool.forEach((c, i) => {
    const scored = scoreCandidate(target, c, i);
    if (!scored) return;
    if (!bestAny || scored.score > bestAny.score) bestAny = scored;
    const isOmv =
      c.musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ||
      Boolean(c.isVideoResult) ||
      isOfficialMusicVideoTitle(c.title);
    if (targetWantsVideo || !isOmv) {
      if (!bestClean || scored.score > bestClean.score) bestClean = scored;
    }
  });
  return bestClean ?? bestAny;
}
