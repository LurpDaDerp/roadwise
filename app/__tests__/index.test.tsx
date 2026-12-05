import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, AppState } from 'react-native';

import { LAST_USER_KEY } from '@/boot/device';
import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import type { Db } from '@/data/db/driver';
import { migrate } from '@/data/db/migrate';
import { createSettingsRepo } from '@/data/db/settings';
import { DataProvider } from '@/data/queries/context';
import { SessionProvider } from '@/data/supabase/session';
import { writeProfileCache } from '@/features/auth/profileCache';
import { resetDriveScreenPresence } from '@/features/drive/hudPresence';
import { ThemeProvider } from '@/ui/theme';

import Launch, { launchCopy } from '../index';

// A1 over the real SessionProvider: Supabase and the profile read are the only fakes, so the
// offline cold start below runs through the same code a phone in a garage does.
const mockWorld: {
  session: unknown;
  /**
   * How auth-js's own read answers: at once with `session`; still retrying the refresh of an
   * expired token offline (about 25 s); or, after that, no session with the refresh's error.
   */
  read: 'answer' | 'retrying' | 'unknown';
  /** The session auth-js keeps on the phone (`readStoredSession`). */
  stored: unknown;
  profile: 'fail' | Record<string, unknown>;
  driveStatus: string;
  /** How the open drive began (the engine snapshot's origin). */
  driveOrigin: 'auto' | 'manual' | null;
  /** The open drive's id (the engine snapshot's clientTripId). */
  driveTripId: string | null;
  hostBusy: boolean;
  update: 'required' | 'ok' | 'unknown' | null;
} = { session: null, read: 'answer', stored: null, profile: 'fail', driveStatus: 'idle', driveOrigin: null, driveTripId: null, hostBusy: false, update: 'ok' };
const mockProfileCalls: string[] = [];

