/**
 * EBU R128 / ReplayGain-compatible loudness normalization calculations.
 * Clamps gain to prevent digital clipping and protects user master volume.
 */

export const YOUTUBE_REF_LUFS = -14;
export const MIN_TARGET_LUFS = -20;
export const MAX_TARGET_LUFS = -11;
export const DEFAULT_TARGET_LUFS = -14;

export interface NormalizationInput {
  enabled: boolean;
  targetLufs?: number;
  /** Integrated track loudness in LUFS (e.g. -12.5 LUFS) */
  measuredLufs?: number | null;
  /** Set true if the upstream player/source already applied loudness normalization */
  sourceAlreadyNormalized?: boolean;
}

export interface NormalizationResult {
  gainDb: number;
  linearGain: number;
  mode: 'off' | 'metadata_lufs' | 'dynamic_fallback' | 'skipped_source_normalized';
  limiterActive: boolean;
}

export function clampTargetLufs(lufs: number | undefined): number {
  if (typeof lufs !== 'number' || !Number.isFinite(lufs)) return DEFAULT_TARGET_LUFS;
  return Math.max(MIN_TARGET_LUFS, Math.min(MAX_TARGET_LUFS, Math.round(lufs * 10) / 10));
}

/** Converts YouTube audioConfig.loudnessDb (relative to -14 LUFS) to estimated LUFS. */
export function youtubeLoudnessDbToLufs(ytLoudnessDb: number | null | undefined): number | null {
  if (typeof ytLoudnessDb !== 'number' || !Number.isFinite(ytLoudnessDb)) return null;
  return YOUTUBE_REF_LUFS + ytLoudnessDb;
}

export function computeNormalizationGainDb(input: NormalizationInput): NormalizationResult {
  if (!input.enabled) {
    return {
      gainDb: 0,
      linearGain: 1,
      mode: 'off',
      limiterActive: false,
    };
  }

  if (input.sourceAlreadyNormalized) {
    return {
      gainDb: 0,
      linearGain: 1,
      mode: 'skipped_source_normalized',
      limiterActive: true,
    };
  }

  const target = clampTargetLufs(input.targetLufs);
  if (typeof input.measuredLufs === 'number' && Number.isFinite(input.measuredLufs)) {
    const rawDelta = target - input.measuredLufs;
    // Clamp positive boost (+6 dB max) to protect headroom; peak limiter catches any transient peaks
    const clampedDb = Math.max(-12, Math.min(6, Math.round(rawDelta * 100) / 100));
    return {
      gainDb: clampedDb,
      linearGain: Math.pow(10, clampedDb / 20),
      mode: 'metadata_lufs',
      limiterActive: true,
    };
  }

  // Honest fallback when stream carries no integrated loudness metadata
  return {
    gainDb: 0,
    linearGain: 1,
    mode: 'dynamic_fallback',
    limiterActive: true,
  };
}
