import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { driveMerit } from '@scoring';
import { AppState, type AppStateStatus } from 'react-native';
import { getAnimatedStyle } from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { publishUnits, resetUnitsForTests } from '@/data/queries/units';
import { contrastRatio, SHEET_DISMISS_FALLBACK_MS, ThemeProvider, tokens } from '@/ui';
import { opaque, over } from '@/ui/sky/color';
import { plainBundle } from '@/ui/sky/palette';

import { DAY, draw, drive, event, HOUR, NOW, press, ROUTE } from '../__fixtures__/drives';
import { meritInk, meritWash } from '../merit';
import { heroShineGround } from '../meritReveal';
import { SummaryView, type SummaryViewProps } from '../SummaryView';

jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn(async () => 'file:///card.png') }));
// The "Save as Home?" card reads the phone's drives and places; it has its own tests (src/features/places).
jest.mock('@/features/places/DrivePlacePrompt', () => ({ DrivePlacePrompt: () => null }));
// The merit reveal's feels, by name.
const mockFeel = jest.fn();
jest.mock('@/ui/haptics', () => ({
  haptics: new Proxy({}, { get: (_t, feel: string) => () => mockFeel(feel) }),
}));

// Dynamic Type at the phone's default (jest's own window says 2×).
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 750, height: 1334, scale: 2, fontScale: 1 }),
}));

const NO_POINTS = /\bpoints?\b|\bpts\b|streak|freeze|\blevel\b|Estimate|Scoring/i;

const props = (over: Partial<SummaryViewProps> = {}): SummaryViewProps => ({
  drive: drive(),
  events: [event()],
  fresh: false,
  notDrivingLeft: 2,
  now: NOW,
  onBack: jest.fn(),
  onReport: jest.fn(async () => undefined),
  onNotDriving: jest.fn(async () => undefined),
  ...over,
});

/** Every testID on screen, in render order. */
function testIds(): string[] {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const node = n as { props?: { testID?: string }; children?: unknown };
    if (node.props?.testID) out.push(node.props.testID);
    walk(node.children);
  };
  walk(screen.toJSON());
  return out;
}

const light = plainBundle('light').colors;

test('top to bottom: time and distance, the route map, then the hero with Share beside it, then the events', async () => {
  await draw(<SummaryView {...props()} />);
  const ids = testIds();
  const at = (id: string) => ids.indexOf(id);
  expect(at('summary-trip')).toBeGreaterThan(-1);
  expect(at('summary-trip')).toBeLessThan(at('route-map'));
  expect(at('route-map')).toBeLessThan(at('summary-score-card'));
  expect(at('summary-hero')).toBeLessThan(at('summary-facts'));
  expect(at('summary-facts')).toBeLessThan(at('share'));
  expect(at('share')).toBeLessThan(at('event-list'));
  // Share sits in the hero's own row, right beside the facts.
  expect(within(screen.getByTestId('summary-hero')).getByTestId('share')).toBeOnTheScreen();
  const trip = screen.getByTestId('summary-trip');
  expect(within(trip).getByText('24 min · 12.0 mi')).toBeOnTheScreen();
  expect(within(trip).getByText(/^Mon, Oct 5 · /)).toBeOnTheScreen();
  expect(trip).toHaveProp('accessibilityLabel', expect.stringMatching(/^24 minutes, 12\.0 miles\. Home to School\. Mon, Oct 5, /));
  expect(JSON.stringify(screen.toJSON())).not.toMatch(NO_POINTS);
});

const TRACE = { widthS: 60, points: Array.from({ length: 24 }, (_, i) => ({ t: i * 60, v: 20 + i, l: 35 })) };

test('the speed chart is its own card right after the score card, and never inside the share card', async () => {
  await draw(<SummaryView {...props({ drive: drive({ speedTrace: TRACE }) })} />);
  const ids = testIds();
  const at = (id: string) => ids.indexOf(id);
  expect(at('speed-chart-card')).toBeGreaterThan(at('event-list'));
  expect(at('speed-chart-card')).toBeGreaterThan(at('summary-score-card'));
  expect(within(screen.getByTestId('summary-score-card')).queryByTestId('speed-chart-card')).toBeNull();
  expect(JSON.stringify(screen.toJSON())).not.toMatch(NO_POINTS);
  // A drive without a trace (recorded before it, restored) shows none.
  await draw(<SummaryView {...props()} />);
  expect(screen.queryByTestId('speed-chart-card')).toBeNull();
});

test("like the events, the speed chart shows on a too-short drive but never on one in progress or marked as not driving", async () => {
  const speeding = [event({ id: 's1', type: 'speeding', tier: 'moderate', startedAt: NOW - 2 * HOUR + 5 * 60_000, durationS: 70 })];
  await draw(<SummaryView {...props({ events: speeding, drive: drive({ speedTrace: TRACE, status: 'unscored', reason: 'too_short' }) })} />);
  expect(screen.getByTestId('speed-chart-card')).toBeOnTheScreen();
  for (const over of [{ status: 'not_driving' }, { status: 'recording' }] as const) {
    await draw(<SummaryView {...props({ events: speeding, drive: drive({ speedTrace: TRACE, ...over }) })} />);
    expect(screen.queryByTestId('speed-chart-card')).toBeNull();
    expect(screen.queryByTestId('speed-chart-band')).toBeNull();
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/Over the limit/);
  }
});

