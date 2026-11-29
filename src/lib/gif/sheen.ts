/**
 * An animated GIF of a still image with light moving over it, made in JavaScript: the image is
 * decoded once, and each frame lays one or more diagonal strips of light over it in pixels.
 *
 * - **Palette:** 255 colours (`gifenc`'s quantizer) built from the image and a few of the frames,
 *   index 255 kept for transparency. A pixel the light doesn't reach keeps its exact nearest
 *   palette colour; a lit pixel takes the nearest colour to its own palette colour mixed toward
 *   the light at its strength (in 1/255 steps), looked up once per pair and kept in a table. No
 *   dithering, so frames never shimmer.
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

/** A diagonal strip of light: turned `angleDeg` clockwise from upright, with a soft profile across it. */
export type LayerSpec = {
  angleDeg: number;
  /** Across the strip (0 one edge, 1 the other): where its stops sit… */
  locations: readonly number[];
  /** …and each stop's strength, a share of the frame's `strength` for it. */
  profile: readonly number[];
  /** Its width across, px. */
  width: number;
};

export type SheenFrame = {
  /** Per layer (in `SheenSpec.layers`' order): the centre lines of its copies at mid-height (px across), and its peak strength (0..1). */
  layers: readonly { centres: readonly number[]; strength: number }[];
  /** How long the frame shows, ms (GIF keeps hundredths). */
  delay: number;
};

