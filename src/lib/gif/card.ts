/**
 * The share card as an animated GIF (merit tiers 4 and 5): the card captured once with its band and
 * glint left out (`<ShareCard shine="none">`: the ground, the ridge, the route and the text), then
 * the shine drawn over it frame by frame with the on-screen geometry and strengths
 * (`meritReveal.ts`: angle, profile, band width, core, park, glint), so the GIF moves the way the
 * preview does.
 *
 * The frames (`CARD_GIF`): the card at rest (band parked, glint resting), then one pass of the band
 * at its passing strength (the on-screen pass, sped up a little, glint flaring as the band reaches
 * it), the parked band fading back in, and the card at rest held, looping forever. The first frame
 * is the card at rest, so an app that shows only the first frame shows the same card as the PNG.
 *
 * On screen the shine sits under the text and the route, so here it fades out over any pixel that
 * isn't the card's own ground (`shineTake`).
 */
import type { MeritTier } from '@scoring';

import { meritCardStops } from '@/features/drives/merit';
import {
  CARD_SIZE,
  GLINT,
  glintFlareAt,
  GLINT_PROFILE,
  MERIT_REVEAL,
  RIDGE_BAND,
  RIDGE_LOCATIONS,
  RIDGE_PROFILE,
  SHINE_ANGLE_DEG,
  SHINE_LOCATIONS,
  SHINE_PARK,
  SHINE_PROFILE,
  shineColor,
  sweepCentreAt,
} from '@/features/drives/meritReveal';
import { parseColor } from '@/ui/sky/color';
import { tokens } from '@/ui/tokens';

import { decodePng, displayP3ToSrgb, type RgbaImage } from './png';
import { encodeSheenGif, PROFILE_STEPS, profileTable, ROWS_PER_STEP, stepper, type Rgb, type SheenFrame, type SheenOptions, type SheenSpec } from './sheen';

/** The share GIF's numbers. */
export const CARD_GIF = {
  /** Its size, px: the card's 320 × 400 pt at 1.5×. */
  width: 480,
  height: 600,
  /** Each moving frame, ms. */
  frameMs: 40,
  /** The last frame, the card at rest, ms (then it loops). */
  holdMs: 1800,
  /** Frames in the band's pass… */
  passFrames: 20,
  /** …taken from this share of the on-screen pass to this one (before it, the band is still off the card). */
  passFrom: 0.1,
  passTo: 0.95,
  /** Frames of the parked band fading back in. */
  settleFrames: 2,
  /** Larger than this, the PNG goes instead. */
  maxBytes: 1.5 * 1024 * 1024,
  /** Capture to finished GIF; past this the PNG goes instead, ms. */
  budgetMs: 5000,
} as const;

/** The tiers whose card goes out as a GIF: the two whose shine passes on screen. */
export function gifTier(tier: MeritTier | null): tier is 4 | 5 {
  return tier === 4 || tier === 5;
}

const R = tokens.motion.reward;

const rgb = (c: string): Rgb => {
  const p = parseColor(c);
  return [p.r, p.g, p.b];
};

/** Reanimated's default `withTiming` pace (in-out quad). */
const inOutQuad = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

/** The glint `ms` into the on-screen pass: hidden and small until the band nears the corner, a flare, then resting. */
function glintAt(ms: number): { opacity: number; scaleY: number } {
  // The flare starts so it peaks as the band's centre crosses the glint, as on screen (`glintFlareAt`).
  const hit = glintFlareAt(CARD_SIZE.width, CARD_SIZE.height, MERIT_REVEAL[5].shine.band * CARD_SIZE.width);
  const rise = 0.4 * R.glint;
  const fall = 0.6 * R.glint;
  if (ms < hit) return { opacity: 0, scaleY: 0.4 };
  if (ms < hit + rise) {
    const e = inOutQuad((ms - hit) / rise);
    return { opacity: GLINT.peak * e, scaleY: 0.4 + (1.15 - 0.4) * e };
  }
  if (ms < hit + rise + fall) {
    const e = inOutQuad((ms - hit - rise) / fall);
    return { opacity: GLINT.peak + (GLINT.rest - GLINT.peak) * e, scaleY: 1.15 - 0.15 * e };
  }
  return { opacity: GLINT.rest, scaleY: 1 };
}

