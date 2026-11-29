/**
 * The merit reveal's numbers, in one place: how the recap's hero arrives on a drive's first open,
 * and how each tier's card shines (the hero and the share card alike). The reveal grows with the
 * tier: tiers 1 and 2 count up and land quietly, tier 3 adds a still glow and a still shine, tier 4
 * one pass of the shine, a small sparkle and a thump, tier 5 two passes, a corner glint, a burst of
 * confetti and the strongest thump. Every pass ends parked, so the card rests on the same shine a
 * still frame or the shared image shows. Nothing loops; the whole reveal is within
 * `tokens.motion.reward.max`.
 *
 * The shine's geometry is exported (`SHINE_*`, `shineTravel`, `shineAlphaAt`, `sweepCentreAt`) so a
 * frame-by-frame export of the card can draw the same band in pixels. Pure: no React.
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

/** A shine's peak strength: during a pass, and once parked. */
type ShineCore = { sweep: number; parked: number };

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
  /** The shine: none, parked from the start, or passes that end parked. */
  shine: {
    mode: 'none' | 'parked' | 'sweep';
    /** Passes on a first open (tap replays one). */
    sweeps: number;
    /** The band's width, a fraction of the card's width. */
    band: number;
    core: Readonly<Record<ShineGround, ShineCore>>;
    /** A lighter ridge of the tier's hue under the shine, on the share card. Null: none. */
    ridge: { color: string; alpha: number } | null;
    /** The corner glint, bottom right. */
    glint: boolean;
  };
  burst: BurstParams | null;
};

