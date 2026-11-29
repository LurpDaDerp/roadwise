// The merit reveal's one table (src/features/drives/meritReveal.ts): each tier a step up from the
// last, everything finite, and the shine's geometry exact enough for a frame export to redraw.
import type { MeritTier } from '@scoring';

import { tokens } from '@/ui/tokens';

import { burstPieces } from '../MeritBurst';
import {
  CARD_FACTS_BOX,
  CARD_SIZE,
  FADE_STEP,
  fadeSlices,
  layerAlphaAt,
  layerCentres,
  layerPath,
  MERIT_REVEAL,
  parkPhase,
  profileFromLines,
  revealTimeline,
  SHINE_LAYER_NAMES,
  SHINE_LAYERS,
  SHINE_PARK,
  shineAlphaAt,
  shineStops,
  shineTravel,
} from '../meritReveal';

const TIERS: MeritTier[] = [1, 2, 3, 4, 5];
const R = tokens.motion.reward;

test('the reveal grows with the tier: longer count, bigger landing, more moments', () => {
  const rest = TIERS.map((t) => revealTimeline(t).rest);
  for (let i = 1; i < 5; i++) {
    const [a, b] = [MERIT_REVEAL[TIERS[i - 1]!], MERIT_REVEAL[TIERS[i]!]];
    expect(b.countMs).toBeGreaterThan(a.countMs);
    expect(b.pulse).toBeGreaterThan(a.pulse);
    expect(b.enter.scale).toBeLessThanOrEqual(a.enter.scale);
    expect(rest[i]).toBeGreaterThan(rest[i - 1]!);
  }
  expect(TIERS.map((t) => MERIT_REVEAL[t].countMs)).toEqual(R.countUp);
});

test("nothing rests before the score's landing pulse has risen and come back", () => {
  for (const t of TIERS) expect(revealTimeline(t).rest).toBeGreaterThanOrEqual(revealTimeline(t).land + tokens.motion.pulse);
});

test('every landing plays out within 5 s (only a looping shine carries on), the top one longest', () => {
  for (const t of TIERS) expect(revealTimeline(t).rest).toBeLessThanOrEqual(R.max);
  expect(revealTimeline(5).rest).toBeGreaterThan(2000);
  expect(revealTimeline(1).rest).toBeLessThan(1000);
});

test('the ladder: quiet, a tick, a still glow and shine, a gliding shine with a sparkle, a brighter, quicker one with confetti', () => {
  const at = (t: MeritTier) => MERIT_REVEAL[t];
  expect(at(1).haptics).toEqual([]);
  expect(at(2).haptics).toEqual([{ feel: 'tick', at: 0 }]);
  expect(at(3).haptics).toEqual([{ feel: 'medium', at: 0 }]);
  expect(at(4).haptics).toEqual([{ feel: 'success', at: 0 }]);
  expect(at(5).haptics.map((h) => h.feel)).toEqual(['thump', 'success']);
  expect(TIERS.map((t) => at(t).glow !== null)).toEqual([false, false, true, true, true]);
  expect(TIERS.map((t) => at(t).shine.mode)).toEqual(['none', 'none', 'still', 'loop', 'loop']);
  // Slow: a cycle of several seconds; gold a little quicker and brighter than purple, purple than blue.
  expect(at(4).shine.periodMs).toBeGreaterThan(at(5).shine.periodMs);
  expect(at(5).shine.periodMs).toBeGreaterThanOrEqual(3000);
  for (const g of ['card', 'dark', 'light'] as const)
    for (const l of SHINE_LAYER_NAMES) {
      expect(at(5).shine.core[g][l]).toBeGreaterThan(at(4).shine.core[g][l]);
      expect(at(4).shine.core[g][l]).toBeGreaterThan(at(3).shine.core[g][l]);
    }
  expect(TIERS.map((t) => at(t).thump !== null)).toEqual([false, false, false, true, true]);
  expect(TIERS.map((t) => at(t).burst?.count ?? 0)).toEqual([0, 0, 0, 14, 26]);
  // Only gold breathes; purple never uses gold.
  expect(at(5).glow!.breathe).toBe(true);
  expect(at(4).glow!.color).not.toMatch(/255, 195, 0/);
  expect(JSON.stringify(at(4))).not.toMatch(/FFC300|F5A400|FFE58A/i);
});

