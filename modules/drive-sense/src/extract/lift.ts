// Phone lifts: a quick, straight move of the phone (off a mount toward the face, out of a cup holder
// or a pocket), told by how far it moved, not by how far it turned (README §7 "Per second", step
// 10). The tilt alone misses a phone lifted off a mount and read at nearly the mount's angle; this
// stage reports the move itself, and the JS pickup rules fuse it with the tilt.
//
// Per sample: a high-pass of the user acceleration (a baseline followed on quiet samples only)
// opens a run when the deviation clears an adaptive threshold after LIFT_BRACKET_N quiet samples,
// and closes it after LIFT_BRACKET_N quiet samples again. A closed run is integrated over
// [pre-bracket, post-bracket] in the device frame at its start, with gravity frozen at the
// pre-bracket's mean and the frame carried by the gyroscope (so no gravity estimate can absorb part
// of the move), the car's acceleration and the sensor bias interpolated out between the brackets,
// and both brackets at zero velocity. Only a plausible move (time, distance, peak speed,
// straightness, no impact, no speed left over) reaches the row, after the car's own acceleration
// is projected out of it.
//
// This is the reference the Swift and Kotlin ports follow line for line; the golden vectors pin it.
// Durations are differences of epoch ms divided by 1000, exact on every platform, so they are not
// probed; every comparison of a computed double with a threshold is.
import {
  G_MPS2,
  IMU_MAX_DT_S,
  IMU_RATE_HZ,
  LIFT_ACTIVE_G,
  LIFT_BASE_TAU_S,
  LIFT_BRACKET_N,
  LIFT_CAR_G,
  LIFT_COMMON_G,
  LIFT_END_RATIO,
  LIFT_IMPACT_G,
  LIFT_INERTIA_DEG,
  LIFT_MAX_M,
  LIFT_MAX_S,
  LIFT_MIN_M,
  LIFT_MIN_PEAK_MPS,
  LIFT_MIN_S,
  LIFT_MIN_STRAIGHT,
  LIFT_NOISE_K,
  LIFT_RING_S,
  LIFT_SIGMA_TAU_S,
  LIFT_SMOOTH_N,
  LIFT_VEND_MPS,
  LIFT_VEND_RATIO,
} from './constants';
import { probe } from './probe';
import type { ImuSample, LiftRun, LiftSample, LiftState } from './types';
import { add, angle, cross, dot, isZero, norm, normalize, reject, scale, sub, ZERO, type Vec3 } from './vec';

/** Samples the ring keeps: ceil(LIFT_RING_S × IMU_RATE_HZ) = 63. */
export const LIFT_RING_N = Math.ceil(LIFT_RING_S * IMU_RATE_HZ);

/** One move, as the row carries it (`lx`…`lq`). */
export interface Lift {
  /** net distance, m, device frame at the move's start (after the car's part is projected out) */
  d: Vec3;
  /** its up part, m (positive up) */
  up: number;
  /** active time, s */
  durS: number;
  /** peak speed, m/s */
  peak: number;
  /** straightness, net distance over path length */
  straight: number;
}

/** What the second knows about the car, for the inertia rule. */
export interface LiftContext {
  /** this second's signed ΔvGNSS/Δt in g, or null */
  dvG: number | null;
  /** this second's GNSS speed (m/s) when the fix is valid and the speed known, else −1 */
  speed: number;
  /** the learned forward axis when the frame was aligned before this second, else null */
  f: Vec3 | null;
}

export const initialLiftState = (): LiftState => ({
  lastT: null,
  count: 0,
  ring: [],
  base: null,
  sigma: 0,
  devTail: [],
  quietN: 0,
  loudT: null,
  run: null,
});

type Mat3 = readonly [Vec3, Vec3, Vec3];
const IDENTITY: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const mulMV = (m: Mat3, v: Vec3): Vec3 => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
function mulMM(a: Mat3, b: Mat3): Mat3 {
  const c0: Vec3 = [b[0][0], b[1][0], b[2][0]];
  const c1: Vec3 = [b[0][1], b[1][1], b[2][1]];
  const c2: Vec3 = [b[0][2], b[1][2], b[2][2]];
  return [
    [dot(a[0], c0), dot(a[0], c1), dot(a[0], c2)],
    [dot(a[1], c0), dot(a[1], c1), dot(a[1], c2)],
    [dot(a[2], c0), dot(a[2], c1), dot(a[2], c2)],
  ];
}

