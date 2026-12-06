import { act, render } from '@testing-library/react-native';
import { Alert, AppState, Linking, type AlertButton } from 'react-native';

import { AppUpdatePrompt, type AppUpdateDeps } from '../AppUpdatePrompt';
import { appUpdateCopy } from '../copy';
import { OPEN_GAP_MS, STORE_CACHE_KEY, type FetchFn } from '../storeVersion';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => {} },
}));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '2.0.1', applicationId: 'com.lurp.safedrive' }));

let mockPath = '/';
jest.mock('expo-router', () => ({ usePathname: () => mockPath }));
let mockStatus = 'idle';
jest.mock('@/drive/useDrive', () => ({
  useDrive: <T,>(sel: (s: { status: string }) => T) => sel({ status: mockStatus }),
}));

let appListeners: ((s: string) => void)[] = [];
let mockAppState = 'active';
let clock = 1_000_000_000;
let storeVersion = '2.0.2';
let alertSpy: jest.SpyInstance;

const fetchFn: jest.Mock = jest.fn(async () => ({ ok: true, json: async () => ({ results: [{ version: storeVersion, trackId: 6837878500 }] }) }));

function memoryStore() {
  const data: Record<string, string> = {};
  return { data, getItem: async (k: string) => data[k] ?? null, setItem: async (k: string, v: string) => void (data[k] = v) };
}

function baseDeps(over: Partial<AppUpdateDeps> = {}): Partial<AppUpdateDeps> {
  return {
    enabled: true,
    installedVersion: '2.0.1',
    bundleId: 'com.lurp.safedrive',
    country: 'us',
    fetch: fetchFn as unknown as FetchFn,
    storage: memoryStore(),
    now: () => clock,
    delayMs: 0,
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  appListeners = [];
  clock = 1_000_000_000;
  storeVersion = '2.0.2';
  mockPath = '/';
  mockStatus = 'idle';
  mockAppState = 'active';
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => mockAppState });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, fn: (s: string) => void) => {
    appListeners.push(fn);
    return { remove: () => (appListeners = appListeners.filter((h) => h !== fn)) };
  }) as unknown as typeof AppState.addEventListener);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});

/** Lets the open's timer, the lookup and the storage run. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

async function appGoes(state: string) {
  mockAppState = state;
  await act(async () => appListeners.forEach((fn) => fn(state)));
}

const buttons = (): AlertButton[] => (alertSpy.mock.calls.at(-1)?.[2] as AlertButton[]) ?? [];

test('opening an older build shows the alert, and Update opens the App Store page', async () => {
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  expect(alertSpy).not.toHaveBeenCalled();
  await settle();
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy.mock.calls[0]?.[0]).toBe(appUpdateCopy.title);
  expect(alertSpy.mock.calls[0]?.[1]).toBe(appUpdateCopy.message);
  expect(buttons().map((b) => b.text)).toEqual([appUpdateCopy.notNow, appUpdateCopy.update]);
  await act(async () => buttons()[1]?.onPress?.());
  expect(Linking.openURL).toHaveBeenCalledWith('itms-apps://apps.apple.com/app/id6837878500');
});

test('the same version as the store, or a newer one, never shows it', async () => {
  storeVersion = '2.0.1';
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  expect(alertSpy).not.toHaveBeenCalled();

  storeVersion = '2.0.1';
  await render(<AppUpdatePrompt deps={baseDeps({ installedVersion: '2.0.2' })} />);
  await settle();
  expect(alertSpy).not.toHaveBeenCalled();
});

test('off (development builds, Android) or with no installed version, it never asks Apple', async () => {
  await render(<AppUpdatePrompt deps={baseDeps({ enabled: false })} />);
  await render(<AppUpdatePrompt deps={baseDeps({ installedVersion: null })} />);
  await settle();
  expect(fetchFn).not.toHaveBeenCalled();
  expect(alertSpy).not.toHaveBeenCalled();
});

test('a quick switch away and back is not an open; 30 minutes away is', async () => {
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  expect(alertSpy).toHaveBeenCalledTimes(1);
  await act(async () => buttons()[0]?.onPress?.()); // Not now

  await appGoes('background');
  clock += OPEN_GAP_MS - 1;
  await appGoes('active');
  await settle();
  expect(alertSpy).toHaveBeenCalledTimes(1);

  await appGoes('background');
  clock += OPEN_GAP_MS;
  await appGoes('active');
  await settle();
  expect(alertSpy).toHaveBeenCalledTimes(2);
});

test('the store version is kept 6 hours: later opens in that time do not ask Apple again', async () => {
  const storage = memoryStore();
  await render(<AppUpdatePrompt deps={baseDeps({ storage })} />);
  await settle();
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(storage.data[STORE_CACHE_KEY]).toBeDefined();
  await act(async () => buttons()[0]?.onPress?.()); // Not now
  await appGoes('background');
  clock += OPEN_GAP_MS;
  await appGoes('active');
  await settle();
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledTimes(2);
});

test('never during a drive, on the driving screen or over the forced-update screen', async () => {
  mockStatus = 'recording';
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  mockStatus = 'idle';
  mockPath = '/drive';
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  mockPath = '/update-required';
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  expect(alertSpy).not.toHaveBeenCalled();
});

test('a launch into the background (a drive waking RoadWise) asks the first time RoadWise comes to the front', async () => {
  mockAppState = 'background';
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  expect(alertSpy).not.toHaveBeenCalled();
  clock += 1000;
  await appGoes('active');
  await settle();
  expect(alertSpy).toHaveBeenCalledTimes(1);
});

test('going to the background before the alert is due cancels it', async () => {
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await appGoes('background');
  await settle();
  expect(alertSpy).not.toHaveBeenCalled();
});

test('the App Store app missing falls back on the web page', async () => {
  (Linking.openURL as jest.Mock).mockRejectedValueOnce(new Error('no app')).mockResolvedValueOnce(true);
  await render(<AppUpdatePrompt deps={baseDeps()} />);
  await settle();
  await act(async () => buttons()[1]?.onPress?.());
  await settle();
  expect(Linking.openURL).toHaveBeenLastCalledWith('https://apps.apple.com/app/id6837878500');
});
