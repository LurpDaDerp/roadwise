import { setShareModuleForTests } from '@drive-sense';
import { act, fireEvent, screen, within } from '@testing-library/react-native';
import * as rn from 'react-native';
import { Platform, processColor, StyleSheet } from 'react-native';
import { useState } from 'react';

import { setMapsKeyForTests } from '@/features/settings/maps';
import { ThemeProvider } from '@/ui';
import { plainBundle } from '@/ui/sky/palette';

import { draw, press, ROUTE } from '../__fixtures__/drives';
import { textsUnder } from '../__fixtures__/texts';
import { resetMapsCache } from '../RouteMap';
import { CARD_GIF } from '@/lib/gif';

import { gifCaptureSize, MAP_BAND, MAP_BOX, ShareSheet, type ShareCardData } from '../ShareCard';
import { bandAlpha, leadPath, mapCredit, mapsAvailable, MAP_TIMEOUT_MS, routePath, setAndroidShareMapForTests, shareFrame } from '../ShareMap';
import { meritCardStops, meritInk } from '../merit';
import { cardSurfaces } from '../meritReveal';

jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));
// A capture sized for the GIF is its still; the plain capture is the PNG that is shared.
jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(async (_view: unknown, opts?: { width?: number }) => (opts?.width ? 'file:///still.png' : 'file:///card.png')),
}));

// The files a share leaves: which ones were deleted is the test's to read.
const mockRemove = jest.fn<void, [string | null | undefined]>();
const mockReadFile = jest.fn<Promise<Uint8Array>, [string]>(async () => new Uint8Array([1, 2, 3]));
const mockWriteGif = jest.fn<string, [Uint8Array]>(() => 'file:///cache/ReactNative-snapshot-image-card-1.gif');
jest.mock('@/lib/shareImages', () => ({
  removeShareImage: (uri: string | null | undefined) => mockRemove(uri),
  readShareFile: (uri: string) => mockReadFile(uri),
  writeShareGif: (bytes: Uint8Array) => mockWriteGif(bytes),
}));

// The GIF itself (`src/lib/gif`'s own tests make real ones): none unless a test makes one.
const mockCardGif = jest.fn<Promise<Uint8Array>, [Uint8Array, number, { deadline?: number; cancelled?: () => boolean }]>(async () => {
  throw new Error('no GIF');
});
jest.mock('@/lib/gif', () => ({
  ...jest.requireActual<object>('@/lib/gif'),
  cardGif: (...args: [Uint8Array, number, { deadline?: number; cancelled?: () => boolean }]) => mockCardGif(...args),
}));

const mockTakeSnapshot = jest.fn<Promise<string>, [unknown]>(async () => 'file:///map.png');

jest.mock('react-native-maps', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  class MapView extends React.Component<{ onMapReady?: () => void; onMapLoaded?: () => void; testID?: string }> {
    takeSnapshot = mockTakeSnapshot;
    componentDidMount() {
      // The native map reports ready after it mounts, never during; Google's tiles load after that.
      void Promise.resolve()
        .then(() => this.props.onMapReady?.())
        .then(() => this.props.onMapLoaded?.());
    }
    render() {
      return <View {...this.props} />;
    }
  }
  return { __esModule: true, default: MapView, Marker: View, Polyline: View };
});

/** The map layers are hidden from screen readers (the card says it all), so queries look inside. */
const H = { includeHiddenElements: true } as const;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharing = () => require('expo-sharing') as { shareAsync: jest.Mock };

const data: ShareCardData = { runs: [ROUTE], miles: 12, durationS: 1440, score: 92, tier: 4, units: 'mi' };

const sheet = (visible = true, d: ShareCardData = data) => <ShareSheet visible={visible} data={d} onClose={jest.fn()} />;

/** Every string drawn on the card, in order. */
function cardTexts(): string[] {
  return textsUnder('share-card').map((x) => x.text);
}
const themed = (visible: boolean) => (
  <ThemeProvider scheme="light" reduceMotion>
    {sheet(visible)}
  </ThemeProvider>
);