/** The rotation by the vector `phi` (axis × angle, rad), Rodrigues: I + sin θ K + (1 − cos θ) K². */
function expRot(phi: Vec3): Mat3 {
  const th = norm(phi);
  if (th === 0) return IDENTITY;
  const x = phi[0] / th;
  const y = phi[1] / th;
  const z = phi[2] / th;
  const s = Math.sin(th);
  const c = 1 - Math.cos(th);
  return [
    [1 + c * (x * x - 1), -s * z + c * x * y, s * y + c * x * z],
    [s * z + c * x * y, 1 + c * (y * y - 1), -s * x + c * y * z],
    [-s * y + c * x * z, s * x + c * y * z, 1 + c * (z * z - 1)],
  ];
}

function mean(vs: readonly Vec3[], from: number, to: number): Vec3 {
  let sum: Vec3 = ZERO;
  for (let j = from; j < to; j++) sum = add(sum, vs[j]!);
  return scale(sum, 1 / (to - from));
}

/** A fresh start that keeps the ring and σ: the baseline jumps to `ua` and a new pre-bracket is needed. */
function reseed(st: LiftState, ua: Vec3): void {
  st.base = ua;
  st.devTail = [];
  st.quietN = 0;
  st.loudT = null;
  st.run = null;
}

/** Integrates a closed run and applies the guards; null when it is no plausible move. */
function evaluate(st: LiftState, run: LiftRun, ctx: LiftContext): Lift | null {
  const iPre = run.startSeq - (st.count - st.ring.length) - LIFT_BRACKET_N;
  if (iPre < 0) return null;
  const w = st.ring.slice(iPre);
  const m = w.length;
  const s0 = LIFT_BRACKET_N;
  const p0 = m - LIFT_BRACKET_N;
  const durS = (w[p0]!.t - w[s0]!.t) / 1000;
  if (durS < LIFT_MIN_S || durS > LIFT_MAX_S) return null;
  probe('LIFT_IMPACT_G', run.impact, LIFT_IMPACT_G);
  if (run.impact > LIFT_IMPACT_G) return null;

  // 1. Start frame: gravity frozen at the pre-bracket's mean, the frame carried by the gyroscope.
  let gSum: Vec3 = ZERO;
  for (let j = 0; j < s0; j++) gSum = add(gSum, w[j]!.g);
  const g0 = normalize(gSum);
  let rot: Mat3 = IDENTITY;
  const k: Vec3[] = [];
  for (let j = 0; j < m; j++) {
    const sj = w[j]!;
    if (j > 0) rot = mulMM(rot, expRot(scale(sj.w, sj.dt)));
    // 2. Kinematic acceleration, m/s² (ua is its negative in g: a = g + ua).
    k.push(scale(sub(mulMV(rot, sj.a), g0), -G_MPS2));
  }

  // 3. The car and the bias: the line from the pre-bracket's mean to the post-bracket's comes out.
  const pre = mean(k, 0, s0);
  const post = mean(k, p0, m);
  const tS = w[s0]!.t;
  const tE = w[p0]!.t;
  const kc: Vec3[] = k.map((v, j) => {
    if (j < s0) return sub(v, pre);
    if (j >= p0) return sub(v, post);
    return sub(v, add(pre, scale(sub(post, pre), (w[j]!.t - tS) / (tE - tS))));
  });

  // 4. Velocity from rest at the pre-bracket's start (trapezoids).
  const v: Vec3[] = [ZERO];
  let peakRaw = 0;
  for (let j = 1; j < m; j++) {
    const vj = add(v[j - 1]!, scale(add(kc[j - 1]!, kc[j]!), w[j]!.dt / 2));
    v.push(vj);
    peakRaw = Math.max(peakRaw, norm(vj));
  }

  // 5. A real move ends at rest; a car's speed change wholly inside the window does not.
  const vEnd = mean(v, p0, m);
  const vLimit = Math.max(LIFT_VEND_MPS, LIFT_VEND_RATIO * peakRaw);
  probe('LIFT_VEND', norm(vEnd), vLimit);
  if (norm(vEnd) > vLimit) return null;

  // 6. Zero velocity in both brackets; the ramp to vEnd across the run comes out.
  const tA = w[s0 - 1]!.t;
  const vz: Vec3[] = v.map((x, j) =>
    j < s0 || j >= p0 ? ZERO : sub(x, scale(vEnd, (w[j]!.t - tA) / (tE - tA)))
  );

  // 7. Distance, path and peak speed.
  let d: Vec3 = ZERO;
  let path = 0;
  let peak = 0;
  for (let j = 1; j < m; j++) {
    const h = w[j]!.dt / 2;
    d = add(d, scale(add(vz[j - 1]!, vz[j]!), h));
    path += (norm(vz[j - 1]!) + norm(vz[j]!)) * h;
    peak = Math.max(peak, norm(vz[j]!));
  }
  const dist = norm(d);
  probe('LIFT_MIN_M', dist, LIFT_MIN_M);
  probe('LIFT_MAX_M', dist, LIFT_MAX_M);
  if (dist < LIFT_MIN_M || dist > LIFT_MAX_M) return null;
  probe('LIFT_MIN_PEAK_MPS', peak, LIFT_MIN_PEAK_MPS);
  if (peak < LIFT_MIN_PEAK_MPS) return null;
  const straight = dist / path;
  probe('LIFT_MIN_STRAIGHT', straight, LIFT_MIN_STRAIGHT);
  if (straight < LIFT_MIN_STRAIGHT) return null;

  // The car's part. (a) A horizontal step in its acceleration between the brackets.
  const dc = scale(reject(sub(post, pre), g0), 1 / G_MPS2);
  probe('LIFT_COMMON_G', norm(dc), LIFT_COMMON_G);
  if (norm(dc) >= LIFT_COMMON_G) {
    const u = normalize(dc);
    d = sub(d, scale(u, dot(d, u)));
  }

  // (b) The inertia rule: the car accelerating hard (GNSS, the car frame, or speed × yaw rate).
  const f = ctx.f === null ? ZERO : normalize(reject(ctx.f, g0));
  const aligned = !isZero(f);
  const l = aligned ? normalize(cross(f, g0)) : ZERO;
  let lonHard = false;
  let latHard = false;
  if (ctx.dvG !== null) {
    probe('LIFT_CAR_G', Math.abs(ctx.dvG), LIFT_CAR_G);
    if (Math.abs(ctx.dvG) >= LIFT_CAR_G) lonHard = true;
  }
  if (ctx.speed >= 0) {
    let wSum: Vec3 = ZERO;
    for (let j = 0; j < s0; j++) wSum = add(wSum, w[j]!.w);
    const centripetal = (ctx.speed * Math.abs(dot(scale(wSum, 1 / s0), g0))) / G_MPS2;
    probe('LIFT_CAR_G', centripetal, LIFT_CAR_G);
    if (centripetal >= LIFT_CAR_G) latHard = true;
  }
  if (aligned) {
    const lon = Math.max(Math.abs(dot(pre, f)), Math.abs(dot(post, f))) / G_MPS2;
    const lat = Math.max(Math.abs(dot(pre, l)), Math.abs(dot(post, l))) / G_MPS2;
    probe('LIFT_CAR_G', lon, LIFT_CAR_G);
    probe('LIFT_CAR_G', lat, LIFT_CAR_G);
    if (lon >= LIFT_CAR_G) lonHard = true;
    if (lat >= LIFT_CAR_G) latHard = true;
  }
  if (lonHard || latHard) {
    const vert = scale(g0, dot(d, g0));
    let horiz = aligned ? sub(d, vert) : ZERO;
    const axes: Vec3[] = [];
    if (aligned && lonHard) axes.push(f);
    if (aligned && latHard) axes.push(l);
    for (const axis of axes) {
      const a = angle(horiz, axis);
      const off = (Math.min(a, Math.PI - a) * 180) / Math.PI;
      probe('LIFT_INERTIA_DEG', off, LIFT_INERTIA_DEG);
      if (off <= LIFT_INERTIA_DEG) horiz = ZERO;
    }
    d = add(vert, horiz);
  }

  const left = norm(d);
  probe('LIFT_MIN_M', left, LIFT_MIN_M);
  if (left < LIFT_MIN_M) return null;
  return { d, up: -dot(d, g0), durS, peak, straight };
}

