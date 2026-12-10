/**
 * Home's "Get set up" row: which goals it offers and when each is done, open tiles first, where a
 * tile goes, its ✕ or check, the permit tile's hours, and when the row is gone (all done, every tile
 * removed, during a drive).
 */
import { act, screen, waitFor, within } from '@testing-library/react-native';
import { useEffect, useState } from 'react';

import { SIGN_OUT_SETTINGS } from '@/boot/device';
import { SERVER_SLOW_STALE_MS } from '@/data/server/useServerQuery';
import { EMERGENCY_CONTACTS_KEY } from '@/features/emergency/model';
import { appWorld, clearQueryClients, tap } from '@/features/permissions/__fixtures__/harness';
import { PERMIT_KEYS } from '@/features/permit/prefs';
import { PLACES_KEY } from '@/features/places/model';
import { runAs } from '@/lib/__fixtures__/platform';

import { homeCopy } from '../copy';
import { HomeSetupGoals, orderGoals, parseHiddenGoals, SETUP_GOALS_HIDDEN_KEY } from '../SetupGoals';

const mockPush = jest.fn();
jest.mock('@/data/supabase/client', () => ({ supabase: {} }));
jest.mock('expo-notifications', () => ({}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: mockPush, canGoBack: () => true }),
  useFocusEffect: (fn: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the real React inside a mock factory
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => fn(), [fn]);
  },
}));
let mockCarView: unknown = { status: 'unsupported' };
jest.mock('@/features/carLink/useCarLink', () => ({ useCarLink: () => ({ view: mockCarView }) }));
/** The friends query as Home sees it. */
let mockFriends: { data?: { friends: unknown[] }; status: string; fetchStatus: string } = { data: { friends: [] }, status: 'success', fetchStatus: 'idle' };
const friendsList = (friends: unknown[]) => ({ data: { friends }, status: 'success', fetchStatus: 'idle' });
/** What the row asked the friends query for, last call last. */
let mockFriendsOpts: unknown[] = [];
jest.mock('@/features/social/api', () => ({
  useFriends: (opts: unknown) => {
    mockFriendsOpts.push(opts);
    return mockFriends;
  },
}));
/** The DashPal runtime's state (null: no runtime, as in a build without Bluetooth). */
let mockDashcam: unknown = null;
jest.mock('@/dashcam/ui/useDashcam', () => ({ useDashcamSelector: (select: (s: unknown) => unknown) => select(mockDashcam) }));

const HOME = { id: 'home', kind: 'home', name: 'Home', address: '1 Main St', area: '', lat: 47.6, lng: -122.3 };
const MOM = { id: 'contact-mom', name: 'Mom', phone: '5551234567' };
const READY = (cars: unknown[]) => ({ status: 'ready', state: { cars, outputs: [], seen: [], notMine: [] } });
const PAIRED_DASHPAL = { loaded: true, link: { paired: { dashcamId: 'd', name: 'DashPal-AB12' } } };

/** Renders the row again on `redraw()` (the mocks are read on each render). */
let redraw: () => void = () => {};
function Redrawn() {
  const [, set] = useState(0);
  useEffect(() => {
    redraw = () => set((x) => x + 1);
  }, []);
  return <HomeSetupGoals hidden={false} />;
}

const tileIds = () => within(screen.getByTestId('home-setup-row')).getAllByTestId(/^home-setup-[a-z]+$/).map((el) => String(el.props.testID));

beforeEach(() => {
  mockPush.mockClear();
  mockCarView = { status: 'unsupported' };
  mockFriends = friendsList([]);
  mockFriendsOpts = [];
  mockDashcam = null;
});
afterEach(() => clearQueryClients());

