/**
 * The merit reveal's numbers, in one place: how the recap's hero arrives each time a drive opens,
 * and how each tier's card shines (the hero and the share card alike). The reveal grows with the
 * tier: tiers 1 and 2 count up and land quietly, tier 3 adds a glow and a still shine, tier 4 a
 * small sparkle, a thump and a shine that glides across the card without end, tier 5 a burst of
 * confetti, the strongest thump and the brightest, quickest shine. The landing itself is short
 * (within `tokens.motion.reward.max`); only the shine keeps moving after it.
 *
 * The shine is two layers of light, as on a foil card: a broad soft glare, and over it a cluster
 * of parallel streaks (a bright one with thinner ones beside it and a faint haze around them),
 * each leaning a little differently, moving left to right at slightly different speeds and
 * repeating seamlessly, so it reads as light across a shiny card rather than one band. Its
 * geometry is exported (`SHINE_LAYERS`, `layerCentres`, `shineAlphaAt`) so a frame-by-frame export
 * of the card draws the same light in pixels. Pure: no React.
 */
import type { MeritTier } from '@scoring';

import { relativeLuminance } from '@/ui/contrast';
import type { Feel } from '@/ui/haptics';
import { mix, over, withAlpha } from '@/ui/sky/color';
import { tokens } from '@/ui/tokens';

import { MERIT_BASE, meritCardStops } from './merit';

const R = tokens.motion.reward;

/** Where a shine is drawn: the share card, or the recap's hero on the dark or the light scheme. */
export type ShineGround = 'card' | 'dark' | 'light';

/** The shine's two layers, drawn in this order: the glare under the streaks. */
export const SHINE_LAYER_NAMES = ['glare', 'streaks'] as const;
export type ShineLayerName = (typeof SHINE_LAYER_NAMES)[number];

/** A tier's strength per layer: the share of the shine's colour at the layer's brightest point. */
type LayerCore = Readonly<Record<ShineLayerName, number>>;

/** One tier's burst at the landing: small pieces thrown from behind the score, falling, fading. */
export type BurstParams = {
  count: number;
  /** Piece colours on a dark ground (the share card, the dark scheme). */
  colors: readonly string[];
  /** Piece colours on paper (white would vanish there). */
  lightColors: readonly string[];
  /** Shares of rounded strips, dots and four-point sparkles (they add up to 1). */
  shapes: { strip: number; dot: number; spark: number };
  /** Launch speed range, pt/s. */
  speed: readonly [number, number];
  /** Pull down, pt/s². */
  gravity: number;
  /** Life range, ms; each piece fades over the last 40 % of its life. */
  life: readonly [number, number];
  /** The launch cone's width in degrees, centred straight up (360: every way). */
  cone: number;
  /** The most a piece turns over its life, degrees either way. */
  spin: number;
};

export type MeritRevealParams = {
  /** The count-up, ms (`tokens.motion.reward.countUp`). */
  countMs: number;
  /** The landing pulse's peak scale on the score. */
  pulse: number;
  /** The hero's entrance: from this far down (pt) and this scale, sprung home. */
  enter: { y: number; scale: number; spring: 'gentle' | 'bouncy' };
  /** The landing thump on the hero: offsets down (pt) and turns (degrees), one per step; a scale punch inside it. Null: none. */
  thump: { y: readonly number[]; deg: readonly number[]; punch: number } | null;
  /** The feels at the landing, each this many ms after it. They play under Reduce Motion too. */
  haptics: readonly { feel: Feel; at: number }[];
  /** The tier's glow around the score card. `breathe`: it swells once at the landing, then holds lower. Null: none. */
  glow: { color: string; blur: number; spread: number; breathe: boolean } | null;
  /** The shine: none, still (resting where it parks), or gliding across the card without end. */
  shine: {
    mode: 'none' | 'still' | 'loop';
    /**
     * One cycle of the loop, ms: in it the streaks move on by one spacing and the glare crosses
     * once, so every cycle looks the same and joins the next without a seam. 0 when it doesn't loop.
     */
    periodMs: number;
    core: Readonly<Record<ShineGround, LayerCore>>;
    /**
     * Its strength while still, a share of `core`: a looping shine rests dimmer (in a still image,
     * under Reduce Motion), so the white wordmark and the facts keep 4.5:1 where it rests. Moving, it
     * passes under them only for a moment.
     */
    rest: number;
    /** A lighter ridge of the tier's hue under the shine, on the share card. Null: none. */
    ridge: { color: string; alpha: number } | null;
  };
  burst: BurstParams | null;
};

