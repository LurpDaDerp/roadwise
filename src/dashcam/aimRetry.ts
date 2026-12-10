// When the aiming picture (setup's screen 3, the re-aim sheet) starts itself again. A stop that a
// fresh start can fix (the camera not delivering for a moment, busy, no recent STATE, short of
// memory, a stall that never recovered) restarts the stream after a short wait, a few times, before
// the screen shows the stop and Try again; an image arriving gives the full count back. The real
// refusals (a drive, not allowed, the time used up, the hold ended, the MTU) never restart by
// themselves. The app never stops or refuses the picture for the car's speed: an older firmware's
// `moving` stop is taken as `busy` (`aimStop`), a quiet restart. Pure: used by `setup.ts` and `reaim.ts`.
import type { ViewReason } from './protocol';

/**
 * The stop as the picture treats it: `moving` (code 2, sent only by an older firmware that stopped
 * the picture for the phone's speed) is `busy`, so it restarts quietly and never shows a
 * stop-the-car message.
 */
export function aimStop(reason: ViewReason): Exclude<ViewReason, 'moving'> {
  return reason === 'moving' ? 'busy' : reason;
}

/** The stops a fresh start can fix. */
export const AIM_AUTO_RETRY: readonly ViewReason[] = ['busy', 'camera', 'memory', 'no_state'];
/** The waits before the automatic restarts, in order: as many restarts as there are waits. */
export const AIM_RETRY_BACKOFF_MS: readonly number[] = [500, 1000, 2000];

export interface AimAutoRetry {
  /** The stream stopped for `reason`: the wait before restarting it (one restart used), or null (show the stop). */
  next(reason: ViewReason): number | null;
  /** An image arrived, or the driver started the picture: the full count back. */
  reset(): void;
  /** Restarts used since the last reset (tests). */
  used(): number;
}

export function createAimAutoRetry(): AimAutoRetry {
  let used = 0;
  return {
    next(reason) {
      if (!AIM_AUTO_RETRY.includes(reason) || used >= AIM_RETRY_BACKOFF_MS.length) return null;
      return AIM_RETRY_BACKOFF_MS[used++]!;
    },
    reset() {
      used = 0;
    },
    used: () => used,
  };
}
