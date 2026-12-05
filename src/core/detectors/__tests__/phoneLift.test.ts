/** @jest-environment node */
import { createPhoneUseDetector, heldLifted } from '@/core/detectors/phoneUse';
import { liftOf } from '@/core/detectors/common';
import { counterIds, ctx, drive, NO_LIMIT } from '@/core/detectors/__fixtures__/rows';
import type { DetectorContext, FeatureRow } from '@/core/engine/types';
import { runTrace } from '@/core/replay/runTrace';
import { gravity, lifted, TRACE_BUILDERS } from '@/core/replay/synth';
import { parseTrace, type Trace } from '@/core/replay/trace';

/**
 * Every trace that predates the lift path, as the detector suite answered it before lifts reached
 * the rows: [type, tier, start (s from the first row), durationS, measured]. Nothing in them carries
 * a lift key, so nothing may change.
 */
const BEFORE_LIFTS: Record<string, unknown[]> = {
  'clean-commute': [],
  'hard-accel-confirmed': [['hard_accel', 'minor', 100, 1, {'peakG': 0.5, 'speedMph': 30}]],
  'hard-brake-confirmed': [['hard_brake', 'minor', 100, 1, {'peakG': 0.4, 'speedMph': 25}]],
  'hard-brake-poor-speedacc': [],
  'hard-brake-severe': [['hard_brake', 'severe', 100, 1, {'peakG': 0.6, 'speedMph': 30}]],
  'hard-brake-unconfirmed': [],
  'hard-corner-no-course': [],
  'hard-corner-plausible': [['hard_corner', 'minor', 100, 1, {'peakG': 0.6, 'speedMph': 30}]],
  'hard-corner-straight': [],
  'hard-corner-wrong-side': [],
  'phone-call-android': [],
  'phone-handling-long': [['phone_pickup', 'severe', 100, 40, {'speedMph': 35, 'maxSpeedMph': 35}]],
  'phone-hands-free-call': [],
  'phone-moved-to-charger': [],
  'phone-parked-start': [],
  'phone-pickup': [['phone_pickup', 'moderate', 100, 8, {'speedMph': 35, 'maxSpeedMph': 35}]],
  'phone-pickup-steady': [['phone_pickup', 'moderate', 100, 9, {'speedMph': 35, 'maxSpeedMph': 35}]],
  'phone-red-light-drive-off': [['phone_pickup', 'moderate', 120, 15, {'speedMph': 35, 'maxSpeedMph': 35}]],
  'phone-rough-road': [],
  'phone-slide-false-positive': [],
  'phone-stopped-in-traffic': [],
  'phone-tap-mounted': [],
  'speeding-after-turn': [['speeding', 'severe', 66, 7, {'speedMph': 45, 'limitMph': 25, 'overMphS': 87.6}]],
  'speeding-blip': [['speeding', 'minor', 60, 3, {'speedMph': 42, 'limitMph': 35, 'overMphS': 6.6}]],
  'speeding-blip-hover': [['speeding', 'minor', 64, 5, {'speedMph': 41, 'limitMph': 35, 'overMphS': 6}]],
  'speeding-hover': [['speeding', 'minor', 60, 16, {'speedMph': 42, 'limitMph': 35, 'overMphS': 35.2}]],
  'speeding-minor': [['speeding', 'minor', 60, 20, {'speedMph': 41, 'limitMph': 35, 'overMphS': 24}]],
  'speeding-poor-gps': [],
  'speeding-poor-speedacc': [],
  'speeding-road-change': [],
  'speeding-severe-brief': [['speeding', 'severe', 60, 8, {'speedMph': 52, 'limitMph': 35, 'overMphS': 97.6}]],
  'speeding-short-severe': [['speeding', 'severe', 60, 5, {'speedMph': 52, 'limitMph': 35, 'overMphS': 61}]],
  'speeding-split': [['speeding', 'minor', 60, 6, {'speedMph': 42, 'limitMph': 35, 'overMphS': 13.2}]],
  'speeding-unknown-limit': [],
  'speeding-warmup': [['speeding', 'severe', 0, 25, {'speedMph': 55, 'limitMph': 35, 'overMphS': 380}]],
  'stop-and-go': [],
  'turn-right-90': [],
};

const LIFT_KEYS = ['lx', 'ly', 'lz', 'lu', 'ld', 'lv', 'lq'] as const;
const trace = (name: string): Trace => parseTrace(JSON.parse(JSON.stringify(TRACE_BUILDERS[name]!())));
const summary = (t: Trace) => runTrace(t).events.map((e) => [e.type, e.tier, (e.startedAt - t.rows[0]!.ts) / 1000, e.durationS, e.measured ?? null]);
const strip = (rows: FeatureRow[]): FeatureRow[] =>
  rows.map((r) => {
    const out: Record<string, unknown> = { ...r };
    for (const k of LIFT_KEYS) delete out[k];
    return out as unknown as FeatureRow;
  });
