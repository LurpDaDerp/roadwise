/**
 * Screen 3, the aiming picture: two image layers loaded with no cache and shown as a mirror, nothing
 * drawn on the face, the frame's colour and the hint following DashPal's AIM frames, no verdict on a
 * stale reading, the good latch with its check, haptic and announcement, the picture covered and
 * dropped the moment RoadWise leaves the front, screenshots blocked while it shows and through its
 * exit (Android's sheet dialog too), the refusals with Try again where it helps, and Next at every
 * moment.
 */
import { setSecureDialogsModuleForTests } from '@drive-sense/secureDialogs';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, StyleSheet, type AppStateStatus } from 'react-native';

import { ThemeProvider } from '@/ui';
import { tokens } from '@/ui/tokens';

import { AIM_BORDER, AIM_BORDER_GOOD, aimColor, hintText } from '../aim';
import { dashpalCopy } from '../copy';
import type { AimFrame, ViewReason } from '../protocol';
import type { AimStatus } from '../setup';
import { CAPTURE_RELEASE_MS } from '../ui/useAimCaptureGuard';
import { StepAim } from '../ui/wizard/StepAim';
import { STEP_FADE_MS, STEP_OUT_MS } from '../ui/wizard/StepTransition';
import { jpegDataUri } from '../view';

jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(async () => {}),
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-screen-capture', () => ({ preventScreenCaptureAsync: jest.fn(async () => {}), allowScreenCaptureAsync: jest.fn(async () => {}) }));
// expo-image as a plain view that keeps the props the screen gives it.
jest.mock('expo-image', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- inside the mock factory
  const { View } = require('react-native') as typeof import('react-native');
  return { Image: (p: Record<string, unknown>) => <View {...p} /> };
});
// The ring's Ellipse as a plain view that keeps every prop, Reanimated's Jest record of the animated
// props it applied (`jestAnimatedProps`) included: the colour the ring is drawn in now.
jest.mock('react-native-svg', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- inside the mock factory */
  const actual = jest.requireActual('react-native-svg') as Record<string, unknown>;
  const { View } = require('react-native') as typeof import('react-native');
  const { Component } = require('react') as typeof import('react');
  /* eslint-enable @typescript-eslint/no-require-imports */
  class Ellipse extends Component<Record<string, unknown>> {
    // Reanimated's JS updater writes through this, as it does on react-native-svg's own shapes.
    setNativeProps(): void {}
    render() {
      return <View {...this.props} />;
    }
  }
  return { ...actual, __esModule: true, default: actual.default, Ellipse };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the mocks above
const haptics = require('expo-haptics') as { notificationAsync: jest.Mock };
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the mocks above
const capture = require('expo-screen-capture') as { preventScreenCaptureAsync: jest.Mock; allowScreenCaptureAsync: jest.Mock };
/** Android's DriveSense `secureDialogs` (FLAG_SECURE on the sheet's dialog window). */
const dialogs = { secureDialogs: jest.fn(async (_key: string, _on: boolean) => {}) };

const aimCopy = dashpalCopy.wizard.aim;

/** A flow's two listener hooks, fed by the test. */
function feed() {
  const frames = new Set<(j: Uint8Array) => void>();
  const aims = new Set<(a: AimFrame | null) => void>();
  return {
    flow: {
      onViewFrame: (fn: (j: Uint8Array) => void) => {
        frames.add(fn);
        return () => void frames.delete(fn);
      },
      onAim: (fn: (a: AimFrame | null) => void) => {
        aims.add(fn);
        return () => void aims.delete(fn);
      },
    },
    image: (bytes: number[]) =>
      act(() => {
        for (const fn of [...frames]) fn(Uint8Array.from(bytes));
      }),
    aim: (score: number, hint = score >= 90 ? 0 : 6) =>
      act(() => {
        for (const fn of [...aims]) fn({ type: 'AIM', seq: 1, score, hint, flags: score >= 90 ? 7 : 3, iod: 60, yaw: 0, pitch: 0 });
      }),
    listeners: () => frames.size + aims.size,
  };
}

let appState: ((s: AppStateStatus) => void) | null = null;
let say: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  haptics.notificationAsync.mockClear();
  capture.preventScreenCaptureAsync.mockClear();
  capture.allowScreenCaptureAsync.mockClear();
  dialogs.secureDialogs.mockClear();
  setSecureDialogsModuleForTests(dialogs);
  // React Native's jest setup already mocks it: the spy is that mock, cleared here.
  say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  say.mockClear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    appState = fn as (s: AppStateStatus) => void;
    return { remove: () => void (appState = null) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  setSecureDialogsModuleForTests(undefined);
});

