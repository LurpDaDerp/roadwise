/**
 * The oval on the aiming picture, the face range (keep the whole face inside it): its four numbers
 * and its points in the square picture and the older 4:3 and 3:4 ones; the screen draws it on the
 * picture as received, in a box of the picture's own shape on small and large phones; and,
 * composited as the screen draws it, a pixel inside the oval keeps its exact value while one
 * outside is darkened but still visible. Also: a new picture renders only the picture's layers, not
 * the oval, the ring or the hint; and DashPal turning the picture animates a quarter-turn of the
 * layers (never the oval), at once under Reduce Motion, never for an unknown orientation.
 */
import { setSecureDialogsModuleForTests } from '@drive-sense/secureDialogs';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import * as RN from 'react-native';
import { getAnimatedStyle } from 'react-native-reanimated';

import { ThemeProvider } from '@/ui';

import { AIM_BORDER } from '../aim';
import { AIM_DEFAULT_SIZE, AIM_ELLIPSE, AIM_SHADE_OPACITY, aimOval, aimShadePath, insideAimOval, jpegSize } from '../aimEllipse';
import { AIM_TURN_MS } from '../aimTurn';
import type { AimFrame } from '../protocol';
import { AIM_MAX_HEIGHT_SHARE } from '../ui/wizard/AimView';
import { StepAim } from '../ui/wizard/StepAim';

jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(async () => {}), NotificationFeedbackType: { Success: 'success' } }));
jest.mock('expo-screen-capture', () => ({ preventScreenCaptureAsync: jest.fn(async () => {}), allowScreenCaptureAsync: jest.fn(async () => {}) }));
jest.mock('expo-image', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- inside the mock factory
  const { View } = require('react-native') as typeof import('react-native');
  return { Image: (p: Record<string, unknown>) => <View {...p} /> };
});
/** Every render of the screen's Text (the hint line is one): a render of AimView shows here. */
let mockTextRenders = 0;
jest.mock('@/ui', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- inside the mock factory */
  const actual = jest.requireActual('@/ui') as typeof import('@/ui');
  const { createElement } = require('react') as typeof import('react');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const Text = (p: Parameters<typeof actual.Text>[0]) => {
    mockTextRenders += 1;
    return createElement(actual.Text, p);
  };
  return { ...actual, Text };
});

/** The window the screen sees (each phone below sets it). */
let mockWindowSize = { width: 375, height: 667 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ ...mockWindowSize, scale: 3, fontScale: 1 }),
}));

const HIDDEN = { includeHiddenElements: true } as const;

/** A minimal JPEG header: SOI, APP0 (JFIF), SOF0 with the size, EOI. */
function jpeg(width: number, height: number, tag = 0): number[] {
  return [
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9, tag,
  ];
}

