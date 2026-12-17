// What the phone's motion activity means for a drive (product spec v3 "Ending on its own"). Pure.
//
// The OS activity classifier (iOS Motion & Fitness, Android Physical activity; optional) measures no
// speed and no g-force. The engine uses it for one thing, the walking end (`machine.ts`):
// - A report counts only if its walk began after the car was last at driving speed
//   (`session.lastDroveAt`): two driving rows in a row, the second at or after the walk began, void
//   it for good, whenever the report arrives (before or after those rows). So does `MISREAD_M` (50 m)
//   covered since the report with next to no steps counted (`walkMisread`): a report misread in
//   stop-and-go never waits for the next stop to end the drive.
// - W1: once the car has reached driving speed (`session.droveAt`), such a report that stays the
//   latest report ends the drive `WALK_END_MS` (10 s, `WALK_END_S`) after its walk began, as the
//   phone dates it, and never before it has stood `WALK_STAND_MIN_MS` (3 s, `WALK_STAND_MIN_S`),
//   unless the car is still driving: its last known speed over 3 mph (`END_CRAWL_MPH`) and
//   `WALK_STALE_FIX_MS` (15 s) old or less, a walker's own pace (at most 5 mph with the phone
//   carried) excepted (`carStillDriving`); the drive is cut at the last movement at or before the
//   walk began.
// - W2: a drive that has not reached driving speed is ended by such a report only once it is
//   `ON_FOOT_DROP_MS` old (and is then not kept).
// Without the permission no reports come and neither rule ever applies.
//
// Two more automatic ends read the phone's own senses (`machine.ts`):
// - The step walk (iOS): `STEP_WALK_MIN` (20) steps or more within `STEP_WINDOW_MS` (20 s) on the
//   rows' pedometer count (`FeatureRow.steps`), with no trusted fix over 3 mph in the last
//   `STEP_CALM_MS` (15 s), is a walking end, cut at the last movement at or before the first of
//   those steps. The W2 age applies as on a report.
// - The known parking spot: stopped (no trusted fix over 3 mph) for `PARK_STOP_MS` (60 s), the last
//   fix within `PARK_NEAR_M` (75 m) of where one of the last `PARK_SPOTS_MAX` (50) kept drives ended
//   or of a saved place, and positive evidence the car is parked: a confident report that is not
//   in a vehicle (still, walking, running, cycling or unknown) arrived since the stop began, with no
//   confident in-a-vehicle report after it. No such report (motion not granted, none yet) and the
//   rule never applies: the 5-min still end remains. A car creeping through a jam is not stopped:
//   each `CREEP_M` (25 m) it covers at 3 mph or less starts the minute again (`nextCreep`). The drive ends as a still end (`stopped`), cut
//   at the stop. Only once the drive has reached
//   driving speed, and never on a replayed row (no motion reports come with one).
// - The car link (iOS): the paired car or CarPlay gone `CAR_GONE_MS` (10 s) continuously during a
//   drive that had it (native's debounced "gone since", the host's `deps.carGoneSince`), with no
//   trusted fix over 3 mph since it went: a still end (`stopped`), cut at the last movement. A
//   disconnect while the car moves never ends a drive; a reconnect clears it. Never on a replayed row.
// - The saved place: once the drive has reached driving speed and the car has been more than
//   `ARRIVE_LEFT_M` (300 m) from a saved place at some point in it, the car is at that place while
//   its rows each have a trusted speed at or under 5 mph and a fix accurate to 20 m within
//   `ARRIVE_NEAR_M` (100 m) of it (`nextArrive`). A row with no fix keeps it there; one over 5 mph,
//   a poor or untrusted fix, or a fix outside 100 m takes it away. It starts at the nearest such
//   place and stays with it while the fix is within 100 m of it. At the place, a standing on-foot
//   report whose walk began `ARRIVE_WALK_MS` (5 s) ago (the report standing 3 s at least) ends the
//   drive: a walking end (`walking`), cut at the last movement at or before the walk began. The
//   place goes on `session.endPlace` (the "Welcome home" line) only when the car last moved surely
//   at it (`welcomeAt`: 20 m from it, or 12 m from where the driver usually parks there). Stopping
//   there alone never ends it.
// While a Start-card drive still waits for driving speed none of them applies.
import type { MotionActivity } from '@drive-sense';
import { MAX_H_ACC_M, MOVING_MIN_MPH, WALK_END_S, WALK_STAND_MIN_S } from '@scoring';