const NO_CORE: Readonly<Record<ShineGround, LayerCore>> = {
  card: { glare: 0, streaks: 0 },
  dark: { glare: 0, streaks: 0 },
  light: { glare: 0, streaks: 0 },
};

const glow = (c: string, alpha: number, blur: number, spread: number, breathe = false) => ({ color: withAlpha(c, alpha), blur, spread, breathe });

/** The one table: every tier's reveal and shine. */
export const MERIT_REVEAL: Readonly<Record<MeritTier, MeritRevealParams>> = {
  1: {
    countMs: R.countUp[0],
    pulse: 1.04,
    enter: { y: 8, scale: 1, spring: 'gentle' },
    thump: null,
    haptics: [],
    glow: null,
    shine: { mode: 'none', periodMs: 0, core: NO_CORE, rest: 1, ridge: null },
    burst: null,
  },
  2: {
    countMs: R.countUp[1],
    pulse: 1.06,
    enter: { y: 8, scale: 1, spring: 'gentle' },
    thump: null,
    haptics: [{ feel: 'tick', at: 0 }],
    glow: null,
    shine: { mode: 'none', periodMs: 0, core: NO_CORE, rest: 1, ridge: null },
    burst: null,
  },
  3: {
    countMs: R.countUp[2],
    pulse: 1.08,
    enter: { y: 10, scale: 0.97, spring: 'gentle' },
    thump: null,
    haptics: [{ feel: 'medium', at: 0 }],
    glow: glow(MERIT_BASE[3], 0.45, 22, 2),
    shine: {
      mode: 'still',
      periodMs: 0,
      core: { card: { glare: 0.08, streaks: 0.16 }, dark: { glare: 0.07, streaks: 0.14 }, light: { glare: 0.24, streaks: 0.4 } },
      rest: 1,
      ridge: null,
    },
    burst: null,
  },
  4: {
    countMs: R.countUp[3],
    pulse: 1.1,
    enter: { y: 12, scale: 0.94, spring: 'bouncy' },
    thump: { y: [2, -1.2, 0.6, 0], deg: [-0.6, 0.4, -0.2, 0], punch: 1 },
    haptics: [{ feel: 'success', at: 0 }],
    glow: glow(MERIT_BASE[4], 0.38, 22, 2),
    shine: {
      mode: 'loop',
      periodMs: 4600,
      core: { card: { glare: 0.1, streaks: 0.26 }, dark: { glare: 0.08, streaks: 0.2 }, light: { glare: 0.26, streaks: 0.48 } },
      rest: 0.5,
      ridge: { color: '#6A30CF', alpha: 0.3 },
    },
    burst: {
      count: 14,
      colors: ['#9B6DFF', '#C7B0FF', '#FFFFFF'],
      lightColors: ['#9B6DFF', '#7A4FE0', '#C7B0FF'],
      shapes: { strip: 0, dot: 0.7, spark: 0.3 },
      speed: [120, 200],
      gravity: 300,
      life: [700, 900],
      cone: 360,
      spin: 180,
    },
  },
  5: {
    countMs: R.countUp[4],
    pulse: 1.12,
    enter: { y: 12, scale: 0.92, spring: 'bouncy' },
    thump: { y: [4, -2.8, 1.8, -0.9, 0.4, 0], deg: [-1.1, 0.8, -0.5, 0.3, -0.1, 0], punch: 1.03 },
    haptics: [
      { feel: 'thump', at: 0 },
      { feel: 'success', at: 180 },
    ],
    glow: glow(MERIT_BASE[5], 0.42, 26, 3, true),
    shine: {
      mode: 'loop',
      periodMs: 3800,
      core: { card: { glare: 0.12, streaks: 0.32 }, dark: { glare: 0.1, streaks: 0.24 }, light: { glare: 0.3, streaks: 0.54 } },
      rest: 0.5,
      ridge: { color: '#C29100', alpha: 0.2 },
    },
    burst: {
      count: 26,
      colors: ['#FFC300', '#FFE58A', '#FFF3C4', '#FFFFFF', '#F5A400'],
      lightColors: ['#FFC300', '#F5A400', '#E0A800', '#FFE58A', '#C98A00'],
      shapes: { strip: 0.6, dot: 0.25, spark: 0.15 },
      speed: [180, 260],
      gravity: 600,
      life: [900, 1200],
      cone: 110,
      spin: 360,
    },
  },
};