/** The phone detector alone over `rows`. */
const phone = (rows: FeatureRow[], c: DetectorContext = ctx()) => drive(createPhoneUseDetector(counterIds()), rows, NO_LIMIT, c).all;
const liftNames = Object.keys(TRACE_BUILDERS).filter((n) => !(n in BEFORE_LIFTS));

describe('phone lifts change nothing they do not carry', () => {
  test.each(Object.keys(BEFORE_LIFTS))('%s gives the events it gave before lifts', (name) => {
    expect(summary(trace(name))).toEqual(BEFORE_LIFTS[name]);
  });

  test('the lift traces are the eight new ones', () => {
    expect(liftNames.sort()).toEqual([
      'phone-brake-mounted',
      'phone-lift-screen-off-android',
      'phone-lift-to-charger',
      'phone-mount-lift',
      'phone-mount-lift-red-light',
      'phone-mount-lift-steady',
      'phone-pocket-shift-ios',
      'phone-pothole-mounted',
    ]);
  });

  test.each(Object.keys(TRACE_BUILDERS))('%s with its lift keys stripped is read by the tilt alone, as before', (name) => {
    const t = trace(name);
    const bare = { ...t, rows: strip(t.rows) };
    const want = name in BEFORE_LIFTS ? BEFORE_LIFTS[name] : [];
    // The lift traces never tilt the phone 30° from rest: by the tilt alone they hold no event at all.
    expect(summary(bare)).toEqual(want);
  });
});