test('the thump is a small vertical knock with a slight turn that settles to rest, never a sideways shake', () => {
  for (const t of [4, 5] as const) {
    const th = MERIT_REVEAL[t].thump!;
    expect(th.y.length).toBe(th.deg.length);
    expect(th.y.at(-1)).toBe(0);
    expect(th.deg.at(-1)).toBe(0);
    for (const v of th.y) expect(Math.abs(v)).toBeLessThanOrEqual(4);
    for (const v of th.deg) expect(Math.abs(v)).toBeLessThanOrEqual(1.2);
    expect(th.y.length * R.thumpStep).toBeLessThanOrEqual(300);
    expect(th.punch).toBeLessThanOrEqual(1.03);
    expect(th).not.toHaveProperty('x');
  }
  // Entrance scale stays within 8 %.
  for (const t of TIERS) expect(MERIT_REVEAL[t].enter.scale).toBeGreaterThanOrEqual(0.92);
});

test('a burst stays small: at most 28 pieces, each gone within the burst time', () => {
  for (const t of [4, 5] as const) {
    const b = MERIT_REVEAL[t].burst!;
    expect(b.count).toBeLessThanOrEqual(28);
    expect(b.life[1]).toBeLessThanOrEqual(R.burst);
    expect(b.shapes.strip + b.shapes.dot + b.shapes.spark).toBeCloseTo(1);
    const pieces = burstPieces(b, false, 1);
    expect(pieces).toHaveLength(b.count);
    // The same burst every time.
    expect(burstPieces(b, false, 1)).toEqual(pieces);
    for (const p of pieces) expect(b.colors).toContain(p.color);
    for (const p of burstPieces(b, true, 1)) expect(b.lightColors).toContain(p.color);
  }
  // Tier 5 throws upward.
  for (const p of burstPieces(MERIT_REVEAL[5].burst!, false, 3)) expect(p.vy).toBeLessThan(0);
});

