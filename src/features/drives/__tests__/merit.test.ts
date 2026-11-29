import { MERIT_RULES, type MeritTier } from '@scoring';

import { contrastRatio } from '@/ui';
import { opaque, over } from '@/ui/sky/color';
import { plainBundle, skyBundle, type SkyMood } from '@/ui/sky/palette';
import type { SkyPhase } from '@/ui/sky/phase';
import type { WeatherKind } from '@/ui/sky/weather';
import { tokens } from '@/ui/tokens';

import { factInks } from '../MeritFacts';
import { MERIT_BASE, meritCardStops, meritInk, meritWash } from '../merit';
import { CARD_WORDMARK_BOX, cardSurfaces, cardTextGrounds, heroShineGround } from '../meritReveal';

const AA = 4.5;
const TIERS: MeritTier[] = [1, 2, 3, 4, 5];
const phases: SkyPhase[] = ['night', 'dawn', 'day', 'dusk'];
const kinds: WeatherKind[] = ['clear', 'cloudy', 'fog', 'rain', 'snow', 'storm'];
const moods: SkyMood[] = [
  ...phases.flatMap((phase) =>
    kinds.flatMap((kind) =>
      (['light', 'moderate', 'heavy'] as const).map((intensity) => ({ phase, glow: phase === 'dawn' || phase === 'dusk' ? 1 : 0, weather: { kind, intensity } }))
    )
  ),
];
/** Every share card sky: each adaptive phase × weather, and the two static looks. */
const scenes: [string, readonly string[]][] = [
  ...moods.map((m) => [`${m.phase}/${m.weather.kind}/${m.weather.intensity}`, skyBundle(m).sky.scene] as [string, readonly string[]]),
  ['static light', plainBundle('light').sky.scene],
  ['static dark', plainBundle('dark').sky.scene],
];

const ratio = (a: string, b: string) => contrastRatio(opaque(a), opaque(b));

test('every tier has its own base ink, grey to gold, and every rule names a tier', () => {
  expect(new Set(TIERS.map((t) => MERIT_BASE[t])).size).toBe(5);
  expect(MERIT_BASE[1]).toBe('#9AA3B2');
  expect(MERIT_BASE[2]).toBe(tokens.color.dark.signal.clean.text);
  expect(MERIT_BASE[5]).toBe(tokens.color.dark.gold);
  expect(MERIT_RULES.map((r) => r.tier)).toEqual([5, 4, 3, 2]);
});

describe.each(scenes)('the share card on the %s sky', (_name, scene) => {
  test('every tier ink reads at 4.5:1 on every scene stop', () => {
    for (const tier of TIERS) {
      const ink = meritInk(tier, scene);
      for (const stop of scene) expect(ratio(ink, stop)).toBeGreaterThanOrEqual(AA);
    }
  });

  test('the labels (70 % of the white ink) read at 4.5:1 on every stop too', () => {
    const { label } = factInks(3, scene, '#FFFFFF');
    for (const stop of scene) expect(ratio(label, stop)).toBeGreaterThanOrEqual(AA);
  });
});

