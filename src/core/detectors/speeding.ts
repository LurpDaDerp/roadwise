// Speeding episodes (product spec "Speeding"): a usable row (an actionable limit, a speed the phone
// rates at 2 m/s or better, a good fix; from the drive's first row, with no warm-up) whose speed is
// beyond the speeding line A(L) = L + T(L) mph (`speedingLine`: 1.16 L − 0.8 up to 45 mph, curving
// up past it to 75.6 at 65; at least L + 1) is an over row.
// The first over row opens an episode (the driving screen alerts on it, "Slow down"); the episode
// ends after `SPEEDING_END_S` rows in a row back under A − 2 mph or without a usable row (hovering
// in that 2-mph buffer neither extends nor ends it, so hovering at the line is one episode, alerted
// once). Every episode is an event from its first over row, however short, and every second over
// the line weighs on Speed.
//
// The one grace is the settling one, for a limit that just changed: for a few seconds after a turn
// the match can still name the road just left (`createLimitSettle`). Once the row's actionable
// limit differs from the one holding (a new number, or a limit back after a stretch of
// `SETTLE_STEADY_ROWS` rows without one; never the drive's first row), an over row opens no episode
// for `SPEEDING_SETTLE_S` rows, the changed row included. A row past the severe line in that window
// (the car far over a limit it may not be on) keeps the grace going while the speed stays past it,
// up to `SPEEDING_SETTLE_SEVERE_S` rows. A grace starts only on a change from a limit (or a stretch
// without one) that had held `SETTLE_STEADY_ROWS` rows, and a change while one runs doesn't restart
// it, so a flapping match can't keep it going. Fewer rows than that without a limit are a gap, not a
// change, and a row on a poor fix (`gnssPoor`) says nothing about the road, so it changes nothing.
// An episode already open goes on through a change unchanged. Over rows in the grace are not
// charged.
//
// The event: `startedAt` the first over row, `durationS` every over row, the tier by its peak,
// `measured.overMphS` the mph past the line summed over every over row (what the Speed weight
// reads), and the peak speed with the limit there.
import { speedingLine, speedTier, SPEEDING_END_BUFFER_MPH, SPEEDING_END_S, SPEEDING_SETTLE_S, SPEEDING_SETTLE_SEVERE_S, type Tier } from '@scoring';

import type { DetectedEvent, Detector, FeatureRow, LimitSample, OpenEpisode, SpeedingEpisode, SpeedingReading } from '../engine/types';
import { gnssPoor, knownSpeedMph, limitMphFor, round1, speedTrusted } from './common';

const RANK: Record<Tier, number> = { minor: 0, moderate: 1, severe: 2 };
const worse = (a: Tier, b: Tier): Tier => (RANK[a] >= RANK[b] ? a : b);

/** Rows a limit, or a stretch without one, must have held for a change from it to start the settling grace. */
export const SETTLE_STEADY_ROWS = SPEEDING_SETTLE_SEVERE_S;

/** The settling grace (see the header), on the speeding detector's rows. */
export interface LimitSettle {
  /** Take one row in (with the limit the detectors were given); whether an over row on it is held in the grace. */
  push(row: FeatureRow, limit: LimitSample): boolean;
  /** The latest row was in the grace. */
  settling(): boolean;
}

export function createLimitSettle(): LimitSettle {
  let started = false;
  /** The actionable limit holding now; null for none (a stretch of `SETTLE_STEADY_ROWS` rows without one, or the drive's start). */
  let lastLimit: number | null = null;
  /** Rows `lastLimit` (or the stretch without one) has held, short gaps included. */
  let heldRows = 0;
  /** Rows in a row without an actionable limit. */
  let nullRun = 0;
  /** Rows since the grace started (the changed row is 1), and whether a row past the severe line came in the first `SPEEDING_SETTLE_S`; null when none runs. */
  let settle: { rows: number; severe: boolean } | null = null;
  let held = false;

  const inGrace = (tier: Tier | null): boolean => {
    if (settle === null) return false;
    if (settle.rows <= SPEEDING_SETTLE_S) {
      if (tier === 'severe') settle.severe = true;
      return true;
    }
    if (settle.severe && tier === 'severe' && settle.rows <= SPEEDING_SETTLE_SEVERE_S) return true;
    settle = null;
    return false;
  };

  return {
    push(row, limit) {
      // A poor fix says nothing about the road (and no row on one is judged).
      if (gnssPoor(row)) return held;
      const limitMph = limitMphFor(row, limit);
      const speedMph = knownSpeedMph(row);
      const tier = limitMph !== null && speedMph !== null && speedTrusted(row) ? speedTier(speedMph, limitMph) : null;
      if (settle !== null) settle.rows += 1;
      if (limitMph === null) {
        nullRun += 1;
        if (lastLimit !== null && nullRun >= SETTLE_STEADY_ROWS) {
          lastLimit = null;
          heldRows = nullRun;
        } else {
          heldRows += 1;
        }
      } else {
        if (started && limitMph !== lastLimit) {
          if (settle === null && heldRows >= SETTLE_STEADY_ROWS) settle = { rows: 1, severe: false };
          heldRows = 0;
        }
        lastLimit = limitMph;
        nullRun = 0;
        heldRows += 1;
      }
      started = true;
      held = inGrace(tier);
      return held;
    },
    settling: () => held,
  };
}

