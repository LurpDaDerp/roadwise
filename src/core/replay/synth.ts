// Synthetic drives for the replay suite (product spec "Event detection", "Rules against false
// positives", "Phone use"). Each builder returns a trace whose expectations encode one rule. `npm run traces:make`
// writes them to `src/core/__fixtures__/traces`; the suite asserts the committed JSON is exactly a
// fresh generation.
//
// Node reads this module directly with `--experimental-strip-types`, so it imports nothing at run
// time: no `@scoring`, no `@/` alias. The few numbers it needs are written out.
import type { FeatureRow } from '../engine/types';
import type { Trace } from './trace';

/** epoch ms of row 0 (2023-11-14T22:13:20Z: a dark evening in Seattle, so the night rule has work). */
export const T0 = 1_700_000_000_000;
export const MPH = 0.44704;
export const G = 9.80665;

/** The straight line east out of Seattle every trace drives. */
const START = { lat: 47.6062, lng: -122.3321 };
const M_PER_DEG_LAT = 111_194.93;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((START.lat * Math.PI) / 180);

const RAD = Math.PI / 180;
const r3 = (v: number): number => {
  const out = Math.round(v * 1000) / 1000;
  return out === 0 ? 0 : out;
};

/**
 * The gravity direction (`gx`, `gy`, `gz`: toward the earth, to 3 decimals like a bridged row) of a
 * phone with its screen tilted `tiltDeg` up from lying flat face up (90 upright), its top turned
 * `rollDeg` from straight up within the screen.
 */
export function gravity(tiltDeg: number, rollDeg = 0): Pick<FeatureRow, 'gx' | 'gy' | 'gz'> {
  const t = tiltDeg * RAD;
  const r = rollDeg * RAD;
  return { gx: r3(-Math.sin(t) * Math.sin(r)), gy: r3(-Math.sin(t) * Math.cos(r)), gz: r3(-Math.cos(t)) };
}

export const ROW_DEFAULTS: Omit<FeatureRow, 'ts' | 'lat' | 'lng' | 'speed'> = {
  hAcc: 5,
  speedAcc: 0.5,
  course: 90,
  alt: 50,
  gnssValid: true,
  aLonMax: 0.02,
  aLonMin: -0.02,
  aLatMax: 0.02,
  aLatMin: -0.02,
  yawRateMax: 0.01,
  jerkMax: 0.02,
  gravityStability: 0.99,
  orientationDelta: 0.01,
  handlingScore: 0,
  // Upright in a mount, leaning back 5°: the resting tilt of every trace (not held to look at).
  ...gravity(85),
  locked: true,
  screenOn: false,
  appForeground: true,
};

type Shape = (i: number) => Partial<FeatureRow> & { speedMph?: number };

/**
 * `n` rows at 1 Hz. `shape(i)` returns the row's overrides; `speedMph` (default 35) drives the
 * position, which is integrated from the speed so the GNSS agrees with itself: due east, or along
 * each row's course with `followCourse` (a drive that turns).
 */
export function drive(n: number, shape: Shape = () => ({}), opts: { followCourse?: boolean } = {}): FeatureRow[] {
  const rows: FeatureRow[] = [];
  let lat = START.lat;
  let lng = START.lng;
  for (let i = 0; i < n; i += 1) {
    const { speedMph, ...over } = shape(i);
    const mph = speedMph ?? 35;
    const speed = mph * MPH;
    const row: FeatureRow = { ...ROW_DEFAULTS, ts: T0 + i * 1000, lat, lng, speed, ...over };
    rows.push(row);
    if (opts.followCourse === true) {
      const rad = (row.course * Math.PI) / 180;
      lat += (speed * Math.cos(rad)) / M_PER_DEG_LAT;
      lng += (speed * Math.sin(rad)) / M_PER_DEG_LNG;
    } else {
      lng += speed / M_PER_DEG_LNG;
    }
  }
  return rows;
}

const posted = (limitMph: number, fromTs = T0) => ({ fromTs, limitMps: limitMph * MPH, source: 'posted' as const, matchConfidence: 0.95, parallelRoads: false });
const unknown = (fromTs: number) => ({ fromTs, limitMps: null, source: 'unknown' as const, matchConfidence: 0, parallelRoads: false });
/** A class default the sign shows and nothing judges (the client's sign-only sample). */
const signOnly = (limitMph: number, fromTs: number) => ({ fromTs, limitMps: limitMph * MPH, source: 'statutory' as const, matchConfidence: 0.7, parallelRoads: false });

