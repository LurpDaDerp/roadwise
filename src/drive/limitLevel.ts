// The speed limit's colour on the Live Activity, the Dynamic Island and Android's drive notification
// (modes plan §3.10): how far over the limit the halo's speed is, in four steps, so the sign changes
// colour only when the step changes (a few times in a drive), never with each mph. The steps follow
// the halo's own tint (`speedingExcess`: the speed over the limit the sign shows, in tolerances):
// - 0: at or under the limit, or a little over it (under `LIMIT_LEVEL_FROM[0]`), or no limit known;
// - 1: over the limit (amber): from 0.4 of a tolerance (2 mph on a 35, 4 on a 65);
// - 2: past the speeding line (orange): from 1 tolerance, where "Slow down" shows;
// - 3: well past it (red): from `HALO_TINT_FULL_D` (about 1.465), where the halo is full red.
// A step up shows at once. A step down waits until the speed is `LIMIT_LEVEL_MARGIN` under the
// step's start and has stayed under it for `LIMIT_LEVEL_DROP_MS`, so a speed hovering on a line, or
// a short dip, costs no updates. A new limit (or none) takes its step at once: the limit and its
// colour then change in one update.
import { HALO_TINT_FULL_D } from '@/ui/drive/halo';

export type LimitLevel = 0 | 1 | 2 | 3;

/** Where each step starts, in tolerances over the limit: amber, orange, red. */
export const LIMIT_LEVEL_FROM = [0.4, 1, HALO_TINT_FULL_D] as const;
/** A step is left only this far (in tolerances) under its start. */
export const LIMIT_LEVEL_MARGIN = 0.25;
/** A step down shows once the speed has stayed under its margin this long. */
export const LIMIT_LEVEL_DROP_MS = 3000;

/** The step `excess` reaches, with no hysteresis. */
export function rawLimitLevel(excess: number | null): LimitLevel {
  if (excess === null || !Number.isFinite(excess)) return 0;
  let level = 0;
  for (const from of LIMIT_LEVEL_FROM) if (excess >= from) level += 1;
  return level as LimitLevel;
}

export interface LimitLevelTracker {
  /** The step to show for `excess` at `now`; `limit` is the limit the sign shows (a new one takes its step at once). */
  next(excess: number | null, limit: number | null, now: number): LimitLevel;
  /** The step shown now. */
  readonly level: LimitLevel;
  reset(): void;
}

export function createLimitLevelTracker(): LimitLevelTracker {
  let level: LimitLevel = 0;
  let limitSeen: number | null | undefined;
  /** When the speed went under the current step's margin; null while it holds the step. */
  let lowSince: number | null = null;
  return {
    get level() {
      return level;
    },
    next(excess, limit, now) {
      const target = rawLimitLevel(excess);
      const newLimit = limitSeen !== undefined && limit !== limitSeen;
      limitSeen = limit;
      if (target >= level || newLimit) {
        level = target;
        lowSince = null;
        return level;
      }
      // Under the step: it holds while the speed stays within the margin of the step's start.
      const holds = excess !== null && Number.isFinite(excess) && excess >= LIMIT_LEVEL_FROM[level - 1]! - LIMIT_LEVEL_MARGIN;
      if (holds) {
        lowSince = null;
        return level;
      }
      if (lowSince === null) lowSince = now;
      if (now - lowSince >= LIMIT_LEVEL_DROP_MS) {
        level = target;
        lowSince = null;
      }
      return level;
    },
    reset() {
      level = 0;
      limitSeen = undefined;
      lowSince = null;
    },
  };
}