import { knownSpeed, MPS_PER_MPH, speedTrusted } from '@/core/detectors/common';
import { matchPlace } from '@/core/places/match';
import { haversineMeters } from '@/lib/geo';

import type { PlaceSpot, TrackPoint, TripSession } from './engine.types';
import { carried, CRAWL_CARRIED_SHARE, END_CRAWL_MPS, stepsBetween, stepsOf, WALK_BAND_MPH } from './session';
import type { FeatureRow } from './types';

/** What one report says: on foot, nothing either way (a low-confidence walk), or not on foot. */
export type FootReading = 'onFoot' | 'unsure' | 'clear';

/** A standing on-foot report ends a drive this long (row clock) after its walk began (the report's own date). */
export const WALK_END_MS = WALK_END_S * 1000;
/** ...and never before it has stood this long (row clock) since it arrived. */
export const WALK_STAND_MIN_MS = WALK_STAND_MIN_S * 1000;
/** W2: a drive that never reached driving speed is ended on foot only once it is this old. */
export const ON_FOOT_DROP_MS = 600_000;
/** The last known speed is no longer the car's once its row is more than this old (parked where there is no sky). */
export const WALK_STALE_FIX_MS = 15_000;

/**
 * A walking or running report at medium confidence or more is on foot; at low confidence it says
 * nothing; an Android EXIT and every other type (automotive, stationary, cycling, unknown) clear.
 */
export function footReading(a: MotionActivity): FootReading {
  if (a.exit === true) return 'clear';
  if (a.type === 'walking' || a.type === 'running') return a.confidence === 'low' ? 'unsure' : 'onFoot';
  return 'clear';
}

/** A walker's own pace tops out here (`WALK_BAND_MPH.max`, 5 mph): a carried phone this slow is a person, not the car. */
export const WALKER_PACE_MAX_MPS = WALK_BAND_MPH.max * MPS_PER_MPH;

/**
 * W1's guard at `t` (row clock): the car may still be driving, so an on-foot report must not end the
 * drive. True while the last known GPS speed is over 3 mph (`END_CRAWL_MPS`) and at most
 * `WALK_STALE_FIX_MS` old, unless that reading is a walker's own: at most 5 mph
 * (`WALKER_PACE_MAX_MPS`) from a phone that read as carried (handling, an unsteady gravity vector or
 * a turning phone). A mounted or cup-holder phone in a car creeping at 3 to 5 mph keeps the guard;
 * a phone in a pocket or a hand walking off at 3.4 mph does not. Running pace (over 5 mph) keeps it.
 */
export function carStillDriving(last: TripSession['lastSpeed'], t: number): boolean {
  if (last === null || !(last.mps > END_CRAWL_MPS) || t - last.ts > WALK_STALE_FIX_MS) return false;
  return !(last.carried && last.mps <= WALKER_PACE_MAX_MPS);
}

/** A reported walk that covers this much ground… */
export const MISREAD_M = 50;
/** …with fewer steps than this counted on the way was the car (50 m on foot is over 40, so a late count never reads as none). */
export const MISREAD_STEPS_MAX = 20;

/** Where the phone was, and its step count, on the first good row after an on-foot report arrived. */
export interface WalkFrom extends Spot {
  hAcc: number;
  steps: number;
}

/** `row` as a `WalkFrom`, or null without a fix accurate to 20 m or a step count. */
export function walkFrom(row: FeatureRow): WalkFrom | null {
  const steps = stepsOf(row);
  return steps !== null && row.gnssValid && goodFix(row) ? { lat: row.lat, lng: row.lng, hAcc: row.hAcc, steps } : null;
}