describe('the oval’s geometry (the four numbers)', () => {
  test('one place: centred, 88 % of the picture’s width and 92 % of its height', () => {
    expect(AIM_ELLIPSE).toEqual({ cx: 0.5, cy: 0.5, a: 0.44, b: 0.46 });
    expect(AIM_SHADE_OPACITY).toBeGreaterThanOrEqual(0.45);
    expect(AIM_SHADE_OPACITY).toBeLessThanOrEqual(0.55);
  });

  test.each([
    [192, 192, [96, 96], [84.48, 88.32], [[96, 7.68], [96, 184.32], [11.52, 96], [180.48, 96]]],
    [192, 144, [96, 72], [84.48, 66.24], [[96, 5.76], [96, 138.24], [11.52, 72], [180.48, 72]]],
    [144, 192, [72, 96], [63.36, 88.32], [[72, 7.68], [72, 184.32], [8.64, 96], [135.36, 96]]],
  ] as const)('%i x %i: the centre, half-axes and points on the oval, inside the picture', (w, h, centre, axes, points) => {
    const o = aimOval(w, h);
    expect(o.cx).toBeCloseTo(centre[0], 5);
    expect(o.cy).toBeCloseTo(centre[1], 5);
    expect(Math.abs(o.rx - axes[0])).toBeLessThan(0.05);
    expect(Math.abs(o.ry - axes[1])).toBeLessThan(0.05);
    for (const [x, y] of points) {
      const r = ((x - o.cx) / o.rx) ** 2 + ((y - o.cy) / o.ry) ** 2;
      expect(Math.abs(r - 1)).toBeLessThan(0.01);
      // a hair inside is inside, a hair outside is not
      const dx = x - o.cx;
      const dy = y - o.cy;
      expect(insideAimOval(o.cx + dx * 0.98, o.cy + dy * 0.98, w, h)).toBe(true);
      expect(insideAimOval(o.cx + dx * 1.02, o.cy + dy * 1.02, w, h)).toBe(false);
    }
    // the oval fits the picture with a margin on every side: the corners and the edges' middles are outside
    expect(o.cx - o.rx).toBeGreaterThan(0);
    expect(o.cy - o.ry).toBeGreaterThan(0);
    for (const [x, y] of [[0, 0], [w, h], [w / 2, 1], [1, h / 2]]) expect(insideAimOval(x!, y!, w, h)).toBe(false);
  });

  test('the JPEG header gives the picture’s shape; anything else gives none', () => {
    expect(jpegSize(jpeg(192, 144))).toEqual({ width: 192, height: 144 });
    expect(jpegSize(jpeg(144, 192))).toEqual({ width: 144, height: 192 });
    expect(jpegSize([0xff, 0xd8, 0xff, 0xd9])).toBeNull();
    expect(jpegSize([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBeNull();
    // the firmware simulator's stand-in JPEG (no frame header): the default shape stays
    expect(jpegSize([0xff, 0xd8, ...new Array(40).fill(0x37), 0xff, 0xd9])).toBeNull();
    expect(jpegSize(jpeg(192, 192))).toEqual({ width: 192, height: 192 });
    expect(AIM_DEFAULT_SIZE).toEqual({ width: 192, height: 192 });
  });
});

// ——— compositing the screen's drawing over a picture ———

interface Drawn {
  w: number;
  h: number;
  /** the shade: the even-odd path's rectangle and hole, its fill and opacity */
  shade: { rect: { w: number; h: number }; hole: { cx: number; cy: number; rx: number; ry: number }; fill: string; opacity: number; rule: string };
  ring: { cx: number; cy: number; rx: number; ry: number; sw: number };
}

const num = String.raw`(-?\d+(?:\.\d+)?)`;
/** The shade's path, read strictly: a rectangle, then an oval of two half arcs (any other shape fails here). */
function parseShade(d: string): Drawn['shade']['rect'] & { hole: Drawn['shade']['hole'] } {
  const re = new RegExp(String.raw`^M0 0H${num}V${num}H0ZM${num} ${num}A${num} ${num} 0 1 0 ${num} ${num}A${num} ${num} 0 1 0 ${num} ${num}Z$`);
  const m = re.exec(d);
  if (!m) throw new Error(`unexpected shade path ${d}`);
  const v = m.slice(1).map(Number);
  const [w, h, x0, y0, rx, ry, x1, y1, rx2, ry2, x2, y2] = v as [number, number, number, number, number, number, number, number, number, number, number, number];
  expect([y1, y2, rx2, ry2, x2]).toEqual([y0, y0, rx, ry, x0]);
  expect(x1 - x0).toBeCloseTo(2 * rx, 2);
  return { w, h, hole: { cx: (x0 + x1) / 2, cy: y0, rx, ry } };
}

function drawn(): Drawn {
  const svg = screen.getByTestId('aim-overlay', HIDDEN).props as { width: number; height: number };
  const shade = screen.getByTestId('aim-shade', HIDDEN).props as { d: string; fill: unknown; fillOpacity: number; fillRule: unknown };
  const ring = screen.getByTestId('aim-ring', HIDDEN).props as { cx: number; cy: number; rx: number; ry: number; strokeWidth: number };
  const parsed = parseShade(shade.d);
  // react-native-svg hands the native side processed values: black, even-odd (0)
  const fill = typeof shade.fill === 'object' && shade.fill !== null ? `#${((shade.fill as { payload: number }).payload & 0xffffff).toString(16).padStart(6, '0')}` : String(shade.fill);
  const rule = shade.fillRule === 0 || shade.fillRule === 'evenodd' ? 'evenodd' : String(shade.fillRule);
  return {
    w: svg.width,
    h: svg.height,
    shade: { rect: { w: parsed.w, h: parsed.h }, hole: parsed.hole, fill, opacity: Number(shade.fillOpacity), rule },
    ring: { cx: Number(ring.cx), cy: Number(ring.cy), rx: Number(ring.rx), ry: Number(ring.ry), sw: Number(ring.strokeWidth) },
  };
}

/**
 * One grey pixel of the picture at (x, y) in the box, as the screen shows it: the shade (even-odd
 * over its rectangle and hole, black at its opacity) over the picture, then the ring's stroke.
 */
function composite(d: Drawn, x: number, y: number, v: number): number | 'ring' {
  const inRect = x >= 0 && y >= 0 && x <= d.shade.rect.w && y <= d.shade.rect.h;
  const { hole } = d.shade;
  const inHole = ((x - hole.cx) / hole.rx) ** 2 + ((y - hole.cy) / hole.ry) ** 2 < 1;
  const filled = (Number(inRect) + Number(inHole)) % 2 === 1;
  // the ring's stroke covers the band within sw/2 of its ellipse, measured along the ray from the
  // centre (exact on the axes, a close stand-in elsewhere for an oval this round)
  const t = Math.hypot((x - d.ring.cx) / d.ring.rx, (y - d.ring.cy) / d.ring.ry);
  const dist = Math.hypot(x - d.ring.cx, y - d.ring.cy);
  if (t > 0 && dist * Math.abs(1 - 1 / t) < d.ring.sw / 2) return 'ring';
  return filled ? v * (1 - d.shade.opacity) : v;
}

function feed() {
  const frames = new Set<(j: Uint8Array, o?: 0 | 1 | 2 | 3 | null) => void>();
  const aims = new Set<(a: AimFrame | null) => void>();
  return {
    flow: {
      onViewFrame: (fn: (j: Uint8Array, o?: 0 | 1 | 2 | 3 | null) => void) => {
        frames.add(fn);
        return () => void frames.delete(fn);
      },
      onAim: (fn: (a: AimFrame | null) => void) => {
        aims.add(fn);
        return () => void aims.delete(fn);
      },
    },
    image: (bytes: number[], orient?: 0 | 1 | 2 | 3 | null) =>
      act(() => {
        for (const fn of [...frames]) fn(Uint8Array.from(bytes), orient);
      }),
    aim: (score: number) =>
      act(() => {
        for (const fn of [...aims]) fn({ type: 'AIM', seq: 1, score, hint: score >= 90 ? 0 : 6, flags: 3, iod: 60, yaw: 0, pitch: 0 });
      }),
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  setSecureDialogsModuleForTests({ secureDialogs: jest.fn(async () => {}) });
  jest.spyOn(RN.AppState, 'addEventListener').mockImplementation(() => ({ remove: () => {} }) as ReturnType<typeof RN.AppState.addEventListener>);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  setSecureDialogsModuleForTests(undefined);
});

async function show(f: ReturnType<typeof feed>, o: { room: number; window: { width: number; height: number }; reduceMotion?: boolean }): Promise<void> {
  mockWindowSize = o.window;
  const ui: ReactElement = (
    <ThemeProvider reduceMotion={o.reduceMotion ?? true} scheme="light">
      <StepAim status="live" reason={null} holdLeftS={null} reconnecting={false} step={null} flow={f.flow} onRetry={() => {}} onNext={() => {}} />
    </ThemeProvider>
  );
  await render(ui);
  await act(() => fireEvent(screen.getByTestId('aim-room', HIDDEN), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: o.room, height: 500 } } }));
}