const at = (i: number): number => T0 + i * 1000;
/**
 * A second of the phone in the hand, held to be looked at: the screen tilted 41° or 49° up (40° or
 * more from the resting tilt), alternating row by row so each second moves, the IMU busy.
 */
const handled = (i: number): Partial<FeatureRow> => ({ ...gravity(i % 2 === 0 ? 41 : 49), handlingScore: 0.9, gravityStability: 0.6 });
const between = (i: number, a: number, b: number): boolean => i >= a && i < b;

export const TRACE_BUILDERS: Record<string, () => Trace> = {
  /** A clean commute at the limit: nothing fires. */
  'clean-commute': () => ({
    name: 'clean-commute',
    rows: drive(300, (i) => ({ speedMph: 33 + (i % 3) })),
    limits: [posted(35)],
    expected: [
      { type: 'speeding', startsNear: T0, absent: true },
      { type: 'hard_brake', startsNear: T0, absent: true },
    ],
    noEvents: true,
  }),

  /** 20 s at 41 mph on a 35 (T = 4.8: minor above 39.8): one minor episode of 20 s. */
  'speeding-minor': () => ({
    name: 'speeding-minor',
    rows: drive(240, (i) => ({ speedMph: between(i, 60, 80) ? 41 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), tier: 'minor', durationMin: 19, durationMax: 21 }],
  }),

  /** 8 s at 52 mph on a 35 (severe above 48): an event of all 8 over rows; peak tier severe. */
  'speeding-severe-brief': () => ({
    name: 'speeding-severe-brief',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 68) ? 52 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), tier: 'severe', durationMin: 8, durationMax: 8 }],
  }),

  /** 5 s at 52 mph on a 35, then back under the line: a severe event of 5 s (on a settled limit, every over row counts). */
  'speeding-short-severe': () => ({
    name: 'speeding-short-severe',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 65) ? 52 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), tier: 'severe', durationMin: 5, durationMax: 5 }],
  }),

  /** 3 s at 42 mph: a minor event of 3 s; every second over the line counts. */
  'speeding-blip': () => ({
    name: 'speeding-blip',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 63) ? 42 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), tier: 'minor', durationMin: 3, durationMax: 3 }],
  }),

  /** Hovering at 38 mph (between the line less 2, 37.8, and the line, 39.8) after 8 s over keeps the episode open: one incident. */
  'speeding-hover': () => ({
    name: 'speeding-hover',
    rows: drive(240, (i) => ({ speedMph: between(i, 60, 68) ? 42 : between(i, 68, 90) ? 38 : between(i, 90, 98) ? 42 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), tier: 'minor', durationMin: 15, durationMax: 17 }],
  }),

  /**
   * Five scattered 1-s blips over the speeding line, hovering at 38 (in the 2-mph buffer) between
   * them: one episode of five over rows, one minor event (the hover between them adds no seconds).
   */
  'speeding-blip-hover': () => ({
    name: 'speeding-blip-hover',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 100) && i % 8 === 0 ? 41 : between(i, 60, 100) ? 38 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(64), tier: 'minor', durationMin: 5, durationMax: 5 }],
  }),

  /**
   * 3 s over, one row under the buffer, 3 s over: one episode (it ends only after 5 s back under the
   * buffer), an incident of 6 over rows from the first.
   */
  'speeding-split': () => ({
    name: 'speeding-split',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 63) || between(i, 64, 67) ? 42 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), tier: 'minor', durationMin: 6, durationMax: 6 }],
  }),

  /** The minor episode's 20 s at 41 mph, every over-limit row rating its speed at 3 m/s: no speeding event. */
  'speeding-poor-speedacc': () => ({
    name: 'speeding-poor-speedacc',
    rows: drive(240, (i) => ({ speedMph: between(i, 60, 80) ? 41 : 34, speedAcc: between(i, 60, 80) ? 3 : 0.5 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), absent: true }],
    noEvents: true,
  }),

  /** Speeding with a poor fix (hAcc 40 m): no speeding event. */
  'speeding-poor-gps': () => ({
    name: 'speeding-poor-gps',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 90) ? 50 : 34, hAcc: between(i, 55, 95) ? 40 : 5 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: at(60), absent: true }],
    noEvents: true,
  }),

  /** Speeding in the first 30 s only: no warm-up for speeding, a severe event from the first row. */
  'speeding-warmup': () => ({
    name: 'speeding-warmup',
    rows: drive(200, (i) => ({ speedMph: i < 25 ? 55 : 34 })),
    limits: [posted(35)],
    expected: [{ type: 'speeding', startsNear: T0, tier: 'severe', durationMin: 25, durationMax: 25 }],
  }),

  /** A 0.40 g brake the GNSS confirms (35 → 25 mph in a second): one minor hard brake. */
  'hard-brake-confirmed': () => ({
    name: 'hard-brake-confirmed',
    rows: drive(200, (i) => ({ speedMph: i >= 100 ? 25 : 35, aLonMin: i === 100 ? -0.4 : -0.02 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_brake', startsNear: at(100), tier: 'minor' }],
  }),

  /** The confirmed brake's drive, the phone rating its speed at 3 m/s on the brake and the row after: the GNSS cannot confirm it. */
  'hard-brake-poor-speedacc': () => ({
    name: 'hard-brake-poor-speedacc',
    rows: drive(200, (i) => ({ speedMph: i >= 100 ? 25 : 35, aLonMin: i === 100 ? -0.4 : -0.02, speedAcc: i === 100 || i === 101 ? 3 : 0.5 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_brake', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** A 0.60 g brake the GNSS confirms (45 → 30 mph): severe. */
  'hard-brake-severe': () => ({
    name: 'hard-brake-severe',
    rows: drive(200, (i) => ({ speedMph: i >= 100 ? 30 : 45, aLonMin: i === 100 ? -0.6 : -0.02 })),
    limits: [posted(45)],
    expected: [{ type: 'hard_brake', startsNear: at(100), tier: 'severe' }],
  }),

  /** A 0.45 g IMU spike with the GNSS speed unchanged: a jolt, not a brake. */
  'hard-brake-unconfirmed': () => ({
    name: 'hard-brake-unconfirmed',
    rows: drive(200, (i) => ({ aLonMin: i === 100 ? -0.45 : -0.02 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_brake', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** A 0.50 g acceleration the GNSS confirms (20 → 30 mph): one minor hard accel. */
  'hard-accel-confirmed': () => ({
    name: 'hard-accel-confirmed',
    rows: drive(200, (i) => ({ speedMph: i >= 100 ? 30 : 20, aLonMax: i === 100 ? 0.5 : 0.02 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_accel', startsNear: at(100), tier: 'minor' }],
  }),

  /**
   * A 0.60 g push to the right (the lateral force is left-positive) with the gyroscope turning and
   * the course swinging 45° right in a second at 30 mph: plausible, one corner.
   */
  'hard-corner-plausible': () => ({
    name: 'hard-corner-plausible',
    rows: drive(200, (i) => ({ speedMph: 30, course: i >= 100 ? 135 : 90, aLatMin: i === 100 ? -0.6 : -0.02, yawRateMax: i === 100 ? 0.8 : 0.01 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_corner', startsNear: at(100), tier: 'minor' }],
  }),

  /** The same turn with the push to the left, against the turn: a jolt, not the corner. */
  'hard-corner-wrong-side': () => ({
    name: 'hard-corner-wrong-side',
    rows: drive(200, (i) => ({ speedMph: 30, course: i >= 100 ? 135 : 90, aLatMax: i === 100 ? 0.6 : 0.02, yawRateMax: i === 100 ? 0.8 : 0.01 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_corner', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** The turn's push with no course on the fixes around it (-1, a fix with no bearing): nothing confirms it. */
  'hard-corner-no-course': () => ({
    name: 'hard-corner-no-course',
    rows: drive(200, (i) => ({ speedMph: 30, course: between(i, 95, 105) ? -1 : 90, aLatMin: i === 100 ? -0.6 : -0.02, yawRateMax: i === 100 ? 0.8 : 0.01 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_corner', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** The same lateral peak, the gyroscope reading a turn, on a dead-straight course: the phone, not the car. */
  'hard-corner-straight': () => ({
    name: 'hard-corner-straight',
    rows: drive(200, (i) => ({ speedMph: 30, aLatMin: i === 100 ? -0.6 : -0.02, yawRateMax: i === 100 ? 0.8 : 0.01 })),
    limits: [posted(35)],
    expected: [{ type: 'hard_corner', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** The phone slides off the seat during a brake: an orientation spike within 2 s vetoes it. */
  'phone-slide-false-positive': () => ({
    name: 'phone-slide-false-positive',
    rows: drive(200, (i) => ({
      speedMph: i >= 100 ? 25 : 35,
      aLonMin: i === 100 ? -0.5 : -0.02,
      orientationDelta: i === 101 ? 0.8 : 0.01,
      gravityStability: i === 101 ? 0.3 : 0.99,
    })),
    limits: [posted(35)],
    expected: [{ type: 'hard_brake', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** Handled for 8 s at 35 mph: one moderate pickup, 8 s in hand. */
  'phone-pickup': () => ({
    name: 'phone-pickup',
    rows: drive(200, (i) => ({ ...(between(i, 100, 108) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), tier: 'moderate', durationMin: 8, durationMax: 8 }],
  }),

  /** Handled for 40 s at 35 mph: one severe pickup of 40 s in hand, never a second one. */
  'phone-handling-long': () => ({
    name: 'phone-handling-long',
    rows: drive(240, (i) => ({ ...(between(i, 100, 140) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), tier: 'severe', durationMin: 40, durationMax: 40 }],
  }),

  /**
   * The phone rattling in its holder on a rough road for 2 minutes: the IMU busy every second (the
   * old shake score at its top), the tilt never moving by a degree. Shaking is not a pickup: nothing.
   */
  'phone-rough-road': () => ({
    name: 'phone-rough-road',
    rows: drive(260, (i) => ({
      ...(between(i, 60, 180) ? { ...gravity(85 + (i % 3) * 0.3, (i % 2) * 0.4), handlingScore: 1, gravityStability: 0.6, orientationDelta: 0.4, yawRateMax: 0.8 } : {}),
    })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(60), absent: true }],
    noEvents: true,
  }),

  /** Moved by hand into a tilted charger it is then held to look at (2 moving seconds), and left there: nothing. */
  'phone-moved-to-charger': () => ({
    name: 'phone-moved-to-charger',
    rows: drive(240, (i) => ({ ...(i === 100 ? handled(100) : i > 100 ? { ...gravity(49), handlingScore: 0, gravityStability: 0.99 } : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** Lifted, then held dead steady to be read for 8 s, then put back: one moderate pickup of 9 s. */
  'phone-pickup-steady': () => ({
    name: 'phone-pickup-steady',
    rows: drive(200, (i) => ({
      ...(i === 100 ? handled(100) : between(i, 101, 109) ? { ...gravity(45), handlingScore: 0, gravityStability: 0.95, orientationDelta: 0.01 } : {}),
    })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), toleranceS: 0, tier: 'moderate', durationMin: 9, durationMax: 9 }],
  }),

  /** A 2-s tap on a mounted, stable phone: not a pickup. */
  'phone-tap-mounted': () => ({
    name: 'phone-tap-mounted',
    rows: drive(200, (i) => ({ handlingScore: between(i, 100, 102) ? 0.8 : 0 })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** Handled for 10 s at a red light mid-drive and put down before the car moves off: never a pickup. */
  'phone-stopped-in-traffic': () => ({
    name: 'phone-stopped-in-traffic',
    rows: drive(240, (i) => ({ speedMph: between(i, 90, 130) ? 0 : 35, ...(between(i, 100, 110) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /**
   * Picked up at a red light and still in hand as the car moves off: one pickup from the first
   * handled row at driving speed, its 15 s in hand counted from there.
   */
  'phone-red-light-drive-off': () => ({
    name: 'phone-red-light-drive-off',
    rows: drive(240, (i) => ({ speedMph: between(i, 90, 120) ? 0 : 35, ...(between(i, 100, 135) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(120), toleranceS: 0, tier: 'moderate', durationMin: 15, durationMax: 15 }],
  }),

  /** Handled before the car has ever moved (parked at the start): parking-lot use, nothing. */
  'phone-parked-start': () => ({
    name: 'phone-parked-start',
    rows: drive(200, (i) => ({ speedMph: i < 80 ? 0 : 35, ...(between(i, 40, 60) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(40), absent: true }],
    noEvents: true,
  }),

  /** iPhone: handled during a call (iOS cannot tell hands-free from handheld): nothing. */
  'phone-hands-free-call': () => ({
    name: 'phone-hands-free-call',
    platform: 'ios',
    rows: drive(200, (i) => ({ ...(between(i, 95, 115) ? { call: 'live' as const } : {}), ...(between(i, 100, 110) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /** Android: the same call reads the same (both phones score a drive alike): nothing. */
  'phone-call-android': () => ({
    name: 'phone-call-android',
    platform: 'android',
    rows: drive(200, (i) => ({ ...(between(i, 95, 115) ? { call: 'live' as const } : {}), ...(between(i, 100, 110) ? handled(i) : {}) })),
    limits: [posted(35)],
    expected: [{ type: 'phone_pickup', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /**
   * A right turn at a city corner: 90° in 4 s at a steady 20 mph (0.36 g sideways, under the corner
   * line), the fixes following the road east then south: one turn, no event.
   */
  'turn-right-90': () => ({
    name: 'turn-right-90',
    rows: drive(
      200,
      (i) => {
        const turning = between(i, 100, 104);
        return {
          speedMph: 20,
          course: i < 100 ? 90 : i >= 104 ? 180 : 90 + 22.5 * (i - 99),
          aLatMin: turning ? -0.36 : -0.02,
          yawRateMax: turning ? 0.39 : 0.01,
        };
      },
      { followCourse: true }
    ),
    limits: [posted(25)],
    expected: [{ type: 'hard_corner', startsNear: at(100), absent: true }],
    noEvents: true,
  }),

  /**
   * Stop-and-go: 30 mph, then three stops at lights (10 s down to 0 at 0.14 g, 20 s stopped, 10 s
   * back up to 30, 30 s at 30): three slowdowns and three speed-ups, no hard brake or start.
   */
  'stop-and-go': () => ({
    name: 'stop-and-go',
    rows: drive(250, (i) => {
      const k = i < 40 ? -1 : (i - 40) % 70;
      if (k < 0 || k >= 40) return { speedMph: 30 };
      if (k < 10) return { speedMph: 30 - 3 * (k + 1), aLonMin: -0.14 };
      if (k < 30) return { speedMph: 0 };
      return { speedMph: 3 * (k - 29), aLonMax: 0.14 };
    }),
    limits: [posted(35)],
    expected: [
      { type: 'hard_brake', startsNear: at(40), absent: true },
      { type: 'hard_accel', startsNear: at(70), absent: true },
    ],
    noEvents: true,
  }),

  /**
   * A turn from a 25 mph street up a ramp onto a 60 mph highway, speeding up to 55 mph on the ramp
   * (its default, sign-only). The match names the street for 2 rows after the ramp before the
   * highway's 60: the settling grace (3 rows after a limit change, up to 6 while past the severe
   * line) keeps those rows from opening an episode, so there is no event.
   */
  'speeding-road-change': () => ({
    name: 'speeding-road-change',
    rows: drive(200, (i) => ({ speedMph: i < 50 ? 24 : i < 55 ? 30 + (i - 50) * 5 : 55 })),
    limits: [posted(25), signOnly(45, at(50)), posted(25, at(60)), posted(60, at(62))],
    expected: [{ type: 'speeding', startsNear: at(60), absent: true }],
    noEvents: true,
  }),

  /**
   * A turn from a 35 into a 25 carrying 38 mph (under the 35's line), speeding up to 45 and held
   * there, past the severe line (37.2), then easing back to 24: the settling grace runs 6 rows while
   * the speed stays past it, so one severe event from the 7th row, of its 7 over rows. Every change
   * of speed is gentle, so the trace holds no hard start or brake.
   */
  'speeding-after-turn': () => ({
    name: 'speeding-after-turn',
    rows: drive(200, (i) => ({ speedMph: i < 56 ? 34 : i < 60 ? 35 + (i - 56) : i < 62 ? 41 + (i - 60) * 3 : i < 70 ? 45 : i < 73 ? 40 - (i - 70) * 5 : 24 })),
    limits: [posted(35), posted(25, at(60))],
    expected: [{ type: 'speeding', startsNear: at(66), toleranceS: 0, tier: 'severe', durationMin: 7, durationMax: 7 }],
  }),

  /** The limit is unknown for a stretch: speed there is not judged. */
  'speeding-unknown-limit': () => ({
    name: 'speeding-unknown-limit',
    rows: drive(200, (i) => ({ speedMph: between(i, 60, 90) ? 55 : 34 })),
    limits: [posted(35), unknown(at(50)), posted(35, at(100))],
    expected: [{ type: 'speeding', startsNear: at(60), absent: true }],
    noEvents: true,
  }),
};

/** Stable JSON: one row per line, so a diff reads as rows. */
export function serializeTrace(trace: Trace): string {
  const { rows, ...rest } = trace;
  const head = JSON.stringify(rest, null, 2);
  const body = rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n');
  return `${head.slice(0, -2)},\n  "rows": [\n${body}\n  ]\n}\n`;
}