describe('the shine geometry', () => {
  const { width: W, height: H } = CARD_SIZE;

  test('the shine is one wide band: its profile rises smoothly to a single peak of 1 and fades to 0 at both edges', () => {
    for (const name of SHINE_LAYER_NAMES) {
      const l = SHINE_LAYERS[name];
      expect(l.locations).toHaveLength(l.profile.length);
      expect(Math.max(...l.profile)).toBe(1);
      expect(l.profile[0]).toBe(0);
      expect(l.profile.at(-1)).toBe(0);
      for (let i = 1; i < l.locations.length; i++) expect(l.locations[i]!).toBeGreaterThan(l.locations[i - 1]!);
    }
    expect(SHINE_LAYER_NAMES).toEqual(['band']);
    const { profile, width } = SHINE_LAYERS.band;
    // As wide as the card, one peak in the middle, rising all the way there and falling after it.
    expect(width).toBe(1);
    const top = profile.indexOf(1);
    for (let i = 1; i <= top; i++) expect(profile[i]!).toBeGreaterThan(profile[i - 1]!);
    for (let i = top + 1; i < profile.length; i++) expect(profile[i]!).toBeLessThan(profile[i - 1]!);
    // Soft edges: a tenth of the way in, still under a fifth of the peak.
    const at = (u: number) => shineAlphaAt(u * 100, 50, { height: 100, centreX: 50, bandWidth: 100, core: 1, angle: 0, locations: SHINE_LAYERS.band.locations, profile });
    expect(at(0.1)).toBeLessThan(0.2);
    expect(at(0.5)).toBeCloseTo(1);
    // Built from lines exactly: a lone line is its own shape.
    expect(profileFromLines([{ at: 0.5, half: 0.5, peak: 2, shape: 'line' }])).toEqual({ locations: [0, 0.2, 0.35, 0.5, 0.65, 0.8, 1], profile: [0, 0.2, 0.7, 1, 0.7, 0.2, 0] });
  });

  test('a strip at either end of its travel is wholly off the card', () => {
    for (const name of SHINE_LAYER_NAMES) {
      const l = SHINE_LAYERS[name];
      const { from, to } = shineTravel(W, H, l.width * W, l.angle);
      for (const centreX of [from, to])
        for (let x = 0; x <= W; x += 8)
          for (let y = 0; y <= H; y += 8) expect(shineAlphaAt(x, y, { height: H, centreX, bandWidth: l.width * W, core: 1, angle: l.angle, locations: l.locations, profile: l.profile })).toBeLessThan(1e-9);
    }
  });

  test('the loop has no seam: a whole cycle on, every layer looks just as it did, on the card and on a hero', () => {
    for (const [w, h] of [
      [W, H],
      [343, 132],
    ] as const)
      for (const name of SHINE_LAYER_NAMES)
        for (const phase of [0, 0.13, 0.5, 0.97]) {
          const before = layerAlphaAt(name, w * 0.4, h * 0.6, { width: w, height: h, phase, core: 1 });
          expect(layerAlphaAt(name, w * 0.4, h * 0.6, { width: w, height: h, phase: phase + 1, core: 1 })).toBeCloseTo(before, 9);
          // Just before and just after the wrap the light is nearly the same (it moves on smoothly).
          const a1 = layerAlphaAt(name, w * 0.4, h * 0.6, { width: w, height: h, phase: 0.9999, core: 1 });
          const a2 = layerAlphaAt(name, w * 0.4, h * 0.6, { width: w, height: h, phase: 1.0001, core: 1 });
          expect(Math.abs(a1 - a2)).toBeLessThan(0.02);
        }
  });

  test('copies follow one another at the layer spacing, enough that one is always ready to enter', () => {
    for (const name of SHINE_LAYER_NAMES) {
      const { from, gap, copies } = layerPath(name, W, H);
      const l = SHINE_LAYERS[name];
      const { to } = shineTravel(W, H, l.width * W, l.angle);
      expect(from + copies * gap).toBeGreaterThanOrEqual(to - 1e-6);
      const cs = layerCentres(name, W, H, 0.25);
      expect(cs).toHaveLength(copies);
      for (let k = 1; k < cs.length; k++) expect(cs[k]! - cs[k - 1]!).toBeCloseTo(gap);
    }
    // The next band starts in before the last has gone: two copies, never both bright at once.
    expect(layerPath('band', W, H).copies).toBe(2);
    for (let p = 0; p < 1; p += 0.05) {
      const on = layerCentres('band', W, H, p).filter((c) => c > -W * 0.1 && c < W * 1.1);
      expect(on.length).toBeLessThanOrEqual(1);
    }
  });

  test('a layer parks where it says: a copy centred there at its park phase', () => {
    for (const where of ['card', 'hero'] as const)
      for (const name of SHINE_LAYER_NAMES) {
        const p = parkPhase(name, W, H, SHINE_PARK[where][name]);
        expect(layerCentres(name, W, H, p).some((c) => Math.abs(c - SHINE_PARK[where][name] * W) < 1e-6)).toBe(true);
      }
  });

  test('the band leans from upper right to lower left', () => {
    const l = SHINE_LAYERS.band;
    const at = (x: number, y: number) => shineAlphaAt(x, y, { height: H, centreX: W / 2, bandWidth: l.width * W, core: 1, angle: l.angle, locations: l.locations, profile: l.profile });
    // Along the lean the light holds; across it, it falls away.
    const along = at(W / 2 + 60, H / 2 - 72);
    expect(Math.abs(along - at(W / 2, H / 2))).toBeLessThan(0.05);
    expect(at(W / 2 - 60, H / 2 - 72)).toBeLessThan(along);
  });

  test('resting, the share card band keeps its brightest core off the facts', () => {
    const core = MERIT_REVEAL[5].shine.core.card.band;
    const p = parkPhase('band', W, H, SHINE_PARK.card.band);
    const b = CARD_FACTS_BOX;
    for (let x = b.left; x <= b.right; x += 4) for (let y = b.top; y <= b.bottom; y += 4) expect(layerAlphaAt('band', x, y, { width: W, height: H, phase: p, core })).toBeLessThan(core * 0.75);
  });

  test('a fade down the card becomes slices: one per strength, none where it is 0, each at its strength', () => {
    // Solid to 40, fading to nothing at 104, clear to 150, then solid again from 256 (the map's band).
    const alpha = (y: number) => (y < 40 ? 1 : y < 104 ? 1 - (y - 40) / 64 : y < 150 ? 0 : y < 256 ? (y - 150) / 106 : 1);
    const sl = fadeSlices(400, alpha);
    expect(sl[0]).toEqual({ top: 0, height: 40, opacity: 1 });
    expect(sl.at(-1)).toEqual({ top: 256, height: 144, opacity: 1 });
    for (const s of sl) {
      expect(s.opacity).toBeGreaterThan(0);
      expect(s.top >= 104 && s.top + s.height <= 150).toBe(false);
      expect(s.opacity).toBeCloseTo(alpha(s.top + Math.min(s.height, FADE_STEP) / 2), 1);
    }
    for (let i = 1; i < sl.length; i++) expect(sl[i]!.top).toBeGreaterThanOrEqual(sl[i - 1]!.top + sl[i - 1]!.height);
    // No fade at all: the whole card in one slice.
    expect(fadeSlices(400, () => 1)).toEqual([{ top: 0, height: 400, opacity: 1 }]);
  });

  test('the strip stops carry the profile at the core strength', () => {
    const { profile } = SHINE_LAYERS.band;
    expect(shineStops('#FFFFFF', 0.5, profile)).toEqual(profile.map((a) => `rgba(255, 255, 255, ${Math.round(a * 0.5 * 1000) / 1000})`));
  });
});
