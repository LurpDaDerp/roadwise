// The limit the sign shows (product spec v3 "Driving screen"). Display only: the detectors judge
// every row against its own lookup (`limitMphFor`), never against this.
//
// A row with a limit shows it at once. A row with nothing to say about the road (no lookup, no road
// established there, a poor or lost fix) keeps showing the last limit while that was read
// `LIMIT_HOLD_MS` ago or less (row clock), so a gap between roads or a short dropout doesn't blank
// the sign; past that it is unknown ("-"). A row that read a road's limit the sign can't show (a
// road beside another, a ramp, a truncated tile) keeps the last limit only while it names the same
// number and the speed is not past that limit's speeding line: a different number, or a speed past
// the line, says the car may be on another road now, so the sign goes to "-" and the old limit is
// not brought back by a later dropout.

import { speedingLine } from '@scoring';

import { SIGN_MAX_H_ACC_M } from '@/core/detectors/common';
import { mpsToMph } from '@/lib/units';

import type { FeatureRow, LimitSample } from './types';

/** A limit the sign lost stays up this long (row clock) unless a new one is read. */
export const LIMIT_HOLD_MS = 10_000;

export type DisplayLimit = {
  /** The limit to show, whole mph, or null for "-". */
  mph: number | null;
  /** The last limit read, and the row it was read on (null before any). */
  lastMph: number | null;
  lastTs: number | null;
};

export const NO_DISPLAY_LIMIT: DisplayLimit = Object.freeze({ mph: null, lastMph: null, lastTs: null });

/** What a row without a shown limit still says (`limitReadMph`, the row's speed in mph); null for nothing. */
export type RowRead = { readMph: number | null; speedMph: number | null };

const NOTHING_READ: RowRead = Object.freeze({ readMph: null, speedMph: null });

/**
 * The limit, whole mph, of the road the row's lookup matched, shown or not, on a fix good enough for
 * the sign (`SIGN_MAX_H_ACC_M`); null when it read none (no lookup, no road, a poor or lost fix).
 */
export function limitReadMph(row: FeatureRow, limit: LimitSample): number | null {
  if (!row.gnssValid || !(row.hAcc <= SIGN_MAX_H_ACC_M) || limit.source === 'unknown' || limit.limitMps === null) return null;
  const v = Math.round(mpsToMph(limit.limitMps));
  return v > 0 ? v : null;
}

/**
 * The next value from `prev` and a row at `ts` whose own limit is `mph` (null: none to show), and
 * what that row still read (`read`; nothing by default).
 */
export function nextDisplayLimit(prev: DisplayLimit, ts: number, mph: number | null, read: RowRead = NOTHING_READ): DisplayLimit {
  if (mph !== null) return { mph, lastMph: mph, lastTs: ts };
  const held = prev.lastMph !== null && prev.lastTs !== null && ts - prev.lastTs <= LIMIT_HOLD_MS ? prev.lastMph : null;
  if (held !== null && read.readMph !== null && (read.readMph !== held || (read.speedMph !== null && read.speedMph > speedingLine(held)))) {
    return NO_DISPLAY_LIMIT;
  }
  return held === prev.mph ? prev : { ...prev, mph: held };
}