/** One sample through the stage (mutating the working copy `st`); a move when one closed on it. */
function step(st: LiftState, s: ImuSample, ctx: LiftContext): Lift | null {
  // A gap (or time going backwards) resets the stage.
  const last = st.lastT;
  const gap = last === null || s.t <= last || (s.t - last) / 1000 > IMU_MAX_DT_S;
  if (gap) Object.assign(st, initialLiftState());
  const dt = gap ? 0 : (s.t - (last as number)) / 1000;
  st.lastT = s.t;
  const base = st.base ?? s.ua;
  st.base = base;
  const dv = sub(s.ua, base);
  const tail = [...st.devTail, dv];
  let sm: Vec3 = ZERO;
  for (const x of tail) sm = add(sm, x);
  const dev = norm(scale(sm, 1 / tail.length));
  st.devTail = tail.slice(-(LIFT_SMOOTH_N - 1));
  const raw = norm(dv);
  const sample: LiftSample = { t: s.t, dt, a: add(s.g, s.ua), g: s.g, w: s.w, dev };
  st.ring = [...st.ring, sample];
  if (st.ring.length > LIFT_RING_N) st.ring = st.ring.slice(1);
  st.count += 1;

  const run = st.run;
  if (run === null) {
    const thr = Math.max(LIFT_ACTIVE_G, LIFT_NOISE_K * st.sigma);
    probe('LIFT_ACTIVE_G', dev, thr);
    if (dev > thr) {
      if (st.quietN >= LIFT_BRACKET_N) {
        // The move began before it cleared the threshold: the run reaches back over the samples at
        // or above the end line, as long as LIFT_BRACKET_N quiet ones stay before it.
        const endThr = LIFT_END_RATIO * thr;
        let back = 0;
        const n = st.ring.length;
        while (back < st.quietN - LIFT_BRACKET_N && back < n - 1) {
          const prev = st.ring[n - 2 - back]!;
          probe('LIFT_END_RATIO', prev.dev, endThr);
          if (prev.dev < endThr) break;
          back += 1;
        }
        const first = st.ring[n - 1 - back]!;
        st.run = { startSeq: st.count - 1 - back, startT: first.t, thr, quiet: 0, impact: raw };
        st.loudT = null;
        return null;
      }
      st.quietN = 0;
      st.loudT = st.loudT ?? s.t;
      // Loud for longer than any move (a rough stretch, a step in the bias): follow it.
      if ((s.t - st.loudT) / 1000 > LIFT_MAX_S) reseed(st, s.ua);
      return null;
    }
    st.quietN += 1;
    st.loudT = null;
    st.base = add(base, scale(sub(s.ua, base), dt / (LIFT_BASE_TAU_S + dt)));
    st.sigma += (dev - st.sigma) * (dt / (LIFT_SIGMA_TAU_S + dt));
    return null;
  }

  const next: LiftRun = { ...run, impact: Math.max(run.impact, raw) };
  const endThr = LIFT_END_RATIO * run.thr;
  probe('LIFT_END_RATIO', dev, endThr);
  next.quiet = dev < endThr ? run.quiet + 1 : 0;
  if (next.quiet >= LIFT_BRACKET_N) {
    st.run = null;
    st.quietN = LIFT_BRACKET_N;
    return evaluate(st, next, ctx);
  }
  st.run = next;
  // Too long for a move (a sustained brake, a long turn, a slow arm), or its start left the ring.
  const tooLong = next.quiet === 0 && (s.t - next.startT) / 1000 > LIFT_MAX_S;
  if (tooLong || next.startSeq - LIFT_BRACKET_N < st.count - st.ring.length) reseed(st, s.ua);
  return null;
}

/**
 * The second's samples through the stage. Returns the move with the largest distance that closed in
 * this second (its post-bracket completed here), or null, and the carried state.
 */
export function liftSecond(
  imu: readonly ImuSample[],
  ctx: LiftContext,
  state: LiftState
): { lift: Lift | null; state: LiftState } {
  const st: LiftState = { ...state, ring: [...state.ring], devTail: [...state.devTail] };
  let best: Lift | null = null;
  for (const s of imu) {
    const found = step(st, s, ctx);
    if (found !== null && (best === null || norm(found.d) > norm(best.d))) best = found;
  }
  return { lift: best, state: st };
}
