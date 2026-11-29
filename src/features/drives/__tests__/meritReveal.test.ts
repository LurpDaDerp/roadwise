// The merit reveal's one table (src/features/drives/meritReveal.ts): each tier a step up from the
// last, everything finite, and the shine's geometry exact enough for a frame export to redraw.
import type { MeritTier } from '@scoring';

import { tokens } from '@/ui/tokens';

import { burstPieces } from '../MeritBurst';
import {
  CARD_FACTS_BOX,
  CARD_SIZE,
  CARD_WORDMARK_BOX,
  GLINT,
  glintAlphaAt,
  glintFlareAt,
  MERIT_REVEAL,
  revealTimeline,
  SHINE_PROFILE,
  shineAlphaAt,
  shineStops,
  shineTravel,
  sweepCentreAt,
  sweepEase,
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

test('every reveal stops on its own within 5 s, and the top one uses nearly all of it', () => {
  for (const t of TIERS) expect(revealTimeline(t).rest).toBeLessThanOrEqual(R.max);
  expect(revealTimeline(5).rest).toBeGreaterThan(4000);
  expect(revealTimeline(1).rest).toBeLessThan(1000);
});

test('the ladder: quiet, a tick, a still glow and shine, one pass with a sparkle, two passes with a glint and confetti', () => {
  const at = (t: MeritTier) => MERIT_REVEAL[t];
  expect(at(1).haptics).toEqual([]);
  expect(at(2).haptics).toEqual([{ feel: 'tick', at: 0 }]);
  expect(at(3).haptics).toEqual([{ feel: 'medium', at: 0 }]);
  expect(at(4).haptics).toEqual([{ feel: 'success', at: 0 }]);
  expect(at(5).haptics.map((h) => h.feel)).toEqual(['thump', 'success']);
  expect(TIERS.map((t) => at(t).glow !== null)).toEqual([false, false, true, true, true]);
  expect(TIERS.map((t) => at(t).shine.mode)).toEqual(['none', 'none', 'parked', 'sweep', 'sweep']);
  expect(TIERS.map((t) => at(t).shine.sweeps)).toEqual([0, 0, 0, 1, 2]);
  expect(TIERS.map((t) => at(t).shine.glint)).toEqual([false, false, false, false, true]);
  expect(TIERS.map((t) => at(t).thump !== null)).toEqual([false, false, false, true, true]);
  expect(TIERS.map((t) => at(t).burst?.count ?? 0)).toEqual([0, 0, 0, 14, 26]);
  expect(revealTimeline(5).sweeps).toHaveLength(2);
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
  const bandWidth = MERIT_REVEAL[5].shine.band * W;

  test('a pass starts and ends wholly off the card', () => {
    const { from, to } = shineTravel(W, H, bandWidth);
    for (const centreX of [from, to])
      for (let x = 0; x <= W; x += 8) for (let y = 0; y <= H; y += 8) expect(shineAlphaAt(x, y, { height: H, centreX, bandWidth, core: 1 })).toBe(0);
    expect(sweepCentreAt(0, W, H, bandWidth)).toBeCloseTo(from);
    expect(sweepCentreAt(R.sweep, W, H, bandWidth)).toBeCloseTo(to);
    expect(sweepEase(0.5)).toBeCloseTo(0.5);
  });

  test('the band leans from upper right to lower left, brightest on its centre line', () => {
    const at = (x: number, y: number) => shineAlphaAt(x, y, { height: H, centreX: W / 2, bandWidth, core: 0.4 });
    expect(at(W / 2, H / 2)).toBeCloseTo(0.4);
    // Higher up, the centre line sits further right.
    expect(at(W / 2 + 60, H / 2 - 72)).toBeGreaterThan(0.35);
    expect(at(W / 2 - 60, H / 2 - 72)).toBeLessThan(0.1);
  });

  test("the share card's glint sits clear of its text: nothing of it over the wordmark, the facts or the map credit", () => {
    const boxes = [CARD_WORDMARK_BOX, CARD_FACTS_BOX, { left: 180, top: 380, right: 300, bottom: 400 }];
    for (const b of boxes)
      for (let x = b.left; x <= b.right; x += 2)
        for (let y = b.top; y <= b.bottom; y += 2) expect(glintAlphaAt(x, y, { width: W, height: H, opacity: GLINT.peak })).toBe(0);
    // It is there: brightest at its centre, at its resting strength.
    expect(glintAlphaAt(GLINT.x * W, GLINT.y * H, { width: W, height: H })).toBeCloseTo(GLINT.rest);
  });

  test("the glint's flare peaks as the band's centre line crosses it, on the card and on the hero", () => {
    const peak = 0.4 * R.glint;
    const cases = [
      { w: W, h: H, at: GLINT },
      { w: 343, h: 132, at: GLINT.hero },
    ];
    for (const { w, h, at } of cases) {
      const bw = MERIT_REVEAL[5].shine.band * w;
      const ms = glintFlareAt(w, h, bw, at) + peak;
      const centreX = sweepCentreAt(ms, w, h, bw);
      expect(shineAlphaAt(at.x * w, at.y * h, { height: h, centreX, bandWidth: bw, core: 1 })).toBeCloseTo(1, 2);
    }
  });

  test('the band stops carry the profile at the core strength', () => {
    expect(shineStops('#FFFFFF', 0.5)).toEqual(SHINE_PROFILE.map((a) => `rgba(255, 255, 255, ${Math.round(a * 0.5 * 1000) / 1000})`));
  });
});