const NO_CORE: Readonly<Record<ShineGround, ShineCore>> = {
  card: { sweep: 0, parked: 0 },
  dark: { sweep: 0, parked: 0 },
  light: { sweep: 0, parked: 0 },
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
    shine: { mode: 'none', sweeps: 0, band: 0, core: NO_CORE, ridge: null, glint: false },
    burst: null,
  },
  2: {
    countMs: R.countUp[1],
    pulse: 1.06,
    enter: { y: 8, scale: 1, spring: 'gentle' },
    thump: null,
    haptics: [{ feel: 'tick', at: 0 }],
    glow: null,
    shine: { mode: 'none', sweeps: 0, band: 0, core: NO_CORE, ridge: null, glint: false },
    burst: null,
  },
  3: {
    countMs: R.countUp[2],
    pulse: 1.08,
    enter: { y: 10, scale: 0.97, spring: 'gentle' },
    thump: null,
    haptics: [{ feel: 'medium', at: 0 }],
    glow: glow(MERIT_BASE[3], 0.3, 18, 1),
    shine: {
      mode: 'parked',
      sweeps: 0,
      band: 0.45,
      core: { card: { sweep: 0.1, parked: 0.1 }, dark: { sweep: 0.1, parked: 0.1 }, light: { sweep: 0.32, parked: 0.32 } },
      ridge: null,
      glint: false,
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
      mode: 'sweep',
      sweeps: 1,
      band: 0.5,
      core: { card: { sweep: 0.32, parked: 0.16 }, dark: { sweep: 0.26, parked: 0.12 }, light: { sweep: 0.55, parked: 0.38 } },
      ridge: { color: '#6A30CF', alpha: 0.3 },
      glint: false,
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
      mode: 'sweep',
      sweeps: 2,
      band: 0.55,
      core: { card: { sweep: 0.4, parked: 0.2 }, dark: { sweep: 0.32, parked: 0.16 }, light: { sweep: 0.6, parked: 0.42 } },
      ridge: { color: '#C29100', alpha: 0.2 },
      glint: true,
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
 * The landing's moments, ms from the hero's mount: the landing, each pass's start, when the last
 * pass ends, and when everything rests (never before the score's landing pulse, `motion.pulse`, has
 * risen and come back).
 */
export function revealTimeline(tier: MeritTier): { land: number; sweeps: number[]; parked: number; rest: number } {
  const p = MERIT_REVEAL[tier];
  const land = p.countMs;
  const passes = p.shine.mode === 'sweep' ? p.shine.sweeps : 0;
  const sweeps = Array.from({ length: passes }, (_, i) => land + SWEEP_LEAD_MS + i * (R.sweep + R.sweepGap));
  const parked = sweeps.length > 0 ? sweeps[sweeps.length - 1]! + R.sweep : land;
  const thump = p.thump ? p.thump.y.length * R.thumpStep : 0;
  const rest = Math.max(
    land + tokens.motion.pulse,
    parked + (p.shine.mode === 'none' ? 0 : R.settle),
    land + thump,
    land + (p.burst ? R.burst : 0),
    land + (p.glow ? R.settle * (p.glow.breathe ? 2 : 1) : 0),
    land + Math.max(0, ...p.haptics.map((h) => h.at))
  );
  return { land, sweeps, parked, rest };
}

/** The first pass starts this long after the landing, once the thump has hit. */
export const SWEEP_LEAD_MS = 100;

/** The band's lean: a vertical strip turned this far clockwise, so it runs from upper right down to lower left ("/"). */
export const SHINE_ANGLE_DEG = 40;
/** Across the band: where its stops sit (0 one edge, 1 the other)… */
export const SHINE_LOCATIONS = [0, 0.2, 0.4, 0.48, 0.5, 0.52, 0.6, 0.8, 1] as const;
/** …and each stop's strength as a share of the core: a wide soft glow with a narrow bright core. */
export const SHINE_PROFILE = [0, 0.12, 0.38, 0.83, 1, 0.83, 0.38, 0.12, 0] as const;
/** The ridge's softer profile, on its own five stops. */
export const RIDGE_LOCATIONS = [0, 0.3, 0.5, 0.7, 1] as const;
export const RIDGE_PROFILE = [0, 0.55, 1, 0.55, 0] as const;
/** The ridge is this wide, a fraction of the card's width. */
export const RIDGE_BAND = 0.6;
/**
 * Where a parked band rests: its centre line at the card's mid-height sits this far across. On the
 * share card it rests in the clear diagonal between the wordmark and the facts (upper left), on the
 * hero about a third across.
 */
export const SHINE_PARK: Readonly<Record<'card' | 'hero', number>> = { card: 0.04, hero: 0.3 };
/**
 * The corner glint (tier 5): a short streak along the band's lean, its length a share of the height
 * and its width of the width (at least `min` pt). On the share card it is centred `x` across and `y`
 * down, in the clear top-right corner away from the wordmark and the facts; on the hero, `hero`'s
 * place, the bottom-right corner under Share, clear of the facts.
 */
export const GLINT = { x: 0.86, y: 0.14, hero: { x: 0.92, y: 0.88 }, length: 0.32, width: 0.06, min: 10, rest: 0.55, peak: 0.95 } as const;

/** Where a glint is centred, shares of the width and height. */
export type GlintAt = { x: number; y: number };

/**
 * The glint's soft ellipse, a radial gradient from its centre out: [offset, opacity] pairs, the
 * whole glint then drawn at `GLINT.rest` (resting) up to `GLINT.peak` (as a pass reaches it), turned
 * to the band's lean.
 */
export const GLINT_PROFILE = [
  [0, 1],
  [0.35, 0.5],
  [1, 0],
] as const;

/** The band's colour: white on a dark ground (warm white for gold), a light tint of the tier on paper. */
export function shineColor(tier: MeritTier, ground: ShineGround): string {
  if (ground === 'light') return mix(MERIT_BASE[tier], '#FFFFFF', 0.45);
  return tier === 5 ? '#FFF8E1' : '#FFFFFF';
}

/** The band's gradient stops at a core strength: `colors` and `locations` for a horizontal LinearGradient across it. */
export function shineStops(color: string, core: number, profile: readonly number[] = SHINE_PROFILE): string[] {
  return profile.map((a) => withAlpha(color, Math.round(a * core * 1000) / 1000));
}

const RAD = Math.PI / 180;

/** How far the band's centre at mid-height travels so it starts and ends wholly off a W × H card. */
export function shineTravel(width: number, height: number, bandWidth: number, angleDeg: number = SHINE_ANGLE_DEG): { from: number; to: number } {
  const reach = (height / 2) * Math.tan(angleDeg * RAD) + bandWidth / (2 * Math.cos(angleDeg * RAD));
  return { from: -reach, to: width + reach };
}

/** Ease-in-out cubic, the pass's pace (Reanimated's `Easing.inOut(Easing.cubic)`). */
export function sweepEase(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

/** The band's centre x at mid-height `ms` into one pass of `tokens.motion.reward.sweep`. */
export function sweepCentreAt(ms: number, width: number, height: number, bandWidth: number): number {
  const { from, to } = shineTravel(width, height, bandWidth);
  return from + (to - from) * sweepEase(Math.min(1, Math.max(0, ms / R.sweep)));
}

/** The band's strength (alpha, 0..1) at pixel (x, y) of a card `height` tall, its centre line at `centreX` at mid-height. */
export function shineAlphaAt(
  x: number,
  y: number,
  {
    height,
    centreX,
    bandWidth,
    core,
    locations = SHINE_LOCATIONS,
    profile = SHINE_PROFILE,
  }: { height: number; centreX: number; bandWidth: number; core: number; locations?: readonly number[]; profile?: readonly number[] }
): number {
  const d = (x - centreX - (height / 2 - y) * Math.tan(SHINE_ANGLE_DEG * RAD)) * Math.cos(SHINE_ANGLE_DEG * RAD);
  const u = 0.5 + d / bandWidth;
  if (u <= 0 || u >= 1) return 0;
  for (let i = 1; i < locations.length; i++) {
    if (u <= locations[i]!) {
      const a = locations[i - 1]!;
      const f = (u - a) / (locations[i]! - a);
      return core * (profile[i - 1]! + (profile[i]! - profile[i - 1]!) * f);
    }
  }
  return 0;
}

/**
 * The glint's strength (alpha, 0..1, at `opacity`) at pixel (x, y) of a `width` × `height` card, its
 * centre at `at`: the soft ellipse of `GLINT_PROFILE`, turned to the band's lean.
 */
export function glintAlphaAt(x: number, y: number, { width, height, at = GLINT, opacity = GLINT.rest }: { width: number; height: number; at?: GlintAt; opacity?: number }): number {
  const half = { w: Math.max(GLINT.min, GLINT.width * width) / 2, l: (GLINT.length * height) / 2 };
  const [dx, dy] = [x - at.x * width, y - at.y * height];
  const [c, s] = [Math.cos(SHINE_ANGLE_DEG * RAD), Math.sin(SHINE_ANGLE_DEG * RAD)];
  // Into the glint's own frame (turned back by the lean).
  const r = Math.hypot((dx * c + dy * s) / half.w, (-dx * s + dy * c) / half.l);
  if (r >= 1) return 0;
  for (let i = 1; i < GLINT_PROFILE.length; i++) {
    const [o1, a1] = GLINT_PROFILE[i]!;
    if (r <= o1) {
      const [o0, a0] = GLINT_PROFILE[i - 1]!;
      return opacity * (a0 + ((a1 - a0) * (r - o0)) / (o1 - o0));
    }
  }
  return 0;
}

/**
 * When the glint starts its flare, ms into one pass of `tokens.motion.reward.sweep` on a `width` ×
 * `height` card: so it peaks (0.4 of `reward.glint` in) as the band's centre line crosses the
 * glint's centre.
 */
export function glintFlareAt(width: number, height: number, bandWidth: number, at: GlintAt = GLINT): number {
  const { from, to } = shineTravel(width, height, bandWidth);
  const centre = at.x * width - (height / 2 - at.y * height) * Math.tan(SHINE_ANGLE_DEG * RAD);
  const p = Math.min(1, Math.max(0, (centre - from) / (to - from)));
  // `sweepEase` turned around: the share of the pass's time when the band has come this far.
  const time = p < 0.5 ? Math.cbrt(p / 4) : 1 - Math.cbrt(2 * (1 - p)) / 2;
  return Math.max(0, time * R.sweep - 0.4 * R.glint);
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

/** The share card at (x, y) with its parked ridge, shine and resting glint laid over its ground: what text there sits on. */
export function cardShineGroundAt(tier: MeritTier, x: number, y: number): string {
  const p = MERIT_REVEAL[tier];
  const { width: W, height: H } = CARD_SIZE;
  const centreX = SHINE_PARK.card * W;
  let g = cardGroundAt(meritCardStops(tier), x, y);
  if (p.shine.ridge) {
    const a = shineAlphaAt(x, y, { height: H, centreX, bandWidth: RIDGE_BAND * W, core: p.shine.ridge.alpha, locations: RIDGE_LOCATIONS, profile: RIDGE_PROFILE });
    g = over(g, withAlpha(p.shine.ridge.color, a));
  }
  if (p.shine.mode !== 'none') {
    const a = shineAlphaAt(x, y, { height: H, centreX, bandWidth: p.shine.band * W, core: p.shine.core.card.parked });
    g = over(g, withAlpha(shineColor(tier, 'card'), a));
  }
  if (p.shine.glint) {
    const a = glintAlphaAt(x, y, { width: W, height: H });
    if (a > 0) g = over(g, withAlpha(shineColor(tier, 'card'), a));
  }
  return g;
}

/**
 * The grounds under a text box of the share card once its ridge, shine and glint rest, sampled every 4 pt
 * (the facts block by default): the facts' inks are repaired against these as well as the card's
 * two stops, so they read at 4.5:1 wherever the shine's soft edge reaches them.
 */
export function cardTextGrounds(tier: MeritTier, box: { left: number; top: number; right: number; bottom: number } = CARD_FACTS_BOX): string[] {
  const out = new Set<string>();
  for (let x = box.left; x <= box.right; x += 4) for (let y = box.top; y <= box.bottom; y += 4) out.add(cardShineGroundAt(tier, x, y));
  return [...out];
}

const cardSurfacesCache = new Map<MeritTier, readonly string[]>();

/**
 * What the share card's facts sit on: its two stops and the lightest ground under them with the
 * ridge, shine and glint at rest. The card's inks are light, so the lightest ground is the one they must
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
 * The recap hero's brightest ground once its shine rests: the parked band's core over the washed
 * card. Null for a tier with no shine. The hero's inks are repaired against it as well.
 */
export function heroShineGround(tier: MeritTier, ground: Exclude<ShineGround, 'card'>, washed: string): string | null {
  const s = MERIT_REVEAL[tier].shine;
  if (s.mode === 'none') return null;
  return over(washed, withAlpha(shineColor(tier, ground), s.core[ground].parked));
}