/** The card's shine as frames for a `width` × `height` px image of it. */
export function cardSheenSpec(tier: 4 | 5, width: number, height: number): Omit<SheenSpec, 'take'> {
  const s = MERIT_REVEAL[tier].shine;
  const core = s.core.card;
  const bandWidth = s.band * width;
  const park = SHINE_PARK.card * width;
  const color = rgb(shineColor(tier, 'card'));
  const scale = width / CARD_SIZE.width;
  const glint = s.glint
    ? {
        x: GLINT.x * width,
        y: GLINT.y * height,
        width: Math.max(GLINT.min * scale, GLINT.width * width),
        length: GLINT.length * height,
        angleDeg: SHINE_ANGLE_DEG,
        color,
        profile: GLINT_PROFILE,
      }
    : null;
  const atRest: SheenFrame = { band: { centreX: park, strength: core.parked }, glint: glint ? { opacity: GLINT.rest, scaleY: 1 } : null, delay: CARD_GIF.frameMs };
  const frames: SheenFrame[] = [atRest];
  const { passFrames: P, passFrom, passTo, settleFrames: S } = CARD_GIF;
  for (let k = 0; k < P; k++) {
    const ms = (passFrom + ((passTo - passFrom) * k) / Math.max(1, P - 1)) * R.sweep;
    frames.push({ band: { centreX: sweepCentreAt(ms, width, height, bandWidth), strength: core.sweep }, glint: glint ? glintAt(ms) : null, delay: CARD_GIF.frameMs });
  }
  for (let j = 1; j <= S; j++) {
    const ms = R.sweep + (R.settle * j) / (S + 1);
    frames.push({ band: { centreX: park, strength: core.parked * inOutQuad(j / (S + 1)) }, glint: glint ? glintAt(ms) : null, delay: CARD_GIF.frameMs });
  }
  frames.push({ ...atRest, delay: CARD_GIF.holdMs });
  return {
    band: { angleDeg: SHINE_ANGLE_DEG, locations: SHINE_LOCATIONS, profile: SHINE_PROFILE, width: bandWidth, color },
    glint,
    frames,
  };
}

/** Within this far of the card's own ground (largest channel difference), a pixel takes all the shine… */
const GROUND_NEAR = 24;
/** …and from this far, none: it is text or the route, which sit over the shine on screen. */
const GROUND_FAR = 64;

/**
 * How much of the shine each pixel of a capture takes (0..255): all of it on the card's own ground
 * (its two stops along the gradient, either way a platform maps the gradient's line, with the ridge
 * over it), fading to none on text and the route.
 */
export function shineTake(tier: 4 | 5, img: RgbaImage): Uint8Array {
  const scan = shineTakeRows(tier, img);
  scan.rows(0, img.height);
  return scan.take;
}

