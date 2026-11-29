/** @jest-environment node */
import { layerPath } from '@/features/drives/meritReveal';
import { CARD_GIF, cardGif, cardSheenSpec, decodePng, displayP3ToSrgb, encodeSheenGif, gifTier, layStill, nearestFinder, shineTake, type SheenSpec } from '@/lib/gif';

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
  // Two layers: a narrow strip leaning one way, a wider one leaning the other.
  const layers = [
    { angleDeg: 40, locations: [0, 0.5, 1], profile: [0, 1, 0], width: 12 },
    { angleDeg: -20, locations: [0, 0.5, 1], profile: [0, 1, 0], width: 20 },
  ];
  const spec = (frames: SheenSpec['frames'], take?: Uint8Array): SheenSpec => ({ layers, color: [255, 255, 255], frames, take });
  const none = { centres: [], strength: 0 };
  const pass: SheenSpec['frames'] = [
    { layers: [none, none], delay: 40 },
    { layers: [{ centres: [5], strength: 0.5 }, none], delay: 40 },
    { layers: [{ centres: [20], strength: 0.5 }, { centres: [-30], strength: 0.3 }], delay: 40 },
    { layers: [{ centres: [35, -10], strength: 0.5 }, none], delay: 40 },
    { layers: [none, none], delay: 1800 },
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
    // The light lightened its middle frame where it crossed, and the last frame is the first again.
    expect(screens[2]).not.toEqual(screens[0]);
    expect(screens[4]).toEqual(screens[0]);
  });

  test('two strips over one point light it more than either alone', async () => {
    const lit = async (second: number) => {
      const gif = readGif(await encodeSheenGif(quarters, spec([{ layers: [{ centres: [20], strength: 0.4 }, { centres: [20], strength: second }], delay: 40 }]), { pause }));
      const p = gif.palette[composite(gif)[0]![(H / 2) * W + 20]!]!;
      return p[0]! + p[1]! + p[2]!;
    };
    expect(await lit(0.4)).toBeGreaterThan(await lit(0));
  });

  test('light laid in once (layStill) lightens the image where it reaches, nowhere else', () => {
    const img = { ...quarters, data: quarters.data.slice() };
    layStill(img, { layers: [layers[0]!], color: [255, 255, 255], frame: [{ centres: [20], strength: 0.5 }] });
    const mid = ((H / 2) * W + 20) * 4;
    expect(img.data[mid]!).toBeGreaterThan(quarters.data[mid]!);
    const far = ((H - 1) * W + (W - 1)) * 4;
    expect([...img.data.subarray(far, far + 4)]).toEqual([...quarters.data.subarray(far, far + 4)]);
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

  test('one cycle of the loop: even frames, the streaks moving on by one step each, the last leading into the first', () => {
    const [w, h] = [CARD_GIF.width, CARD_GIF.height];
    const s5 = cardSheenSpec(5, w, h);
    const f = s5.frames;
    expect(f).toHaveLength(CARD_GIF.frames);
    expect(f.every((x) => x.delay === CARD_GIF.frameMs)).toBe(true);
    expect(CARD_GIF.frames * CARD_GIF.frameMs).toBeLessThanOrEqual(2600);
    // Only the streaks move; the glare is laid in once, resting.
    expect(s5.layers).toHaveLength(1);
    expect(s5.still.layers).toHaveLength(1);
    expect(s5.still.frame[0]!.strength).toBe(0.12);
    expect(f[0]!.layers[0]!.strength).toBe(0.32);
    expect(cardSheenSpec(4, w, h).frames[0]!.layers[0]!.strength).toBe(0.26);
    // Copy k of frame j sits at from + (p + j / n + k) × gap: one even step a frame, so a step past
    // the last frame lands every copy where a copy of the first frame sits (or wholly off the card).
    const { from, gap } = layerPath('streaks', w, h);
    const stepX = gap / CARD_GIF.frames;
    const lead = (k: number) => Math.min(...f[k]!.layers[0]!.centres);
    for (let k = 1; k < f.length; k++) {
      const d = lead(k) - lead(k - 1);
      expect(Math.abs(d - stepX) < 1e-6 || Math.abs(d - stepX + gap) < 1e-6).toBe(true);
    }
    const after = lead(f.length - 1) + stepX;
    expect(Math.abs(after - lead(0)) < 1e-6 || Math.abs(after - gap - lead(0)) < 1e-6).toBe(true);
    expect(lead(0)).toBeGreaterThanOrEqual(from);
  });

  test('the shine takes the card’s ground in full and spares the text and the route', () => {
    const px = syntheticCard(5, 480, 600);
    const take = shineTake(5, { width: 480, height: 600, data: px });
    const at = (x: number, y: number) => take[y * 480 + x];
    expect(at(240, 150)).toBe(255); // open ground
    expect(at(40, 460)).toBe(0); // gold score block (320 / 1.5 ≈ 307 pt down)
    expect(at(31, 525)).toBe(0); // white facts block
  });

  test.each([5, 4] as const)('a tier %i card: a looping GIF89a of one cycle, small, its text never changing, corners clear', async (tier) => {
    const [w, h] = [CARD_GIF.width, CARD_GIF.height];
    const bytes = await cardGif(makePng(w, h, syntheticCard(tier, w, h)), tier, { pause });
    expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe('GIF89a');
    // Well under the cap: about 0.6 MB.
    expect(bytes.length).toBeLessThan(800 * 1024);
    const gif = readGif(bytes);
    expect(gif.loops).toBe(0);
    expect(gif.frames).toHaveLength(CARD_GIF.frames);
    const screens = composite(gif);
    expect(screens[0]![0]).toBe(255);
    // Inside the gold score block (about 307 pt down, 33 pt in).
    const score = Math.round((307 * h) / 400) * w + Math.round((33 * w) / 320);
    for (const sc of screens) expect(sc[score]).toBe(screens[0]![score]);
    // It moves throughout: no two frames in a row alike, the last not yet the first.
    for (let k = 1; k < screens.length; k++) expect(screens[k]).not.toEqual(screens[k - 1]);
    expect(screens[screens.length - 1]).not.toEqual(screens[0]);
  });

  test('it yields every 60 rows of its own work too, and stops at a yield once cancelled or out of time', async () => {
    const [w, h] = [CARD_GIF.width, CARD_GIF.height];
    const png = makePng(w, h, syntheticCard(5, w, h));
    const bands = Math.ceil(h / 60);
    let pauses = 0;
    await cardGif(png, 5, { pause: async () => void pauses++ });
    // After the decode, the bands of the shine mask, the glare laid in, the palette's samples and
    // its 4 sampled frames, the quantizer, the bands of colour lookups, then the frames.
    expect(pauses).toBe(1 + bands + 1 + 1 + 4 + 1 + bands + CARD_GIF.frames);
    // Cancelled while the mask is still being worked out: nothing after it runs.
    let n = 0;
    await expect(cardGif(png, 5, { pause: async () => void n++, cancelled: () => n >= 3 })).rejects.toThrow('cancelled');
    expect(n).toBe(3);
    let t = 0;
    await expect(cardGif(png, 5, { pause, deadline: 2, now: () => t++ })).rejects.toThrow('out of time');
    expect(t).toBe(4);
  });
});
