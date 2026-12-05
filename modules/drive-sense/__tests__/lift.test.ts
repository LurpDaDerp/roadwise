/** @jest-environment node */
// The lift stage (`src/extract/lift.ts`): a quick, straight move of the phone reaches the row with
// its distance, and a pothole, a heave, vibration, a brake or a step in the car's acceleration does
// not. Hand-built 25 Hz seconds of a phone at a fixed tilt, with sensor noise.
import { G_MPS2, IMU_MAX_DT_S } from '../src/extract/constants';
import { extractSecond, initialExtractState } from '../src/extract/extract';
import { initialLiftState, liftSecond, type Lift, type LiftContext } from '../src/extract/lift';
import { setMarginProbe } from '../src/extract/probe';
import type { ImuSample } from '../src/extract/types';
import { add, dot, norm, normalize, reject, scale, type Vec3 } from '../src/extract/vec';
import { minJerkLift, T0 } from '../scripts/scenarios';

/** A phone leaning back in a mount: gravity in the device frame (toward the earth). */
const G0: Vec3 = normalize([0.1, -0.94, -0.34]);
const UP: Vec3 = scale(G0, -1);
/** Horizontal, in the screen's plane and out of it. */
const ACROSS: Vec3 = normalize(reject([1, 0, 0], G0));
const TOWARD: Vec3 = normalize(reject([0, 0, 1], G0));
const NO_CAR: LiftContext = { dvG: null, speed: -1, f: null };

/** mulberry32, so every run sees the same noise. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Drive {
  seconds: number;
  /** kinematic acceleration of the phone (g, device frame) at t seconds */
  accel: (t: number) => Vec3;
  /** a constant accelerometer bias (g) */
  bias?: Vec3;
  noise?: number;
  ctx?: LiftContext;
  /** sample times (s) to leave out */
  drop?: (t: number) => boolean;
  seed?: number;
}

/** Each second's samples through `liftSecond`; the moves by 1-based second. */
function run(d: Drive): { s: number; lift: Lift }[] {
  const rnd = prng(d.seed ?? 3);
  const gauss = (sd: number) => (rnd() + rnd() + rnd() + rnd() - 2) * sd * Math.sqrt(3);
  const noise = d.noise ?? 0.01;
  const bias = d.bias ?? [0, 0, 0];
  let state = initialLiftState();
  const out: { s: number; lift: Lift }[] = [];
  for (let s = 1; s <= d.seconds; s++) {
    const imu: ImuSample[] = [];
    for (let k = 1; k <= 25; k++) {
      const t = s - 1 + k * 0.04;
      if (d.drop?.(t)) continue;
      const kin = d.accel(t);
      const ua: Vec3 = [-kin[0] + gauss(noise) + bias[0], -kin[1] + gauss(noise) + bias[1], -kin[2] + gauss(noise) + bias[2]];
      imu.push({ t: T0 + Math.round(t * 1000), ua, g: G0, w: [gauss(0.004), gauss(0.004), gauss(0.004)] });
    }
    const r = liftSecond(imu, d.ctx ?? NO_CAR, state);
    state = r.state;
    if (r.lift !== null) out.push({ s, lift: r.lift });
  }
  return out;
}

const still = (): Vec3 => [0, 0, 0];
const plus = (...fs: ((t: number) => Vec3)[]) => (t: number): Vec3 => fs.reduce<Vec3>((acc, f) => add(acc, f(t)), [0, 0, 0]);