describe.each(TIERS)('the share card on the tier %i merit gradient', (tier) => {
  const stops = meritCardStops(tier);

  test('two opaque stops, both darker than the base and the second the deeper', () => {
    expect(stops).toHaveLength(2);
    for (const s of stops) expect(s).toMatch(/^#[0-9A-F]{6}$/);
    expect(ratio('#FFFFFF', stops[1])).toBeGreaterThan(ratio('#FFFFFF', stops[0]));
    expect(ratio('#FFFFFF', stops[0])).toBeGreaterThan(ratio('#FFFFFF', MERIT_BASE[tier]));
  });

  test('white reads at 7:1 on both stops', () => {
    for (const s of stops) expect(ratio('#FFFFFF', s)).toBeGreaterThanOrEqual(7);
  });

  test("the tier's own ink reads at 4.5:1 on both stops", () => {
    const ink = meritInk(tier, stops);
    for (const s of stops) expect(ratio(ink, s)).toBeGreaterThanOrEqual(AA);
  });

  test('the gold route reads at 3:1 on both stops', () => {
    for (const s of stops) expect(ratio(tokens.color.dark.gold, s)).toBeGreaterThanOrEqual(3);
  });
});

test('the gradients keep their hues apart: five different top stops', () => {
  expect(new Set(TIERS.map((t) => meritCardStops(t)[0])).size).toBe(5);
});

/** HSL saturation (0..1) of `#rrggbb`. */
function saturation(c: string): number {
  const n = parseInt(c.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  const max = Math.max(r!, g!, b!);
  const min = Math.min(r!, g!, b!);
  const l = (max + min) / 2;
  return max === min ? 0 : (max - min) / (l > 0.5 ? 2 - max - min : max + min);
}

test('the cards grow more vivid with the tier: a near-neutral slate, a muted green, the blue, a richer violet, a metallic gold', () => {
  const s = TIERS.map((t) => saturation(meritCardStops(t)[0]));
  for (let i = 1; i < s.length; i++) expect(s[i]).toBeGreaterThan(s[i - 1]!);
  expect(s[0]).toBeLessThan(0.1);
  expect(s[4]).toBeGreaterThan(0.9);
});

describe.each(TIERS)('the tier %i share card with its shine at rest', (tier) => {
  test('the white wordmark reads at 4.5:1 wherever the ridge and band reach it', () => {
    for (const g of cardTextGrounds(tier, CARD_WORDMARK_BOX)) expect(ratio('#FFFFFF', g)).toBeGreaterThanOrEqual(AA);
  });

  test('the facts (tier ink and labels) read at 4.5:1 on the stops and everywhere under the shine', () => {
    const on = cardSurfaces(tier);
    expect(on).toHaveLength(3);
    const ink = meritInk(tier, on);
    const { label } = factInks(tier, on, '#FFFFFF');
    for (const g of [...meritCardStops(tier), ...cardTextGrounds(tier)]) {
      expect(ratio(ink, g)).toBeGreaterThanOrEqual(AA);
      expect(ratio(label, g)).toBeGreaterThanOrEqual(AA);
    }
  });
});

test('the shine leaves the gold numbers gold: tier 5 keeps its base ink on the card', () => {
  expect(meritInk(5, cardSurfaces(5))).toBe(MERIT_BASE[5]);
});

describe.each(['light', 'dark'] as const)('the recap and history in the static %s look', (scheme) => {
  const c = tokens.color[scheme];
  test('every tier ink reads at 4.5:1 on the card, a pressed row, the hero wash and its parked shine', () => {
    for (const tier of TIERS) {
      const wash = over(c.surface, meritWash(tier, scheme));
      const shined = heroShineGround(tier, scheme, wash);
      const grounds = [c.surface, wash, ...(shined ? [shined] : [])];
      const hero = meritInk(tier, grounds);
      for (const g of grounds) expect(ratio(hero, g)).toBeGreaterThanOrEqual(AA);
      // The hero's plain ink and its labels read on the shine too (nothing muted sits in the hero).
      if (shined) {
        expect(ratio(c.text, shined)).toBeGreaterThanOrEqual(AA);
        expect(ratio(factInks(tier, grounds, c.text).label, shined)).toBeGreaterThanOrEqual(AA);
      }
      const row = meritInk(tier, [c.surface, c.surfaceRaised]);
      for (const g of [c.surface, c.surfaceRaised]) expect(ratio(row, g)).toBeGreaterThanOrEqual(AA);
    }
  });

  test('the wash is soft: the page ink still reads at 4.5:1 over it, and it is at most 12 % of the base', () => {
    for (const tier of TIERS) {
      const wash = meritWash(tier, scheme);
      expect(Number(/,\s*([\d.]+)\)$/.exec(wash)?.[1])).toBeLessThanOrEqual(0.12);
      const g = over(c.surface, wash);
      for (const ink of [c.text, c.textMuted]) expect(ratio(ink, g)).toBeGreaterThanOrEqual(AA);
      const { label } = factInks(tier, [c.surface, g], c.text);
      expect(ratio(label, g)).toBeGreaterThanOrEqual(AA);
    }
  });
});

describe.each(moods.filter((m) => m.weather.intensity === 'moderate').map((m) => [`${m.phase}/${m.weather.kind}`, skyBundle(m)] as const))(
  'the recap in the adaptive %s look',
  (_name, b) => {
    test('every tier ink reads at 4.5:1 on its card, wash and parked shine', () => {
      const c = b.colors;
      for (const tier of TIERS) {
        const wash = over(opaque(c.surface), meritWash(tier, b.scheme));
        const shined = heroShineGround(tier, b.scheme, wash);
        const grounds = [c.surface, wash, ...(shined ? [shined] : [])];
        const ink = meritInk(tier, grounds);
        for (const g of grounds) expect(ratio(ink, g)).toBeGreaterThanOrEqual(AA);
      }
    });
  }
);
