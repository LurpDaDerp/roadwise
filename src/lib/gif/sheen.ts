/**
 * An animated GIF of a still image with a shine passing over it, made in JavaScript: the image is
 * decoded once, and each frame lays a diagonal band (and an optional soft glint) over it in pixels,
 * touching only the pixels the band and the glint cover.
 *
 * - **Palette:** 255 colours (`gifenc`'s quantizer) built from the image and a few of the frames,
 *   index 255 kept for transparency. Each pixel takes its exact nearest palette colour at full
 *   8-bit precision (a `Map` caches each colour's answer); no dithering, so frames never shimmer.
 * - **Frames:** the first is whole; each after it carries only the pixels that changed, the rest
 *   transparent, drawn over the frame before (disposal 1). Pixels under half opaque (rounded
 *   corners) are transparent throughout. It loops forever.
 * - **Time:** it yields to the JS thread (`setTimeout(0)`) between frames and between the steps
 *   before them (the palette's samples, each sampled frame, the quantizer, and each band of
 *   `ROWS_PER_STEP` rows as the image takes its colours), so a spinner and touches stay live. At
 *   each yield it throws once past `deadline` or when `cancelled()` says so.
 */
import { GIFEncoder, quantize, type Palette } from 'gifenc';

import type { RgbaImage } from './png';

export type Rgb = readonly [number, number, number];

/** A diagonal band: a strip turned `angleDeg` clockwise from upright, with a soft profile across it. */
export type BandSpec = {
  angleDeg: number;
  /** Across the band (0 one edge, 1 the other): where its stops sit… */
  locations: readonly number[];
  /** …and each stop's strength, a share of the frame's `strength`. */
  profile: readonly number[];
  /** Its width across, px. */
  width: number;
  color: Rgb;
};

/** A soft ellipse along the band's lean, its strength falling from its centre out (`profile`: [radius, strength] pairs). */
export type GlintSpec = {
  /** Its centre, px. */
  x: number;
  y: number;
  /** Across and along, px (before `scaleY`). */
  width: number;
  length: number;
  angleDeg: number;
  color: Rgb;
  profile: readonly (readonly [number, number])[];
};

export type SheenFrame = {
  /** The band's centre line at mid-height (px across) and its peak strength (0..1); null: no band. */
  band: { centreX: number; strength: number } | null;
  /** The glint's strength (0..1) and its stretch along its length; null: no glint. */
  glint: { opacity: number; scaleY: number } | null;
  /** How long the frame shows, ms (GIF keeps hundredths). */
  delay: number;
};

export type SheenSpec = {
  band: BandSpec;
  glint: GlintSpec | null;
  frames: readonly SheenFrame[];
  /**
   * How much of the shine each pixel takes, 0..255 (255: all of it). Text and drawings that sit
   * over the shine on screen take little or none. Absent: every pixel takes all of it.
   */
  take?: Uint8Array;
};

export type SheenOptions = {
  /** Epoch ms past which it gives up (throws). */
  deadline?: number;
  /** Gives up (throws) once this answers true. */
  cancelled?: () => boolean;
  now?: () => number;
  /** Lets the JS thread run between frames. */
  pause?: () => Promise<void>;
};

/** The transparent index. */
const CLEAR = 255;
/** Pixels at least this opaque are drawn; the rest are transparent. */
const OPAQUE_MIN = 128;
/** Steps in a profile table. */
export const PROFILE_STEPS = 1024;
const LUT = PROFILE_STEPS;

const RAD = Math.PI / 180;
const yieldNow = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** Rows of pixels worked through between yields. */
export const ROWS_PER_STEP = 60;

/**
 * The yield between steps of work (`opts.pause`, `setTimeout(0)` by default). It throws instead
 * once past `opts.deadline` or once `opts.cancelled()` says so.
 */
export function stepper(opts: SheenOptions): () => Promise<void> {
  const now = opts.now ?? Date.now;
  const pause = opts.pause ?? yieldNow;
  return async () => {
    if (opts.cancelled?.()) throw new Error('cancelled');
    if (opts.deadline !== undefined && now() > opts.deadline) throw new Error('out of time');
    await pause();
  };
}