/**
 * The landing's moments, ms from the hero's mount: the landing, and when the landing has played out
 * (never before the score's landing pulse, `motion.pulse`, has risen and come back). A looping
 * shine carries on after it.
 */
export function revealTimeline(tier: MeritTier): { land: number; rest: number } {
  const p = MERIT_REVEAL[tier];
  const land = p.countMs;
  const thump = p.thump ? p.thump.y.length * R.thumpStep : 0;
  const rest = Math.max(
    land + tokens.motion.pulse,
    land + (p.shine.mode === 'none' ? 0 : R.settle),
    land + thump,
    land + (p.burst ? R.burst : 0),
    land + (p.glow ? R.settle * (p.glow.breathe ? 2 : 1) : 0),
    land + Math.max(0, ...p.haptics.map((h) => h.at))
  );
  return { land, rest };
}

/** One layer of the shine: a strip of light turned to its lean, with a profile across it. */
export type ShineLayer = {
  /** The lean: a vertical strip turned this far clockwise, so it runs from upper right down to lower left ("/"). */
  angle: number;
  /** Its width across, a fraction of the card's width. */
  width: number;
  /** Across the strip (0 one edge, 1 the other): where its stops sit… */
  locations: readonly number[];
  /** …and each stop's strength as a share of the layer's core (the brightest is 1). */
  profile: readonly number[];
  /** How far apart its copies follow each other, a share of the distance one copy travels across the card (1: one at a time). */
  spacing: number;
};

/** A lit line inside a layer: its centre and half-width across the strip (0..1), its strength, and its shape. */
type Line = { at: number; half: number; peak: number; shape: 'line' | 'soft' };

/** Bell shapes as [offset from the centre in half-widths, strength] pairs, mirrored. */
const SHAPES: Readonly<Record<Line['shape'], readonly (readonly [number, number])[]>> = {
  line: [
    [0, 1],
    [0.3, 0.7],
    [0.6, 0.2],
    [1, 0],
  ],
  soft: [
    [0, 1],
    [0.15, 0.92],
    [0.4, 0.58],
    [0.7, 0.16],
    [1, 0],
  ],
};

const lineAt = (l: Line, u: number): number => {
  const d = Math.abs(u - l.at) / l.half;
  const shape = SHAPES[l.shape];
  if (d >= 1) return 0;
  for (let i = 1; i < shape.length; i++) {
    const [o1, a1] = shape[i]!;
    if (d <= o1) {
      const [o0, a0] = shape[i - 1]!;
      return l.peak * (a0 + ((a1 - a0) * (d - o0)) / (o1 - o0));
    }
  }
  return 0;
};

/**
 * A layer's stops from its lines: every corner of every line's shape (so the sum, which is
 * piecewise linear between them, is exact), the summed strength at each, scaled so the brightest is 1.
 */
