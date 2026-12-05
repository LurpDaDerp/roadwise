// Small pure helpers every detector shares. Nothing here touches the platform.
import { MAX_H_ACC_M, PHONE_LIFT_PEAK_MPS, PHONE_LIFT_S, PHONE_LIFT_STRAIGHT, PHONE_PICKUP_MIN_MPH } from '@scoring';

import type { DetectorContext, FeatureRow, LimitSample } from '../engine/types';

/** Standard gravity, m/s²: turns a GNSS Δspeed over a second into g for the IMU comparison. */
export const G_MPS2 = 9.80665;
export const MPS_PER_MPH = 0.44704;
export const mph = (mps: number): number => mps / MPS_PER_MPH;

/**
 * Row spacing at 1 Hz. A row covers the second starting at its `ts`, so an episode — or a trip —
 * ends one row-length after its last row.
 */
export const ROW_MS = 1000;

/** Nothing known about the limit: what a row is judged against when no lookup answered. */
export const UNKNOWN_LIMIT: LimitSample = Object.freeze({
  limitMps: null,
  source: 'unknown',
  matchConfidence: 0,
  parallelRoads: false,
});

/**
 * A GNSS speed anyone may reason about: the fix is valid and the speed is not the -1 sentinel.
 * Null is "unknown", which proves neither motion nor stillness.
 */
export function knownSpeed(row: FeatureRow): number | null {
  return row.gnssValid && row.speed >= 0 ? row.speed : null;
}

/** A GPS speed accuracy (m/s) worse than this does not let a speed decide anything that needs trust. */
export const SPEED_ACC_MAX_MPS = 2;

/**
 * The speed's own accuracy is good enough to trust it: 2 m/s or better, or not reported at all
 * (`-1`, a phone that gives no speed accuracy).
 */
export function speedTrusted(row: FeatureRow): boolean {
  return row.speedAcc === -1 || (row.speedAcc >= 0 && row.speedAcc <= SPEED_ACC_MAX_MPS);
}

/**
 * Driving speed, for phone use (phone plan P1): a known, trusted GPS speed of `PHONE_PICKUP_MIN_MPH`
 * (10 mph) or more, the same line as the drive's own driving speed (`session.drivingRow`).
 */
export function atDrivingSpeed(row: FeatureRow): boolean {
  const s = knownSpeed(row);
  return s !== null && speedTrusted(row) && s >= PHONE_PICKUP_MIN_MPH * MPS_PER_MPH;
}

/**
 * A second a phone pickup could have been seen in (phone plan P1, P2): the motion sensors reported
 * (not `imuAbsent`) with a gravity reading (`gravityOf`), and no call was on. iOS cannot tell
 * hands-free from handheld, so a call row is never phone use, and Android reads a call row the same
 * way so both phones score a drive alike.
 */
export function phoneWatchable(row: FeatureRow): boolean {
  return !imuAbsent(row) && row.call === undefined && gravityOf(row) !== null;
}

/** A direction in the device frame (x right, y toward the top of the screen, z out of the screen). */
export type Direction = readonly [number, number, number];

/** A gravity reading this short (after the row's 3-decimal rounding a unit vector reads 0.998 to 1.002) is no reading. */
const GRAVITY_MIN_NORM = 0.5;

/**
 * The row's gravity direction (`gx`, `gy`, `gz`: toward the earth, device frame), as a unit vector,
 * or null for a second with no gravity reading: the keys absent (the IMU absent, or a native build
 * that predates them), a number not finite, or a vector too short to be a direction.
 */
export function gravityOf(row: FeatureRow): Direction | null {
  const { gx, gy, gz } = row;
  if (gx === undefined || gy === undefined || gz === undefined) return null;
  const n = Math.hypot(gx, gy, gz);
  if (!Number.isFinite(n) || n < GRAVITY_MIN_NORM) return null;
  return [gx / n, gy / n, gz / n];
}

/** A quick, straight move of the phone that ended in a second (the row's `lx` … `lq`). */
export interface Lift {
  /** The net move, device frame at its start (m). */
  d: Direction;
  /** Its length (m). */
  m: number;
  /** How far up it went (m; negative is down). */
  up: number;
}

/**
 * The row's lift, or null: null unless all seven keys are there and finite and the move lasted
 * `PHONE_LIFT_S`, reached `PHONE_LIFT_PEAK_MPS` and went `PHONE_LIFT_STRAIGHT` straight. A row
 * from a native build without the lift stage carries none of the keys.
 */
export function liftOf(row: FeatureRow): Lift | null {
  const { lx, ly, lz, lu, ld, lv, lq } = row;
  if (lx === undefined || ly === undefined || lz === undefined || lu === undefined || ld === undefined || lv === undefined || lq === undefined) return null;
  if (![lx, ly, lz, lu, ld, lv, lq].every(Number.isFinite)) return null;
  if (ld < PHONE_LIFT_S.min || ld > PHONE_LIFT_S.max || lv < PHONE_LIFT_PEAK_MPS || lq < PHONE_LIFT_STRAIGHT) return null;
  return { d: [lx, ly, lz], m: Math.hypot(lx, ly, lz), up: lu };
}