/** The pedometer disproves the walk reported at `from`: `row` is `MISREAD_M` from there with next to no steps counted. Pure. */
export function walkMisread(from: WalkFrom, row: FeatureRow): boolean {
  const here = walkFrom(row);
  if (here === null) return false;
  const steps = stepsBetween(from.steps, here.steps);
  return steps !== null && steps < MISREAD_STEPS_MAX && haversineMeters(from, here) >= Math.max(MISREAD_M, from.hAcc + here.hAcc);
}

// --- the step walk ------------------------------------------------------------------------------

/** The step walk: this many steps or more on the rows' pedometer count (60 a minute, the floor of a slow walk's cadence)… */
export const STEP_WALK_MIN = 20;
/** …within this long (row clock, between two rows' counts)… */
export const STEP_WINDOW_MS = 20_000;
/** …with no trusted fix over 3 mph in this long (the last 15 rows). */
export const STEP_CALM_MS = 15_000;

/** One row's pedometer count, at the row's own time. */
export interface StepMark {
  ts: number;
  steps: number;
}

/** A row with a known, trusted GPS speed over 3 mph (`END_CRAWL_MPS`): the car may be moving. */
export function fastRow(row: FeatureRow): boolean {
  const s = knownSpeed(row);
  return s !== null && s > END_CRAWL_MPS && speedTrusted(row);
}

/**
 * The step log after `row`: its count added (a row without one changes nothing), the counts more
 * than `STEP_WINDOW_MS` older than it dropped. A count lower than the last one is a pedometer that
 * started again (a relaunch): the log starts again from it. Never mutates `log`.
 */
export function noteSteps(log: readonly StepMark[], row: Pick<FeatureRow, 'ts' | 'steps'>): StepMark[] {
  const steps = row.steps;
  if (steps === undefined || !Number.isSafeInteger(steps) || steps < 0) return log.slice();
  const last = log[log.length - 1];
  if (last !== undefined && steps < last.steps) return [{ ts: row.ts, steps }];
  if (last !== undefined && row.ts <= last.ts) return log.slice();
  return [...log.filter((m) => m.ts >= row.ts - STEP_WINDOW_MS), { ts: row.ts, steps }];
}

/**
 * The step walk in `log` (`noteSteps`): `STEP_WALK_MIN` steps or more between its oldest count and
 * its newest, all within `STEP_WINDOW_MS`. `since`: the last row still at the oldest count, the
 * last moment before the first of those steps (the walking end's cut lands at or before it). Null
 * with no such walk. Pure.
 */
export function stepWalk(log: readonly StepMark[]): { since: number } | null {
  const first = log[0];
  const last = log[log.length - 1];
  if (first === undefined || last === undefined || last.steps - first.steps < STEP_WALK_MIN) return null;
  let since = first.ts;
  for (const m of log) {
    if (m.steps !== first.steps) break;
    since = m.ts;
  }
  return { since };
}

/** The car has had no trusted fix over 3 mph in the `STEP_CALM_MS` up to `t` (row clock); `lastFastAt` is the last such row's time. */
export const calmFor = (lastFastAt: number | null, t: number, ms: number): boolean => lastFastAt === null || t - lastFastAt > ms;

// --- the car link -------------------------------------------------------------------------------

/** The car-link end: the paired car or CarPlay gone this long, with no trusted fix over 3 mph since. */
export const CAR_GONE_MS = 10_000;

/**
 * The car-link end at `t` (row clock): gone since `goneSince` (at or after the drive's start, so an
 * old reading never counts) for `CAR_GONE_MS` or more, and no trusted fix over 3 mph since it went
 * (`lastFastAt` before it).
 */
export function carGoneEnds(goneSince: number | null, startedAt: number, lastFastAt: number | null, t: number): boolean {
  if (goneSince === null || goneSince < startedAt || t - goneSince < CAR_GONE_MS) return false;
  return lastFastAt === null || lastFastAt < goneSince;
}