export function profileFromLines(lines: readonly Line[]): { locations: number[]; profile: number[] } {
  const at = new Set<number>([0, 1]);
  for (const l of lines)
    for (const [o] of SHAPES[l.shape])
      for (const s of [-1, 1]) {
        const u = Math.round((l.at + s * o * l.half) * 10000) / 10000;
        if (u >= 0 && u <= 1) at.add(u);
      }
  const locations = [...at].sort((a, b) => a - b);
  const raw = locations.map((u) => lines.reduce((sum, l) => sum + lineAt(l, u), 0));
  const top = Math.max(...raw);
  return { locations, profile: raw.map((v) => Math.round((v / top) * 1000) / 1000) };
}

const STREAKS = profileFromLines([
  // A faint haze the width of the strip, so the light spreads rather than stops at a hard band.
  { at: 0.5, half: 0.5, peak: 0.16, shape: 'soft' },
  // The bright streak, with thinner ones beside it.
  { at: 0.42, half: 0.09, peak: 1, shape: 'line' },
  { at: 0.27, half: 0.03, peak: 0.34, shape: 'line' },
  { at: 0.58, half: 0.035, peak: 0.62, shape: 'line' },
  { at: 0.68, half: 0.026, peak: 0.42, shape: 'line' },
]);
const GLARE = profileFromLines([{ at: 0.5, half: 0.5, peak: 1, shape: 'soft' }]);

/**
 * The two layers. The streaks lean like the reference card (40°) and follow each other at 62 % of
 * their travel, so a new cluster enters as the last leaves; the glare is a single wide soft sheet at
 * a shallower lean, crossing once a cycle a little faster, so the two drift past each other.
 */
export const SHINE_LAYERS: Readonly<Record<ShineLayerName, ShineLayer>> = {
  glare: { angle: 22, width: 1.1, ...GLARE, spacing: 1 },
  streaks: { angle: 40, width: 0.62, ...STREAKS, spacing: 0.62 },
};

/** The ridge's softer profile, on its own five stops, at the streaks' lean. */
export const RIDGE_LOCATIONS = [0, 0.3, 0.5, 0.7, 1] as const;
export const RIDGE_PROFILE = [0, 0.55, 1, 0.55, 0] as const;
/** The ridge is this wide, a fraction of the card's width… */
export const RIDGE_BAND = 0.6;
/** …and its centre line at mid-height sits this far across: the share card's upper-left diagonal. */
export const RIDGE_PARK = 0.04;

/**
 * Where each layer rests (and where a loop starts): its centre line at the card's mid-height sits
 * this far across. On the share card the streaks rest in the clear diagonal between the wordmark
 * and the facts (upper left) and the glare to the right; on the hero the streaks a third across.
 */
export const SHINE_PARK: Readonly<Record<'card' | 'hero', Readonly<Record<ShineLayerName, number>>>> = {
  card: { glare: 0.78, streaks: 0.1 },
  hero: { glare: 0.85, streaks: 0.3 },
};

/** The shine's colour: white on a dark ground (warm white for gold), a light tint of the tier on paper. */
export function shineColor(tier: MeritTier, ground: ShineGround): string {
  if (ground === 'light') return mix(MERIT_BASE[tier], '#FFFFFF', 0.45);
  return tier === 5 ? '#FFF8E1' : '#FFFFFF';
}

/** A layer's gradient stops at a core strength: `colors` for a horizontal LinearGradient across it (with the layer's `locations`). */
export function shineStops(color: string, core: number, profile: readonly number[]): string[] {
  return profile.map((a) => withAlpha(color, Math.round(a * core * 1000) / 1000));
}

const RAD = Math.PI / 180;

/** How far a strip's centre at mid-height travels so it starts and ends wholly off a W × H card. */
export function shineTravel(width: number, height: number, bandWidth: number, angleDeg: number): { from: number; to: number } {
  const reach = (height / 2) * Math.abs(Math.tan(angleDeg * RAD)) + bandWidth / (2 * Math.cos(angleDeg * RAD));
  return { from: -reach, to: width + reach };
}