describe('phone pickups by lift', () => {
  test('liftOf reads all seven keys, or nothing: one missing, not finite, too short or long, too slow or too crooked', () => {
    const base = { ...trace('phone-mount-lift').rows[100]! };
    expect(liftOf(base)).toEqual({ d: [0, 0.03, 0.2], m: Math.hypot(0.03, 0.2), up: base.lu });
    for (const k of LIFT_KEYS) {
      const r: Record<string, unknown> = { ...base };
      delete r[k];
      expect(liftOf(r as unknown as FeatureRow)).toBeNull();
      expect(liftOf({ ...base, [k]: Number.NaN })).toBeNull();
    }
    expect(liftOf({ ...base, ld: 0.29 })).toBeNull();
    expect(liftOf({ ...base, ld: 0.3 })).not.toBeNull();
    expect(liftOf({ ...base, ld: 1.51 })).toBeNull();
    expect(liftOf({ ...base, lv: 0.19 })).toBeNull();
    expect(liftOf({ ...base, lq: 0.59 })).toBeNull();
    expect(liftOf(trace('phone-mount-lift').rows[99]!)).toBeNull();
  });

  const dir = (r: Partial<FeatureRow>) => [r.gx!, r.gy!, r.gz!] as const;
  test('a lifted phone is held to look at upright too, never flat, face down or upside down', () => {
    expect(heldLifted(dir(gravity(85)))).toBe(true);
    expect(heldLifted(dir(gravity(90)))).toBe(true);
    expect(heldLifted(dir(gravity(45, 90)))).toBe(true);
    expect(heldLifted(dir(gravity(10)))).toBe(false);
    expect(heldLifted(dir(gravity(95)))).toBe(false);
    expect(heldLifted(dir(gravity(170)))).toBe(false);
    expect(heldLifted(dir(gravity(60, 150)))).toBe(false);
  });
  test.each([['phone-mount-lift'], ['phone-mount-lift-steady']])('%s: a mount lift with no tilt is a pickup on iPhone, and on Android with the screen on', (name) => {
    const rows = trace(name).rows;
    expect(heldLifted(dir(rows[100]!))).toBe(true);
    const ios = phone(rows);
    expect(ios).toHaveLength(1);
    expect(ios[0]).toMatchObject({ type: 'phone_pickup', startedAt: rows[100]!.ts });
    expect(phone(rows, ctx({ platform: 'android' }))).toEqual([]);
    expect(phone(rows.map((r) => ({ ...r, screenOn: true })), ctx({ platform: 'android' }))).toEqual(ios);
  });

  test('the Android screen-off trace is a pickup on iPhone, which gives no screen state', () => {
    const rows = trace('phone-lift-screen-off-android').rows;
    expect(phone(rows, ctx({ platform: 'android' }))).toEqual([]);
    expect(phone(rows, ctx({ platform: 'ios' }))).toMatchObject([{ type: 'phone_pickup', startedAt: rows[100]!.ts, durationS: 8 }]);
  });

  test('a mount lift is no pickup without the return, the sway or the lift-out', () => {
    const rows = trace('phone-mount-lift-steady').rows;
    // Lifted and held dead steady until it comes to rest: put down where the still run began.
    expect(phone(rows.map((r, i) => (i === 106 ? { ...r, lx: undefined, ly: undefined, lz: undefined, lu: undefined, ld: undefined, lv: undefined, lq: undefined } : r)))).toEqual([]);
    // A move that brings the phone only part of the way back is no return: still lifted, so a sway 2 s later is a use second
    // (the pickup runs through it and the sway back at 109), where after the return both are quiet.
    const sway = (r: FeatureRow, i: number) => (i === 108 ? { ...r, ...gravity(81) } : r);
    expect(phone(rows.map(sway))).toMatchObject([{ durationS: 7 }]);
    expect(phone(rows.map((r, i) => (i === 106 ? { ...r, ...lifted([0, 0.12, 0.08], 0.01) } : sway(r, i))))).toMatchObject([{ durationS: 10 }]);
    // 14 cm out of the mount is a lift second but no lift-out: nothing opens.
    expect(phone(rows.map((r, i) => (i === 100 ? { ...r, ...lifted([0, 0.02, 0.14], 0.03) } : r)))).toEqual([]);
  });

  test('only a phone at rest lifts out: a lift before the phone has come to rest opens nothing', () => {
    const rows = trace('phone-mount-lift').rows.slice(95);
    expect(phone(rows)).toEqual([]);
  });

  test('the return ends the lifted phone: later steady seconds in the mount are quiet, and a second lift-out needs the phone at rest first', () => {
    const rows = trace('phone-mount-lift').rows;
    const det = createPhoneUseDetector(counterIds());
    const c = ctx();
    rows.slice(0, 108).forEach((r) => det.push(r, NO_LIMIT, c));
    // A sway right after the return is no away second: the phone is lifted no more.
    const sway = { ...rows[108]!, ...gravity(81) };
    expect(det.push(sway, NO_LIMIT, c)).toEqual([]);
    const tail = drive(createPhoneUseDetector(counterIds()), [...rows.slice(0, 108), sway, ...rows.slice(109)], NO_LIMIT, c).all;
    expect(tail).toHaveLength(1);
    expect(tail[0]!.durationS).toBe(8);
  });

  test('the tilt path takes over a lifted phone tilted 30° from rest', () => {
    const rows = trace('phone-mount-lift-steady').rows.map((r, i) =>
      between(i, 101, 106) ? { ...r, ...gravity(i % 2 === 0 ? 41 : 49), handlingScore: 0.9 } : i === 106 ? { ...r, lx: undefined, ly: undefined, lz: undefined, lu: undefined, ld: undefined, lv: undefined, lq: undefined } : r
    );
    expect(phone(rows)).toMatchObject([{ type: 'phone_pickup', startedAt: rows[100]!.ts, durationS: 6 }]);
  });

  test('a lift second is a moving second: steady seconds held to look at stand on a lift that leaves the tilt where it was', () => {
    const t = trace('phone-pickup-steady');
    // The put-down at row 109 moved the tilt; here the phone stays at 45° and leaves the view only after 5 quiet rows… the held seconds never stand.
    const noPutDown = t.rows.map((r, i) => (i >= 109 && i < 120 ? { ...r, ...gravity(45), handlingScore: 0, gravityStability: 0.95 } : r));
    expect(phone(noPutDown)).toEqual([]);
    // …unless a lift second (no tilt change) comes while it is held.
    const withLift = noPutDown.map((r, i) => (i === 108 ? { ...r, ...lifted([0.13, 0, 0], 0.01) } : r));
    expect(phone(withLift)).toMatchObject([{ type: 'phone_pickup', startedAt: t.rows[100]!.ts, durationS: 9 }]);
  });

  test('the GPS check: the braking trace is a pickup once the GPS shows no brake, and a hard turn asks 25 cm too', () => {
    const rows = trace('phone-brake-mounted').rows;
    expect(phone(rows)).toEqual([]);
    const steady = rows.map((r) => ({ ...r, speed: rows[99]!.speed }));
    expect(phone(steady)).toHaveLength(1);
    // A swing of the course at 45 mph (20 m/s): 0.5° a second is no turn, 3° a second is 0.1 g… 6° is 0.21 g.
    const turning = (deg: number) => steady.map((r, i) => ({ ...r, course: 90 + Math.max(0, i - 98) * deg }));
    expect(phone(turning(0.5))).toHaveLength(1);
    expect(phone(turning(6))).toEqual([]);
    // Under the GPS check, 25 cm still lifts the phone, and the 8 cm up still makes a lift second.
    const far = rows.map((r, i) => (i === 100 ? { ...r, ...lifted([0, 0, -0.26], 0.02) } : i === 104 ? { ...r, ...lifted([0, 0, 0.25], 0.02) } : r));
    expect(phone(far)).toHaveLength(1);
  });

  test('an untrusted or unknown GPS speed proves no hard car', () => {
    const rows = trace('phone-brake-mounted').rows;
    expect(phone(rows.map((r) => ({ ...r, speedAcc: 3 })))).toEqual([]);
    // The speeds untrusted: no GPS check, and also no driving speed (10 mph trusted), so no pickup either way.
    const unknownAt = rows.map((r, i) => (i === 99 || i === 100 || i === 103 || i === 104 ? { ...r, speed: -1 } : r));
    expect(phone(unknownAt)).toHaveLength(1);
  });
});

const between = (i: number, a: number, b: number): boolean => i >= a && i < b;
