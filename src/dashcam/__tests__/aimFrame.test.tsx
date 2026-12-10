/**
 * The aiming picture's box and frame: the picture shown in a box of its own shape (square, and the
 * older 4:3 and 3:4 ones) on small and large phones, with the aim frame along its edges and nothing
 * drawn on the picture; the JPEG header gives the shape. Also: a new picture renders only the
 * picture's layers, not the frame or the hint; and DashPal turning the picture animates a
 * quarter-turn of the layers (never the frame), at once under Reduce Motion, never for an unknown
 * orientation.
 */
import { setSecureDialogsModuleForTests } from '@drive-sense/secureDialogs';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import * as RN from 'react-native';
import { getAnimatedStyle } from 'react-native-reanimated';

import { ThemeProvider } from '@/ui';

import { AIM_BORDER } from '../aim';
import { AIM_TURN_MS } from '../aimTurn';
import { jpegSize } from '../jpeg';
import type { AimFrame } from '../protocol';
import { AIM_DEFAULT_SIZE, AIM_MAX_HEIGHT_SHARE } from '../ui/wizard/AimView';
import { StepAim } from '../ui/wizard/StepAim';
import { jpegDataUri } from '../view';

jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(async () => {}), NotificationFeedbackType: { Success: 'success' } }));
jest.mock('expo-screen-capture', () => ({ preventScreenCaptureAsync: jest.fn(async () => {}), allowScreenCaptureAsync: jest.fn(async () => {}) }));
/** Every render of a picture layer. */
let mockImageRenders = 0;
jest.mock('expo-image', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- inside the mock factory
  const { View } = require('react-native') as typeof import('react-native');
  return {
    Image: (p: Record<string, unknown>) => {
      mockImageRenders += 1;
      return <View {...p} />;
    },
  };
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

describe('the picture’s shape', () => {
  test('the JPEG header gives the picture’s shape; anything else gives none', () => {
    expect(jpegSize(jpeg(192, 144))).toEqual({ width: 192, height: 144 });
    expect(jpegSize(jpeg(144, 192))).toEqual({ width: 144, height: 192 });
    expect(jpegSize([0xff, 0xd8, 0xff, 0xd9])).toBeNull();
    expect(jpegSize([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBeNull();
    // the firmware simulator's stand-in JPEG (no frame header): the default shape stays
    expect(jpegSize([0xff, 0xd8, ...new Array(40).fill(0x37), 0xff, 0xd9])).toBeNull();
    expect(jpegSize(jpeg(128, 128))).toEqual({ width: 128, height: 128 });
    expect(AIM_DEFAULT_SIZE).toEqual({ width: 128, height: 128 });
  });
});

/** The box the picture is shown in, and the frame drawn along its edges. */
function drawn() {
  const box = screen.getByTestId('aim-video', HIDDEN);
  const b = RN.StyleSheet.flatten(box.props.style as object) as { width: number; aspectRatio: number; borderRadius: number };
  const f = RN.StyleSheet.flatten(screen.getByTestId('aim-frame', HIDDEN).props.style as object) as Record<string, number | string>;
  return { w: b.width, h: b.width / b.aspectRatio, radius: b.borderRadius, frame: f };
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
  ['square', 128, 128],
  ['landscape', 192, 144],
  ['portrait', 144, 192],
] as const)('the %s picture (%i x %i)', (_name, pw, ph) => {
  test.each(PHONES)('on a $name phone: a box of the picture’s shape, at most AIM_MAX_HEIGHT_SHARE of the window high, the frame along its edges', async (phone) => {
    const f = feed();
    await show(f, phone);
    await f.image(jpeg(pw, ph));
    const d = drawn();
    expect(d.w / d.h).toBeCloseTo(pw / ph, 3);
    expect(d.w).toBeLessThanOrEqual(phone.room);
    expect(d.h).toBeLessThanOrEqual(phone.window.height * AIM_MAX_HEIGHT_SHARE + 0.5);
    // the frame fills the box, follows its corners and draws nothing inside it
    expect(d.frame).toMatchObject({ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: d.radius, borderWidth: AIM_BORDER });
    expect(d.frame.backgroundColor).toBeUndefined();
    // no oval, no shade: nothing else is drawn over the picture
    expect(screen.queryByTestId('aim-overlay', HIDDEN)).toBeNull();
    expect(screen.queryByTestId('aim-shade', HIDDEN)).toBeNull();
  });
});

test('a new picture renders the picture’s layers only: not the frame, the hint or the rest of the screen', async () => {
  const f = feed();
  await show(f, PHONES[1]);
  await f.image(jpeg(192, 144, 1));
  await f.aim(70);
  const before = mockTextRenders;
  const ring = screen.getByTestId('aim-frame', HIDDEN);
  for (let i = 2; i < 22; i++) await f.image(jpeg(192, 144, i));
  expect(mockTextRenders - before).toBe(0);
  expect(screen.getByTestId('aim-frame', HIDDEN)).toBe(ring);
});

test('pictures arriving while the back layer still decodes render nothing; its load shows the newest of them', async () => {
  const f = feed();
  await show(f, PHONES[1]);
  await f.image(jpeg(192, 144, 1));
  const back = () =>
    ['a', 'b'].map((k) => screen.queryByTestId(`aim-layer-${k}`, HIDDEN)).find((l) => l !== null && (RN.StyleSheet.flatten(l.props.style as object) as { opacity?: number }).opacity === 0)!;
  const uri = (el: { props: Record<string, unknown> }) => (el.props.source as { uri: string }).uri;
  const before = mockImageRenders;
  for (let i = 2; i < 12; i++) await f.image(jpeg(192, 144, i));
  expect(mockImageRenders - before).toBe(0);
  await act(() => (back().props as { onLoad(): void }).onLoad());
  // the first picture is the front one now, and the newest waiting one loads behind it
  expect(uri(back())).toBe(jpegDataUri(Uint8Array.from(jpeg(192, 144, 11))));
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
  const square = () => jpeg(128, 128, ++n);

  test('a new orientation: the first picture at it starts turned to look like the last (-90 for 0 -> 1), then turns upright over AIM_TURN_MS; pictures keep coming meanwhile; the frame never turns', async () => {
    const f = feed();
    await show(f, { ...PHONES[0], reduceMotion: false });
    await f.image(square(), 0);
    await loaded();
    await advance(50);
    expect(turn()).toBeCloseTo(0, 5);
    const ring = screen.getByTestId('aim-frame', HIDDEN);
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
    // the frame is the same element throughout, never inside the turn
    expect(screen.getByTestId('aim-frame', HIDDEN)).toBe(ring);
    expect(within(screen.getByTestId('aim-turn', HIDDEN)).queryByTestId('aim-frame', HIDDEN)).toBeNull();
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