/**
 * A layer's path on a W × H card: where a copy enters (`from`) and how far apart copies follow
 * (`gap`), and how many copies it takes so one is always ready to enter as another leaves.
 */
export function layerPath(name: ShineLayerName, width: number, height: number): { from: number; gap: number; copies: number } {
  const l = SHINE_LAYERS[name];
  const { from, to } = shineTravel(width, height, l.width * width, l.angle);
  const gap = (to - from) * l.spacing;
  return { from, gap, copies: Math.ceil((to - from) / gap - 1e-9) };
}

/**
 * The centres (mid-height, pt across) of a layer's copies at `phase` (cycles; only its fraction
 * counts): copy k sits at `from + (phase + k) × gap`. As the phase runs from 0 to 1 every copy
 * moves on to where the next one was, and the copy entering and the one leaving are both wholly
 * off the card, so a loop of the phase has no seam.
 */
export function layerCentres(name: ShineLayerName, width: number, height: number, phase: number): number[] {
  const { from, gap, copies } = layerPath(name, width, height);
  const f = phase - Math.floor(phase);
  return Array.from({ length: copies }, (_, k) => from + (f + k) * gap);
}

/** The phase at which one of a layer's copies sits `park` (a share of the width) across. */
export function parkPhase(name: ShineLayerName, width: number, height: number, park: number): number {
  const { from, gap } = layerPath(name, width, height);
  const p = (park * width - from) / gap;
  return p - Math.floor(p);
}

/** A strip's strength (alpha, 0..1) at pixel (x, y) of a card `height` tall, its centre line at `centreX` at mid-height. */
export function shineAlphaAt(
  x: number,
  y: number,
  {
    height,
    centreX,
    bandWidth,
    core,
    angle,
    locations,
    profile,
  }: { height: number; centreX: number; bandWidth: number; core: number; angle: number; locations: readonly number[]; profile: readonly number[] }
): number {
  const d = (x - centreX - (height / 2 - y) * Math.tan(angle * RAD)) * Math.cos(angle * RAD);
  const u = 0.5 + d / bandWidth;
  if (u <= 0 || u >= 1) return 0;
  for (let i = 1; i < locations.length; i++) {
    if (u <= locations[i]!) {
      const a = locations[i - 1]!;
      const span = locations[i]! - a;
      const f = span > 0 ? (u - a) / span : 1;
      return core * (profile[i - 1]! + (profile[i]! - profile[i - 1]!) * f);
    }
  }
  return 0;
}

/** One layer's strength at (x, y) of a W × H card at `phase`, its copies together. */
export function layerAlphaAt(name: ShineLayerName, x: number, y: number, { width, height, phase, core }: { width: number; height: number; phase: number; core: number }): number {
  const l = SHINE_LAYERS[name];
  let a = 0;
  for (const centreX of layerCentres(name, width, height, phase)) {
    const b = shineAlphaAt(x, y, { height, centreX, bandWidth: l.width * width, core, angle: l.angle, locations: l.locations, profile: l.profile });
    a = a + b - a * b;
  }
  return a;
}

/** Both layers' strength at their peaks together: the most the shine ever lays over one point. */
export function shinePeak(core: LayerCore): number {
  return 1 - (1 - core.glare) * (1 - core.streaks);
}

/** The glow as a `boxShadow`. */
export function glowShadow(g: NonNullable<MeritRevealParams['glow']>): string {
  return `0px 0px ${g.blur}px ${g.spread}px ${g.color}`;
}

/** The share card's size, pt. */
export const CARD_SIZE = { width: 320, height: 400 } as const;
/** Where text sits on the share card (pt from its top left): the wordmark… */
export const CARD_WORDMARK_BOX = { left: 20, top: 20, right: 116, bottom: 46 } as const;
/** …and the facts block. */
export const CARD_FACTS_BOX = { left: 20, top: 248, right: 300, bottom: 384 } as const;