/** `shineTake` a band of rows at a time: `rows(y0, y1)` fills rows y0 up to (not including) y1 of `take`. */
function shineTakeRows(tier: 4 | 5, img: RgbaImage): { take: Uint8Array; rows: (y0: number, y1: number) => void } {
  const { width: W, height: H, data } = img;
  const [a, b] = meritCardStops(tier).map(rgb) as [Rgb, Rgb];
  const ridge = MERIT_REVEAL[tier].shine.ridge;
  const rc = ridge ? rgb(ridge.color) : null;
  const take = new Uint8Array(W * H);
  const centreX = SHINE_PARK.card * W;
  const span = GROUND_FAR - GROUND_NEAR;
  // The ridge's strength by position across it (`shineAlphaAt`'s geometry, read from a table).
  const ridgeTable = profileTable(RIDGE_LOCATIONS, RIDGE_PROFILE);
  const ridgeW = RIDGE_BAND * W;
  const tan = Math.tan(SHINE_ANGLE_DEG * RAD);
  const cos = Math.cos(SHINE_ANGLE_DEG * RAD);
  const [a0, a1, a2] = a;
  const [d0, d1, d2] = [b[0] - a0, b[1] - a1, b[2] - a2];
  const [r0, r1, r2] = rc ?? [0, 0, 0];
  // The gradient runs from (0.1, 0) to (0.9, 1) of the card, measured in unit or in pixel space;
  // along a row, either way the position grows evenly with x.
  const k1 = 0.8 * 0.8 + 1;
  const kp = (0.8 * W) ** 2 + H * H;
  const rows = (y0: number, y1: number) => {
    for (let y = y0; y < y1; y++) {
      const py = y + 0.5;
      const rowCentre = centreX + (H / 2 - py) * tan;
      const unit0 = (py / H - 0.08) / k1;
      const unitStep = 0.8 / W / k1;
      const pixel0 = (py * H - 0.08 * W * W) / kp;
      const pixelStep = (0.8 * W) / kp;
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const px = x + 0.5;
        let ra = 0;
        if (ridge) {
          const u = 0.5 + ((px - rowCentre) * cos) / ridgeW;
          if (u > 0 && u < 1) ra = ridgeTable[(u * PROFILE_STEPS + 0.5) | 0]! * ridge.alpha;
        }
        const o = i * 4;
        // The pixel is as far from the ground as the nearer of the two (the second only matters when the first is off).
        let far = groundOff(data[o]!, data[o + 1]!, data[o + 2]!, unit0 + px * unitStep, ra, a0, a1, a2, d0, d1, d2, r0, r1, r2);
        if (far > GROUND_NEAR) far = Math.min(far, groundOff(data[o]!, data[o + 1]!, data[o + 2]!, pixel0 + px * pixelStep, ra, a0, a1, a2, d0, d1, d2, r0, r1, r2));
        take[i] = far <= GROUND_NEAR ? 255 : far >= GROUND_FAR ? 0 : Math.round((255 * (GROUND_FAR - far)) / span);
      }
    }
  };
  return { take, rows };
}

const RAD = Math.PI / 180;

/** The largest channel difference between (p0, p1, p2) and the ground `t` along a → a + d, under the ridge colour r at `ra`. */
function groundOff(
  p0: number,
  p1: number,
  p2: number,
  t: number,
  ra: number,
  a0: number,
  a1: number,
  a2: number,
  d0: number,
  d1: number,
  d2: number,
  r0: number,
  r1: number,
  r2: number
): number {
  const tt = t < 0 ? 0 : t > 1 ? 1 : t;
  const g0 = a0 + d0 * tt;
  const g1 = a1 + d1 * tt;
  const g2 = a2 + d2 * tt;
  const e0 = Math.abs(p0 - (g0 + (r0 - g0) * ra));
  const e1 = Math.abs(p1 - (g1 + (r1 - g1) * ra));
  const e2 = Math.abs(p2 - (g2 + (r2 - g2) * ra));
  return e0 > e1 ? (e0 > e2 ? e0 : e2) : e1 > e2 ? e1 : e2;
}

/**
 * The share GIF from a capture of the card with its band and glint left out (PNG bytes, any size;
 * `CARD_GIF` gives the size to capture at). It yields to the JS thread after the decode, after the
 * colour conversion and after each `ROWS_PER_STEP` rows of `shineTake`, then as `encodeSheenGif`
 * does. Throws when the capture can't be read, or at a yield once past `opts.deadline` or once
 * `opts.cancelled()` says so.
 */
export async function cardGif(png: Uint8Array, tier: 4 | 5, opts: SheenOptions = {}): Promise<Uint8Array> {
  const step = stepper(opts);
  const img = decodePng(png);
  await step();
  if (img.p3) {
    displayP3ToSrgb(img);
    await step();
  }
  const scan = shineTakeRows(tier, img);
  for (let y = 0; y < img.height; y += ROWS_PER_STEP) {
    scan.rows(y, Math.min(img.height, y + ROWS_PER_STEP));
    await step();
  }
  const spec: SheenSpec = { ...cardSheenSpec(tier, img.width, img.height), take: scan.take };
  return encodeSheenGif(img, spec, opts);
}
