import type { RepeatMode } from '../types/music';

export type AdvanceReason = 'ended' | 'manual';

export type NextTrackTransition =
  | { action: 'repeat_current' }
  | { action: 'advance'; nextIndex: number }
  | { action: 'need_radio' }
  | { action: 'stop' };

/**
 * Pure queue state machine determining what happens when the current track ends
 * automatically or the user presses Next.
 */
export function computeNextTrackTransition(params: {
  queueLength: number;
  currentIndex: number;
  repeatMode: RepeatMode;
  shuffle: boolean;
  reason: AdvanceReason;
  randomFn?: () => number;
}): NextTrackTransition {
  const { queueLength, currentIndex, repeatMode, shuffle, reason, randomFn = Math.random } = params;
  if (queueLength <= 0) {
    return { action: 'stop' };
  }

  if (reason === 'ended' && repeatMode === 'one') {
    return { action: 'repeat_current' };
  }

  if (shuffle && queueLength > 1) {
    const safeCur = Math.max(0, Math.min(queueLength - 1, currentIndex));
    let nextIndex = safeCur;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = Math.floor(randomFn() * queueLength);
      const bounded = Math.max(0, Math.min(queueLength - 1, candidate));
      if (bounded !== safeCur) {
        nextIndex = bounded;
        break;
      }
    }
    if (nextIndex === safeCur) {
      nextIndex = (safeCur + 1) % queueLength;
    }
    return { action: 'advance', nextIndex };
  }

  if (currentIndex + 1 < queueLength) {
    return { action: 'advance', nextIndex: Math.max(0, currentIndex + 1) };
  }

  if (repeatMode === 'all') {
    return { action: 'advance', nextIndex: 0 };
  }

  if (repeatMode === 'one') {
    return { action: 'repeat_current' };
  }

  return { action: 'need_radio' };
}

/**
 * Monotonic token guard ensuring duplicate completion events and stale-track
 * completions never advance the queue twice.
 */
export function createCompletionGuard() {
  let activeToken = 0;
  let completedToken = -1;

  return {
    begin(token: number): void {
      activeToken = token;
      if (completedToken === token) {
        completedToken = -1;
      }
    },
    tryConsume(token?: number): boolean {
      if (token !== undefined && token !== activeToken) {
        return false;
      }
      if (completedToken === activeToken) {
        return false;
      }
      completedToken = activeToken;
      return true;
    },
    getActiveToken(): number {
      return activeToken;
    },
  };
}