interface Episode {
  id: string;
  startedAt: number;
  /** Over rows so far: the event's `durationS`. */
  overRows: number;
  /** Σ (speed − A) over every over row, mph (unrounded). */
  overMphS: number;
  /** Consecutive rows back under A − 2 (or without a usable row). */
  belowRows: number;
  peak: Tier;
  peakSpeedMph: number;
  limitAtPeak: number;
  /** The current row is beyond the line, at this tier. */
  current: Tier | null;
}

export interface SpeedingDetector extends Detector {
  /** The episode in progress while the current row is beyond the line, else null. */
  open(): OpenEpisode | null;
  /** The episode in progress (its end window included), whatever the current row, or null. */
  episode(): SpeedingEpisode | null;
  /** An episode is open (its end window included): the row's distance is not safe miles. */
  active(): boolean;
  /** The latest row's reading, or null when the row was not usable. */
  reading(): SpeedingReading | null;
}

export function createSpeedingDetector(newId: () => string): SpeedingDetector {
  let ep: Episode | null = null;
  let now: SpeedingReading | null = null;
  const settle = createLimitSettle();

  const close = (): DetectedEvent[] => {
    const e = ep;
    ep = null;
    if (e === null) return [];
    return [
      {
        id: e.id,
        type: 'speeding',
        tier: e.peak,
        startedAt: e.startedAt,
        durationS: e.overRows,
        measured: { speedMph: round1(e.peakSpeedMph), limitMph: e.limitAtPeak, overMphS: round1(e.overMphS) },
      },
    ];
  };

  return {
    push(row, limit) {
      const limitMph = limitMphFor(row, limit);
      const speedMph = knownSpeedMph(row);
      // No warm-up: speeding is read off the GPS speed and the posted limit alone, from the first row.
      const usable = limitMph !== null && speedMph !== null && speedTrusted(row) && !gnssPoor(row);
      const line = usable ? speedingLine(limitMph) : null;
      now = usable && line !== null ? { ratio: speedMph / limitMph, overMph: speedMph - line } : null;
      const tier = usable ? speedTier(speedMph, limitMph) : null;
      const settlingNow = settle.push(row, limit);

      if (tier !== null && usable && line !== null && (ep !== null || !settlingNow)) {
        if (ep === null) {
          ep = { id: newId(), startedAt: row.ts, overRows: 0, overMphS: 0, belowRows: 0, peak: tier, peakSpeedMph: speedMph, limitAtPeak: limitMph, current: tier };
        }
        ep.overRows += 1;
        ep.overMphS += Math.max(0, speedMph - line);
        ep.belowRows = 0;
        ep.current = tier;
        if (RANK[tier] > RANK[ep.peak] || (tier === ep.peak && speedMph > ep.peakSpeedMph)) {
          ep.peak = worse(tier, ep.peak);
          ep.peakSpeedMph = speedMph;
          ep.limitAtPeak = limitMph;
        }
        return [];
      }

      if (ep === null) return [];
      ep.current = null;
      // Hovering between A − 2 and A neither extends the episode nor ends it; a row that is
      // not usable cannot vouch for the speed, so it counts toward the end.
      const under = !usable || line === null || speedMph < line - SPEEDING_END_BUFFER_MPH;
      ep.belowRows = under ? ep.belowRows + 1 : 0;
      return ep.belowRows >= SPEEDING_END_S ? close() : [];
    },
    flush: close,
    open() {
      if (ep === null || ep.current === null) return null;
      return { id: ep.id, type: 'speeding', tier: ep.current, startedAt: ep.startedAt };
    },
    episode() {
      if (ep === null) return null;
      return { id: ep.id, startedAt: ep.startedAt, overRows: ep.overRows, overMphS: ep.overMphS, over: ep.current !== null };
    },
    active: () => ep !== null,
    reading: () => now,
  };
}