describe('the practice row (Permit mode)', () => {
  const practice = { dayMin: 18, nightMin: 6, supervisor: 'Dad' };

  test('in the score card, under the hero and above the events; none without one', async () => {
    await draw(<SummaryView {...props({ practice, onPracticeSupervisor: jest.fn(async () => true) })} />);
    const ids = testIds();
    const at = (id: string) => ids.indexOf(id);
    expect(within(screen.getByTestId('summary-score-card')).getByTestId('summary-practice')).toBeOnTheScreen();
    expect(at('summary-hero')).toBeLessThan(at('summary-practice'));
    expect(at('summary-practice')).toBeLessThan(at('event-list'));
    expect(screen.getByTestId('summary-practice-line')).toHaveTextContent('24 min · 6 min at night · with Dad');
    expect(JSON.stringify(screen.toJSON())).not.toMatch(NO_POINTS);
    await draw(<SummaryView {...props()} />);
    expect(screen.queryByTestId('summary-practice')).toBeNull();
  });

  test('a too-short practice drive still shows it', async () => {
    await draw(<SummaryView {...props({ drive: drive({ status: 'unscored', reason: 'too_short' }), practice, onPracticeSupervisor: jest.fn(async () => true) })} />);
    expect(screen.getByTestId('state-too-short')).toBeOnTheScreen();
    expect(screen.getByTestId('summary-practice')).toBeOnTheScreen();
  });
});

describe('the commute line', () => {
  const fewer = { kind: 'fewer', text: 'Fewer events than your usual Home → School', spoken: 'Fewer events than your usual Home to School' } as const;

  test('sits in the score card under the hero, above the events', async () => {
    await draw(<SummaryView {...props({ commute: fewer })} />);
    const ids = testIds();
    const at = (id: string) => ids.indexOf(id);
    expect(at('summary-commute')).toBeGreaterThan(at('summary-hero'));
    expect(at('summary-commute')).toBeLessThan(at('event-list'));
    expect(within(screen.getByTestId('summary-score-card')).getByTestId('summary-commute')).toHaveTextContent(/Fewer events than your usual Home → School$/);
    expect(screen.getByTestId('summary-commute')).toHaveProp('accessibilityLabel', 'Fewer events than your usual Home to School');
    expect(JSON.stringify(screen.toJSON())).not.toMatch(NO_POINTS);
  });

  test('none without one, and none on a drive with no score', async () => {
    await draw(<SummaryView {...props()} />);
    expect(screen.queryByTestId('summary-commute')).toBeNull();
    await draw(<SummaryView {...props({ commute: fewer, drive: drive({ status: 'not_driving' }) })} />);
    expect(screen.queryByTestId('summary-commute')).toBeNull();
  });
});

describe('the lead-in from where the drive began', () => {
  const H = { includeHiddenElements: true } as const;
  const parked = { lat: ROUTE[0]!.lat - 0.002, lng: ROUTE[0]!.lng };
  // No maps module under jest: the map's place shows the sketch once laid out, lead-in and all.
  const laidOut = async () => {
    await fireEvent(screen.getByTestId('map-unavailable', H), 'layout', { nativeEvent: { layout: { width: 340, height: 340 } } });
  };

  test('a drive that began 30 m or more before its route draws it dashed', async () => {
    await draw(<SummaryView {...props({ drive: drive({ start: parked }) })} />);
    await laidOut();
    expect(screen.getByTestId('route-sketch-lead', H)).toBeOnTheScreen();
  });

  test.each([
    ['began at its first point', { start: ROUTE[0]! }],
    ['has no start (restored, or recorded before the whole route was kept)', {}],
  ])('a drive that %s draws none', async (_name, over) => {
    await draw(<SummaryView {...props({ drive: drive(over) })} />);
    await laidOut();
    expect(screen.queryByTestId('route-sketch-lead', H)).toBeNull();
  });
});

test('the route map gets the drive’s ends: its summary names them as the “from → to” line does', async () => {
  await draw(<SummaryView {...props()} />);
  expect(screen.getByTestId('map-unavailable', { includeHiddenElements: true })).toHaveProp('accessibilityLabel', expect.stringMatching(/^Route map, from Home to School, /));
});