/** A piecewise-linear profile over 0..1 as a table of `PROFILE_STEPS + 1` entries (read at `(u * PROFILE_STEPS + 0.5) | 0`). */
export function profileTable(locations: readonly number[], profile: readonly number[]): Float32Array {
  const t = new Float32Array(LUT + 1);
  for (let k = 0; k <= LUT; k++) {
    const u = k / LUT;
    let v = 0;
    for (let i = 1; i < locations.length; i++) {
      if (u <= locations[i]!) {
        const a = locations[i - 1]!;
        const span = locations[i]! - a;
        const f = span > 0 ? (u - a) / span : 1;
        v = profile[i - 1]! + (profile[i]! - profile[i - 1]!) * Math.min(1, Math.max(0, f));
        break;
      }
    }
    t[k] = v;
  }
  return t;
}

type Box = { x0: number; y0: number; x1: number; y1: number };
const EMPTY: Box = { x0: 0, y0: 0, x1: -1, y1: -1 };
const union = (a: Box, b: Box): Box =>
  a.x1 < a.x0 ? b : b.x1 < b.x0 ? a : { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };

/**
 * Lays one frame's shine over `base` (RGB) into `work` (RGB, a copy of `base` coming in) and calls
 * `touch(i)` for each pixel it covered (a pixel the band and the glint both cover, twice). Answers
 * the box it covered.
 */
function paint(
  spec: SheenSpec,
  bandLut: Float32Array,
  glintLut: Float32Array | null,
  frame: SheenFrame,
  width: number,
  height: number,
  opaque: Uint8Array,
  work: Uint8Array,
  touch: (i: number) => void
): Box {
  let box = EMPTY;
  const take = spec.take;
  const b = frame.band;
  if (b && b.strength > 0) {
    const { angleDeg, width: bw, color } = spec.band;
    const tan = Math.tan(angleDeg * RAD);
    const cos = Math.cos(angleDeg * RAD);
    const halfX = bw / (2 * cos);
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      // The band's centre on this row (pixel centres), and how far either side it reaches.
      const cx = b.centreX + (height / 2 - (y + 0.5)) * tan;
      const x0 = Math.max(0, Math.ceil(cx - halfX - 0.5));
      const x1 = Math.min(width - 1, Math.floor(cx + halfX - 0.5));
      if (x1 < x0) continue;
      if (x0 < minX) minX = x0;
      if (x1 > maxX) maxX = x1;
      if (y < minY) minY = y;
      maxY = y;
      for (let x = x0; x <= x1; x++) {
        const i = y * width + x;
        if (!opaque[i]) continue;
        const u = 0.5 + ((x + 0.5 - cx) * cos) / bw;
        if (u <= 0 || u >= 1) continue;
        let a = bandLut[(u * LUT + 0.5) | 0]! * b.strength;
        if (take) a = (a * take[i]!) / 255;
        if (a <= 0) continue;
        const o = i * 3;
        work[o] = work[o]! + (color[0] - work[o]!) * a + 0.5;
        work[o + 1] = work[o + 1]! + (color[1] - work[o + 1]!) * a + 0.5;
        work[o + 2] = work[o + 2]! + (color[2] - work[o + 2]!) * a + 0.5;
        touch(i);
      }
    }
    if (maxX >= 0) box = union(box, { x0: minX, y0: minY, x1: maxX, y1: maxY });
  }
  const g = spec.glint;
  const gf = frame.glint;
  if (g && glintLut && gf && gf.opacity > 0 && gf.scaleY > 0) {
    const cos = Math.cos(g.angleDeg * RAD);
    const sin = Math.sin(g.angleDeg * RAD);
    const rx = g.width / 2;
    const ry = (g.length / 2) * gf.scaleY;
    const reach = Math.max(rx, ry);
    const x0 = Math.max(0, Math.floor(g.x - reach));
    const x1 = Math.min(width - 1, Math.ceil(g.x + reach));
    const y0 = Math.max(0, Math.floor(g.y - reach));
    const y1 = Math.min(height - 1, Math.ceil(g.y + reach));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * width + x;
        if (!opaque[i]) continue;
        // Back into the ellipse's own frame: undo the clockwise turn.
        const dx = x + 0.5 - g.x;
        const dy = y + 0.5 - g.y;
        const lx = (dx * cos + dy * sin) / rx;
        const ly = (-dx * sin + dy * cos) / ry;
        const r = Math.sqrt(lx * lx + ly * ly);
        if (r >= 1) continue;
        let a = glintLut[(r * LUT + 0.5) | 0]! * gf.opacity;
        if (take) a = (a * take[i]!) / 255;
        if (a <= 0) continue;
        const o = i * 3;
        work[o] = work[o]! + (g.color[0] - work[o]!) * a + 0.5;
        work[o + 1] = work[o + 1]! + (g.color[1] - work[o + 1]!) * a + 0.5;
        work[o + 2] = work[o + 2]! + (g.color[2] - work[o + 2]!) * a + 0.5;
        touch(i);
      }
    }
    if (x1 >= x0 && y1 >= y0) box = union(box, { x0, y0, x1, y1 });
  }
  return box;
}