/** Taps Share image and lets the share run to its end (the GIF's still waits for the card to redraw). */
async function shareTap() {
  await press(screen.getByTestId('share-image'));
  await act(async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** The snapshot arrives and its image loads into the card. */
async function mapLoads() {
  await act(async () => {});
  await fireEvent(screen.getByTestId('share-map-image', H), 'load');
}

beforeEach(() => {
  // A frame comes at once: the GIF's still waits two for the card to redraw.
  jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  resetMapsCache();
  mockTakeSnapshot.mockReset();
  mockTakeSnapshot.mockImplementation(async () => 'file:///map.png');
  sharing().shareAsync.mockClear();
  mockRemove.mockClear();
  mockReadFile.mockClear();
  mockWriteGif.mockClear();
  mockCardGif.mockReset();
  mockCardGif.mockImplementation(async () => {
    throw new Error('no GIF');
  });
});

test('Show map is off every time the sheet opens', async () => {
  const { rerender } = await draw(sheet());
  expect(screen.getByTestId('share-map-toggle')).toHaveProp('value', false);
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  expect(screen.getByTestId('share-map-toggle')).toHaveProp('value', true);
  await rerender(themed(false));
  await rerender(themed(true));
  expect(screen.getByTestId('share-map-toggle')).toHaveProp('value', false);
  expect(screen.queryByTestId('share-map', H)).toBeNull();
});

test('off: the card is the plain route sketch, no map, and Share never waits on one', async () => {
  await draw(sheet());
  expect(screen.queryByTestId('share-map', H)).toBeNull();
  expect(screen.queryByTestId('share-map-view', H)).toBeNull();
  expect(screen.queryByTestId('share-map-note')).toBeNull();
  await shareTap();
  expect(mockTakeSnapshot).not.toHaveBeenCalled();
  expect(sharing().shareAsync).toHaveBeenCalledWith('file:///card.png', expect.objectContaining({ mimeType: 'image/png' }));
});

test('on: the snapshot of the route area is the backdrop, the route is drawn over it, and the footnote says so', async () => {
  await draw(sheet());
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  expect(screen.getByTestId('share-map-view', H)).toHaveProp('userInterfaceStyle', 'dark');
  expect(screen.getByTestId('share-map-view', H)).toHaveProp('showsPointsOfInterests', false);
  expect(screen.getByTestId('share-map-view', H)).toHaveProp('scrollEnabled', false);
  expect(screen.queryByTestId('share-map-note')).toBeNull();
  await mapLoads();
  // The snapshot renders the card's own region at the card's size.
  const frame = shareFrame([ROUTE], 320, 400, MAP_BOX)!;
  expect(mockTakeSnapshot).toHaveBeenCalledWith(
    expect.objectContaining({
      width: 320,
      height: 400,
      format: 'png',
      result: 'file',
      region: expect.objectContaining({ latitudeDelta: frame.north - frame.south, longitudeDelta: frame.east - frame.west }),
    })
  );
  expect(screen.getByTestId('share-map-image', H)).toHaveProp('source', { uri: 'file:///map.png' });
  expect(screen.queryByTestId('share-map-view', H)).toBeNull();
  expect(screen.getByTestId('share-map-route', H)).toBeOnTheScreen();
  await shareTap();
  expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
});

test('the captured card image is deleted once the share sheet closes, shared or not', async () => {
  await draw(sheet());
  await shareTap();
  expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
  expect(mockRemove).toHaveBeenCalledWith('file:///card.png');
  mockRemove.mockClear();
  sharing().shareAsync.mockRejectedValueOnce(new Error('dismissed'));
  await shareTap();
  expect(screen.getByText("Couldn't share the image. Try again.")).toBeOnTheScreen();
  expect(mockRemove).toHaveBeenCalledWith('file:///card.png');
});

describe('a short phone (667 pt) with Show map offered', () => {
  type HostNode = { type: unknown; props: Record<string, unknown>; parent: HostNode | null };
  /** Whether an element sits in the sheet's scroller (rather than straight in the panel). */
  const scrolls = (el: unknown): boolean => {
    for (let node = el as HostNode | null; node && node.props.testID !== 'share-sheet'; node = node.parent) {
      if (node.type === 'RCTScrollView') return true;
    }
    return false;
  };

  test('Share image is pinned under the scrolling column, so it never scrolls off the sheet', async () => {
    await draw(sheet());
    expect(scrolls(screen.getByTestId('share-image'))).toBe(false);
    // The card and Show map scroll above it.
    expect(scrolls(screen.getByTestId('share-card'))).toBe(true);
    expect(scrolls(screen.getByTestId('share-map-toggle'))).toBe(true);
  });

  test('a failed share says so right above the pinned button, on screen without a scroll', async () => {
    await draw(sheet());
    sharing().shareAsync.mockRejectedValueOnce(new Error('dismissed'));
    await shareTap();
    expect(scrolls(screen.getByText("Couldn't share the image. Try again."))).toBe(false);
  });

  test("a map that couldn't load says so right above the pinned button too", async () => {
    mockTakeSnapshot.mockImplementation(async () => {
      throw new Error('offline');
    });
    await draw(sheet());
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    await act(async () => {});
    expect(scrolls(screen.getByTestId('share-map-error'))).toBe(false);
  });
});

test('on Android the shared card image stays for the target app to read (the stale-image sweep takes it)', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    await draw(sheet());
    await shareTap();
    expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
    expect(mockRemove).not.toHaveBeenCalledWith('file:///card.png');
  } finally {
    os.restore();
  }
});

test('the map snapshot stays while the card shows it and is deleted when Show map goes off or the sheet closes', async () => {
  const { rerender } = await draw(sheet());
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  await mapLoads();
  await shareTap();
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(mockRemove).not.toHaveBeenCalledWith('file:///map.png');
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', false);
  expect(mockRemove).toHaveBeenCalledWith('file:///map.png');
  mockRemove.mockClear();
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  await mapLoads();
  await rerender(themed(false));
  expect(mockRemove).toHaveBeenCalledWith('file:///map.png');
});

test('a snapshot that arrives after Show map went off is deleted at once', async () => {
  let arrive: (uri: string) => void = () => {};
  mockTakeSnapshot.mockImplementation(() => new Promise<string>((resolve) => (arrive = resolve)));
  await draw(sheet());
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  await act(async () => {});
  expect(mockTakeSnapshot).toHaveBeenCalledTimes(1);
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', false);
  expect(mockRemove).not.toHaveBeenCalledWith('file:///late.png');
  await act(async () => arrive('file:///late.png'));
  expect(mockRemove).toHaveBeenCalledWith('file:///late.png');
});

