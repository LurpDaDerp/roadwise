/** @jest-environment node */
import { CARD_GIF, cardGif, cardSheenSpec, decodePng, displayP3ToSrgb, encodeSheenGif, gifTier, nearestFinder, shineTake, type SheenSpec } from '@/lib/gif';

import { syntheticCard } from '../__fixtures__/card';
import { composite, makePng, readGif } from '../__fixtures__/codec';

const pause = async () => {};

/** A `w` × `h` RGBA image from a pixel function. */
function image(w: number, h: number, at: (x: number, y: number) => [number, number, number, number]) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(at(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}

describe('decodePng', () => {
  test('8-bit RGBA through every row filter comes back exactly', () => {
    const w = 23;
    const h = 11;
    const src = Array.from({ length: w * h * 4 }, (_, i) => (i * 37 + (i >> 3) * 11) & 255);
    const img = decodePng(makePng(w, h, src));
    expect(img.width).toBe(w);
    expect(img.height).toBe(h);
    expect(img.p3).toBe(false);
    expect([...img.data]).toEqual(src);
  });

  test('16-bit RGB keeps each sample’s high byte and is opaque', () => {
    const w = 9;
    const h = 7;
    const src = Array.from({ length: w * h * 3 }, (_, i) => (i * 2741 + 13) & 0xffff);
    const img = decodePng(makePng(w, h, src, { depth: 16, alpha: false }));
    for (let p = 0; p < w * h; p++) {
      for (let c = 0; c < 3; c++) expect(img.data[p * 4 + c]).toBe(src[p * 3 + c]! >> 8);
      expect(img.data[p * 4 + 3]).toBe(255);
    }
  });

  test('16-bit RGBA through every filter', () => {
    const w = 6;
    const h = 10;
    const src = Array.from({ length: w * h * 4 }, (_, i) => (i * 40503) & 0xffff);
    const img = decodePng(makePng(w, h, src, { depth: 16 }));
    expect([...img.data]).toEqual(src.map((s) => s >> 8));
  });

  test('a Display P3 profile is noticed, and converting keeps greys and pulls colours into sRGB', () => {
    const img = decodePng(makePng(2, 1, [128, 128, 128, 255, 200, 100, 50, 255], { profile: 'Display P3' }));
    expect(img.p3).toBe(true);
    expect(decodePng(makePng(1, 1, [0, 0, 0, 255], { profile: 'sRGB IEC61966-2.1' })).p3).toBe(false);
    displayP3ToSrgb(img);
    expect([...img.data.subarray(0, 4)]).toEqual([128, 128, 128, 255]);
    // A warm P3 orange is more saturated than sRGB can hold: red clips up, green and blue drop.
    const [r, g, b] = img.data.subarray(4, 7);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeLessThan(100);
    expect(b).toBeLessThan(50);
  });

  test('anything else throws', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow('not a PNG');
    const png = makePng(2, 2, new Array(16).fill(9));
    const interlaced = png.slice();
    interlaced[8 + 8 + 12] = 1;
    expect(() => decodePng(interlaced)).toThrow('interlaced');
    const palette = png.slice();
    palette[8 + 8 + 9] = 3;
    expect(() => decodePng(palette)).toThrow('colour type 3');
  });
});