describe('a reach is found and measured', () => {
  const cases: [string, Vec3, number, number][] = [];
  for (const [name, dir] of [['across', ACROSS], ['toward the face', TOWARD], ['up', UP]] as const) {
    cases.push([`15 cm ${name} in 0.8 s`, dir, 0.15, 0.8]);
    cases.push([`25 cm ${name} in 0.6 s`, dir, 0.25, 0.6]);
  }
  test.each(cases)('%s: one move, its distance within 15 %, up with the right sign', (_name, dir, dist, durS) => {
    const d = scale(dir, dist);
    const found = run({ seconds: 6, accel: minJerkLift(d, 3.1, durS) });
    expect(found).toHaveLength(1);
    const { lift } = found[0]!;
    expect(Math.abs(norm(lift.d) - dist) / dist).toBeLessThan(0.15);
    expect(dot(normalize(lift.d), dir)).toBeGreaterThan(0.95);
    const up = dot(d, UP);
    if (up > 0.01) expect(lift.up).toBeGreaterThan(0.85 * up);
    else expect(Math.abs(lift.up)).toBeLessThan(0.03);
    // The run ends after LIFT_BRACKET_N quiet samples in a row; noise over the end line can push
    // that a few samples later, never earlier than the move.
    expect(lift.durS).toBeGreaterThan(durS - 0.1);
    expect(lift.durS).toBeLessThan(durS + 0.6);
    expect(lift.straight).toBeGreaterThan(0.9);
  });

  test('a downward move reads negative up', () => {
    const found = run({ seconds: 6, accel: minJerkLift(scale(UP, -0.2), 3.1, 0.8) });
    expect(found).toHaveLength(1);
    expect(found[0]!.lift.up).toBeLessThan(-0.15);
  });

  test('a 0.015 g accelerometer bias costs at most 2 cm', () => {
    const d = scale(TOWARD, 0.15);
    const clean = run({ seconds: 6, accel: minJerkLift(d, 3.1, 0.8) });
    const biased = run({ seconds: 6, accel: minJerkLift(d, 3.1, 0.8), bias: [0.015, -0.01, 0.005] });
    expect(clean).toHaveLength(1);
    expect(biased).toHaveLength(1);
    expect(Math.abs(norm(biased[0]!.lift.d) - norm(clean[0]!.lift.d))).toBeLessThan(0.02);
    expect(Math.abs(norm(biased[0]!.lift.d) - 0.15)).toBeLessThan(0.02);
  });

  test('a move across a second boundary reports on the second its post-bracket completes in', () => {
    // 2.6 s to 3.4 s: the run straddles 3 s, the post-bracket ends near 3.7 s, in second 4.
    const found = run({ seconds: 6, accel: minJerkLift(scale(TOWARD, 0.18), 2.6, 0.8) });
    expect(found.map((f) => f.s)).toEqual([4]);
  });
});

describe('the car and the road are no move', () => {
  test('a pothole: a ringing jolt of up to 1.5 g', () => {
    const jolt = (t: number): Vec3 => (t >= 3 && t < 3.4 ? scale(UP, 1.5 * Math.exp(-(t - 3) / 0.1) * Math.sin(2 * Math.PI * 12 * (t - 3))) : [0, 0, 0]);
    expect(run({ seconds: 6, accel: jolt })).toEqual([]);
  });

  test('a 2 Hz heave of 0.2 g for 2 s (a speed bump, a wavy road)', () => {
    expect(run({ seconds: 6, accel: (t) => (t > 2 && t < 4 ? scale(UP, 0.2 * Math.sin(2 * Math.PI * 2 * (t - 2))) : [0, 0, 0]) })).toEqual([]);
  });

  test('15 Hz mount vibration of 0.3 g for 2 s', () => {
    expect(run({ seconds: 6, accel: (t) => (t > 2 && t < 4 ? scale(ACROSS, 0.3 * Math.sin(2 * Math.PI * 15 * t)) : [0, 0, 0]) })).toEqual([]);
  });

  test('a 1 s, 0.3 g brake pulse inside the window: the speed it leaves fails the velocity test', () => {
    const seen: [number, number][] = [];
    setMarginProbe((name, value, threshold) => {
      if (name === 'LIFT_VEND') seen.push([value, threshold]);
    });
    try {
      const pulse = (t: number): Vec3 => (t > 3 && t < 4 ? scale(TOWARD, 0.3) : [0, 0, 0]);
      expect(run({ seconds: 6, accel: pulse, noise: 0.002 })).toEqual([]);
    } finally {
      setMarginProbe(null);
    }
    expect(seen.some(([v, thr]) => v > thr)).toBe(true);
  });

  test('a 0.4 g step in the car\'s acceleration halfway through a move leaves no phantom', () => {
    const step = (t: number): Vec3 => (t > 3.5 ? scale(TOWARD, 0.4) : [0, 0, 0]);
    const found = run({ seconds: 7, accel: plus(minJerkLift(scale(ACROSS, 0.15), 3, 1), step) });
    for (const f of found) expect(Math.abs(dot(f.lift.d, TOWARD))).toBeLessThan(0.03);
  });

  test('a still phone with sensor noise only', () => {
    expect(run({ seconds: 20, accel: still, noise: 0.02 })).toEqual([]);
  });
});