function Screen(p: { f: ReturnType<typeof feed>; status?: AimStatus; reason?: ViewReason | null; onNext?: () => void; onRetry?: () => void }): ReactElement {
  return (
    <StepAim
      status={p.status ?? 'live'}
      reason={p.reason ?? null}
      holdLeftS={null}
      reconnecting={false}
      step="Step 3 of 3"
      flow={p.f.flow}
      onRetry={p.onRetry ?? (() => {})}
      onNext={p.onNext ?? (() => {})}
    />
  );
}

/** The room the picture's box gets (a phone's sheet, less its margins). */
const ROOM_W = 360;

async function show(ui: ReactElement, o: { reduceMotion?: boolean; scheme?: 'light' | 'dark' } = {}) {
  const r = await render(
    <ThemeProvider reduceMotion={o.reduceMotion ?? true} scheme={o.scheme ?? 'light'}>
      {ui}
    </ThemeProvider>
  );
  const room = screen.queryByTestId('aim-room', { includeHiddenElements: true });
  if (room) await act(() => fireEvent(room, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: ROOM_W, height: 400 } } }));
  return r;
}

const HIDDEN = { includeHiddenElements: true } as const;
/** The aim ring on the oval's edge as drawn now: its colour (`#rrggbb`) and width. */
const ring = () => {
  const p = screen.getByTestId('aim-ring', HIDDEN).props as { jestAnimatedProps?: { value?: { stroke?: string } }; strokeWidth: number };
  return { stroke: rgb(p.jestAnimatedProps?.value?.stroke), strokeWidth: Number(p.strokeWidth) };
};
const strong = tokens.color.light.borderStrong.toLowerCase();
const hint = () => screen.getByTestId('aim-hint');
/** `#rrggbb` or Reanimated's `rgba(r, g, b, a)` as `#rrggbb`. */
const rgb = (c: string | undefined): string => {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c ?? '');
  return m ? `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : (c ?? '').toLowerCase();
};
const layers = () => ['a', 'b'].map((k) => screen.queryByTestId(`aim-layer-${k}`, { includeHiddenElements: true }));
const advance = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

describe('the picture', () => {
  it('two layers, no cache, no fade, shown as a mirror; the newest image loads in the back one and becomes the front once loaded', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    expect(layers()).toEqual([null, null]);
    const img = (n: number) => [0xff, 0xd8, n, 0xff, 0xd9];
    const layer = (k: 'a' | 'b') => screen.getByTestId(`aim-layer-${k}`, { includeHiddenElements: true });
    const opacity = (k: 'a' | 'b') => StyleSheet.flatten(layer(k).props.style).opacity;
    await f.image(img(1));
    expect(layer('b').props).toMatchObject({ cachePolicy: 'none', transition: 0, contentFit: 'cover', source: { uri: jpegDataUri(img(1)) } });
    expect(StyleSheet.flatten(layer('b').props.style).transform).toEqual([{ scaleX: -1 }]);
    expect(opacity('b')).toBe(0);
    await act(async () => fireEvent(layer('b'), 'load'));
    expect(opacity('b')).toBe(1);
    // The next image goes to the other layer, hidden until it loads.
    await f.image(img(2));
    expect(layer('a').props.source).toEqual({ uri: jpegDataUri(img(2)) });
    expect(opacity('a')).toBe(0);
    await act(async () => fireEvent(layer('a'), 'load'));
    expect([opacity('a'), opacity('b')]).toEqual([1, 0]);
  });

  it('a phone that decodes slower than images arrive: the loading image is never replaced, the newest waits and loads once it is shown', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    const img = (n: number) => [0xff, 0xd8, n, 0xff, 0xd9];
    const layer = (k: 'a' | 'b') => screen.getByTestId(`aim-layer-${k}`, { includeHiddenElements: true });
    const opacity = (k: 'a' | 'b') => StyleSheet.flatten(layer(k).props.style).opacity;
    const uri = (k: 'a' | 'b') => (layer(k).props.source as { uri: string }).uri;
    // The first image is still loading when two more arrive: it stays, the newest of them waits.
    await f.image(img(1));
    await f.image(img(2));
    await f.image(img(3));
    expect(uri('b')).toBe(jpegDataUri(img(1)));
    expect(screen.queryByTestId('aim-layer-a', { includeHiddenElements: true })).toBeNull();
    await act(async () => fireEvent(layer('b'), 'load'));
    expect(opacity('b')).toBe(1);
    expect(uri('a')).toBe(jpegDataUri(img(3)));
    expect(opacity('a')).toBe(0);
    // Again while image 3 loads; then it is shown and image 5 loads behind it.
    await f.image(img(4));
    await f.image(img(5));
    expect(uri('a')).toBe(jpegDataUri(img(3)));
    await act(async () => fireEvent(layer('a'), 'load'));
    expect([opacity('a'), opacity('b')]).toEqual([1, 0]);
    expect(uri('b')).toBe(jpegDataUri(img(5)));
    await act(async () => fireEvent(layer('b'), 'load'));
    expect([opacity('a'), opacity('b')]).toEqual([0, 1]);
    // An image that fails to decode is never shown, and the next one still loads.
    await f.image(img(6));
    await act(async () => fireEvent(layer('a'), 'error'));
    expect([opacity('a'), opacity('b')]).toEqual([0, 1]);
    await f.image(img(7));
    expect(uri('a')).toBe(jpegDataUri(img(7)));
    await act(async () => fireEvent(layer('a'), 'load'));
    expect(opacity('a')).toBe(1);
  });

  it('12 pictures a second on a slow phone (400 ms to decode one): never more than two layers, the loading picture is never replaced, newest wins and nothing queues', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    const img = (n: number) => [0xff, 0xd8, n >> 8, n & 0xff, 0xff, 0xd9];
    type El = { props: Record<string, unknown> };
    const opacity = (el: El) => (StyleSheet.flatten(el.props.style as object) as { opacity?: number }).opacity;
    const uriOf = (el: El) => (el.props.source as { uri: string }).uri;
    const present = () => layers().filter((l): l is NonNullable<typeof l> => l !== null);
    const loading = () => present().find((l) => opacity(l) === 0) ?? null;
    const shownUri = () => present().find((l) => opacity(l) === 1)?.props.source as { uri: string } | undefined;
    const PERIOD_MS = 83;
    const DECODE_MS = 400;
    let decodeLeft = DECODE_MS;
    let loadingUri: string | null = null;
    const shownOrder: number[] = [];
    const seq = new Map<string, number>();
    for (let n = 1; n <= 60; n++) {
      const bytes = img(n);
      seq.set(jpegDataUri(bytes), n);
      await f.image(bytes);
      expect(present().length).toBeLessThanOrEqual(2);
      const l = loading();
      // the picture being decoded stays the same until it is done
      if (loadingUri !== null && l) expect(uriOf(l)).toBe(loadingUri);
      loadingUri = l ? uriOf(l) : null;
      decodeLeft -= PERIOD_MS;
      if (decodeLeft <= 0 && l) {
        await act(async () => fireEvent(l, 'load'));
        decodeLeft = DECODE_MS;
        const shown = shownUri();
        if (shown) shownOrder.push(seq.get(shown.uri)!);
        const next = loading();
        loadingUri = next ? uriOf(next) : null;
        // what loads next is the newest picture, never one that waited behind it
        if (next) expect(seq.get(uriOf(next))).toBe(n);
      }
    }
    // shown in order, skipping the ones that came while a decode ran (about 1 in 5 shown)
    expect(shownOrder.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < shownOrder.length; i++) expect(shownOrder[i]!).toBeGreaterThan(shownOrder[i - 1]!);
    // the stream ends: the last decode finishes and the newest picture is the one shown
    for (let i = 0; i < 3 && loading(); i++) await act(async () => fireEvent(loading()!, 'load'));
    expect(seq.get(shownUri()!.uri)).toBe(60);
  });

  it('the same picture again (a still or covered lens) never stalls the layers', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    const img = (n: number) => [0xff, 0xd8, n, 0xff, 0xd9];
    const layer = (k: 'a' | 'b') => screen.getByTestId(`aim-layer-${k}`, { includeHiddenElements: true });
    const opacity = (k: 'a' | 'b') => StyleSheet.flatten(layer(k).props.style).opacity;
    const uri = (k: 'a' | 'b') => (layer(k).props.source as { uri: string }).uri;
    await f.image(img(1));
    await act(async () => fireEvent(layer('b'), 'load'));
    await f.image(img(2));
    await act(async () => fireEvent(layer('a'), 'load'));
    // Image 1 again: the back layer already holds it, so it is shown without a load.
    await f.image(img(1));
    expect([opacity('a'), opacity('b')]).toEqual([0, 1]);
    // Image 1 once more: nothing changes, and a new image still loads.
    await f.image(img(1));
    await f.image(img(8));
    expect(uri('a')).toBe(jpegDataUri(img(8)));
    await act(async () => fireEvent(layer('a'), 'load'));
    expect([opacity('a'), opacity('b')]).toEqual([1, 0]);
  });

  it('draws nothing on the face: no box, landmark, rectangle or face mark', async () => {
    const f = feed();
    const r = await show(<Screen f={f} />);
    await f.image([0xff, 0xd8, 0xff, 0xd9]);
    await f.aim(95, 0);
    const ids: string[] = [];
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      const node = n as { props?: { testID?: string }; children?: unknown[] };
      if (node.props?.testID) ids.push(node.props.testID);
      for (const c of node.children ?? []) walk(c);
    };
    walk(r.toJSON());
    expect(ids.length).toBeGreaterThan(3);
    expect(ids.filter((id) => /box|landmark|rect|face|bbox/i.test(id))).toEqual([]);
  });

  it('one element for a screen reader: an image named “What DashPal’s camera sees”, its value the hint', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    await f.aim(40, 7);
    const v = screen.getByTestId('aim-video');
    expect(v.props).toMatchObject({ accessible: true, accessibilityRole: 'image', accessibilityLabel: 'What DashPal’s camera sees', accessibilityValue: { text: hintText(7) } });
  });

  it('blocks screenshots and the app switcher’s picture while it is shown, the app’s window and (Android) the sheet’s dialog alike', async () => {
    await show(<Screen f={feed()} />);
    expect(capture.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    const key = capture.preventScreenCaptureAsync.mock.calls[0]![0] as string;
    expect(key).toMatch(/^dashpal-aim-\d+$/);
    expect(dialogs.secureDialogs.mock.calls).toEqual([[key, true]]);
    expect(capture.allowScreenCaptureAsync).not.toHaveBeenCalled();
  });

  it('keeps them blocked through its exit (the step’s slide-out still shows the last frame), then lets go of its own key only', async () => {
    expect(CAPTURE_RELEASE_MS).toBeGreaterThan(Math.max(STEP_OUT_MS, STEP_FADE_MS));
    const first = await show(<Screen f={feed()} />);
    const key = capture.preventScreenCaptureAsync.mock.calls[0]![0] as string;
    await first.unmount();
    await advance(CAPTURE_RELEASE_MS - 1);
    expect(capture.allowScreenCaptureAsync).not.toHaveBeenCalled();
    expect(dialogs.secureDialogs.mock.calls).toEqual([[key, true]]);
    // Screen 3 again within that time: its own key, which the late release leaves alone.
    await show(<Screen f={feed()} />);
    const again = capture.preventScreenCaptureAsync.mock.calls[1]![0] as string;
    expect(again).not.toBe(key);
    await advance(1);
    expect(capture.allowScreenCaptureAsync.mock.calls).toEqual([[key]]);
    expect(dialogs.secureDialogs.mock.calls).toEqual([
      [key, true],
      [again, true],
      [key, false],
    ]);
  });

  it.each(['inactive', 'background'] as const)('RoadWise %s: covered, and the images and the reading dropped in that render', async (state) => {
    const f = feed();
    await show(<Screen f={f} />);
    await f.image([0xff, 0xd8, 0xff, 0xd9]);
    await f.aim(95, 0);
    expect(layers().some(Boolean)).toBe(true);
    await act(() => appState!(state));
    expect(screen.getByTestId('aim-cover', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(layers()).toEqual([null, null]);
    expect(hint()).toHaveTextContent(aimCopy.waiting);
    // nothing is drawn over the cover
    expect(screen.queryByTestId('aim-overlay', HIDDEN)).toBeNull();
    await advance(20);
    await act(() => appState!('active'));
    expect(screen.queryByTestId('aim-cover', { includeHiddenElements: true })).toBeNull();
    expect(ring().stroke).toBe(strong);
  });
});

describe('the ring on the oval and the hint', () => {
  it.each(['light', 'dark'] as const)('%s: the ring’s colour follows the score at once under Reduce Motion; the hint follows the hint code', async (scheme) => {
    const f = feed();
    await show(<Screen f={f} />, { scheme });
    for (const [score, hintCode] of [
      [10, 1],
      [40, 2],
      [55, 6],
      [75, 9],
      [96, 0],
    ] as const) {
      await f.aim(score, hintCode);
      await advance(20);
      expect(ring().stroke).toBe(aimColor(score / 100, scheme));
      expect(hint()).toHaveTextContent(hintText(hintCode));
    }
  });

  it('no AIM for a second: a neutral ring, “Waiting for the picture…”, no verdict', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    await f.aim(30, 6);
    await advance(20);
    expect(ring().stroke).toBe(aimColor(0.3, 'light'));
    await advance(1300);
    await advance(20);
    expect(hint()).toHaveTextContent('Waiting for the picture…');
    expect(ring().stroke).toBe(strong);
    expect(screen.queryByTestId('aim-good')).toBeNull();
  });

  it('before any AIM: neutral and waiting', async () => {
    await show(<Screen f={feed()} />);
    expect(hint()).toHaveTextContent('Waiting for the picture…');
    expect(ring()).toEqual({ stroke: strong, strokeWidth: AIM_BORDER });
  });

  it('good for a second: “Good position” with a check, a wider ring, one success haptic and the announcement; it holds through one low score', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    for (let i = 0; i < 5; i++) {
      await f.aim(95, 0);
      await advance(200);
    }
    expect(screen.queryByTestId('aim-good')).toBeNull();
    await f.aim(95, 0);
    // (after the check glyph)
    expect(screen.getByTestId('aim-good')).toHaveTextContent(/Good position$/);
    expect(ring().strokeWidth).toBe(AIM_BORDER_GOOD);
    expect(haptics.notificationAsync).toHaveBeenCalledTimes(1);
    expect(haptics.notificationAsync).toHaveBeenCalledWith('success');
    expect(say).toHaveBeenLastCalledWith('Good position');
    await advance(200);
    await f.aim(60, 6);
    await advance(200);
    await f.aim(95, 0);
    expect(screen.getByTestId('aim-good')).toBeOnTheScreen();
    expect(haptics.notificationAsync).toHaveBeenCalledTimes(1);
  });

  it('a hint is said once it has held 1 s, not at every frame', async () => {
    const f = feed();
    await show(<Screen f={f} />);
    for (let i = 0; i < 4; i++) {
      await f.aim(40, 7);
      await advance(200);
    }
    expect(say.mock.calls).toEqual([]);
    for (let i = 0; i < 3; i++) {
      await f.aim(40, 7);
      await advance(200);
    }
    expect(say).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith(hintText(7));
  });

  it('without Reduce Motion the ring still reaches the score’s colour', async () => {
    const f = feed();
    await show(<Screen f={f} />, { reduceMotion: false });
    await f.aim(96, 0);
    await advance(600);
    expect(ring().stroke).toBe(aimColor(0.96, 'light'));
  });
});

describe('the states and Next', () => {
  it('starting: “Starting the camera…”; stalled: “The picture stopped. Hold on…”', async () => {
    const f = feed();
    const r = await show(<Screen f={f} status="starting" />);
    expect(hint()).toHaveTextContent('Starting the camera…');
    await r.rerender(
      <ThemeProvider reduceMotion scheme="light">
        <Screen f={f} status="stalled" />
      </ThemeProvider>
    );
    expect(hint()).toHaveTextContent('The picture stopped. Hold on…');
  });

  it.each([
    ['moving', 'Stop the car to aim DashPal.', true],
    ['drive', 'Finish your drive first.', false],
    ['budget', 'You’ve used up the aiming time for now. Press DashPal’s button 5 times to aim it again.', false],
    ['busy', 'DashPal’s camera is busy. Try again in a moment.', true],
    ['camera', 'DashPal’s camera isn’t ready. Try again in a moment.', true],
    ['memory', 'DashPal’s camera isn’t ready. Try again in a moment.', true],
    ['no_state', 'The picture stopped. Try again.', true],
    ['mtu', 'Your phone’s Bluetooth can’t show the picture. Continue without it.', false],
    ['not_allowed', 'Your other phone already aimed DashPal.', false],
    ['hold_ended', 'Setup ended. Try again.', false],
  ] as const)('refused %s: “%s”, Try again %s', async (reason, text, retry) => {
    const onRetry = jest.fn();
    await show(<Screen f={feed()} status="refused" reason={reason} onRetry={onRetry} />);
    expect(screen.getByTestId('wizard-aim-refused')).toHaveTextContent(text);
    expect(screen.queryByTestId('aim-hint')).toBeNull();
    if (retry) {
      await act(async () => fireEvent.press(screen.getByTestId('wizard-aim-retry')));
      expect(onRetry).toHaveBeenCalledTimes(1);
    } else expect(screen.queryByTestId('wizard-aim-retry')).toBeNull();
  });

  it.each(['starting', 'live', 'stalled', 'refused'] as const)('%s: Next is there and enabled', async (status) => {
    const onNext = jest.fn();
    await show(<Screen f={feed()} status={status} reason={status === 'refused' ? 'budget' : null} onNext={onNext} />);
    const next = screen.getByTestId('wizard-aim-next');
    expect(next).toHaveTextContent('Next');
    expect(next.props.accessibilityState?.disabled ?? false).toBe(false);
    await act(async () => fireEvent.press(next));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('leaves its listeners when it goes', async () => {
    const f = feed();
    const r = await show(<Screen f={f} />);
    expect(f.listeners()).toBe(2);
    await r.unmount();
    expect(f.listeners()).toBe(0);
  });
});