/** The palette's nearest colour to each RGB, exactly, remembered per colour. */
export function nearestFinder(palette: Palette, size: number = palette.length): (r: number, g: number, b: number) => number {
  const n = Math.min(size, CLEAR);
  const pr = new Int32Array(n);
  const pg = new Int32Array(n);
  const pb = new Int32Array(n);
  for (let j = 0; j < n; j++) {
    pr[j] = palette[j]![0]!;
    pg[j] = palette[j]![1]!;
    pb[j] = palette[j]![2]!;
  }
  const cache = new Map<number, number>();
  return (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    let k = cache.get(key);
    if (k !== undefined) return k;
    // Weighted squared distance (the eye is most sensitive to green, least to red here).
    let best = Infinity;
    k = 0;
    for (let j = 0; j < n; j++) {
      const dr = pr[j]! - r;
      const dg = pg[j]! - g;
      const db = pb[j]! - b;
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < best) {
        best = d;
        k = j;
        if (d === 0) break;
      }
    }
    cache.set(key, k);
    return k;
  };
}

/** A growing RGBA sample buffer for the quantizer (alpha always 255). */
class Samples {
  private buf: Uint8Array;
  private n = 0;
  constructor(capacity: number) {
    this.buf = new Uint8Array(Math.max(16, capacity * 4));
  }
  push(r: number, g: number, b: number) {
    if (this.n + 4 > this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.n] = r;
    this.buf[this.n + 1] = g;
    this.buf[this.n + 2] = b;
    this.buf[this.n + 3] = 255;
    this.n += 4;
  }
  get length() {
    return this.n / 4;
  }
  /** A fresh copy (the quantizer reads it through a `Uint32Array` from offset 0). */
  bytes(): Uint8Array {
    return this.buf.slice(0, this.n);
  }
}

/** The frames whose colours go into the palette with the image's own: the first, the strongest glint and three across the pass. */
function paletteFrames(frames: readonly SheenFrame[]): SheenFrame[] {
  const out = new Set<SheenFrame>();
  if (frames[0]) out.add(frames[0]);
  const banded = frames.filter((f) => f.band && f.band.strength > 0);
  for (const at of [0.35, 0.5, 0.65]) {
    const f = banded[Math.round(at * (banded.length - 1))];
    if (f) out.add(f);
  }
  let glint: SheenFrame | null = null;
  for (const f of frames) if (f.glint && (!glint || f.glint.opacity > glint.glint!.opacity)) glint = f;
  if (glint) out.add(glint);
  return [...out];
}