// --- the known parking spot -----------------------------------------------------------------------

/** The known parking spot: stopped this long (no trusted fix over 3 mph)… */
export const PARK_STOP_MS = 60_000;
/** …within this far of a known spot… */
export const PARK_NEAR_M = 75;
/** …the ends of this many of the latest kept drives (and the saved places). */
export const PARK_SPOTS_MAX = 50;

export interface Spot {
  lat: number;
  lng: number;
}

/** A car at 3 mph or less that covers this much ground is creeping in traffic, not parked. */
export const CREEP_M = 25;
/** ...when its GPS speed accounts for at least this share of it (a parked phone's position drifts with no speed)... */
export const CREEP_SPEED_SHARE = 0.5;
/** ...and the pedometer counted fewer steps than this on the way (25 m on foot is over 30). */
export const CREEP_STEPS_MAX = 10;

/** Where the car's latest slow stretch is measured from, and what its rows since said. */
export interface CreepClock extends Spot {
  hAcc: number;
  steps: number | null;
  /** Metres by the rows' trusted GPS speeds. */
  bySpeedM: number;
  rows: number;
  carriedRows: number;
}

/**
 * The creep clock after `row`, and whether the car has just crept `CREEP_M` since it began (it then
 * starts again from here). A row over 3 mph clears it; a fix worse than 20 m, or none, only adds its
 * speed. Position and GPS speed must both show the ground covered, and a driver strolling off is no
 * creep: told by the steps where the pedometer counts, else by a phone carried for a third of the
 * rows or more. A parked car therefore never creeps, whatever its GPS does. Pure.
 */
export function nextCreep(clock: CreepClock | null, row: FeatureRow): { clock: CreepClock | null; crept: boolean } {
  if (fastRow(row)) return { clock: null, crept: false };
  const good = row.gnssValid && goodFix(row);
  const from = (): CreepClock => ({ lat: row.lat, lng: row.lng, hAcc: row.hAcc, steps: stepsOf(row), bySpeedM: 0, rows: 0, carriedRows: 0 });
  if (clock === null) return { clock: good ? from() : null, crept: false };
  const speed = knownSpeed(row);
  const next: CreepClock = {
    ...clock,
    bySpeedM: clock.bySpeedM + (speed !== null && speedTrusted(row) ? speed : 0),
    rows: clock.rows + 1,
    carriedRows: clock.carriedRows + (carried(row) ? 1 : 0),
  };
  if (!good) return { clock: next, crept: false };
  const d = haversineMeters(clock, row);
  if (d < Math.max(CREEP_M, clock.hAcc + row.hAcc) || next.bySpeedM < d * CREEP_SPEED_SHARE) return { clock: next, crept: false };
  const steps = stepsBetween(clock.steps, stepsOf(row));
  const car = steps !== null ? steps < CREEP_STEPS_MAX : next.carriedRows < next.rows * CRAWL_CARRIED_SHARE;
  return { clock: from(), crept: car };
}

/**
 * What one report says of a car: in one (automotive at medium confidence or more, a car standing at
 * a light included), not in one (any other type at medium or more: still, walking, running,
 * cycling, unknown), or nothing either way (low confidence, or an Android EXIT).
 */
export type VehicleReading = 'vehicle' | 'unsure' | 'clear';

export function vehicleReading(a: MotionActivity): VehicleReading {
  if (a.exit === true || a.confidence === 'low') return 'unsure';
  return a.type === 'automotive' ? 'vehicle' : 'clear';
}

/** `here` is within `PARK_NEAR_M` of one of `spots`. */
export function nearSpot(here: Spot, spots: readonly Spot[]): boolean {
  for (const p of spots) if (haversineMeters(here, p) <= PARK_NEAR_M) return true;
  return false;
}

// --- the saved place ------------------------------------------------------------------------------