const DEG_PER_RAD = 180 / Math.PI;

/** The angle between two unit vectors, in degrees (as atan2(|a × b|, a · b): exact near 0° and 180°). */
export function angleDeg(a: Direction, b: Direction): number {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.hypot(cx, cy, cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * DEG_PER_RAD;
}

/**
 * How the phone sits, from a gravity direction: `tilt`, the screen's tilt up from lying flat face up
 * (0° flat face up, 90° upright, 180° face down), and `roll`, how far its top is turned from straight
 * up within the screen (0° upright, 90° on its side, 180° upside down; meaningless near flat).
 */
export function phonePose(g: Direction): { tilt: number; roll: number } {
  const tilt = Math.acos(Math.min(1, Math.max(-1, -g[2]))) * DEG_PER_RAD;
  const roll = Math.abs(Math.atan2(-g[0], -g[1])) * DEG_PER_RAD;
  return { tilt, roll };
}

/** The IMU-absent encoding (drive-sense README §4): all nine IMU fields 0. Evidence of nothing. */
export function imuAbsent(row: FeatureRow): boolean {
  return (
    row.aLonMax === 0 &&
    row.aLonMin === 0 &&
    row.aLatMax === 0 &&
    row.aLatMin === 0 &&
    row.yawRateMax === 0 &&
    row.jerkMax === 0 &&
    row.gravityStability === 0 &&
    row.orientationDelta === 0 &&
    row.handlingScore === 0
  );
}

/** The row's speed in mph, or null when unknown. */
export function knownSpeedMph(row: FeatureRow): number | null {
  const s = knownSpeed(row);
  return s === null ? null : mph(s);
}

/** A map match this weak (or beside a parallel road) may belong to the road next door. */
export const MATCH_CONFIDENCE_MIN = 0.7;

/** A known limit on a confident, unambiguous match, whatever its source. */
function limitConfident(limit: LimitSample): boolean {
  if (limit.source === 'unknown' || limit.limitMps === null) return false;
  return !limit.parallelRoads && limit.matchConfidence >= MATCH_CONFIDENCE_MIN;
}

/**
 * THE line between a limit the app acts on and one it does not: a posted limit (open data or the
 * cache, never a road class's `statutory` default) with a confident, unambiguous match. The speeding
 * detector records events against exactly these limits. The sign shows them too, and also a
 * confident default (`limitShown`): a default can be wrong, so it is shown, never scored.
 */
export function limitActionable(limit: LimitSample): boolean {
  return limit.source !== 'statutory' && limitConfident(limit);
}

/** The limits the sign prints: every actionable limit, plus a confident road-class default. */
export function limitShown(limit: LimitSample): boolean {
  return limitConfident(limit);
}

/** GPS accuracy worse than `MAX_H_ACC_M` (spec): the limit shows "—" and no event is recorded. */
export function gnssPoor(row: FeatureRow): boolean {
  return !row.gnssValid || !(row.hAcc <= MAX_H_ACC_M);
}

const wholeMph = (limit: LimitSample): number | null => {
  if (limit.limitMps === null) return null;
  const v = Math.round(mph(limit.limitMps));
  return v > 0 ? v : null;
};

/**
 * The posted limit in whole mph the row may be judged against, or null: unknown, a class default,
 * low-confidence, or a poor fix (spec "Speed limit data").
 */
export function limitMphFor(row: FeatureRow, limit: LimitSample): number | null {
  if (gnssPoor(row) || !limitActionable(limit)) return null;
  return wholeMph(limit);
}

/**
 * The sign's own GPS gate (m), display only: a valid fix this accurate or better prints the lookup's
 * limit. Looser than `MAX_H_ACC_M` (20 m), which still gates every detector and score, because
 * downtown fixes often sit at 20 to 30 m and the sign went blank there.
 */
export const SIGN_MAX_H_ACC_M = 30;

/**
 * The limit in whole mph the sign prints for the row, or null for "—": every limit `limitMphFor`
 * judges by, plus confident defaults, on a valid fix within `SIGN_MAX_H_ACC_M` (display only).
 */
export function limitShownMph(row: FeatureRow, limit: LimitSample): number | null {
  if (!row.gnssValid || !(row.hAcc <= SIGN_MAX_H_ACC_M) || !limitShown(limit)) return null;
  return wholeMph(limit);
}

/** No events before the drive's warm-up ends (spec "Rules against false positives"; `session.noteWarmup`). */
export function inWarmup(row: FeatureRow, ctx: DetectorContext): boolean {
  return row.ts < ctx.warmupEndsAt;
}

/** Whether a row may start or extend an event at all: past the warm-up and on a usable fix. */
export function rowEligible(row: FeatureRow, ctx: DetectorContext): boolean {
  return !inWarmup(row, ctx) && !gnssPoor(row);
}

export const round1 = (v: number): number => Math.round(v * 10) / 10;
export const round2 = (v: number): number => Math.round(v * 100) / 100;
