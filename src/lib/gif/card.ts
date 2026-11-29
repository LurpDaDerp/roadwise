/**
 * The share card as an animated GIF (merit tiers 4 and 5): the card captured once with its light
 * left out (`<ShareCard shine="none">`: the ground, the ridge, the route and the text), then the
 * light drawn over it frame by frame with the on-screen geometry and strengths (`meritReveal.ts`:
 * the glare and the streaks, their leans, profiles, widths, cores and parks), so the GIF moves the
 * way the preview does.
 *
 * The frames (`CARD_GIF`) are one cycle of the on-screen loop, sped up to fit a small file, every
 * frame the same length: the streaks move on by one spacing, so the last frame leads into the
 * first without a seam and it loops forever. The faint glare rests where it parks, laid into the
 * capture once (`layStill`): moving, it would change nearly every pixel of every frame and more
 * than double the file for light you barely see. The first frame is the card with its light where
 * it parks (at full strength; the PNG holds it dimmer), for an app that shows only the first frame.
 *
 * On screen the light sits under the text and the route, so here it fades out over any pixel that
 * isn't the card's own ground (`shineTake`).
 */
import type { MeritTier } from '@scoring';

import { meritCardStops } from '@/features/drives/merit';
import {
  layerCentres,
  MERIT_REVEAL,
  parkPhase,
  RIDGE_BAND,
  RIDGE_LOCATIONS,
  RIDGE_PARK,
  RIDGE_PROFILE,
  SHINE_LAYERS,
  SHINE_PARK,
  shineColor,
  type ShineLayerName,
} from '@/features/drives/meritReveal';
import { parseColor } from '@/ui/sky/color';

import { decodePng, displayP3ToSrgb, type RgbaImage } from './png';
import { encodeSheenGif, layStill, PROFILE_STEPS, profileTable, ROWS_PER_STEP, stepper, type LayerSpec, type Rgb, type SheenFrame, type SheenOptions, type SheenSpec } from './sheen';

/** The share GIF's numbers. */
export const CARD_GIF = {
  /** Its size, px: the card's 320 × 400 pt at 1.25×. */
  width: 400,
  height: 500,
  /** Frames in one cycle of the loop… */
  frames: 36,
  /** …each this long, ms (the whole loop 2.52 s). */
  frameMs: 70,
  /** Larger than this, the PNG goes instead. */
  maxBytes: 1.5 * 1024 * 1024,
  /** Capture to finished GIF; past this the PNG goes instead, ms. */
  budgetMs: 5000,
} as const;

/** The tiers whose card goes out as a GIF: the two whose shine moves on screen. */
export function gifTier(tier: MeritTier | null): tier is 4 | 5 {
  return tier === 4 || tier === 5;
}

const rgb = (c: string): Rgb => {
  const p = parseColor(c);
  return [p.r, p.g, p.b];
};

/** A layer of `SHINE_LAYERS` in pixels, on a card `width` px wide. */
const layerSpec = (name: ShineLayerName, width: number): LayerSpec => {
  const l = SHINE_LAYERS[name];
  return { angleDeg: l.angle, locations: l.locations, profile: l.profile, width: l.width * width };
};

/**
 * The card's light for a `width` × `height` px image of it: the streaks as frames, one cycle from
 * where they park, and the glare (`still`) resting where it parks, to lay into the image once.
 */
export function cardSheenSpec(tier: 4 | 5, width: number, height: number): Omit<SheenSpec, 'take'> & { still: { layers: LayerSpec[]; frame: SheenFrame['layers'] } } {
  const core = MERIT_REVEAL[tier].shine.core.card;
  const start = parkPhase('streaks', width, height, SHINE_PARK.card.streaks);
  const frames: SheenFrame[] = [];
  for (let k = 0; k < CARD_GIF.frames; k++) {
    frames.push({ layers: [{ centres: layerCentres('streaks', width, height, start + k / CARD_GIF.frames), strength: core.streaks }], delay: CARD_GIF.frameMs });
  }
  return {
    layers: [layerSpec('streaks', width)],
    color: rgb(shineColor(tier, 'card')),
    frames,
    still: {
      layers: [layerSpec('glare', width)],
      frame: [{ centres: layerCentres('glare', width, height, parkPhase('glare', width, height, SHINE_PARK.card.glare)), strength: core.glare }],
    },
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
  const centreX = RIDGE_PARK * W;
  const span = GROUND_FAR - GROUND_NEAR;
  // The ridge's strength by position across it (`shineAlphaAt`'s geometry, read from a table).
  const ridgeTable = profileTable(RIDGE_LOCATIONS, RIDGE_PROFILE);
  const ridgeW = RIDGE_BAND * W;
  const tan = Math.tan(SHINE_LAYERS.streaks.angle * RAD);
  const cos = Math.cos(SHINE_LAYERS.streaks.angle * RAD);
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
  const { still, ...light } = cardSheenSpec(tier, img.width, img.height);
  layStill(img, { ...still, color: light.color, take: scan.take });
  await step();
  return encodeSheenGif(img, { ...light, take: scan.take }, opts);
}