describe('encodeSheenGif', () => {
  const W = 40;
  const H = 30;
  // Four flat quarters, far apart in colour, and a clear top-left corner.
  const quarters = image(W, H, (x, y) => {
    if (x < 3 && y < 3) return [0, 0, 0, 0];
    if (x < W / 2) return y < H / 2 ? [20, 40, 160, 255] : [200, 30, 30, 255];
    return y < H / 2 ? [10, 120, 60, 255] : [90, 60, 20, 255];
  });
  const band = { angleDeg: 40, locations: [0, 0.5, 1], profile: [0, 1, 0], width: 12, color: [255, 255, 255] as const };
  const spec = (frames: SheenSpec['frames'], take?: Uint8Array): SheenSpec => ({ band, glint: null, frames, take });
  const pass: SheenSpec['frames'] = [
    { band: null, glint: null, delay: 40 },
    { band: { centreX: 5, strength: 0.5 }, glint: null, delay: 40 },
    { band: { centreX: 20, strength: 0.5 }, glint: null, delay: 40 },
    { band: { centreX: 35, strength: 0.5 }, glint: null, delay: 40 },
    { band: null, glint: null, delay: 1800 },
  ];

  test('a looping GIF89a with one frame per step, each drawn over the last, delays kept', async () => {
    const gif = readGif(await encodeSheenGif(quarters, spec(pass), { pause }));
    expect(gif.header).toBe('GIF89a');
    expect([gif.width, gif.height]).toEqual([W, H]);
    expect(gif.loops).toBe(0);
    expect(gif.frames).toHaveLength(5);
    expect(gif.frames.map((f) => f.delay)).toEqual([40, 40, 40, 40, 1800]);
    for (const f of gif.frames) {
      expect(f.dispose).toBe(1);
      expect(f.transparent).toBe(255);
      expect([f.left, f.top, f.width, f.height]).toEqual([0, 0, W, H]);
    }
  });

  test('palette colours are exact: a flat image comes back colour for colour, its clear corner clear', async () => {
    const gif = readGif(await encodeSheenGif(quarters, spec([pass[0]!]), { pause }));
    const [screen] = composite(gif);
    for (let i = 0; i < W * H; i++) {
      const a = quarters.data[i * 4 + 3]!;
      if (a < 128) {
        expect(screen![i]).toBe(255);
        continue;
      }
      expect(gif.palette[screen![i]!]).toEqual([...quarters.data.subarray(i * 4, i * 4 + 3)]);
    }
  });

  test('the nearest palette colour is the exact nearest, never the clear index', () => {
    const palette = Array.from({ length: 255 }, (_, j) => [(j * 53) & 255, (j * 97) & 255, (j * 31) & 255]);
    palette.push([0, 0, 0]);
    const near = nearestFinder(palette, 255);
    const dist = (p: number[], r: number, g: number, b: number) => 2 * (p[0]! - r) ** 2 + 4 * (p[1]! - g) ** 2 + 3 * (p[2]! - b) ** 2;
    for (let k = 0; k < 300; k++) {
      const [r, g, b] = [(k * 71) & 255, (k * 13) & 255, (k * 191) & 255];
      const j = near(r, g, b);
      expect(j).toBeLessThan(255);
      const best = Math.min(...palette.slice(0, 255).map((p) => dist(p, r, g, b)));
      expect(dist(palette[j]!, r, g, b)).toBe(best);
      expect(near(r, g, b)).toBe(j);
    }
  });

  test('later frames carry only what changed; the rest is transparent and shows the frame before', async () => {
    const gif = readGif(await encodeSheenGif(quarters, spec(pass), { pause }));
    const screens = composite(gif);
    // The first frame is whole: only the clear corner is transparent.
    expect(gif.frames[0]!.indices.filter((v) => v === 255)).toHaveLength(9);
    for (let f = 1; f < gif.frames.length; f++) {
      const idx = gif.frames[f]!.indices;
      let drawn = 0;
      for (let i = 0; i < idx.length; i++) {
        if (idx[i] === 255) expect(screens[f]![i]).toBe(screens[f - 1]![i]);
        else {
          drawn++;
          expect(screens[f]![i]).not.toBe(screens[f - 1]![i]);
        }
      }
      expect(drawn).toBeLessThan(W * H * 0.8);
    }
    // The band lightened its middle frame where it crossed, and the last frame is the first again.
    expect(screens[2]).not.toEqual(screens[0]);
    expect(screens[4]).toEqual(screens[0]);
  });

  test('a pixel that takes none of the shine never changes', async () => {
    const take = new Uint8Array(W * H).fill(255);
    for (let y = 0; y < H; y++) for (let x = 15; x < 25; x++) take[y * W + x] = 0;
    const screens = composite(readGif(await encodeSheenGif(quarters, spec(pass, take), { pause })));
    for (const s of screens) for (let y = 0; y < H; y++) for (let x = 15; x < 25; x++) expect(s[y * W + x]).toBe(screens[0]![y * W + x]);
    expect(screens[1]).not.toEqual(screens[0]);
  });

  test('gives up past its deadline or once cancelled', async () => {
    let t = 0;
    await expect(encodeSheenGif(quarters, spec(pass), { pause, deadline: 3, now: () => t++ })).rejects.toThrow('out of time');
    let n = 0;
    await expect(encodeSheenGif(quarters, spec(pass), { pause, cancelled: () => ++n > 2 })).rejects.toThrow('cancelled');
  });
});

