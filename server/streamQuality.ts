export interface DirectAudioFormatCandidate {
  url?: string;
  mimeType?: string;
  bitrate?: number;
  approxDurationMs?: string;
  loudnessDb?: number;
}

export function selectDirectAudioFormat<T extends DirectAudioFormatCandidate>(
  formats: T[],
  prefer: 'mp4' | 'opus' = 'mp4',
  quality: 'standard' | 'low' = 'standard',
): T | null {
  const valid = formats.filter(
    (f) =>
      typeof f.url === 'string' &&
      f.url.startsWith('https://') &&
      typeof f.mimeType === 'string' &&
      f.mimeType.startsWith('audio/'),
  );
  if (valid.length === 0) return null;

  const isOpus = (f: T) => f.mimeType!.includes('audio/webm') || f.mimeType!.includes('opus');
  const isMp4 = (f: T) => f.mimeType!.includes('audio/mp4');

  if (quality === 'low') {
    const pickLowestReasonable = (pool: T[]): T | null => {
      if (pool.length === 0) return null;
      const asc = [...pool].sort((a, b) => (a.bitrate ?? Number.MAX_SAFE_INTEGER) - (b.bitrate ?? Number.MAX_SAFE_INTEGER));
      const cleanMin = asc.find((f) => typeof f.bitrate === 'number' && f.bitrate >= 32_000);
      return cleanMin ?? asc[0];
    };
    const preferredPool = prefer === 'opus' ? valid.filter(isOpus) : valid.filter(isMp4);
    return pickLowestReasonable(preferredPool) ?? pickLowestReasonable(valid);
  }

  const opus = valid.filter(isOpus).sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  const mp4 = valid.filter(isMp4).sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  const anyAudio = [...valid].sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return (prefer === 'opus' ? (opus[0] ?? anyAudio[0]) : (mp4[0] ?? anyAudio[0])) ?? null;
}