describe('the goals', () => {
  it('open goals come first, then the done ones, each in order', () => {
    const order = orderGoals([
      { id: 'emergency', done: true },
      { id: 'places', done: false },
      { id: 'dashpal', done: true },
      { id: 'friend', done: false },
    ]);
    expect(order.map((g) => g.id)).toEqual(['places', 'friend', 'emergency', 'dashpal']);
  });

  it('permit hours always come first, open or done', () => {
    const goals = [
      { id: 'emergency', done: false },
      { id: 'places', done: true },
    ] as const;
    expect(orderGoals([...goals, { id: 'permit', done: true }]).map((g) => g.id)).toEqual(['permit', 'emergency', 'places']);
    expect(orderGoals([...goals, { id: 'permit', done: false }]).map((g) => g.id)).toEqual(['permit', 'emergency', 'places']);
  });

  it('offers emergency contacts, places, DashPal and a first friend, with no car tile where the car link is not supported', async () => {
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    expect(await screen.findByText(homeCopy.setup.title)).toBeOnTheScreen();
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-emergency', 'home-setup-places', 'home-setup-dashpal', 'home-setup-friend']);
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('0 of 5');
  });

  it('adds Your car on an iPhone with the car link, and marks each done goal with a check at the end', async () => {
    mockCarView = READY([{ uid: 'car-1', name: 'My car' }]);
    mockDashcam = PAIRED_DASHPAL;
    mockFriends = friendsList([{ username: 'pal' }]);
    const w = await appWorld({ settings: { [EMERGENCY_CONTACTS_KEY]: [MOM] } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-places', 'home-setup-emergency', 'home-setup-car', 'home-setup-dashpal', 'home-setup-friend']);
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('4 of 6');
    expect(screen.getByTestId('home-setup-emergency-done', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByTestId('home-setup-places-done', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByLabelText('Emergency contacts, done. People to call from a drive')).toBeOnTheScreen();
  });

  it('counts DashPal only once one is paired, and never with no runtime', async () => {
    mockDashcam = { loaded: true, link: { paired: null } };
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.queryByTestId('home-setup-dashpal-done', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByTestId('home-setup-dashpal')).toBeOnTheScreen();
  });

  it('leaves the First friend tile out when friends cannot be read (offline or an error)', async () => {
    mockFriends = { status: 'error', fetchStatus: 'idle' };
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-emergency', 'home-setup-places', 'home-setup-dashpal']);
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('0 of 4');
  });

  it('each tile opens its screen', async () => {
    mockCarView = READY([]);
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    for (const id of ['emergency', 'places', 'car', 'dashpal', 'friend', 'permit']) await tap(`home-setup-${id}`);
    expect(mockPush.mock.calls.map((c) => c[0])).toEqual(['/settings/emergency', '/settings/places', '/settings/car', '/settings/dashcam', '/(app)/friends/add', '/settings/permit']);
  });
});

describe('Log permit hours', () => {
  it('shows with its words, opens Permit mode, and counts in the total', async () => {
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    const tile = await screen.findByTestId('home-setup-permit');
    expect(within(tile).getByText('Log permit hours')).toBeOnTheScreen();
    expect(within(tile).getByText('Track practice driving')).toBeOnTheScreen();
    expect(screen.getByTestId('home-setup-permit-x')).toBeOnTheScreen();
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('0 of 5');
    await tap('home-setup-permit');
    expect(mockPush).toHaveBeenCalledWith('/settings/permit');
  });

  const ON = { [PERMIT_KEYS.enabled]: true, [PERMIT_KEYS.startDay]: '2026-12-01' };
  const TARGETS = { [PERMIT_KEYS.targets]: { totalH: 50, nightH: 10 } };

  it('while Permit mode is on, shows the hours that count against the hours needed, with no ✕ or check', async () => {
    // 12 h so far, 2 of them at night: 2 + 10 count toward 50.
    const w = await appWorld({ settings: { ...ON, ...TARGETS, [PERMIT_KEYS.startingHours]: { totalH: 12, nightH: 2 } } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-permit-line')).toHaveTextContent('12.0 of 50 h');
    expect(screen.queryByTestId('home-setup-permit-hide')).toBeNull();
    expect(screen.queryByTestId('home-setup-permit-done', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByLabelText('Log permit hours. 12.0 of 50 hours')).toBeOnTheScreen();
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('0 of 5');
  });

  it('counts night hours past the night target only toward the rest of the total', async () => {
    // 20 h, all at night: 10 count as night, 10 toward the other 40.
    const w = await appWorld({ settings: { ...ON, ...TARGETS, [PERMIT_KEYS.startingHours]: { totalH: 20, nightH: 20 } } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-permit-line')).toHaveTextContent('20.0 of 50 h');
  });

  it('is not met while the night hours are short, even past the total', async () => {
    const w = await appWorld({ settings: { ...ON, ...TARGETS, [PERMIT_KEYS.startingHours]: { totalH: 60, nightH: 5 } } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-permit-line')).toHaveTextContent('45.0 of 50 h');
    expect(screen.queryByTestId('home-setup-permit-hide')).toBeNull();
  });

  it('with no hour target, shows the hours logged and stays until Permit mode is off', async () => {
    const w = await appWorld({ settings: { ...ON, [PERMIT_KEYS.targets]: { totalH: null, nightH: null }, [PERMIT_KEYS.startingHours]: { totalH: 3, nightH: 0 } } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-permit-line')).toHaveTextContent('3.0 h logged');
    expect(screen.queryByTestId('home-setup-permit-hide')).toBeNull();
  });

  it('comes back while hours are logged, even if its ✕ removed it before', async () => {
    const w = await appWorld({ settings: { ...ON, ...TARGETS, [SETUP_GOALS_HIDDEN_KEY]: ['places', 'permit'] } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-emergency', 'home-setup-dashpal', 'home-setup-friend']);
    await waitFor(async () => expect(await w.settings.get(SETUP_GOALS_HIDDEN_KEY)).toEqual(['places']));
  });

  it('is done once the hours are met (a check, still first, counted as done)', async () => {
    const w = await appWorld({ settings: { ...ON, ...TARGETS, [PERMIT_KEYS.startingHours]: { totalH: 50, nightH: 10 } } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-permit-check')).toBeOnTheScreen();
    expect(screen.getByTestId('home-setup-permit-done', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-emergency', 'home-setup-places', 'home-setup-dashpal', 'home-setup-friend']);
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('1 of 5');
    expect(screen.getByLabelText('Log permit hours, done. 50.0 of 50 hours')).toBeOnTheScreen();
  });

  it('has its ✕ again once Permit mode is off', async () => {
    const w = await appWorld({ settings: { [PERMIT_KEYS.enabled]: false, [PERMIT_KEYS.startDay]: '2026-12-01', ...TARGETS } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-permit-x')).toBeOnTheScreen();
    expect(screen.getByTestId('home-setup-permit-line')).toHaveTextContent('Track practice driving');
  });

  it('its ✕ removes it for good and takes it out of the count', async () => {
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup-permit');
    await tap('home-setup-permit-hide');
    expect(screen.queryByTestId('home-setup-permit')).toBeNull();
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('0 of 4');
    expect(mockPush).not.toHaveBeenCalled();
    await waitFor(async () => expect(await w.settings.get(SETUP_GOALS_HIDDEN_KEY)).toEqual(['permit']));
  });
});

describe("each tile's ✕ or check", () => {
  it('the check matches the ✕: the same plain mark, colour and size', async () => {
    const w = await appWorld({ settings: { [EMERGENCY_CONTACTS_KEY]: [MOM] } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    const x = screen.getByTestId('home-setup-places-x');
    const check = screen.getByTestId('home-setup-emergency-check');
    expect(check.props.style).toEqual(x.props.style);
  });

  it('an open goal has a ✕ in its corner and a done one a check; each removes its tile for good, until a sign-out', async () => {
    const w = await appWorld({ settings: { [EMERGENCY_CONTACTS_KEY]: [MOM] } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.getByTestId('home-setup-places-x')).toBeOnTheScreen();
    expect(screen.queryByTestId('home-setup-places-check')).toBeNull();
    expect(screen.getByTestId('home-setup-emergency-check')).toBeOnTheScreen();
    expect(screen.queryByTestId('home-setup-emergency-x')).toBeNull();
    expect(screen.getByLabelText('Hide Your places')).toBeOnTheScreen();
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('1 of 5');

    // The done one goes and still counts as done.
    await tap('home-setup-emergency-hide');
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-places', 'home-setup-dashpal', 'home-setup-friend']);
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('1 of 5');
    // An open one goes and leaves the count.
    await tap('home-setup-places-hide');
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-dashpal', 'home-setup-friend']);
    expect(screen.getByTestId('home-setup-count')).toHaveTextContent('1 of 4');
    expect(mockPush).not.toHaveBeenCalled();
    await waitFor(async () => expect(await w.settings.get(SETUP_GOALS_HIDDEN_KEY)).toEqual(['emergency', 'places']));
    expect(SIGN_OUT_SETTINGS).toContain(SETUP_GOALS_HIDDEN_KEY);
  });

  it('a tile removed before stays removed, and a stored value that is not a list removes nothing', async () => {
    const w = await appWorld({ settings: { [SETUP_GOALS_HIDDEN_KEY]: ['places', 'nope'] } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(tileIds()).toEqual(['home-setup-permit', 'home-setup-emergency', 'home-setup-dashpal', 'home-setup-friend']);
    expect(parseHiddenGoals('places')).toEqual([]);
    expect(parseHiddenGoals(['friend', 'car', 7])).toEqual(['car', 'friend']);
  });
});

describe('when the row is gone', () => {
  it('once every goal is done', async () => {
    mockDashcam = PAIRED_DASHPAL;
    mockFriends = friendsList([{ username: 'pal' }]);
    const w = await appWorld({ settings: { [EMERGENCY_CONTACTS_KEY]: [MOM], [PLACES_KEY]: [HOME], [PERMIT_KEYS.enabled]: true, [PERMIT_KEYS.targets]: { totalH: 50, nightH: 10 }, [PERMIT_KEYS.startingHours]: { totalH: 50, nightH: 10 } } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await waitFor(async () => expect(await w.settings.get(PLACES_KEY)).not.toBeNull());
    expect(screen.queryByTestId('home-setup')).toBeNull();
  });

  it('until friends, DashPal and the car link are read, so a finished driver never sees it flash in', async () => {
    const w = await appWorld();
    await w.render(<Redrawn />);
    await screen.findByTestId('home-setup');
    for (const [friends, dashcam, car] of [
      [{ status: 'pending', fetchStatus: 'fetching' }, null, { status: 'unsupported' }],
      [friendsList([]), { loaded: false, link: { paired: null } }, { status: 'unsupported' }],
      [friendsList([]), null, { status: 'loading' }],
    ] as const) {
      mockFriends = friends as typeof mockFriends;
      mockDashcam = dashcam;
      mockCarView = car;
      await act(async () => redraw());
      expect(screen.queryByTestId('home-setup')).toBeNull();
    }
    mockCarView = { status: 'unsupported' };
    await act(async () => redraw());
    expect(screen.getByTestId('home-setup')).toBeOnTheScreen();
  });

  it('once every tile is removed', async () => {
    const w = await appWorld({ settings: { [SETUP_GOALS_HIDDEN_KEY]: ['emergency', 'places', 'dashpal', 'friend', 'permit'] } });
    await w.render(<HomeSetupGoals hidden={false} />);
    await waitFor(async () => expect(await w.settings.get(SETUP_GOALS_HIDDEN_KEY)).not.toBeNull());
    expect(screen.queryByTestId('home-setup')).toBeNull();
  });

  it('has no ✕ of its own', async () => {
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(screen.queryByTestId('home-setup-dismiss')).toBeNull();
  });

  it('during a drive', async () => {
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden />);
    await waitFor(async () => expect(await w.settings.get(PLACES_KEY)).toBeNull());
    expect(screen.queryByTestId('home-setup')).toBeNull();
  });

  it('the friends read is kept 10 minutes (no list_friends on every Home visit) and off during a drive', async () => {
    const w = await appWorld();
    const r = await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(mockFriendsOpts[mockFriendsOpts.length - 1]).toEqual({ enabled: true, staleMs: SERVER_SLOW_STALE_MS });
    await r.unmount();
    await w.render(<HomeSetupGoals hidden />);
    expect(mockFriendsOpts[mockFriendsOpts.length - 1]).toEqual({ enabled: false, staleMs: SERVER_SLOW_STALE_MS });
  });

  it('copy has no dashes, exclamation marks or game words', () => {
    const words = JSON.stringify(homeCopy.setup, (_k, v: unknown) => (typeof v === 'function' ? (v as (...a: unknown[]) => string)(2, 5) : v));
    expect(words).not.toMatch(/[–—!]|\bpoints?\b|\bpts\b|streak|freeze|\blevel\b|leaderboard/i);
  });
});

describe('on Android with the car link', () => {
  runAs('android');

  it('offers Your car as on iPhone, in Android words (Android Auto for CarPlay)', async () => {
    mockCarView = READY([]);
    const w = await appWorld();
    await w.render(<HomeSetupGoals hidden={false} />);
    await screen.findByTestId('home-setup');
    expect(tileIds()).toContain('home-setup-car');
    expect(within(screen.getByTestId('home-setup-car')).getByText('Pair its Bluetooth or Android Auto')).toBeOnTheScreen();
    expect(homeCopy.setup.goals.car.line).toBe('Pair its Bluetooth or Android Auto');
  });
});