describe('the share card GIF', () => {
  test('tiers 4 and 5 only', () => {
    expect([1, 2, 3, 4, 5, null].map((t) => gifTier(t as never))).toEqual([false, false, false, true, true, false]);
  });

  test('24 frames: at rest, the pass left to right, the band settling, then at rest held', () => {
    const s = cardSheenSpec(5, 480, 600);
    const f = s.frames;
    expect(f).toHaveLength(1 + CARD_GIF.passFrames + CARD_GIF.settleFrames + 1);
    expect(f).toHaveLength(24);
    expect(f[0]!.band).toEqual(f[f.length - 1]!.band);
    expect(f[0]!.delay).toBe(40);
    expect(f[f.length - 1]!.delay).toBe(1800);
    expect(f.slice(0, -1).every((x) => x.delay === 40)).toBe(true);
    const pass = f.slice(1, 1 + CARD_GIF.passFrames).map((x) => x.band!.centreX);
    for (let i = 1; i < pass.length; i++) expect(pass[i]).toBeGreaterThan(pass[i - 1]!);
    expect(pass[0]).toBeLessThan(0);
    expect(pass[pass.length - 1]).toBeGreaterThan(480);
    // Passing at 0.40, parked at 0.20 (the share card's tier-5 core); the glint flares past its rest.
    expect(f[1]!.band!.strength).toBe(0.4);
    expect(f[0]!.band!.strength).toBe(0.2);
    expect(Math.max(...f.map((x) => x.glint!.opacity))).toBeGreaterThan(0.9);
    expect(f[0]!.glint).toEqual({ opacity: 0.55, scaleY: 1 });
    // Tier 4 has no glint.
    expect(cardSheenSpec(4, 480, 600).glint).toBeNull();
    expect(cardSheenSpec(4, 480, 600).frames.every((x) => x.glint === null)).toBe(true);
  });

  test('the shine takes the card’s ground in full and spares the text and the route', () => {
    const px = syntheticCard(5);
    const take = shineTake(5, { width: 480, height: 600, data: px });
    const at = (x: number, y: number) => take[y * 480 + x];
    expect(at(240, 150)).toBe(255); // open ground
    expect(at(40, 460)).toBe(0); // gold score block (320 / 1.5 ≈ 307 pt down)
    expect(at(31, 525)).toBe(0); // white facts block
  });

  test('a gold card: a GIF89a of 24 frames under the size cap, text never changing, corners clear', async () => {
    const px = syntheticCard(5);
    const bytes = await cardGif(makePng(480, 600, px), 5, { pause });
    expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe('GIF89a');
    expect(bytes.length).toBeLessThan(CARD_GIF.maxBytes);
    const gif = readGif(bytes);
    expect(gif.frames).toHaveLength(24);
    const screens = composite(gif);
    expect(screens[0]![0]).toBe(255);
    const score = 460 * 480 + 40;
    for (const s of screens) expect(s[score]).toBe(screens[0]![score]);
    expect(screens[10]).not.toEqual(screens[0]);
    expect(screens[23]).toEqual(screens[0]);
  });

  test('it yields every 60 rows of its own work too, and stops at a yield once cancelled or out of time', async () => {
    const png = makePng(480, 600, syntheticCard(5));
    let pauses = 0;
    await cardGif(png, 5, { pause: async () => void pauses++ });
    // After the decode, 10 bands of the shine mask, the palette's samples and its 5 sampled frames,
    // the quantizer, 10 bands of colour lookups, then the 24 frames.
    expect(pauses).toBe(1 + 10 + 1 + 5 + 1 + 10 + 24);
    // Cancelled while the mask is still being worked out: nothing after it runs.
    let n = 0;
    await expect(cardGif(png, 5, { pause: async () => void n++, cancelled: () => n >= 3 })).rejects.toThrow('cancelled');
    expect(n).toBe(3);
    let t = 0;
    await expect(cardGif(png, 5, { pause, deadline: 2, now: () => t++ })).rejects.toThrow('out of time');
    expect(t).toBe(4);
  });
});