describe('the inertia rule', () => {
  const d = add(scale(TOWARD, 0.2), scale(UP, 0.1));

  test('with no hard acceleration the move is kept whole', () => {
    const found = run({ seconds: 6, accel: minJerkLift(d, 3.1, 0.8), ctx: { dvG: -0.05, speed: 10, f: null } });
    expect(found).toHaveLength(1);
    expect(norm(reject(found[0]!.lift.d, G0))).toBeGreaterThan(0.15);
  });

  test('a hard brake by GNSS with no learned frame: the horizontal part goes, the vertical stays', () => {
    const found = run({ seconds: 6, accel: minJerkLift(d, 3.1, 0.8), ctx: { dvG: -0.3, speed: 10, f: null } });
    expect(found).toHaveLength(1);
    const { lift } = found[0]!;
    expect(norm(reject(lift.d, G0))).toBeLessThan(1e-9);
    expect(lift.up).toBeGreaterThan(0.085);
    expect(lift.up).toBeLessThan(0.115);
  });

  test('a hard brake with the frame learned: a move along the car goes, one across it stays', () => {
    const along = run({ seconds: 6, accel: minJerkLift(scale(TOWARD, 0.2), 3.1, 0.8), ctx: { dvG: -0.3, speed: 10, f: TOWARD } });
    expect(along).toEqual([]); // nothing left of it: under LIFT_MIN_M
    const across = run({ seconds: 6, accel: minJerkLift(scale(ACROSS, 0.2), 3.1, 0.8), ctx: { dvG: -0.3, speed: 10, f: TOWARD } });
    expect(across).toHaveLength(1);
    expect(norm(across[0]!.lift.d)).toBeGreaterThan(0.17);
  });

  test('a hard turn by speed × yaw rate counts like a hard brake', () => {
    // 20 m/s × 0.1 rad/s about gravity = 0.2 g sideways.
    const yaw = scale(G0, 0.1);
    let state = initialLiftState();
    const accel = minJerkLift(scale(TOWARD, 0.2), 3.1, 0.8);
    let found: Lift | null = null;
    for (let s = 1; s <= 6; s++) {
      const imu: ImuSample[] = Array.from({ length: 25 }, (_, k) => {
        const t = s - 1 + (k + 1) * 0.04;
        return { t: T0 + Math.round(t * 1000), ua: scale(accel(t), -1), g: G0, w: yaw };
      });
      const r = liftSecond(imu, { dvG: null, speed: 20, f: null }, state);
      state = r.state;
      found = r.lift ?? found;
    }
    expect(found).toBeNull(); // horizontal only, so nothing is left
  });
});

describe('resets', () => {
  test(`a gap longer than IMU_MAX_DT_S (${IMU_MAX_DT_S} s) inside a move resets the stage: no move`, () => {
    const found = run({ seconds: 6, accel: minJerkLift(scale(TOWARD, 0.2), 3.1, 0.8), drop: (t) => t > 3.4 && t < 3.6 });
    expect(found).toEqual([]);
  });

  test('a gap starts the ring over', () => {
    const imu = (from: number): ImuSample[] =>
      Array.from({ length: 25 }, (_, k) => ({ t: from + k * 40, ua: [0, 0, 0], g: G0, w: [0, 0, 0] }));
    const a = liftSecond(imu(T0), NO_CAR, initialLiftState());
    expect(a.state.ring).toHaveLength(25);
    const b = liftSecond(imu(T0 + 1000 + 500), NO_CAR, a.state);
    expect(b.state.ring).toHaveLength(25);
    expect(b.state.count).toBe(25);
  });

  test('an IMU-absent second clears the stage, and its row carries no lift keys', () => {
    let state = initialExtractState();
    const phone = { locked: true, screenOn: false, appForeground: true };
    const imu = (s: number): ImuSample[] =>
      Array.from({ length: 25 }, (_, k) => ({ t: T0 + (s - 1) * 1000 + (k + 1) * 40, ua: [0, 0, 0], g: G0, w: [0, 0, 0] }));
    state = extractSecond(imu(1), null, phone, T0 + 1000, state).state;
    expect(state.lift.ring.length).toBeGreaterThan(0);
    const out = extractSecond(imu(2).slice(0, 5), null, phone, T0 + 2000, state);
    expect(out.state.lift).toEqual(initialLiftState());
    expect('lx' in out.row).toBe(false);
  });
});

test('kinematic acceleration is read with CoreMotion\'s sign (a = g + ua): an upward reach reads up', () => {
  const found = run({ seconds: 6, accel: minJerkLift(scale(UP, 0.2), 3.1, 0.8) });
  expect(found).toHaveLength(1);
  expect(found[0]!.lift.up).toBeGreaterThan(0.17);
  expect(G_MPS2).toBeCloseTo(9.80665, 5);
});