const PHONES = [
  { name: 'small (iPhone SE)', room: 343, window: { width: 375, height: 667 } },
  { name: 'large (Pro Max)', room: 398, window: { width: 430, height: 932 } },
] as const;

describe.each([
  ['square', 192, 192],
  ['landscape', 192, 144],
  ['portrait', 144, 192],
] as const)('the %s picture (%i x %i)', (_name, pw, ph) => {
  test.each(PHONES)('on a $name phone: a box of the picture’s shape, at most AIM_MAX_HEIGHT_SHARE of the window high; the oval scales with the picture', async (phone) => {
    const f = feed();
    await show(f, phone);
    await f.image(jpeg(pw, ph));
    const d = drawn();
    expect(d.w / d.h).toBeCloseTo(pw / ph, 3);
    expect(d.w).toBeLessThanOrEqual(phone.room);
    expect(d.h).toBeLessThanOrEqual(phone.window.height * AIM_MAX_HEIGHT_SHARE + 0.5);
    // the firmware's points, scaled from the picture to the box, lie on the shade's hole
    const k = d.w / pw;
    const o = aimOval(pw, ph);
    expect(d.shade.hole.cx).toBeCloseTo(o.cx * k, 2);
    expect(d.shade.hole.cy).toBeCloseTo(o.cy * k, 2);
    expect(d.shade.hole.rx).toBeCloseTo(o.rx * k, 2);
    expect(d.shade.hole.ry).toBeCloseTo(o.ry * k, 2);
    expect(d.shade.rect).toEqual({ w: Math.round(d.w * 1000) / 1000, h: Math.round(d.h * 1000) / 1000 });
    expect(d.shade.fill.toLowerCase()).toBe('#000000');
    expect(d.shade.rule).toBe('evenodd');
    // the ring sits just outside the oval: its inner edge on the oval's edge
    expect(d.ring.rx - d.ring.sw / 2).toBeCloseTo(d.shade.hole.rx, 2);
    expect(d.ring.ry - d.ring.sw / 2).toBeCloseTo(d.shade.hole.ry, 2);
    expect(d.ring.sw).toBe(AIM_BORDER);
  });

  test('composited over a picture: inside the oval every pixel keeps its exact value; outside it is darkened, still visible', async () => {
    const f = feed();
    await show(f, PHONES[0]);
    await f.image(jpeg(pw, ph));
    const d = drawn();
    const { hole } = d.shade;
    for (const v of [1, 77, 173, 255]) {
      // the centre, and points a hair inside the edge on each axis and a diagonal
      for (const [x, y] of [
        [hole.cx, hole.cy],
        [hole.cx, hole.cy - hole.ry + 0.5],
        [hole.cx, hole.cy + hole.ry - 0.5],
        [hole.cx - hole.rx + 0.5, hole.cy],
        [hole.cx + hole.rx - 0.5, hole.cy],
        [hole.cx + hole.rx * 0.69, hole.cy + hole.ry * 0.69],
      ] as const)
        expect(composite(d, x, y, v)).toBe(v);
      // the corners and a point just past the ring: darkened by the shade, never black
      for (const [x, y] of [
        [1, 1],
        [d.w - 1, d.h - 1],
        [hole.cx, Math.max(1, hole.cy - hole.ry - d.ring.sw - 2)],
      ] as const) {
        const out = composite(d, x, y, v);
        expect(out).toBeCloseTo(v * (1 - AIM_SHADE_OPACITY), 6);
        expect(out as number).toBeGreaterThan(0);
        expect(out as number).toBeLessThan(v);
      }
    }
    // the ring never reaches inside the oval
    expect(composite(d, hole.cx, hole.cy - hole.ry + 0.05, 100)).toBe(100);
  });
});