jest.mock('expo-router', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Redirect: ({ href }: { href: string }) => <RNText>{`redirect:${href}`}</RNText> };
});
jest.mock('@/data/supabase/client', () => ({
  readStoredSession: jest.fn(async () => mockWorld.stored),
  supabase: {
    auth: {
      getSession: jest.fn(() =>
        mockWorld.read === 'retrying'
          ? new Promise(() => {})
          : Promise.resolve(
              mockWorld.read === 'unknown'
                ? { data: { session: null }, error: { name: 'AuthRetryableFetchError', status: 0 } }
                : { data: { session: mockWorld.session } }
            )
      ),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
  },
}));
jest.mock('@/features/drive/summaryNotifier', () => ({ cancelDriveSummaries: jest.fn(async () => {}) }));
jest.mock('@/data/supabase/profile', () => ({
  fetchProfile: jest.fn(async (userId: string) => {
    mockProfileCalls.push(userId);
    if (mockWorld.profile === 'fail') throw new Error('Network request failed');
    return mockWorld.profile;
  }),
}));
jest.mock('@/drive/useDrive', () => ({
  useDrive: (select: (s: { status: string; origin: string | null; clientTripId: string | null }) => unknown) =>
    select({ status: mockWorld.driveStatus, origin: mockWorld.driveOrigin, clientTripId: mockWorld.driveTripId }),
  useDriveHost: () => ({ isBusy: () => mockWorld.hostBusy }),
}));
jest.mock('@/features/auth/version', () => ({ useUpdateStatus: () => mockWorld.update }));

const ONBOARDED = { id: 'u1', username: 'swift_fox', onboarded_at: '2026-10-05T00:00:00Z' };

let db: Db;

beforeEach(async () => {
  db = await createSqlJsDb();
  await migrate(db);
  mockProfileCalls.length = 0;
  resetDriveScreenPresence();
  Object.assign(mockWorld, {
    session: { user: { id: 'u1' } },
    read: 'answer',
    stored: null,
    profile: ONBOARDED,
    driveStatus: 'idle',
    driveOrigin: null,
    driveTripId: null,
    hostBusy: false,
    update: 'ok',
  });
});

async function launch() {
  await render(
    <ThemeProvider>
      <DataProvider db={db}>
        <SessionProvider>
          <Launch />
        </SessionProvider>
      </DataProvider>
    </ThemeProvider>
  );
  await act(async () => {});
}

const landed = () => screen.queryByText(/^redirect:/)?.props.children as string | undefined;

describe('an open trip on a cold start (rev1: I2, N-m3)', () => {
  test('recording → the driving screen, before any other rule (signed out, update required)', async () => {
    Object.assign(mockWorld, { driveStatus: 'recording', hostBusy: true, update: 'required', session: null });
    await launch();
    expect(landed()).toBe('redirect:/drive');
  });

  test('recording with the config not read yet still goes straight to the drive', async () => {
    Object.assign(mockWorld, { driveStatus: 'recording', hostBusy: true, update: null });
    await launch();
    expect(landed()).toBe('redirect:/drive');
  });

  test('a manual drive (the Start drive swipe) → the driving screen', async () => {
    Object.assign(mockWorld, { driveStatus: 'recording', driveOrigin: 'manual', hostBusy: true });
    await launch();
    expect(landed()).toBe('redirect:/drive');
  });

  test('an automatic drive → the driving screen, as a manual one', async () => {
    Object.assign(mockWorld, { driveStatus: 'recording', driveOrigin: 'auto', hostBusy: true });
    await launch();
    expect(landed()).toBe('redirect:/drive');
  });

  test('finalizing is not a trip to go back to', async () => {
    Object.assign(mockWorld, { driveStatus: 'finalizing', hostBusy: true });
    await launch();
    expect(landed()).toBe('redirect:/(tabs)/home');
  });
});

test('signed out → sign-in', async () => {
  mockWorld.session = null;
  await launch();
  expect(landed()).toBe('redirect:/(auth)/sign-in');
});

test('onboarding owed (no onboarded_at, or no username) → the onboarding entry, not Home', async () => {
  mockWorld.profile = { ...ONBOARDED, onboarded_at: null };
  await launch();
  expect(landed()).toBe('redirect:/(onboarding)/start');
});

test('onboarded → Home', async () => {
  await launch();
  expect(landed()).toBe('redirect:/(tabs)/home');
});

test('a required update → the update screen', async () => {
  mockWorld.update = 'required';
  await launch();
  expect(landed()).toBe('redirect:/update-required');
});

test('the config not read yet holds the frame', async () => {
  mockWorld.update = null;
  await launch();
  expect(landed()).toBeUndefined();
  expect(screen.getByLabelText(launchCopy.loading)).toBeOnTheScreen();
});

describe('an offline cold start (rev1: I11)', () => {
  test('with a cached, onboarded profile → Home', async () => {
    await writeProfileCache(createSettingsRepo(db), ONBOARDED as never);
    mockWorld.profile = 'fail';
    await launch();
    expect(landed()).toBe('redirect:/(tabs)/home');
  });

  test('a cache for someone else is not used: the retry card after 10 s', async () => {
    await writeProfileCache(createSettingsRepo(db), { ...ONBOARDED, id: 'u2' } as never);
    mockWorld.profile = 'fail';
    jest.useFakeTimers();
    try {
      await launch();
      expect(landed()).toBeUndefined();
      await act(async () => { jest.advanceTimersByTime(10_000); });
      expect(screen.getByText("Couldn't load your profile")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });

  test('with an expired token, while auth-js still retries the refresh: Home from the cache after the launch’s wait, never sign-in', async () => {
    await createSettingsRepo(db).set(LAST_USER_KEY, 'u1');
    await writeProfileCache(createSettingsRepo(db), ONBOARDED as never);
    Object.assign(mockWorld, { read: 'retrying', stored: { user: { id: 'u1' } }, profile: 'fail' });
    jest.useFakeTimers();
    try {
      await launch();
      expect(landed()).toBeUndefined();
      await act(async () => { jest.advanceTimersByTime(1_500); });
      await act(async () => {});
      expect(landed()).toBe('redirect:/(tabs)/home');
    } finally {
      jest.useRealTimers();
    }
  });

  test('with an expired token, once auth-js answers no session with the refresh’s error: Home from the cache, never sign-in', async () => {
    await createSettingsRepo(db).set(LAST_USER_KEY, 'u1');
    await writeProfileCache(createSettingsRepo(db), ONBOARDED as never);
    Object.assign(mockWorld, { read: 'unknown', stored: { user: { id: 'u1' } }, profile: 'fail' });
    await launch();
    await act(async () => {});
    expect(landed()).toBe('redirect:/(tabs)/home');
  });

  test('that answer with nothing stored is a sign-out after all', async () => {
    Object.assign(mockWorld, { read: 'unknown', stored: null });
    await launch();
    await act(async () => {});
    expect(landed()).toBe('redirect:/(auth)/sign-in');
  });

  test('a stored session that is not the phone’s owner (a handover the process died in) is a sign-out too, never Home', async () => {
    await createSettingsRepo(db).set(LAST_USER_KEY, 'u0');
    await writeProfileCache(createSettingsRepo(db), ONBOARDED as never);
    Object.assign(mockWorld, { read: 'unknown', stored: { user: { id: 'u1' } }, profile: 'fail' });
    await launch();
    await act(async () => {});
    expect(landed()).toBe('redirect:/(auth)/sign-in');
  });

  test('with no cache: a held frame, then after 10 s the retry card, whose retry lands', async () => {
    mockWorld.profile = 'fail';
    jest.useFakeTimers();
    try {
      await launch();
      expect(landed()).toBeUndefined();
      expect(screen.getByLabelText(launchCopy.loading)).toBeOnTheScreen();
      await act(async () => { jest.advanceTimersByTime(9_999); });
      expect(screen.queryByText(launchCopy.failed)).toBeNull();
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(screen.getByRole('header', { name: launchCopy.failed })).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }

    // Back online: Try again reads the profile and the launch lands.
    mockWorld.profile = ONBOARDED;
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(mockProfileCalls).toEqual(['u1', 'u1']);
    expect(landed()).toBe('redirect:/(tabs)/home');
  });
});

test('announces "Loading RoadWise" while it holds the frame', async () => {
  const spy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  mockWorld.update = null;
  await launch();
  expect(spy).toHaveBeenCalledWith('Loading RoadWise');
  spy.mockRestore();
});

describe('a launch in the background (a relaunch for a drive, with nobody looking)', () => {
  let appListeners: ((s: string) => void)[] = [];
  // Swapped by hand, not spied: restoring a spy on the preset's own mock would leave it answering nothing.
  const target = AppState as unknown as { addEventListener: unknown };
  let originalAdd: unknown;
  const app = AppState as unknown as { currentState: unknown };
  let original: unknown;
  const setApp = async (state: string) => {
    app.currentState = state;
    await act(async () => {
      for (const fn of [...appListeners]) fn(state);
    });
  };
  beforeEach(() => {
    appListeners = [];
    original = app.currentState;
    app.currentState = 'background';
    originalAdd = target.addEventListener;
    target.addEventListener = (_e: string, fn: (s: string) => void) => {
      appListeners.push(fn);
      return { remove: () => (appListeners = appListeners.filter((h) => h !== fn)) };
    };
  });
  afterEach(() => {
    target.addEventListener = originalAdd;
    app.currentState = original;
  });

  test('mid-drive: the held frame, and the driving screen the moment RoadWise is in front', async () => {
    Object.assign(mockWorld, { driveStatus: 'recording', driveOrigin: 'auto', hostBusy: true });
    await launch();
    expect(landed()).toBeUndefined();
    expect(screen.getByLabelText(launchCopy.loading)).toBeOnTheScreen();
    await setApp('active');
    expect(landed()).toBe('redirect:/drive');
  });

  test('inactive is in front: it lands at once', async () => {
    mockWorld.session = null;
    await launch();
    expect(landed()).toBeUndefined();
    await setApp('inactive');
    expect(landed()).toBe('redirect:/(auth)/sign-in');
  });

  test('the 10 s wait and the screen reader’s "Loading RoadWise" count only in front', async () => {
    const spy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    mockWorld.profile = 'fail';
    jest.useFakeTimers();
    try {
      await launch();
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(screen.queryByText(launchCopy.failed)).toBeNull();
      expect(spy).not.toHaveBeenCalled();
      await setApp('active');
      expect(spy).toHaveBeenCalledWith('Loading RoadWise');
      await act(async () => { jest.advanceTimersByTime(9_999); });
      expect(screen.queryByText(launchCopy.failed)).toBeNull();
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(screen.getByRole('header', { name: launchCopy.failed })).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
      spy.mockRestore();
    }
  });
});