/** Encodes `img` with `spec`'s shine passing over it as a looping GIF. */
export async function encodeSheenGif(img: RgbaImage, spec: SheenSpec, opts: SheenOptions = {}): Promise<Uint8Array> {
  const { width, height, data } = img;
  const n = width * height;
  if (n <= 0 || data.length < n * 4) throw new Error('no image');
  if (spec.frames.length === 0) throw new Error('no frames');
  const step = stepper(opts);

  const base = new Uint8Array(n * 3);
  const opaque = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    base[i * 3] = data[i * 4]!;
    base[i * 3 + 1] = data[i * 4 + 1]!;
    base[i * 3 + 2] = data[i * 4 + 2]!;
    opaque[i] = data[i * 4 + 3]! >= OPAQUE_MIN ? 1 : 0;
  }
  const bandLut = profileTable(spec.band.locations, spec.band.profile);
  const glintLut = spec.glint
    ? profileTable(
        spec.glint.profile.map((p) => p[0]),
        spec.glint.profile.map((p) => p[1])
      )
    : null;
  const work = new Uint8Array(n * 3);

  // The palette: every other pixel of the image, and every third the shine covers in a few frames.
  const samples = new Samples(n / 2 + n / 2);
  for (let i = 0; i < n; i += 2) if (opaque[i]) samples.push(base[i * 3]!, base[i * 3 + 1]!, base[i * 3 + 2]!);
  await step();
  for (const f of paletteFrames(spec.frames)) {
    work.set(base);
    let k = 0;
    paint(spec, bandLut, glintLut, f, width, height, opaque, work, (i) => {
      if (k++ % 3 === 0) samples.push(work[i * 3]!, work[i * 3 + 1]!, work[i * 3 + 2]!);
    });
    await step();
  }
  if (samples.length === 0) samples.push(0, 0, 0);
  const found = quantize(samples.bytes(), CLEAR, { format: 'rgb565' }).map((c) => [c[0]!, c[1]!, c[2]!]);
  const size = Math.min(found.length, CLEAR);
  const palette: Palette = found.slice(0, size);
  while (palette.length < 256) palette.push([0, 0, 0]);
  const near = nearestFinder(palette, size);
  await step();

  const baseIdx = new Uint8Array(n);
  for (let y = 0; y < height; y += ROWS_PER_STEP) {
    const end = Math.min(height, y + ROWS_PER_STEP) * width;
    for (let i = y * width; i < end; i++) baseIdx[i] = opaque[i] ? near(base[i * 3]!, base[i * 3 + 1]!, base[i * 3 + 2]!) : CLEAR;
    await step();
  }

  const gif = GIFEncoder();
  let prev = new Uint8Array(n);
  let cur = new Uint8Array(n);
  const out = new Uint8Array(n);
  let prevBox = EMPTY;
  for (let f = 0; f < spec.frames.length; f++) {
    const frame = spec.frames[f]!;
    work.set(base);
    cur.set(baseIdx);
    const curRef = cur;
    const box = paint(spec, bandLut, glintLut, frame, width, height, opaque, work, (i) => {
      curRef[i] = near(work[i * 3]!, work[i * 3 + 1]!, work[i * 3 + 2]!);
    });
    if (f === 0) {
      gif.writeFrame(cur, width, height, { palette, delay: frame.delay, transparent: true, transparentIndex: CLEAR, dispose: 1, repeat: 0 });
    } else {
      // Only what changed since the last frame: there, or where the last frame's shine was.
      out.fill(CLEAR);
      const d = union(box, prevBox);
      for (let y = d.y0; y <= d.y1; y++) {
        const row = y * width;
        for (let x = d.x0; x <= d.x1; x++) {
          const i = row + x;
          if (cur[i] !== prev[i]) out[i] = cur[i]!;
        }
      }
      gif.writeFrame(out, width, height, { delay: frame.delay, transparent: true, transparentIndex: CLEAR, dispose: 1 });
    }
    prevBox = box;
    const t = prev;
    prev = cur;
    cur = t;
    await step();
  }
  gif.finish();
  return gif.bytes();
}