test('the shade path alone is the rectangle with the oval as an even-odd hole (the drawing the screen sends)', () => {
  expect(aimShadePath(192, 192)).toBe('M0 0H192V192H0ZM11.52 96A84.48 88.32 0 1 0 180.48 96A84.48 88.32 0 1 0 11.52 96Z');
});

test('a new picture renders the picture’s layers only: not the oval, the ring, the hint or the rest of the screen', async () => {
  const f = feed();
  await show(f, PHONES[1]);
  await f.image(jpeg(192, 144, 1));
  await f.aim(70);
  const before = mockTextRenders;
  const ring = screen.getByTestId('aim-ring', HIDDEN);
  for (let i = 2; i < 22; i++) await f.image(jpeg(192, 144, i));
  expect(mockTextRenders - before).toBe(0);
  expect(screen.getByTestId('aim-ring', HIDDEN)).toBe(ring);
});

describe('DashPal turning the picture', () => {
  /** The layers' turn now, in degrees (clockwise positive). */
  const turn = (): number => {
    const t = (getAnimatedStyle(screen.getByTestId('aim-turn', HIDDEN)) as { transform?: { rotate?: string }[] }).transform?.[0]?.rotate ?? '0deg';
    return parseFloat(t);
  };
  /** The back layer (still hidden) reports its picture decoded: it becomes the front one. */
  const loaded = () =>
    act(() => {
      const back = ['a', 'b']
        .map((k) => screen.queryByTestId(`aim-layer-${k}`, HIDDEN))
        .find((l) => l !== null && (RN.StyleSheet.flatten(l.props.style as object) as { opacity?: number }).opacity === 0);
      (back!.props as { onLoad(): void }).onLoad();
    });
  const advance = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  let n = 0;
  const square = () => jpeg(192, 192, ++n);

  test('a new orientation: the first picture at it starts turned to look like the last (-90 for 0 -> 1), then turns upright over AIM_TURN_MS; pictures keep coming meanwhile; the oval never turns', async () => {
    const f = feed();
    await show(f, { ...PHONES[0], reduceMotion: false });
    await f.image(square(), 0);
    await loaded();
    await advance(50);
    expect(turn()).toBeCloseTo(0, 5);
    const ring = screen.getByTestId('aim-ring', HIDDEN);
    await f.image(square(), 1);
    await loaded();
    await advance(16);
    expect(turn()).toBeLessThan(-85);
    await advance(AIM_TURN_MS / 2 - 16);
    const mid = turn();
    expect(mid).toBeGreaterThan(-90);
    expect(mid).toBeLessThan(0);
    // a picture at the same orientation mid-turn changes the picture, not the turn
    await f.image(square(), 1);
    await loaded();
    await advance(16);
    expect(turn()).toBeGreaterThanOrEqual(mid);
    await advance(AIM_TURN_MS);
    expect(turn()).toBeCloseTo(0, 5);
    // back the other way: 1 -> 0 starts at +90; a half-turn either way
    await f.image(square(), 0);
    await loaded();
    await advance(16);
    expect(turn()).toBeGreaterThan(85);
    await advance(AIM_TURN_MS + 50);
    await f.image(square(), 2);
    await loaded();
    await advance(16);
    expect(Math.abs(turn())).toBeGreaterThan(170);
    await advance(AIM_TURN_MS + 50);
    expect(turn()).toBeCloseTo(0, 5);
    // the oval and its ring are the same element throughout, never inside the turn
    expect(screen.getByTestId('aim-ring', HIDDEN)).toBe(ring);
    expect(within(screen.getByTestId('aim-turn', HIDDEN)).queryByTestId('aim-overlay', HIDDEN)).toBeNull();
  });

  test('Reduce Motion: the new orientation at once, no turn', async () => {
    const f = feed();
    await show(f, { ...PHONES[0], reduceMotion: true });
    await f.image(square(), 0);
    await loaded();
    await f.image(square(), 3);
    await loaded();
    await advance(16);
    expect(turn()).toBeCloseTo(0, 5);
  });

  test('an unknown orientation (older firmware) never turns', async () => {
    const f = feed();
    await show(f, { ...PHONES[0], reduceMotion: false });
    for (const o of [null, undefined, 1, null, 2] as const) {
      await f.image(jpeg(192, 144, ++n), o);
      await loaded();
      await advance(16);
      expect(turn()).toBeCloseTo(0, 5);
    }
  });
});
