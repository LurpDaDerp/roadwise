/**
 * A drive's merit tier in colour (M1-M4): a rarity-style ramp in the app's own palette, grey, green,
 * blue, purple, gold, from tier 1 to 5. Tiers have no names anywhere; the colour always comes with
 * the tier's icon (`MeritIcon`) or with the score it tints, never alone. Pure (no React).
 */
import type { MeritTier } from '@scoring';

import { ensureContrast, withAlpha } from '@/ui';
import { formatColor, mix, opaque, parseColor } from '@/ui/sky/color';
import { tokens } from '@/ui/tokens';

/** The minimum contrast of a merit ink on what it sits on: the AA floor for text. */
export const MERIT_MIN_CONTRAST = 4.5;

/** The ramp's base inks, tier 1 to 5, before the per-surface repair. */
export const MERIT_BASE: Readonly<Record<MeritTier, string>> = {
  1: '#9AA3B2',
  2: tokens.color.dark.signal.clean.text,
  3: '#4F8FE6',
  4: '#9B6DFF',
  5: tokens.color.dark.gold,
};

/** The share card's two ground stops: the tier base pulled this far toward a near-black (top-left, then bottom-right). */
const CARD_STOP_MIX = [
  { toward: '#0B0E16', amount: 0.62 },
  { toward: '#05070B', amount: 0.8 },
] as const;

/**
 * How vivid each tier's card is: the HSL saturation (and, for gold, hue and lightness) each stop
 * is set to after the mix. Tier 1 a near-neutral slate, tier 2 a muted green, tier 3 a vivid clear
 * blue, tier 4 a richer violet, tier 5 a metallic gold that warms toward its deep corner. Null
 * keeps the mix's own tone.
 */
const CARD_TONE: Readonly<Record<MeritTier, { s: readonly [number, number]; h?: readonly [number, number]; l?: readonly [number, number] } | null>> = {
  1: { s: [0.06, 0.06] },
  2: { s: [0.32, 0.32] },
  3: { s: [0.58, 0.58], h: [213, 216], l: [0.36, 0.2] },
  4: { s: [0.6, 0.58], l: [0.34, 0.18] },
  5: { s: [0.94, 0.9], h: [44, 36], l: [0.22, 0.115] },
};

/** `#rrggbb` → hue (degrees), saturation and lightness (0..1). */
function toHsl(c: string): [number, number, number] {
  const { r, g, b } = parseColor(c);
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
}

/** Hue (degrees), saturation and lightness (0..1) → opaque `#RRGGBB`. */
function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return formatColor({ r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255, a: 1 });
}

/** The wash's strength behind the recap hero (≤ 12 % of the base): a touch more on the dark card. */
export const MERIT_WASH_ALPHA: Readonly<Record<'light' | 'dark', number>> = { light: 0.1, dark: 0.12 };

/**
 * The tier's ink, darkened or lightened only as far as it takes to read at 4.5:1 on every surface
 * it may sit on (the share card's sky stops, the recap card and its wash, a history row).
 */
export function meritInk(tier: MeritTier, surfaces: readonly string[]): string {
  const on = surfaces.map(opaque);
  return ensureContrast(MERIT_BASE[tier], on.length > 0 ? on : ['#FFFFFF'], MERIT_MIN_CONTRAST);
}

/** The soft tint behind the recap hero: the tier's base at 10 % on paper, 12 % on the dark card. */
export function meritWash(tier: MeritTier, scheme: 'light' | 'dark'): string {
  return withAlpha(MERIT_BASE[tier], MERIT_WASH_ALPHA[scheme]);
}

/**
 * The share card's background for a tier: a two-stop gradient, the tier's base ink (the merit tag's
 * hue) pulled 62 % toward a near-black for the top-left and 80 % for the bottom-right, then toned by
 * tier (`CARD_TONE`): more muted at the low tiers, brighter at 3, richer at 4, metallic gold at 5. Deep and clearly
 * that tier's hue (a slate for tier 1), with white at 7:1 or better on both stops, the tier's own
 * ink repaired to 4.5:1 and the gold route at 3:1 or better. Tiers 4 and 5 add a lighter ridge and a
 * shine over this ground (`meritReveal.ts`), drawn as separate layers.
 */
export function meritCardStops(tier: MeritTier): readonly [string, string] {
  const base = MERIT_BASE[tier];
  const tone = CARD_TONE[tier];
  const stop = (i: 0 | 1): string => {
    const mixed = mix(base, CARD_STOP_MIX[i].toward, CARD_STOP_MIX[i].amount);
    if (!tone) return mixed;
    const [h, , l] = toHsl(mixed);
    return fromHsl(tone.h?.[i] ?? h, tone.s[i], tone.l?.[i] ?? l);
  };
  return [stop(0), stop(1)];
}