/**
 * The card's own ground at (x, y): its two stops blended along the gradient's line (top left to
 * bottom right, `start {0.1, 0}` `end {0.9, 1}`), read the lighter of the two ways the platforms
 * map that line onto a card that isn't square.
 */
function cardGroundAt(stops: readonly [string, string], x: number, y: number): string {
  const { width: W, height: H } = CARD_SIZE;
  const u = x / W;
  const v = y / H;
  const unit = ((u - 0.1) * 0.8 + v) / (0.8 * 0.8 + 1);
  const px = ((x - 0.1 * W) * 0.8 * W + y * H) / ((0.8 * W) ** 2 + H * H);
  return mix(stops[0], stops[1], Math.min(1, Math.max(0, Math.min(unit, px))));
}

/** The share card at (x, y) with its ridge and its shine resting where it parks: what text there sits on in the still image. */
export function cardShineGroundAt(tier: MeritTier, x: number, y: number): string {
  const p = MERIT_REVEAL[tier];
  const { width: W, height: H } = CARD_SIZE;
  let g = cardGroundAt(meritCardStops(tier), x, y);
  if (p.shine.ridge) {
    const a = shineAlphaAt(x, y, {
      height: H,
      centreX: RIDGE_PARK * W,
      bandWidth: RIDGE_BAND * W,
      core: p.shine.ridge.alpha,
      angle: SHINE_LAYERS.streaks.angle,
      locations: RIDGE_LOCATIONS,
      profile: RIDGE_PROFILE,
    });
    g = over(g, withAlpha(p.shine.ridge.color, a));
  }
  if (p.shine.mode !== 'none') {
    let a = 0;
    for (const name of SHINE_LAYER_NAMES) {
      const b = layerAlphaAt(name, x, y, { width: W, height: H, phase: parkPhase(name, W, H, SHINE_PARK.card[name]), core: p.shine.core.card[name] * p.shine.rest });
      a = a + b - a * b;
    }
    g = over(g, withAlpha(shineColor(tier, 'card'), a));
  }
  return g;
}

/**
 * The grounds under a text box of the share card with its ridge and shine resting, sampled every
 * 4 pt (the facts block by default): the facts' inks are repaired against these as well as the
 * card's two stops, so they read at 4.5:1 wherever the resting shine's soft edge reaches them. A
 * looping shine passes under the text only for a moment.
 */
export function cardTextGrounds(tier: MeritTier, box: { left: number; top: number; right: number; bottom: number } = CARD_FACTS_BOX): string[] {
  const out = new Set<string>();
  for (let x = box.left; x <= box.right; x += 4) for (let y = box.top; y <= box.bottom; y += 4) out.add(cardShineGroundAt(tier, x, y));
  return [...out];
}

const cardSurfacesCache = new Map<MeritTier, readonly string[]>();

/**
 * What the share card's facts sit on: its two stops and the lightest ground under them with the
 * ridge and shine resting. The card's inks are light, so the lightest ground is the one they must
 * clear; one ground keeps the per-render repair cheap (a test checks every ground under the facts).
 */
export function cardSurfaces(tier: MeritTier): readonly string[] {
  let s = cardSurfacesCache.get(tier);
  if (!s) {
    const lightest = cardTextGrounds(tier).reduce((a, g) => (relativeLuminance(g) > relativeLuminance(a) ? g : a));
    s = [...meritCardStops(tier), lightest];
    cardSurfacesCache.set(tier, s);
  }
  return s;
}

/**
 * The recap hero's brightest ground with its shine: both layers' peaks together over the washed
 * card, wherever they are (the hero's shine moves under its text). Null for a tier with no shine.
 * The hero's inks are repaired against it as well.
 */
export function heroShineGround(tier: MeritTier, ground: Exclude<ShineGround, 'card'>, washed: string): string | null {
  const s = MERIT_REVEAL[tier].shine;
  if (s.mode === 'none') return null;
  return over(washed, withAlpha(shineColor(tier, ground), shinePeak(s.core[ground])));
}