/** The place-arrival end: this long on foot (the walk's own start) at a saved place… */
export const ARRIVE_WALK_MS = 5_000;
/** …within this far of it… */
export const ARRIVE_NEAR_M = 100;
/** …once the car has been more than this far from it during the drive (a drive from home never ends in the driveway). */
export const ARRIVE_LEFT_M = 300;
/** Stopped: a trusted speed at or under 5 mph (`MOVING_MIN_MPH`). */
export const ARRIVE_MAX_MPS = MOVING_MIN_MPH * MPS_PER_MPH;

/** The arrival clock: the place the car stopped at and the row clock it stopped there from (the walk ends the drive). */
export interface ArriveClock {
  place: PlaceSpot;
  since: number;
}

/** A fix the place rules trust: valid and accurate to 20 m (`MAX_H_ACC_M`). */
const goodFix = (p: { hAcc: number }): boolean => p.hAcc <= MAX_H_ACC_M;

/**
 * `left` with every place `fixes` show the car more than `ARRIVE_LEFT_M` from (only fixes accurate
 * to 20 m count). Returns `left` itself when nothing is added.
 */
export function notePlacesLeft(left: ReadonlySet<string>, fixes: readonly Pick<TrackPoint, 'lat' | 'lng' | 'hAcc'>[], places: readonly PlaceSpot[]): ReadonlySet<string> {
  let out: Set<string> | null = null;
  for (const p of places) {
    if (left.has(p.id)) continue;
    for (const f of fixes) {
      if (goodFix(f) && haversineMeters(f, p) > ARRIVE_LEFT_M) {
        out ??= new Set(left);
        out.add(p.id);
        break;
      }
    }
  }
  return out ?? left;
}

/**
 * Whether the car's last-moved point `here` is surely `place` (rule 1 or 2 of the place match,
 * `core/places/match.ts`: within 20 m of it, or 12 m of where the driver usually parks there), so
 * the place-arrival end may greet the driver there. No geocode and no guess by name: a house down
 * the street still ends the drive by the 100 m rule, without the Welcome.
 */
export function welcomeAt(here: Spot | null, place: PlaceSpot): boolean {
  if (here === null) return false;
  const anchors = place.anchor ? new Map([[place.id, place.anchor]]) : undefined;
  return matchPlace(here, [place], { sureOnly: true, ...(anchors ? { anchors } : {}) }) !== null;
}

/** The nearest of `places` within `ARRIVE_NEAR_M` of `here`, or null. */
export function placeAt(here: Spot, places: readonly PlaceSpot[]): PlaceSpot | null {
  let best: PlaceSpot | null = null;
  let bestM = Infinity;
  for (const p of places) {
    const m = haversineMeters(here, p);
    if (m <= ARRIVE_NEAR_M && m < bestM) {
      best = p;
      bestM = m;
    }
  }
  return best;
}

/**
 * The arrival clock after `row`: a row over 5 mph resets it; a row with no fix keeps it as it is;
 * a fix accurate to 20 m with a trusted speed at or under 5 mph within 100 m of a place the car had
 * left (`left`) keeps it running (it stays with its place while that place is within 100 m) or starts
 * it at the nearest such place; any other fix resets it.
 */
export function nextArrive(clock: ArriveClock | null, row: FeatureRow, places: readonly PlaceSpot[], left: ReadonlySet<string>): ArriveClock | null {
  const speed = knownSpeed(row);
  if (speed !== null && speed > ARRIVE_MAX_MPS) return null;
  if (!row.gnssValid) return clock;
  if (!goodFix(row) || speed === null || !speedTrusted(row)) return null;
  // A running clock stays with its place while the fix is still within 100 m of it, so two saved
  // places close together don't restart it each time GPS jitter changes which one is nearer.
  if (clock !== null && left.has(clock.place.id) && haversineMeters(row, clock.place) <= ARRIVE_NEAR_M) return clock;
  const place = placeAt(
    row,
    places.filter((p) => left.has(p.id))
  );
  return place === null ? null : { place, since: row.ts };
}