describe('the hero mirrors the share card', () => {
  test('the tier icon beside the score, then distance and time, labelled, all three in the tier ink on its wash and its parked shine', async () => {
    await draw(<SummaryView {...props()} />);
    // 12 mi with one minor hard brake in 30 slowdowns, read over the 60-slowdown floor: Braking 77, the
    // rest 100, the weighted harmonic mean 92.
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('92');
    const tier = driveMerit(92, 12)!;
    expect(tier).toBe(4);
    const wash = meritWash(tier, 'light');
    const washed = over(opaque(light.surface), wash);
    const surfaces = [light.surface, washed, heroShineGround(tier, 'light', washed)!];
    const ink = meritInk(tier, surfaces);
    for (const id of ['summary-facts-score', 'summary-facts-distance', 'summary-facts-time']) expect(screen.getByTestId(id)).toHaveStyle({ color: ink });
    expect(screen.getByTestId('summary-facts-icon', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('summary-hero')).toHaveStyle({ backgroundColor: wash });
    for (const s of surfaces) expect(contrastRatio(ink, opaque(s))).toBeGreaterThanOrEqual(4.5);
    expect(within(screen.getByTestId('summary-facts')).getByText('score')).toBeOnTheScreen();
    expect(within(screen.getByTestId('summary-facts')).getByText('distance')).toBeOnTheScreen();
    expect(within(screen.getByTestId('summary-facts')).getByText('time')).toBeOnTheScreen();
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', 'Score 92 out of 100, 12.0 miles, 24 minutes, merit 4 of 5.');
  });

  test('the hero uses the share card type at 0.8×', async () => {
    await draw(<SummaryView {...props()} />);
    expect(screen.getByTestId('summary-facts-score')).toHaveStyle({ fontSize: 44 * 0.8 });
    expect(screen.getByTestId('summary-facts-distance')).toHaveStyle({ fontSize: 28 * 0.8 });
  });

  test('a short perfect drive stays at the lowest tier; a long excellent one is high', async () => {
    await draw(<SummaryView {...props({ drive: drive({ miles: 0.6 }), events: [] })} />);
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', expect.stringMatching(/merit 1 of 5\.$/));
    await draw(<SummaryView {...props({ drive: drive({ miles: 26 }), events: [] })} />);
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', expect.stringMatching(/merit 5 of 5\.$/));
  });

  test('the score never waits for the server: an uploading drive and one not synced yet show theirs', async () => {
    await draw(<SummaryView {...props({ drive: drive({ status: 'pending', result: null }) })} />);
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('92');
    expect(screen.queryByTestId('state-not-synced')).toBeNull();
    // Its upload failed once: it keeps trying, and says so.
    await draw(<SummaryView {...props({ drive: drive({ status: 'pending', result: null, uploadFailed: true }) })} />);
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('92');
    expect(screen.getByTestId('state-not-synced')).toHaveTextContent("Not synced yet. RoadWise will keep trying.");
    // Turned down for good: nothing will try again, and the line says what is true.
    await draw(<SummaryView {...props({ drive: drive({ status: 'failed', result: null }) })} />);
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('92');
    expect(screen.queryByTestId('state-not-synced')).toBeNull();
    expect(screen.getByTestId('state-sync-refused')).toHaveTextContent("Couldn't sync this drive. It stays on this phone.");
  });

  test.each([
    [{ status: 'recording', result: null }, 'state-recording', 'Drive in progress', 'Your score shows up when the drive ends.'],
    [{ status: 'unscored', reason: 'too_short', result: null }, 'state-too-short', 'Too short to score', "Drives under 0.5 mi that take under 2 min don't get a score."],
    [{ status: 'pending', reason: 'too_short', result: null }, 'state-too-short', 'Too short to score', "Drives under 0.5 mi that take under 2 min don't get a score."],
    [{ status: 'not_driving' }, 'state-not-driving', 'Marked as not driving', "This drive doesn't count toward your Safety Rating."],
  ] as const)('%o: the state instead of a score, Share still beside it', async (over, id, title, body) => {
    await draw(<SummaryView {...props({ drive: drive(over as never) })} />);
    expect(screen.getByTestId(id)).toHaveTextContent(title, { exact: false });
    expect(screen.getByText(body)).toBeOnTheScreen();
    expect(screen.queryByTestId('summary-facts')).toBeNull();
    expect(screen.getByTestId('share')).toBeOnTheScreen();
  });

  test('Share opens the card with the same score, tier ink and facts', async () => {
    await draw(<SummaryView {...props()} />);
    await press(screen.getByTestId('share'));
    const card = screen.getByTestId('share-card');
    expect(within(card).getByTestId('share-facts-score')).toHaveTextContent('92');
    expect(within(card).getByTestId('share-facts')).toHaveProp('accessibilityLabel', 'Score 92 out of 100, 12.0 miles, 24 minutes, merit 4 of 5.');
    expect(within(card).queryByText(/mph/)).toBeNull();
  });
});

describe('the events', () => {
  test('one row per event, oldest first, its icon in its tier ink, its name and time, Report under it', async () => {
    const events = [
      event({ id: 's1', type: 'speeding', tier: 'moderate', startedAt: NOW - 2 * HOUR + 20 * 60_000 }),
      event({ id: 'e1', startedAt: NOW - 2 * HOUR + 9 * 60_000 }),
    ];
    await draw(<SummaryView {...props({ events })} />);
    expect(screen.getByTestId('event-list-title')).toHaveTextContent('Events · 2');
    const ids = testIds();
    expect(ids.indexOf('event-e1')).toBeLessThan(ids.indexOf('event-s1'));
    expect(within(screen.getByTestId('event-e1')).getByText('Hard brake · Minor')).toBeOnTheScreen();
    expect(screen.getByTestId('event-s1')).toHaveProp('accessibilityHint', 'Circles it on the route map');
    expect(screen.getByTestId('report-e1')).toBeOnTheScreen();
  });

  test('a clean drive says so', async () => {
    await draw(<SummaryView {...props({ events: [] })} />);
    expect(screen.getByTestId('event-list-none')).toHaveTextContent('No events. Smooth all the way.');
    expect(screen.getByTestId('event-list-title')).toHaveTextContent('Events · 0');
  });

  test('three rows, then "Show more" reveals the rest and "Show less" hides them', async () => {
    const events = [0, 1, 2, 3, 4].map((i) => event({ id: `x${i}`, startedAt: NOW - 2 * HOUR + i * 60_000 }));
    await draw(<SummaryView {...props({ events })} />);
    expect(screen.queryByTestId('event-x3')).toBeNull();
    const more = screen.getByTestId('event-list-more');
    expect(more).toHaveProp('accessibilityHint', 'Shows 2 more events');
    await press(more);
    expect(screen.getByTestId('event-x4')).toBeOnTheScreen();
    await press(screen.getByText('Show less'));
    expect(screen.queryByTestId('event-x4')).toBeNull();
  });

  test('an event taken off by a report stays listed, struck through, with its status', async () => {
    await draw(<SummaryView {...props({ events: [event({ disputeStatus: 'accepted' })] })} />);
    const line = screen.getByTestId('event-e1');
    expect(line).toHaveProp('accessibilityLabel', expect.stringMatching(/, removed$/));
    expect(within(line).getByText('Hard brake · Minor')).toHaveStyle({ textDecorationLine: 'line-through' });
    expect(screen.getByTestId('dispute-e1')).toHaveTextContent('Report accepted · event removed');
    // a removed event costs nothing: the drive scores as clean
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
  });

  test('tapping an event selects it and circles it on the map', async () => {
    await draw(<SummaryView {...props()} />);
    expect(screen.queryByTestId('map-highlight-caption')).toBeNull();
    await press(screen.getByTestId('event-e1'));
    expect(screen.getByTestId('event-e1')).toBeSelected();
    expect(screen.getByTestId('map-highlight-caption')).toHaveTextContent(/^Circled on the map: Hard brake · Minor at /);
    await press(screen.getByTestId('event-e1'));
    expect(screen.queryByTestId('map-highlight-caption')).toBeNull();
  });

  test('an event outside the map (privacy zone) says so when tapped', async () => {
    await draw(<SummaryView {...props({ events: [event({ lat: null, lng: null })] })} />);
    await press(screen.getByTestId('event-e1'));
    expect(screen.getByTestId('map-highlight-caption')).toHaveTextContent(/isn't on the map/);
  });

  test('a too-short drive still lists its events; a drive in progress or marked lists none', async () => {
    await draw(<SummaryView {...props({ drive: drive({ status: 'unscored', reason: 'too_short' }) })} />);
    expect(screen.getByTestId('event-e1')).toBeOnTheScreen();
    for (const over of [{ status: 'recording' }, { status: 'not_driving' }] as const) {
      await draw(<SummaryView {...props({ drive: drive(over) })} />);
      expect(screen.queryByTestId('event-list')).toBeNull();
    }
  });

  test('a DashPal event is listed in the muted ink and offers "DashPal got it wrong"', async () => {
    const drowsy = event({ id: 'd1', type: 'drowsy', tier: 'severe', measured: { source: 'dashcam', speedMph: 40 } });
    const p = props({ events: [drowsy] });
    await draw(<SummaryView {...p} />);
    expect(within(screen.getByTestId('event-d1')).getByText('Drowsy · DashPal')).toBeOnTheScreen();
    await press(screen.getByTestId('report-d1'));
    expect(screen.getByTestId('reason-camera_wrong')).toBeOnTheScreen();
    expect(screen.getByTestId('reason-not_driving')).toBeOnTheScreen();
    await press(screen.getByTestId('reason-camera_wrong'));
    await press(screen.getByTestId('report-send'));
    expect(p.onReport).toHaveBeenCalledWith('d1', 'camera_wrong');
  });

  test('a phone pickup is listed as "Phone pickup" with its time in hand and speed, spoken whole', async () => {
    const pickup = event({ id: 'p1', type: 'phone_pickup', tier: 'severe', durationS: 24, measured: { speedMph: 38.2, maxSpeedMph: 44 } });
    await draw(<SummaryView {...props({ events: [pickup] })} />);
    const row = screen.getByTestId('event-p1');
    expect(within(row).getByText('Phone pickup')).toBeOnTheScreen();
    expect(screen.getByTestId('event-detail-p1', { includeHiddenElements: true })).toHaveTextContent('In hand 24 s · 38 mph');
    expect(row.props.accessibilityLabel).toMatch(/^Phone pickup at .+, in hand 24 seconds, at 38 miles per hour$/);
  });

  test('in kilometres a pickup says its speed in km/h', async () => {
    publishUnits('km');
    try {
      const pickup = event({ id: 'p1', type: 'phone_pickup', tier: 'moderate', durationS: 9, measured: { speedMph: 30 } });
      await draw(<SummaryView {...props({ events: [pickup] })} />);
      expect(screen.getByTestId('event-detail-p1', { includeHiddenElements: true })).toHaveTextContent('In hand 9 s · 48 km/h');
    } finally {
      resetUnitsForTests();
    }
  });
});

describe('Report', () => {
  const open = async (e = event()) => {
    const p = props({ events: [e] });
    await draw(<SummaryView {...p} />);
    await press(screen.getByTestId(`report-${e.id}`));
    return p;
  };

  test('a hard brake offers "braked for a hazard" and "wasn\'t driving" only, never "my phone was mounted"', async () => {
    await open();
    expect(screen.getByTestId('reason-hazard')).toBeOnTheScreen();
    expect(screen.getByTestId('reason-not_driving')).toBeOnTheScreen();
    expect(screen.queryByTestId('reason-wrong_limit')).toBeNull();
    expect(screen.queryByTestId('reason-mounted')).toBeNull();
  });

  test('a phone pickup offers "my phone was mounted" and "wasn\'t driving", and sends "mounted"', async () => {
    const p = await open(event({ id: 'p1', type: 'phone_pickup', tier: 'moderate', durationS: 6 }));
    expect(screen.getByText('Phone pickup at 1:09 PM')).toBeOnTheScreen();
    expect(screen.getByTestId('reason-mounted')).toHaveAccessibleName('My phone was mounted');
    expect(screen.getByText("If your phone sat in a mount and a bump looked like a pickup, RoadWise takes it off right away, up to 3 times a week.")).toBeOnTheScreen();
    expect(screen.getByTestId('reason-not_driving')).toBeOnTheScreen();
    expect(screen.queryByTestId('reason-hazard')).toBeNull();
    await press(screen.getByTestId('reason-mounted'));
    await press(screen.getByTestId('report-send'));
    expect(p.onReport).toHaveBeenCalledWith('p1', 'mounted');
  });

  test('speeding offers "wrong speed limit"', async () => {
    await open(event({ id: 's1', type: 'speeding', tier: 'moderate' }));
    expect(screen.getByTestId('reason-wrong_limit')).toBeOnTheScreen();
    expect(screen.queryByTestId('reason-hazard')).toBeNull();
  });

  test(`a sharp turn or hard start offers Report only while "wasn't driving" can be its reason`, async () => {
    const turn = event({ id: 't1', type: 'hard_corner', tier: 'moderate' });
    const start = event({ id: 'a1x', type: 'hard_accel', tier: 'minor' });
    const shows = async (over: Partial<SummaryViewProps>) => {
      const view = await draw(<SummaryView {...props(over)} />);
      const ids = ['t1', 'a1x', 'e1'].filter((id) => screen.queryByTestId(`report-${id}`) !== null);
      await view.unmount();
      return ids;
    };
    expect(await shows({ events: [turn, start] })).toEqual(['t1', 'a1x']);
    expect(await shows({ events: [turn, start], now: NOW + DAY })).toEqual([]);
    expect(await shows({ events: [turn, start], notDrivingLeft: 0 })).toEqual([]);
    expect(await shows({ events: [event()], now: NOW + DAY })).toEqual(['e1']);
  });

  test('sending a reason reports the event and thanks the driver', async () => {
    const p = await open();
    expect(screen.getByTestId('report-send')).toBeDisabled();
    await press(screen.getByTestId('reason-hazard'));
    await press(screen.getByTestId('report-send'));
    expect(p.onReport).toHaveBeenCalledWith('e1', 'hazard');
    expect(await screen.findByTestId('report-sent')).toHaveTextContent(/Thanks. RoadWise will check it and update this drive./);
  });

  test('"wasn\'t driving" hands over to the whole-drive confirm', async () => {
    const p = await open();
    await press(screen.getByTestId('reason-not_driving'));
    await press(screen.getByTestId('report-send'));
    expect(p.onReport).not.toHaveBeenCalled();
    expect(screen.queryByTestId('not-driving-sheet')).toBeNull();
    expect(await screen.findByTestId('not-driving-sheet', {}, { timeout: SHEET_DISMISS_FALLBACK_MS + 1000 })).toBeOnTheScreen();
  });

  test('an event already reported shows its status instead of the link', async () => {
    await draw(<SummaryView {...props({ events: [event({ disputeStatus: 'pending' })] })} />);
    expect(screen.queryByTestId('report-e1')).toBeNull();
    expect(screen.getByTestId('dispute-e1')).toHaveTextContent(/Report sent/);
  });

  test('Report shows until 7 days after the drive ended, never after; earlier statuses still show', async () => {
    const ended = drive().endedAt!;
    const speeding = event({ id: 's1', type: 'speeding', tier: 'moderate' });
    const view = await draw(<SummaryView {...props({ events: [speeding], now: ended + 7 * DAY })} />);
    expect(screen.getByTestId('report-s1')).toBeOnTheScreen();
    await view.unmount();
    await draw(<SummaryView {...props({ events: [speeding, event({ id: 'r1', disputeStatus: 'pending' })], now: ended + 7 * DAY + 1 })} />);
    expect(screen.queryByTestId('report-s1')).toBeNull();
    expect(screen.getByTestId('dispute-r1')).toHaveTextContent(/Report sent/);
  });

  test('an open report sheet closes when the drive passes the report window', async () => {
    const ended = drive().endedAt!;
    const speeding = event({ id: 's1', type: 'speeding', tier: 'moderate' });
    const p = props({ events: [speeding], now: ended + 7 * DAY - 1 });
    const view = await draw(<SummaryView {...p} />);
    await press(screen.getByTestId('report-s1'));
    expect(screen.getByTestId('reason-wrong_limit')).toBeOnTheScreen();
    await view.rerender(
      <ThemeProvider scheme="light" reduceMotion>
        <SummaryView {...p} now={ended + 7 * DAY + 1} />
      </ThemeProvider>
    );
    expect(screen.queryByTestId('reason-wrong_limit')).toBeNull();
  });
});

describe("Wasn't driving", () => {
  test('the footer shows how many uses are left and the confirm repeats it, with no points or streak words', async () => {
    const p = props({ notDrivingLeft: 1 });
    await draw(<SummaryView {...p} />);
    expect(screen.getByTestId('not-driving')).toHaveTextContent("Wasn't driving (1 left this month)");
    await press(screen.getByTestId('not-driving'));
    expect(screen.getByTestId('not-driving-left')).toHaveTextContent(/You have 1 left\./);
    expect(screen.getByText("Use this if someone else was behind the wheel. This drive won't count toward your Safety Rating.")).toBeOnTheScreen();
    await press(screen.getByTestId('not-driving-confirm'));
    expect(p.onNotDriving).toHaveBeenCalled();
  });

  test('with none left it is not offered', async () => {
    await draw(<SummaryView {...props({ notDrivingLeft: 0 })} />);
    expect(screen.queryByTestId('not-driving')).toBeNull();
  });

  test('the bar keeps 12 pt under its button or note on a phone with no bottom inset, and adds nothing over a home indicator', async () => {
    // The default test insets are all 0, as on a Home-button iPhone.
    await draw(<SummaryView {...props()} />);
    expect(screen.getByTestId('not-driving-bar')).toHaveStyle({ paddingTop: 12, paddingBottom: 12 });
    await draw(<SummaryView {...props({ drive: drive({ syncError: 'too_old' }) })} />);
    expect(within(screen.getByTestId('not-driving-bar')).getByTestId('not-driving-refused')).toBeOnTheScreen();
    expect(screen.getByTestId('not-driving-bar')).toHaveStyle({ paddingBottom: 12 });
    // A Face ID iPhone: the screen's 34 pt inset under the bar is room enough.
    await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
        <ThemeProvider scheme="light" reduceMotion>
          <SummaryView {...props()} />
        </ThemeProvider>
      </SafeAreaProvider>
    );
    expect(screen.getByTestId('not-driving-bar')).toHaveStyle({ paddingBottom: 0 });
  });

  test('any drive within a day of its end, not only the latest; never after 24 h', async () => {
    const ended = NOW - 2 * HOUR + 24 * 60_000;
    await draw(<SummaryView {...props({ now: ended + DAY - 1 })} />);
    expect(screen.getByTestId('not-driving')).toBeOnTheScreen();
    await draw(<SummaryView {...props({ now: ended + DAY + 1 })} />);
    expect(screen.queryByTestId('not-driving')).toBeNull();
  });

  test('not when the drive\'s "Not driving?" ran out during it', async () => {
    await draw(<SummaryView {...props({ drive: drive({ notDrivingExpired: true }) })} />);
    expect(screen.queryByTestId('not-driving')).toBeNull();
    await press(screen.getByTestId('report-e1'));
    expect(screen.queryByTestId('reason-not_driving')).toBeNull();
  });

  test('a drive already marked has no footer option', async () => {
    await draw(<SummaryView {...props({ drive: drive({ status: 'not_driving' }) })} />);
    expect(screen.queryByTestId('not-driving')).toBeNull();
  });

  test.each([
    ['too_old', 'This drive is more than a day old, so it can’t be marked.'],
    ['no_uses_left', 'You’ve used both “Wasn’t driving” marks this month.'],
    ['not_driving_expired', 'The “Not driving?” option on that drive ran out, so it can’t be marked.'],
  ])('a refusal (%s) says why and is not offered again', async (code, line) => {
    await draw(<SummaryView {...props({ drive: drive({ syncError: code }) })} />);
    expect(screen.getByTestId('not-driving-refused')).toHaveTextContent(line);
    expect(screen.queryByTestId('not-driving')).toBeNull();
  });

  test('an upload error is not mistaken for a refusal', async () => {
    await draw(<SummaryView {...props({ drive: drive({ syncError: 'invalid_payload' }) })} />);
    expect(screen.queryByTestId('not-driving-refused')).toBeNull();
    expect(screen.queryByTestId('not-driving-retry')).toBeNull();
    expect(screen.getByTestId('not-driving')).toBeOnTheScreen();
  });

  test('a mark the server could not place yet (not_found) says why under the button, which stays', async () => {
    await draw(<SummaryView {...props({ drive: drive({ syncError: 'not_found' }) })} />);
    expect(screen.getByTestId('not-driving-retry')).toHaveTextContent('This drive hasn’t reached the server yet. Try again in a moment.');
    expect(screen.getByTestId('not-driving')).toBeOnTheScreen();
    expect(screen.queryByTestId('not-driving-refused')).toBeNull();
    await press(screen.getByTestId('not-driving'));
    expect(screen.getByText("Yes, I wasn't driving")).toBeOnTheScreen();
  });
});

describe('units', () => {
  afterEach(() => resetUnitsForTests());

  test('km: the distance, the hero, the share card and the too-short note convert', async () => {
    publishUnits('km');
    await draw(<SummaryView {...props()} />);
    expect(within(screen.getByTestId('summary-trip')).getByText('24 min · 19.3 km')).toBeOnTheScreen();
    expect(screen.getByTestId('summary-facts-distance')).toHaveTextContent('19.3 km');
    await press(screen.getByTestId('share'));
    expect(within(screen.getByTestId('share-card')).getByText('19.3 km')).toBeOnTheScreen();
    await draw(<SummaryView {...props({ drive: drive({ status: 'unscored', reason: 'too_short', result: null }) })} />);
    expect(screen.getByText("Drives under 0.8 km that take under 2 min don't get a score.")).toBeOnTheScreen();
  });
});

describe('how the drive started and ended', () => {
  test.each(['stopped', 'walking', 'limit', 'manual_still', 'manual', 'orphan', null] as const)('a drive ended %s says nothing about how it started or ended', async (endCause) => {
    await draw(<SummaryView {...props({ drive: drive({ origin: 'auto', endCause }) })} />);
    expect(screen.queryByText(/Started on its own|Ended |Ends where|walked away/)).toBeNull();
  });
});

test('the route line under the title, as the drive rows read it; a drive with no labels shows none', async () => {
  await draw(<SummaryView {...props()} />);
  expect(screen.getByTestId('summary-route')).toHaveTextContent('Home → School');
  expect(screen.getByTestId('summary-trip').props.accessibilityLabel).toContain('Home to School.');
  const ids = testIds();
  expect(ids.indexOf('summary-route')).toBeGreaterThan(ids.indexOf('summary-trip'));
  expect(ids.indexOf('summary-route')).toBeLessThan(ids.indexOf('route-map'));

  await draw(<SummaryView {...props({ drive: drive({ fromLabel: null, toLabel: 'Work' }) })} />);
  expect(screen.getByTestId('summary-route')).toHaveTextContent('Start → Work');

  await draw(<SummaryView {...props({ drive: drive({ fromLabel: null, toLabel: null }) })} />);
  expect(screen.queryByTestId('summary-route')).toBeNull();
  expect(screen.getByTestId('summary-trip').props.accessibilityLabel).not.toContain(' to ');
});

describe('the merit reveal as the recap opens', () => {
  const H = { includeHiddenElements: true } as const;
  const R = tokens.motion.reward;
  const moving = (ui: React.ReactElement) => (
    <ThemeProvider scheme="dark" reduceMotion={false}>
      {ui}
    </ThemeProvider>
  );
  /** The hero's box, as the phone lays it out. */
  const laidOut = async () => {
    await fireEvent(screen.getByTestId('summary-hero'), 'layout', { nativeEvent: { layout: { x: -8, y: -8, width: 343, height: 132 } } });
  };
  const advance = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  const top = props({ drive: drive({ miles: 26 }), events: [] });

  beforeEach(() => {
    jest.useFakeTimers();
    mockFeel.mockClear();
  });
  afterEach(async () => {
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  test('tier 5: the count builds, then the thump and success feels, a burst that clears, and the shine gliding on', async () => {
    await render(moving(<SummaryView {...top} fresh />));
    await laidOut();
    // VoiceOver hears the final score at once, never the count.
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', expect.stringMatching(/^Score 100 out of 100, .*merit 5 of 5\.$/));
    expect(screen.getByTestId('summary-facts-score')).not.toHaveTextContent('100');
    expect(mockFeel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
    await advance(R.countUp[4]);
    expect(mockFeel.mock.calls).toEqual([['thump']]);
    expect(screen.getByTestId('merit-burst', H)).toBeTruthy();
    await advance(200);
    expect(mockFeel.mock.calls).toEqual([['thump'], ['success']]);
    await advance(R.burst);
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
    await advance(R.max);
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    // The glare and the streaks (two clusters, one entering as the other leaves) over the hero.
    expect(screen.getAllByTestId('summary-shine-glare', H)).toHaveLength(1);
    expect(screen.getAllByTestId('summary-shine-streaks', H)).toHaveLength(2);
    expect(screen.getByTestId('summary-glow', H)).toBeTruthy();
    // At rest the hero takes no touch (the screen scrolls freely); no more feels or bursts.
    expect(screen.getByTestId('summary-hero-tap').props.onStartShouldSetResponder()).toBe(false);
    await advance(R.max);
    expect(mockFeel).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
    // The tap target adds no element for a screen reader; the facts stay one.
    expect(screen.getByTestId('summary-hero-tap')).not.toHaveProp('accessible', true);
  });

  test('tier 1: a quiet count, no feel, no glow, no shine, no burst', async () => {
    await render(moving(<SummaryView {...props({ drive: drive({ miles: 0.6 }), events: [] })} fresh />));
    await laidOut();
    await advance(R.max);
    expect(mockFeel).not.toHaveBeenCalled();
    for (const id of ['summary-glow', 'summary-shine', 'merit-burst']) expect(screen.queryByTestId(id, H)).toBeNull();
  });

  /** The landing pulse's scale on the score (its wrapper's transform). */
  const scoreScale = (): number => {
    const { transform } = getAnimatedStyle(screen.getByTestId('summary-facts-score').parent!) as { transform?: { scale?: number }[] };
    return transform?.find((x) => x.scale !== undefined)?.scale ?? 1;
  };

  test.each([1, 2] as const)('tier %i: the score still lands with its pulse after the count, before the reveal rests', async (tier) => {
    const miles = tier === 1 ? 0.6 : 2;
    await render(moving(<SummaryView {...props({ drive: drive({ miles }), events: [] })} fresh />));
    await laidOut();
    await advance(R.countUp[tier - 1]! + tokens.motion.pulse / 2);
    expect(scoreScale()).toBeGreaterThan(1.02);
    await advance(R.max);
    expect(scoreScale()).toBeCloseTo(1, 2);
  });

  test('a tap on the score skips a reveal in play on any tier (here tier 3): the score at once, no feel after it', async () => {
    await render(moving(<SummaryView {...props({ drive: drive({ miles: 5 }), events: [] })} fresh />));
    await laidOut();
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', expect.stringMatching(/merit 3 of 5\.$/));
    await advance(R.countUp[2] / 3);
    expect(screen.getByTestId('summary-facts-score')).not.toHaveTextContent('100');
    expect(screen.getByTestId('summary-hero-tap').props.onStartShouldSetResponder()).toBe(true);
    await fireEvent(screen.getByTestId('summary-hero-tap'), 'responderRelease');
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    await advance(R.max);
    expect(mockFeel).not.toHaveBeenCalled();
    // At rest the hero takes no touch, so the screen scrolls freely.
    expect(screen.getByTestId('summary-hero-tap').props.onStartShouldSetResponder()).toBe(false);
  });

  describe('a recap that opens with the app in the background (a drive that ends with the phone locked)', () => {
    let listeners: ((s: AppStateStatus) => void)[] = [];
    const was = { state: AppState.currentState, listen: AppState.addEventListener };
    const setState = (s: AppStateStatus) => {
      (AppState as { currentState: AppStateStatus }).currentState = s;
    };
    beforeEach(() => {
      listeners = [];
      setState('background');
      AppState.addEventListener = ((_type: string, fn: (s: AppStateStatus) => void) => {
        listeners.push(fn);
        return { remove: () => (listeners = listeners.filter((l) => l !== fn)) };
      }) as typeof AppState.addEventListener;
    });
    afterEach(() => {
      AppState.addEventListener = was.listen;
      setState(was.state as AppStateStatus);
    });
    const come = (s: AppStateStatus) =>
      act(async () => {
        setState(s);
        for (const l of [...listeners]) l(s);
      });

    test('waits unseen, playing nothing, then plays in full once the driver brings the app to the front', async () => {
      await render(moving(<SummaryView {...top} fresh />));
      await laidOut();
      await advance(R.max);
      expect(getAnimatedStyle(screen.getByTestId('summary-hero'))).toMatchObject({ opacity: 0 });
      expect(mockFeel).not.toHaveBeenCalled();
      expect(screen.queryByTestId('merit-burst', H)).toBeNull();
      // Unlocking passes through inactive first: still waiting.
      await come('inactive');
      await advance(R.max);
      expect(mockFeel).not.toHaveBeenCalled();
      await come('active');
      expect(screen.getByTestId('summary-facts-score')).not.toHaveTextContent('100');
      await advance(R.countUp[4]);
      expect(mockFeel).toHaveBeenCalledWith('thump');
      expect(screen.getByTestId('merit-burst', H)).toBeTruthy();
      await advance(R.max);
      expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
      expect(getAnimatedStyle(screen.getByTestId('summary-hero'))).toMatchObject({ opacity: 1 });
    });

    test('a later open in the background is simply still', async () => {
      await render(moving(<SummaryView {...top} fresh={false} />));
      await laidOut();
      expect(screen.getByTestId('summary-hero')).toHaveStyle({ opacity: 1 });
      expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    });

    test('going to the background mid-reveal still skips to the still end', async () => {
      setState('active');
      await render(moving(<SummaryView {...top} fresh />));
      await laidOut();
      await advance(R.countUp[4] / 2);
      await come('background');
      await advance(R.max);
      expect(mockFeel).not.toHaveBeenCalled();
      expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    });
  });

  test('not playing (fresh false): no feel, no burst, but the glow and the shine are there from the start', async () => {
    await render(moving(<SummaryView {...top} fresh={false} />));
    await laidOut();
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    expect(screen.getAllByTestId('summary-shine-streaks', H).length).toBeGreaterThan(0);
    expect(screen.getByTestId('summary-glow', H)).toBeTruthy();
    await advance(R.max);
    expect(mockFeel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
  });

  test('while the screen finds out whether it was seen, the hero waits unseen; then it plays', async () => {
    const view = await render(moving(<SummaryView {...top} fresh={null} />));
    await laidOut();
    expect(screen.getByTestId('summary-hero')).toHaveStyle({ opacity: 0 });
    await advance(R.max);
    expect(mockFeel).not.toHaveBeenCalled();
    await view.rerender(moving(<SummaryView {...top} fresh />));
    await advance(R.countUp[4]);
    expect(mockFeel).toHaveBeenCalledWith('thump');
  });

  test('Reduce Motion: nothing moves or bursts, the feels still play, and the shine rests from the start', async () => {
    await render(
      <ThemeProvider scheme="dark" reduceMotion>
        <SummaryView {...top} fresh />
      </ThemeProvider>
    );
    await laidOut();
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
    expect(screen.getByTestId('summary-hero')).toHaveStyle({ opacity: 1 });
    await advance(300);
    expect(mockFeel.mock.calls).toEqual([['thump'], ['success']]);
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
    expect(screen.getAllByTestId('summary-shine-streaks', H).length).toBeGreaterThan(0);
  });

  test('an event removed later re-scores to a higher tier: no replay, but the new tier\'s shine is there', async () => {
    const brake = event({ id: 'b1' });
    const base = props({ drive: drive({ miles: 26 }), events: [brake] });
    const view = await render(moving(<SummaryView {...base} fresh />));
    await laidOut();
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', expect.stringMatching(/merit 4 of 5\.$/));
    await advance(R.max);
    expect(mockFeel.mock.calls).toEqual([['success']]);
    expect(screen.getAllByTestId('summary-shine-streaks', H).length).toBeGreaterThan(0);
    await view.rerender(moving(<SummaryView {...base} events={[{ ...brake, removed: true }]} fresh />));
    await advance(R.max);
    expect(screen.getByTestId('summary-facts')).toHaveProp('accessibilityLabel', expect.stringMatching(/merit 5 of 5\.$/));
    expect(mockFeel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
    expect(screen.getAllByTestId('summary-shine-streaks', H).length).toBeGreaterThan(0);
  });

  test('leaving the screen mid-reveal skips to the still end: no feel or burst after it', async () => {
    const view = await render(moving(<SummaryView {...top} fresh />));
    await laidOut();
    await advance(R.countUp[4] / 2);
    await view.rerender(moving(<SummaryView {...top} fresh active={false} />));
    await advance(R.max);
    expect(mockFeel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('merit-burst', H)).toBeNull();
    expect(screen.getByTestId('summary-facts-score')).toHaveTextContent('100');
  });
});