test('a map that fails to load says so and shares nothing; Share tries it again', async () => {
  mockTakeSnapshot.mockImplementation(async () => {
    throw new Error('offline');
  });
  await draw(sheet());
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  await act(async () => {});
  expect(screen.getByTestId('share-map-error')).toHaveTextContent(/Couldn't load the map\. Turn off Show map or try again\.$/);
  expect(screen.queryByTestId('share-map-route', H)).toBeNull();
  await shareTap();
  await act(async () => {});
  expect(mockTakeSnapshot).toHaveBeenCalledTimes(2);
  expect(sharing().shareAsync).not.toHaveBeenCalled();
  expect(screen.getByTestId('share-map-error')).toBeOnTheScreen();
  // Turning the map off shares the plain card.
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', false);
  expect(screen.queryByTestId('share-map-error')).toBeNull();
  await shareTap();
  expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
});

test('Share waits for a map still loading, and shares nothing when it never arrives', async () => {
  jest.useFakeTimers();
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { captureRef } = require('react-native-view-shot') as { captureRef: jest.Mock };
    captureRef.mockClear();
    mockTakeSnapshot.mockImplementation(() => new Promise(() => {}));
    await draw(sheet());
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    await act(async () => jest.advanceTimersByTime(MAP_TIMEOUT_MS - 1));
    expect(screen.queryByTestId('share-map-error')).toBeNull();
    // Share is pressed while the map is still loading: nothing is captured yet.
    const pressed = press(screen.getByTestId('share-image'));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(captureRef).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await pressed;
    expect(screen.getByTestId('share-map-error')).toBeOnTheScreen();
    expect(captureRef).not.toHaveBeenCalled();
    expect(sharing().shareAsync).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test('a share left waiting for the map when the sheet closes never resumes on a later map', async () => {
  let setShown: (v: boolean) => void = () => {};
  function Controlled() {
    const [shown, set] = useState(true);
    setShown = set;
    return <ShareSheet visible={shown} data={data} onClose={jest.fn()} />;
  }
  jest.useFakeTimers();
  try {
    // The first map never arrives; Share waits on it, and the sheet closes meanwhile.
    mockTakeSnapshot.mockImplementationOnce(() => new Promise(() => {}));
    await draw(<Controlled />);
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    setTimeout(() => setShown(false), 10);
    const pressed = press(screen.getByTestId('share-image'));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    jest.advanceTimersByTime(10);
    await pressed;
    // Opened again later, with Show map switched on and the map loading this time.
    await act(async () => setShown(true));
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    await mapLoads();
    expect(screen.getByTestId('share-map-route', H)).toBeOnTheScreen();
    expect(sharing().shareAsync).not.toHaveBeenCalled();
    // A tap of its own shares.
    await press(screen.getByTestId('share-image'));
    expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('the route is framed inside the box and lands on it through the same projection', () => {
  const box = MAP_BOX;
  const b = shareFrame([ROUTE], 320, 400, box)!;
  expect(b.north).toBeGreaterThan(b.south);
  expect(b.east).toBeGreaterThan(b.west);
  const d = routePath([ROUTE], b, 320, 400)!;
  const pts = [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  for (const [x, y] of pts) {
    expect(x).toBeGreaterThanOrEqual(box.left - 0.1);
    expect(x).toBeLessThanOrEqual(box.right + 0.1);
    expect(y).toBeGreaterThanOrEqual(box.top - 0.1);
    expect(y).toBeLessThanOrEqual(box.bottom + 0.1);
  }
  // The route fills the box on its longer side: tall here, so top to bottom.
  const ys = pts.map((p) => p[1]);
  expect(Math.min(...ys)).toBeCloseTo(box.top, 0);
  expect(Math.max(...ys)).toBeCloseTo(box.bottom, 0);
  // Two runs stay two subpaths; no route frames nothing.
  expect(routePath([ROUTE.slice(0, 10), ROUTE.slice(20)], b, 320, 400)!.match(/M/g)).toHaveLength(2);
  expect(shareFrame([[ROUTE[0]!]], 320, 400, box)).toBeNull();
});

test('a lead-in is framed with the route inside the box and ends where the route begins', () => {
  const parked = { lat: ROUTE[0]!.lat - 0.02, lng: ROUTE[0]!.lng - 0.01 };
  const lead = [parked, ROUTE[0]!] as const;
  const b = shareFrame([ROUTE], 320, 400, MAP_BOX, lead)!;
  const d = leadPath(lead, b, 320, 400);
  const [x0, y0, x1, y1] = d.match(/^M(-?[\d.]+) (-?[\d.]+) L(-?[\d.]+) (-?[\d.]+)$/)!.slice(1).map(Number);
  for (const [x, y] of [[x0, y0], [x1, y1]] as const) {
    expect(x).toBeGreaterThanOrEqual(MAP_BOX.left - 0.1);
    expect(x).toBeLessThanOrEqual(MAP_BOX.right + 0.1);
    expect(y).toBeGreaterThanOrEqual(MAP_BOX.top - 0.1);
    expect(y).toBeLessThanOrEqual(MAP_BOX.bottom + 0.1);
  }
  expect(routePath([ROUTE], b, 320, 400)!.startsWith(`M${x1!.toFixed(1)} ${y1!.toFixed(1)}`)).toBe(true);
  // Without one, the frame is the route's alone.
  expect(shareFrame([ROUTE], 320, 400, MAP_BOX, null)).toEqual(shareFrame([ROUTE], 320, 400, MAP_BOX));
});

test('the card draws the dashed lead-in on the sketch and on the map, with no note under it', async () => {
  const lead = [{ lat: ROUTE[0]!.lat - 0.02, lng: ROUTE[0]!.lng }, ROUTE[0]!] as const;
  await draw(sheet(true, { ...data, lead }));
  expect(screen.getByTestId('route-sketch-lead', H)).toBeOnTheScreen();
  expect(screen.queryByText(/Speeds are never shown|trimmed/)).toBeNull();
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  await mapLoads();
  expect(screen.getByTestId('share-map-lead', H)).toBeOnTheScreen();
});

test('no lead-in: none is drawn', async () => {
  await draw(sheet());
  expect(screen.queryByTestId('route-sketch-lead', H)).toBeNull();
});

test('the sky fades the map out over long eased stretches: solid behind the wordmark and the facts, soft around the route', async () => {
  // Opaque behind the wordmark (ends near y = 44) and the facts' text (starts near y = 252): 4.5:1 holds.
  expect(bandAlpha(0, MAP_BAND)).toBe(1);
  expect(bandAlpha(40, MAP_BAND)).toBe(1);
  expect(bandAlpha(252, MAP_BAND)).toBeGreaterThanOrEqual(0.97);
  expect(bandAlpha(300, MAP_BAND)).toBe(1);
  // Nothing covers the map in the clear middle, and the fades are long (never a hard edge).
  expect(bandAlpha(MAP_BAND.topEnd, MAP_BAND)).toBe(0);
  expect(bandAlpha(MAP_BAND.bottomStart, MAP_BAND)).toBe(0);
  expect(MAP_BAND.topEnd - MAP_BAND.topSolid).toBeGreaterThanOrEqual(60);
  expect(MAP_BAND.bottomSolid - MAP_BAND.bottomStart).toBeGreaterThanOrEqual(100);
  // The route's edges keep clear of both solid zones, and the sky covers them under half.
  expect(MAP_BOX.top - MAP_BAND.topSolid).toBeGreaterThanOrEqual(36);
  expect(MAP_BAND.bottomSolid - MAP_BOX.bottom).toBeGreaterThanOrEqual(48);
  expect(bandAlpha(MAP_BOX.top, MAP_BAND)).toBeLessThan(0.5);
  expect(bandAlpha(MAP_BOX.bottom, MAP_BAND)).toBeLessThan(0.5);
  // Eased: the cover only grows towards the facts, and only shrinks away from the wordmark.
  let last = 1;
  for (let y = MAP_BAND.topSolid; y <= MAP_BAND.topEnd; y += 4) {
    expect(bandAlpha(y, MAP_BAND)).toBeLessThanOrEqual(last);
    last = bandAlpha(y, MAP_BAND);
  }
  last = 0;
  for (let y = MAP_BAND.bottomStart; y <= MAP_BAND.bottomSolid; y += 4) {
    expect(bandAlpha(y, MAP_BAND)).toBeGreaterThanOrEqual(last);
    last = bandAlpha(y, MAP_BAND);
  }
  // Both gradients are multi-stop on the card, the preview and the shared image alike.
  await draw(sheet());
  await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
  for (const id of ['share-map-fade-top', 'share-map-fade-bottom']) {
    const g = screen.getByTestId(id, H);
    expect(g.props.colors.length).toBeGreaterThanOrEqual(5);
    expect(g.props.locations).toHaveLength(g.props.colors.length);
  }
});

describe('the card holds only time, distance and score', () => {
  test("a tiered drive: the wordmark, then the icon beside the score and distance and time, each labelled, in the tier's ink", async () => {
    await draw(sheet());
    expect(cardTexts()).toEqual(['RoadWise', '92', 'score', '12.0 mi', 'distance', '24 min', 'time']);
    const card = screen.getByTestId('share-card');
    expect(within(card).getByTestId('share-facts-icon', H)).toBeTruthy();
    const ink = meritInk(4, cardSurfaces(4));
    for (const id of ['share-facts-score', 'share-facts-distance', 'share-facts-time']) expect(within(card).getByTestId(id)).toHaveStyle({ color: ink });
    // no date, place, event count, rating, badge, points or tier name
    const all = cardTexts().join(' ');
    expect(all).not.toMatch(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun)|→|event|Safety Rating|Clean drive|pts?|points|merit|Home|School/i);
    expect(within(card).getByLabelText('Score 92 out of 100, 12.0 miles, 24 minutes, merit 4 of 5.')).toBeOnTheScreen();
    // A fixed-size image: its text never follows Dynamic Type.
    expect(within(card).getByTestId('share-facts-score')).toHaveProp('allowFontScaling', false);
    expect(within(card).getByTestId('share-facts-score')).toHaveStyle({ fontSize: 44 });
    expect(within(card).getByTestId('share-facts-distance')).toHaveStyle({ fontSize: 28 });
  });

  test('a tiered drive: the background is its merit gradient, with white ink', async () => {
    await draw(sheet());
    expect(screen.getByTestId('share-card-bg').props.colors).toEqual(meritCardStops(4).map((c) => processColor(c)));
    expect(screen.getByTestId('share-wordmark')).toHaveStyle({ color: '#FFFFFF' });
    const ink = meritInk(4, cardSurfaces(4));
    expect(screen.getByTestId('share-facts-score')).toHaveStyle({ color: ink });
    expect(screen.getByTestId('share-facts-distance-label')).toBeTruthy();
  });

  test('tiers 4 and 5: the ridge and the band under the text; tier 2 has no shine', async () => {
    await draw(sheet());
    // Every testID on screen, in render order (later draws on top).
    const order: string[] = [];
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as { props?: { testID?: string }; children?: unknown };
      if (node.props?.testID) order.push(node.props.testID);
      walk(node.children);
    };
    walk(screen.toJSON());
    expect(order.indexOf('share-card-bg')).toBeLessThan(order.indexOf('share-shine-ridge'));
    expect(order.indexOf('share-shine-ridge')).toBeLessThan(order.indexOf('share-shine-band'));
    expect(order.lastIndexOf('share-shine-band')).toBeLessThan(order.indexOf('share-wordmark'));
    // No map: drawn whole, never through the map's fade.
    expect(order).not.toContain('share-shine-slice');
    // Decoration: hidden from screen readers, never touchable.
    expect(screen.getByTestId('share-shine', H)).toHaveProp('pointerEvents', 'none');
    expect(screen.queryByTestId('share-shine')).toBeNull();
    await draw(sheet(true, { ...data, score: 97, miles: 30, tier: 5 }));
    expect(screen.getAllByTestId('share-shine-band', H)).toHaveLength(2);
    expect(screen.getByTestId('share-card-bg').props.colors).toEqual(meritCardStops(5).map((c) => processColor(c)));
    await draw(sheet(true, { ...data, score: 80, miles: 3, tier: 2 }));
    expect(screen.queryByTestId('share-shine', H)).toBeNull();
  });

  test('with the map on, the map fades into the merit background and the credit is 70 % white', async () => {
    await draw(sheet());
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    const fade = screen.getByTestId('share-map-fade-top', H);
    expect(fade.props.colors[0]).toBe(processColor(meritCardStops(4)[0]));
    expect(within(screen.getByTestId('share-card')).getByText('Map © Apple')).toHaveStyle({ color: 'rgba(255, 255, 255, 0.7)' });
  });

  test('with the map on, the shine fades over the map as the background does: whole by the text, gone in the clear middle', async () => {
    await draw(sheet());
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    const slices = screen.getAllByTestId('share-shine-slice', H).map((s) => StyleSheet.flatten(s.props.style) as { top: number; height: number; opacity: number });
    // Solid behind the wordmark and behind the facts…
    expect(slices[0]).toMatchObject({ top: 0, opacity: 1 });
    expect(slices.at(-1)).toMatchObject({ opacity: 1 });
    expect(slices.at(-1)!.top + slices.at(-1)!.height).toBe(400);
    // …nothing where the map shows clear (104 to 150 pt down), and easing in between.
    for (const s of slices) expect(s.top >= 104 && s.top + s.height <= 150).toBe(false);
    expect(slices.some((s) => s.opacity > 0 && s.opacity < 1)).toBe(true);
    // Every slice draws the ridge and the band through it.
    for (const s of screen.getAllByTestId('share-shine-slice', H)) expect(within(s).getAllByTestId('share-shine-band', H).length).toBeGreaterThan(0);
  });

  test('a drive with no score shows a dash, no icon, and the plain ink', async () => {
    await draw(sheet(true, { ...data, score: null, tier: null, miles: 0.3, durationS: 70 }));
    expect(cardTexts()).toEqual(['RoadWise', '—', 'score', '0.3 mi', 'distance', '1 min', 'time']);
    expect(screen.queryByTestId('share-facts-icon', H)).toBeNull();
    expect(screen.getByTestId('share-facts-score')).toHaveStyle({ color: plainBundle('light').onScene.text });
    // no tier: the hour's sky, not a merit gradient
    expect(screen.getByTestId('share-card-bg').props.colors).toEqual(plainBundle('light').sky.scene.map((c) => processColor(c)));
    expect(screen.getByLabelText('No score, 0.3 miles, 1 minute.')).toBeOnTheScreen();
  });

  test('the "Show map" switch is still there, off when the sheet opens', async () => {
    await draw(sheet());
    expect(screen.getByTestId('share-map-toggle')).toHaveProp('value', false);
  });
});

/** Stands in for the Android build's Google Maps key, or none. */
const withMapsKey = (key: string | undefined) => {
  setMapsKeyForTests({ key });
  return { restore: () => setMapsKeyForTests(undefined) };
};

describe('Android', () => {
  let restoreOS: () => void;
  const nativeShare = jest.fn(async (..._args: unknown[]) => true as unknown);
  beforeEach(() => {
    restoreOS = jest.replaceProperty(Platform, 'OS', 'android').restore;
    nativeShare.mockClear();
    nativeShare.mockResolvedValue(true);
  });
  afterEach(() => {
    restoreOS();
    setShareModuleForTests(undefined);
  });

  test('the card goes to the native chooser (Save image there), titled, with no text; the image stays for the target', async () => {
    setShareModuleForTests({ shareImage: nativeShare });
    await draw(sheet());
    await shareTap();
    expect(nativeShare).toHaveBeenCalledWith('file:///card.png', null, 'Share your drive');
    expect(sharing().shareAsync).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalledWith('file:///card.png');
  });

  test('a chooser that never opened deletes the image and says so', async () => {
    nativeShare.mockResolvedValue(false);
    setShareModuleForTests({ shareImage: nativeShare });
    await draw(sheet());
    await shareTap();
    expect(screen.getByText("Couldn't share the image. Try again.")).toBeOnTheScreen();
    expect(mockRemove).toHaveBeenCalledWith('file:///card.png');
  });

  test("Show map is off on Android (Google's snapshot may not leave the app), even with a key; iPhone keeps it", async () => {
    const key = withMapsKey('AIza-key');
    try {
      expect(mapsAvailable('android', 'AIza-key')).toBe(false);
      expect(mapsAvailable('ios', undefined)).toBe(true);
      await draw(sheet());
      expect(screen.queryByTestId('share-map-toggle')).toBeNull();
      expect(within(screen.getByTestId('share-card')).queryByText('Map data © Google')).toBeNull();
    } finally {
      key.restore();
    }
  });

  describe('with the map backdrop turned on', () => {
    beforeEach(() => setAndroidShareMapForTests(true));
    afterEach(() => setAndroidShareMapForTests(undefined));

    test('Show map needs a Google Maps key in the build; iPhone needs none', () => {
      const none = withMapsKey(undefined);
      try {
        expect(mapsAvailable('android', undefined)).toBe(false);
      } finally {
        none.restore();
      }
      // A build with a key, so the maps themselves are there (without one Android has none at all).
      const key = withMapsKey('AIza-key');
      try {
        expect(mapsAvailable('android', 'AIza-key')).toBe(true);
        expect(mapsAvailable('android', '  ')).toBe(false);
        expect(mapsAvailable('ios', undefined)).toBe(true);
        expect(mapsAvailable('web', 'AIza-key')).toBe(false);
      } finally {
        key.restore();
      }
    });

    test('with a key in a dark phone: the dark, quiet Google map is snapshotted once its tiles load, and credited to Google', async () => {
      const key = withMapsKey('AIza-key');
      const scheme = jest.spyOn(rn, 'useColorScheme').mockReturnValue('dark');
      try {
        await draw(sheet());
        await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
        const view = screen.getByTestId('share-map-view', H);
        expect(view).toHaveProp('userInterfaceStyle', 'dark');
        expect(view.props.onMapReady).toBeUndefined();
        expect(typeof view.props.onMapLoaded).toBe('function');
        expect(view.props.customMapStyle).toEqual(expect.arrayContaining([{ featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] }]));
        expect(view.props.customMapStyle).toEqual(expect.arrayContaining([{ elementType: 'geometry', stylers: [{ color: '#242424' }] }]));
        await mapLoads();
        expect(mockTakeSnapshot).toHaveBeenCalledTimes(1);
        expect(within(screen.getByTestId('share-card')).getByText('Map data © Google')).toBeOnTheScreen();
        expect(within(screen.getByTestId('share-card')).queryByText('Map © Apple')).toBeNull();
      } finally {
        scheme.mockRestore();
        key.restore();
      }
    });

    test('in a light phone the shared map is the light, quiet Google map, as the iPhone snapshot follows the phone', async () => {
      const key = withMapsKey('AIza-key');
      const scheme = jest.spyOn(rn, 'useColorScheme').mockReturnValue('light');
      try {
        await draw(sheet());
        await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
        const view = screen.getByTestId('share-map-view', H);
        expect(view).toHaveProp('userInterfaceStyle', 'light');
        expect(view.props.customMapStyle).toEqual(expect.arrayContaining([{ featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] }]));
        expect(view.props.customMapStyle).not.toEqual(expect.arrayContaining([{ elementType: 'geometry', stylers: [{ color: '#242424' }] }]));
      } finally {
        scheme.mockRestore();
        key.restore();
      }
    });

    test("the key comes from the bundle's EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY (Expo strips android.config from the app's config)", async () => {
      const before = process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY;
      try {
        process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY = 'AIza-from-env';
        expect(mapsAvailable('android')).toBe(true);
        await draw(sheet());
        expect(screen.getByTestId('share-map-toggle')).toBeOnTheScreen();
        process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY = '';
        expect(mapsAvailable('android')).toBe(false);
      } finally {
        if (before === undefined) delete process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY;
        else process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY = before;
      }
    });

    test('without a key there is no Show map', async () => {
      const key = withMapsKey(undefined);
      try {
        await draw(sheet());
        expect(screen.queryByTestId('share-map-toggle')).toBeNull();
      } finally {
        key.restore();
      }
    });
  });

  test('the credit names whose map it is', () => {
    expect(mapCredit('android')).toBe('Map data © Google');
    expect(mapCredit('ios')).toBe('Map © Apple');
  });
});

describe('tiers 4 and 5 share a looping GIF of the shine', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const capture = () => (require('react-native-view-shot') as { captureRef: jest.Mock }).captureRef;
  const GIF_URI = 'file:///cache/ReactNative-snapshot-image-card-1.gif';
  const gifBytes = new Uint8Array([71, 73, 70, 56, 57, 97]);
  const gifOptions = { mimeType: 'image/gif', UTI: 'com.compuserve.gif', dialogTitle: 'Share your drive' };
  const gold: ShareCardData = { ...data, score: 97, miles: 30, tier: 5 };

  beforeEach(() => {
    capture().mockClear();
    mockCardGif.mockImplementation(async () => gifBytes);
  });

  test('a still card with no light is captured once at 400 × 500 px, made a GIF, and shared through expo-sharing; both files go', async () => {
    let atCapture: Record<string, number> | null = null;
    capture().mockImplementationOnce(async () => {
      const inStill = within(screen.getByTestId('share-still', H));
      atCapture = {
        cards: screen.getAllByTestId('share-card', H).length,
        stillLight: inStill.queryAllByTestId('share-shine-band', H).length,
        stillRidges: inStill.queryAllByTestId('share-shine-ridge', H).length,
        bands: screen.getAllByTestId('share-shine-band', H).length,
      };
      return 'file:///still.png';
    });
    await draw(sheet(true, gold));
    await shareTap();
    expect(capture()).toHaveBeenCalledTimes(1);
    expect(capture()).toHaveBeenCalledWith(expect.anything(), { format: 'png', quality: 1, result: 'tmpfile', ...gifCaptureSize() });
    // The light is the GIF's to draw; the ridge stays in the still. The preview keeps its light
    // throughout (two copies of the band: one entering as the last leaves), and the still goes once captured.
    expect(atCapture).toEqual({ cards: 2, stillLight: 0, stillRidges: 1, bands: 2 });
    expect(screen.queryByTestId('share-still', H)).toBeNull();
    expect(screen.getAllByTestId('share-card', H)).toHaveLength(1);
    expect(mockReadFile).toHaveBeenCalledWith('file:///still.png');
    expect(mockCardGif).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), 5, expect.objectContaining({ deadline: expect.any(Number), cancelled: expect.any(Function) }));
    expect(mockWriteGif).toHaveBeenCalledWith(gifBytes);
    expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
    expect(sharing().shareAsync).toHaveBeenCalledWith(GIF_URI, gifOptions);
    expect(mockRemove).toHaveBeenCalledWith('file:///still.png');
    expect(mockRemove).toHaveBeenCalledWith(GIF_URI);
    // The preview keeps its light, and nothing says it failed.
    expect(screen.getAllByTestId('share-shine-band', H)).toHaveLength(2);
    expect(screen.queryByText("Couldn't share the image. Try again.")).toBeNull();
  });

  test('the GIF gets about 5 s from the tap, and stops when the sheet closes', async () => {
    const before = Date.now();
    await draw(sheet());
    await shareTap();
    const opts = mockCardGif.mock.calls[0]![2];
    expect(opts.deadline! - before).toBeGreaterThanOrEqual(CARD_GIF.budgetMs);
    expect(opts.deadline! - Date.now()).toBeLessThanOrEqual(CARD_GIF.budgetMs);
    expect(opts.cancelled!()).toBe(false);
    expect(mockCardGif.mock.calls[0]![1]).toBe(4);
  });

  test('the sheet closing while the GIF is made shares nothing and writes no file', async () => {
    let finish: (b: Uint8Array) => void = () => {};
    mockCardGif.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    let setShown: (v: boolean) => void = () => {};
    function Controlled() {
      const [shown, set] = useState(true);
      setShown = set;
      return <ShareSheet visible={shown} data={data} onClose={jest.fn()} />;
    }
    await draw(<Controlled />);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    // The tap's share is still making the GIF when the sheet closes.
    const pressed = press(screen.getByTestId('share-image'));
    for (let i = 0; i < 50 && mockCardGif.mock.calls.length === 0; i++) await tick();
    const { cancelled } = mockCardGif.mock.calls[0]![2];
    expect(cancelled!()).toBe(false);
    setTimeout(() => setShown(false), 0);
    for (let i = 0; i < 5; i++) await tick();
    expect(cancelled!()).toBe(true);
    finish(gifBytes);
    await pressed;
    expect(mockWriteGif).not.toHaveBeenCalled();
    expect(sharing().shareAsync).not.toHaveBeenCalled();
    expect(capture()).toHaveBeenCalledTimes(1);
  });

  test('when the GIF fails, is over 1.5 MB, or its sheet never opens, the PNG goes as before', async () => {
    const pngShared = () => expect(sharing().shareAsync).toHaveBeenLastCalledWith('file:///card.png', expect.objectContaining({ mimeType: 'image/png' }));
    // It fails. The PNG is the preview itself, its light resting in place.
    mockCardGif.mockRejectedValueOnce(new Error('bad capture'));
    let atPng: unknown = 'not captured';
    capture()
      .mockImplementationOnce(async () => 'file:///still.png')
      .mockImplementationOnce(async () => {
        const preview = screen.getAllByTestId('share-card', H).find((c) => within(c).queryAllByTestId('share-shine-band', H).length > 0);
        atPng = { previewLight: !!preview, bands: screen.queryAllByTestId('share-shine-band', H).length };
        return 'file:///card.png';
      });
    await draw(sheet());
    await shareTap();
    expect(capture()).toHaveBeenCalledTimes(2);
    expect(capture().mock.calls[1]![1]).toEqual({ format: 'png', quality: 1, result: 'tmpfile' });
    expect(capture().mock.calls[1]![0]).not.toBe(capture().mock.calls[0]![0]);
    expect(atPng).toEqual({ previewLight: true, bands: 2 });
    expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
    pngShared();
    expect(mockWriteGif).not.toHaveBeenCalled();
    expect(mockRemove).toHaveBeenCalledWith('file:///still.png');
    // Too large.
    sharing().shareAsync.mockClear();
    mockCardGif.mockResolvedValueOnce(new Uint8Array(CARD_GIF.maxBytes + 1));
    await shareTap();
    expect(mockWriteGif).not.toHaveBeenCalled();
    expect(sharing().shareAsync).toHaveBeenCalledTimes(1);
    pngShared();
    // Its sheet doesn't open: the GIF is deleted and the PNG goes.
    sharing().shareAsync.mockClear();
    mockRemove.mockClear();
    sharing().shareAsync.mockRejectedValueOnce(new Error('no sheet'));
    await shareTap();
    expect(sharing().shareAsync).toHaveBeenCalledTimes(2);
    expect(sharing().shareAsync.mock.calls[0]![0]).toBe(GIF_URI);
    pngShared();
    expect(mockRemove).toHaveBeenCalledWith(GIF_URI);
    expect(screen.queryByText("Couldn't share the image. Try again.")).toBeNull();
  });

  test('tiers 1 to 3, a drive with no score, and a card with the map on share the PNG', async () => {
    for (const d of [
      { ...data, score: 88, miles: 5, tier: 3 as const },
      { ...data, score: 80, miles: 3, tier: 2 as const },
      { ...data, score: null, tier: null },
    ]) {
      await draw(sheet(true, d));
      await shareTap();
    }
    await draw(sheet(true, gold));
    await fireEvent(screen.getByTestId('share-map-toggle'), 'valueChange', true);
    await mapLoads();
    await shareTap();
    expect(mockCardGif).not.toHaveBeenCalled();
    expect(sharing().shareAsync).toHaveBeenCalledTimes(4);
    for (const call of sharing().shareAsync.mock.calls) expect(call[1]).toEqual(expect.objectContaining({ mimeType: 'image/png' }));
  });

  test('the GIF is captured at 400 × 500 px: points on iPhone (drawn at the screen scale), pixels on Android', () => {
    expect(gifCaptureSize('ios', 3)).toEqual({ width: 400 / 3, height: 500 / 3 });
    expect(gifCaptureSize('ios', 2)).toEqual({ width: 200, height: 250 });
    expect(gifCaptureSize('android', 2.75)).toEqual({ width: 400, height: 500 });
  });

  describe('Android', () => {
    let restoreOS: () => void;
    const nativeShare = jest.fn(async (..._args: unknown[]) => true as unknown);
    beforeEach(() => {
      restoreOS = jest.replaceProperty(Platform, 'OS', 'android').restore;
      nativeShare.mockClear();
      setShareModuleForTests({ shareImage: nativeShare, shareImageTypes: ['png', 'jpeg', 'gif'] });
    });
    afterEach(() => {
      restoreOS();
      setShareModuleForTests(undefined);
    });

    test('a build whose chooser takes no GIF (no shareImageTypes, or one without it) opens expo-sharing with the GIF, never the chooser', async () => {
      for (const m of [{ shareImage: nativeShare }, { shareImage: nativeShare, shareImageTypes: ['png', 'jpeg'] }]) {
        setShareModuleForTests(m);
        nativeShare.mockClear();
        sharing().shareAsync.mockClear();
        await draw(sheet());
        await shareTap();
        expect(nativeShare).not.toHaveBeenCalled();
        expect(sharing().shareAsync).toHaveBeenCalledWith(GIF_URI, gifOptions);
        expect(mockRemove).not.toHaveBeenCalledWith(GIF_URI);
      }
    });

    test('the GIF goes to the native chooser (Save image there), titled, and stays for the target; the still goes at once', async () => {
      await draw(sheet());
      await shareTap();
      expect(capture()).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ width: 400, height: 500 }));
      expect(nativeShare).toHaveBeenCalledTimes(1);
      expect(nativeShare).toHaveBeenCalledWith(GIF_URI, null, 'Share your drive');
      expect(sharing().shareAsync).not.toHaveBeenCalled();
      expect(mockRemove).toHaveBeenCalledWith('file:///still.png');
      expect(mockRemove).not.toHaveBeenCalledWith(GIF_URI);
    });

    test('a chooser that could not open (or fails) opens expo-sharing with the GIF instead', async () => {
      nativeShare.mockResolvedValueOnce(false);
      await draw(sheet());
      await shareTap();
      expect(nativeShare).toHaveBeenCalledTimes(1);
      expect(sharing().shareAsync).toHaveBeenCalledWith(GIF_URI, gifOptions);
      expect(mockRemove).not.toHaveBeenCalledWith(GIF_URI);
      // The call itself failing goes the same way.
      nativeShare.mockClear();
      sharing().shareAsync.mockClear();
      nativeShare.mockRejectedValueOnce(new Error('no module'));
      await shareTap();
      expect(nativeShare).toHaveBeenCalledTimes(1);
      expect(sharing().shareAsync).toHaveBeenCalledWith(GIF_URI, gifOptions);
      expect(screen.queryByText("Couldn't share the image. Try again.")).toBeNull();
    });

    test('a GIF that fails falls back to the native chooser with the PNG', async () => {
      mockCardGif.mockRejectedValueOnce(new Error('out of time'));
      await draw(sheet());
      await shareTap();
      expect(nativeShare).toHaveBeenCalledWith('file:///card.png', null, 'Share your drive');
      expect(sharing().shareAsync).not.toHaveBeenCalled();
    });
  });
});
