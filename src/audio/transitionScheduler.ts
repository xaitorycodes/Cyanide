import type { RepeatMode } from '../types/music';

export const CROSSFADE_OPTIONS = [0, 2, 3, 5, 8, 10, 12] as const;

export function normalizeCrossfadeSec(sec: number): number {
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  let best: number = CROSSFADE_OPTIONS[0];
  let bestDiff = Infinity;
  for (const opt of CROSSFADE_OPTIONS) {
    const diff = Math.abs(opt - sec);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = opt;
    }
  }
  return best;
}

export function computeEffectiveCrossfadeSec(
  configuredSec: number,
  currentDurationSec: number,
  nextDurationSec: number,
): number {
  if (!Number.isFinite(configuredSec) || configuredSec <= 0) return 0;
  if (!Number.isFinite(currentDurationSec) || currentDurationSec < 10) return 0;
  const minTrackDur =
    Number.isFinite(nextDurationSec) && nextDurationSec >= 10
      ? Math.min(currentDurationSec, nextDurationSec)
      : currentDurationSec;
  const maxAllowed = Math.max(0, Math.floor(minTrackDur * 0.35));
  return Math.min(configuredSec, maxAllowed);
}

/** Constant-power crossfade gains so summed perceived loudness stays smooth without dips. */
export function computeEqualPowerGains(progress01: number): { outgoing: number; incoming: number } {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress01) ? progress01 : 0));
  const angle = p * (Math.PI / 2);
  return {
    outgoing: Math.cos(angle),
    incoming: Math.sin(angle),
  };
}

export function shouldPrepareNextTrack(opts: {
  positionSec: number;
  durationSec: number;
  hasNextTrack: boolean;
  alreadyPrepared: boolean;
  repeatMode: RepeatMode;
  sleepTimerEndOfTrack: boolean;
}): boolean {
  if (!opts.hasNextTrack || opts.alreadyPrepared || opts.sleepTimerEndOfTrack) return false;
  if (opts.repeatMode === 'one') return false;
  if (!Number.isFinite(opts.durationSec) || opts.durationSec <= 4) return false;
  const remaining = opts.durationSec - Math.max(0, opts.positionSec);
  return remaining <= 24 || opts.positionSec >= opts.durationSec * 0.55;
}

export function shouldStartCrossfade(opts: {
  positionSec: number;
  durationSec: number;
  effectiveCrossfadeSec: number;
  nextReady: boolean;
  crossfadeActive: boolean;
  sleepTimerEndOfTrack: boolean;
  repeatMode: RepeatMode;
}): boolean {
  if (
    opts.crossfadeActive ||
    !opts.nextReady ||
    opts.sleepTimerEndOfTrack ||
    opts.repeatMode === 'one' ||
    opts.effectiveCrossfadeSec <= 0
  ) {
    return false;
  }
  if (!Number.isFinite(opts.durationSec) || opts.durationSec < 10) return false;
  const remaining = opts.durationSec - Math.max(0, opts.positionSec);
  return remaining <= opts.effectiveCrossfadeSec && remaining > 0.15;
}

export interface TransitionControllerState {
  token: number;
  preparedNextId: string | null;
  nextReady: boolean;
  failedNextId: string | null;
  crossfadeActive: boolean;
  transitionCompleted: boolean;
}

export function createTransitionController() {
  const state: TransitionControllerState = {
    token: 0,
    preparedNextId: null,
    nextReady: false,
    failedNextId: null,
    crossfadeActive: false,
    transitionCompleted: false,
  };

  return {
    snapshot(): TransitionControllerState {
      return { ...state };
    },
    beginTrack(token: number): void {
      state.token = token;
      state.preparedNextId = null;
      state.nextReady = false;
      state.failedNextId = null;
      state.crossfadeActive = false;
      state.transitionCompleted = false;
    },
    markNextPreparing(nextId: string): void {
      state.preparedNextId = nextId;
      state.nextReady = false;
      if (state.failedNextId === nextId) state.failedNextId = null;
    },
    markNextReady(nextId: string): boolean {
      if (state.preparedNextId !== nextId) return false;
      state.nextReady = true;
      state.failedNextId = null;
      return true;
    },
    markNextFailed(nextId: string): void {
      if (state.preparedNextId === nextId) {
        state.nextReady = false;
        state.crossfadeActive = false;
      }
      state.failedNextId = nextId;
    },
    tryBeginCrossfade(): boolean {
      if (!state.nextReady || state.crossfadeActive || state.transitionCompleted) return false;
      state.crossfadeActive = true;
      return true;
    },
    tryCompleteTransition(expectedToken = state.token): boolean {
      if (expectedToken !== state.token || state.transitionCompleted) return false;
      state.transitionCompleted = true;
      state.crossfadeActive = false;
      return true;
    },
    cancelTransition(): void {
      state.preparedNextId = null;
      state.nextReady = false;
      state.crossfadeActive = false;
    },
  };
}