export type SheenSpec = {
  layers: readonly LayerSpec[];
  /** The light's colour, every layer alike. */
  color: Rgb;
  frames: readonly SheenFrame[];
  /**
   * How much of the light each pixel takes, 0..255 (255: all of it). Text and drawings that sit
   * over the light on screen take little or none. Absent: every pixel takes all of it.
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
/** Steps of the light's strength a lit pixel is mixed at. */
const LEVELS = 255;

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
 * Works out one frame's light: for each opaque pixel it reaches, `lit(i, level)` with its strength
 * in 1/`LEVELS` steps (1 and up; the layers combined as light over light, then scaled by `take`).
 * Answers the box it reached. `row` is scratch, one entry per column.
 */
function light(
  spec: SheenSpec,
  luts: readonly Float32Array[],
  frame: SheenFrame,
  width: number,
  height: number,
  opaque: Uint8Array,
  row: Float32Array,
  lit: (i: number, level: number) => void
): Box {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  const take = spec.take;
  const geo = spec.layers.map((l) => ({ tan: Math.tan(l.angleDeg * RAD), cos: Math.cos(l.angleDeg * RAD), halfX: l.width / (2 * Math.cos(l.angleDeg * RAD)), w: l.width }));
  // Each strip copy's centre on a row (pixel centres) and how far either side it reaches, in columns.
  const span = (g: (typeof geo)[number], centre: number, y: number): [number, number, number] => {
    const cx = centre + (height / 2 - (y + 0.5)) * g.tan;
    return [cx, Math.max(0, Math.ceil(cx - g.halfX - 0.5)), Math.min(width - 1, Math.floor(cx + g.halfX - 0.5))];
  };
  for (let y = 0; y < height; y++) {
    // The columns any strip reaches on this row, cleared first.
    let rx0 = width;
    let rx1 = -1;
    for (let li = 0; li < spec.layers.length; li++) {
      const fl = frame.layers[li];
      if (!fl || fl.strength <= 0) continue;
      for (const centre of fl.centres) {
        const [, x0, x1] = span(geo[li]!, centre, y);
        if (x1 < x0) continue;
        if (x0 < rx0) rx0 = x0;
        if (x1 > rx1) rx1 = x1;
      }
    }
    if (rx1 < rx0) continue;
    row.fill(0, rx0, rx1 + 1);
    for (let li = 0; li < spec.layers.length; li++) {
      const fl = frame.layers[li];
      if (!fl || fl.strength <= 0) continue;
      const g = geo[li]!;
      const lut = luts[li]!;
      for (const centre of fl.centres) {
        const [cx, x0, x1] = span(g, centre, y);
        for (let x = x0; x <= x1; x++) {
          const u = 0.5 + ((x + 0.5 - cx) * g.cos) / g.w;
          if (u <= 0 || u >= 1) continue;
          const a = lut[(u * LUT + 0.5) | 0]! * fl.strength;
          if (a <= 0) continue;
          const r = row[x]!;
          row[x] = r + a - r * a;
        }
      }
    }
    let any = false;
    for (let x = rx0; x <= rx1; x++) {
      const i = y * width + x;
      let a = row[x]!;
      if (a <= 0 || !opaque[i]) continue;
      if (take) a = (a * take[i]!) / 255;
      const level = (a * LEVELS + 0.5) | 0;
      if (level <= 0) continue;
      lit(i, level > LEVELS ? LEVELS : level);
      any = true;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    if (any) {
      if (y < minY) minY = y;
      maxY = y;
    }
  }
  return maxX >= 0 ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : EMPTY;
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

/** The frames whose colours go into the palette with the image's own: four spread over the loop. */
function paletteFrames(frames: readonly SheenFrame[]): SheenFrame[] {
  const out = new Set<SheenFrame>();
  for (const at of [0, 0.25, 0.5, 0.75]) {
    const f = frames[Math.floor(at * frames.length)];
    if (f) out.add(f);
  }
  return [...out];
}

/**
 * Lays light that doesn't move into `img` itself (its RGB, where opaque): `layers` at `frame`'s
 * places and strengths, in `color`, each pixel taking its share by `take`. Done once, before
 * encoding, it costs nothing per frame.
 */
export function layStill(img: RgbaImage, still: { layers: readonly LayerSpec[]; color: Rgb; frame: SheenFrame['layers']; take?: Uint8Array }): void {
  const { width, height, data } = img;
  const n = width * height;
  const opaque = new Uint8Array(n);
  for (let i = 0; i < n; i++) opaque[i] = data[i * 4 + 3]! >= OPAQUE_MIN ? 1 : 0;
  const spec: SheenSpec = { layers: still.layers, color: still.color, frames: [], take: still.take };
  const luts = still.layers.map((l) => profileTable(l.locations, l.profile));
  const [lr, lg, lb] = still.color;
  light(spec, luts, { layers: still.frame, delay: 0 }, width, height, opaque, new Float32Array(width), (i, level) => {
    const a = level / LEVELS;
    const o = i * 4;
    data[o] = (data[o]! + (lr - data[o]!) * a + 0.5) | 0;
    data[o + 1] = (data[o + 1]! + (lg - data[o + 1]!) * a + 0.5) | 0;
    data[o + 2] = (data[o + 2]! + (lb - data[o + 2]!) * a + 0.5) | 0;
  });
}

/** Encodes `img` with `spec`'s light moving over it as a looping GIF. */
export async function encodeSheenGif(img: RgbaImage, spec: SheenSpec, opts: SheenOptions = {}): Promise<Uint8Array> {
  const { width, height, data } = img;
  const n = width * height;
  if (n <= 0 || data.length < n * 4) throw new Error('no image');
  if (spec.frames.length === 0) throw new Error('no frames');
  const step = stepper(opts);
  const [lr, lg, lb] = spec.color;

  const opaque = new Uint8Array(n);
  for (let i = 0; i < n; i++) opaque[i] = data[i * 4 + 3]! >= OPAQUE_MIN ? 1 : 0;
  const luts = spec.layers.map((l) => profileTable(l.locations, l.profile));
  const row = new Float32Array(width);

  // The palette: every other pixel of the image, and every third the light reaches in a few frames.
  const samples = new Samples(n);
  for (let i = 0; i < n; i += 2) if (opaque[i]) samples.push(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
  await step();
  for (const f of paletteFrames(spec.frames)) {
    let k = 0;
    light(spec, luts, f, width, height, opaque, row, (i, level) => {
      if (k++ % 3 !== 0) return;
      const a = level / LEVELS;
      const o = i * 4;
      samples.push(
        (data[o]! + (lr - data[o]!) * a + 0.5) | 0,
        (data[o + 1]! + (lg - data[o + 1]!) * a + 0.5) | 0,
        (data[o + 2]! + (lb - data[o + 2]!) * a + 0.5) | 0
      );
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
    for (let i = y * width; i < end; i++) baseIdx[i] = opaque[i] ? near(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!) : CLEAR;
    await step();
  }

  // A lit pixel's colour: its palette colour mixed toward the light, per (palette colour, level), found once.
  const mixed = new Uint8Array(256 * (LEVELS + 1)).fill(CLEAR);
  const litIndex = (p: number, level: number): number => {
    const key = p * (LEVELS + 1) + level;
    let k = mixed[key]!;
    if (k === CLEAR) {
      const c = palette[p]!;
      const a = level / LEVELS;
      k = near((c[0]! + (lr - c[0]!) * a + 0.5) | 0, (c[1]! + (lg - c[1]!) * a + 0.5) | 0, (c[2]! + (lb - c[2]!) * a + 0.5) | 0);
      mixed[key] = k;
    }
    return k;
  };

  const gif = GIFEncoder();
  let prev = new Uint8Array(n);
  let cur = new Uint8Array(n);
  const out = new Uint8Array(n);
  let prevBox = EMPTY;
  for (let f = 0; f < spec.frames.length; f++) {
    const frame = spec.frames[f]!;
    cur.set(baseIdx);
    const curRef = cur;
    const box = light(spec, luts, frame, width, height, opaque, row, (i, level) => {
      curRef[i] = litIndex(baseIdx[i]!, level);
    });
    if (f === 0) {
      gif.writeFrame(cur, width, height, { palette, delay: frame.delay, transparent: true, transparentIndex: CLEAR, dispose: 1, repeat: 0 });
    } else {
      // Only what changed since the last frame: there, or where the last frame's light was.
      out.fill(CLEAR);
      const d = union(box, prevBox);
      for (let y = d.y0; y <= d.y1; y++) {
        const r = y * width;
        for (let x = d.x0; x <= d.x1; x++) {
          const i = r + x;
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
