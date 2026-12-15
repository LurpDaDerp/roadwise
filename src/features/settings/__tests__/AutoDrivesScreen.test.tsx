/**
 * Settings › Automatic drives (iPhone and Android): the switch (whether drives start on their own,
 * with the row to Settings › Permissions while something is missing) and "Only with my car", the
 * same stored choice as on Settings › Your car. The native status and the car link are stand-ins
 * (the fake detector's car link); the device settings are an in-memory table.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeDriveDetect, type CarLinkState, type CarOutput } from '@drive-sense';
import { resetAutoDrivesForTests } from '@/features/autoDrives/useAutoDrives';
import { carCopy } from '@/features/carLink/copy';
import { setCarOnlyChoice } from '@/features/carLink/useCarOnly';
import { answerRpc, appWorld, clearQueryClients, tap } from '@/features/permissions/__fixtures__/harness';
import { runAs } from '@/lib/__fixtures__/platform';

import { AutoDrivesScreen } from '../AutoDrivesScreen';
import { settingsCopy as copy } from '../copy';
import { SETTINGS_HREFS } from '../routes';

const mockRpc = jest.fn();
jest.mock('@/data/server/rpc', () => {
  const actual = jest.requireActual('@/data/server/rpc');
  return { ...actual, callRpc: (fn: string, args?: unknown) => mockRpc(fn, args) };
});
jest.mock('@/data/supabase/client', () => ({ supabase: {} }));
jest.mock('@/data/supabase/session', () => ({ useSession: () => ({ session: { user: { id: 'me' } }, profile: null }) }));
const mockRouter = { push: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (effect: () => void | (() => void)) => useEffect(effect, [effect]),
  };
});
/** The native automatic-drive status (null: no drive detector). */
const mockAutoStatus = jest.fn<unknown, []>(() => null);
/** The switch's store-and-sync; by default it makes the status follow the choice, as the boot package does. */
const mockSetAutoEnabled = jest.fn(async (on: boolean): Promise<string> => {
  const s = mockAutoStatus() as Record<string, unknown> | null;
  if (s) mockAutoStatus.mockReturnValue(on ? { ...s, enabled: true, armed: true, status: 'on' } : { ...s, enabled: false, armed: false, status: 'off' });
  return on ? 'on' : 'disabled';
});
jest.mock('@/features/autoDrives/port', () => ({
  readAutoDetectStatus: async () => mockAutoStatus(),
  setAutoDetectEnabled: (on: boolean) => mockSetAutoEnabled(on),
}));
/** The fake detector's car link; null reads (a native build without the car link) while `mockCarLinkMissing`. */
let mockDetect = createFakeDriveDetect();
let mockCarLinkMissing = false;
/** "Only with my car" lives in the phone's settings under its own key, as the boot package stores it. */
jest.mock('@/features/carLink/port', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the settings table inside a mock factory
  const { createSettingsRepo } = require('@/data/db/settings') as typeof import('@/data/db/settings');
  return {
    readCarLink: () => (mockCarLinkMissing ? Promise.resolve(null) : mockDetect.carLinkState().catch(() => null)),
    pairCar: (uid: string) => mockDetect.pairCar(uid),
    forgetCar: (uid: string) => mockDetect.forgetCar(uid),
    notMyCar: (uid: string) => mockDetect.notMyCar(uid),
    readCarOnly: async (db: never) => (await createSettingsRepo(db).get<unknown>('autoDetect.carOnly')) === true,
    setCarOnlyStart: async (db: never, on: boolean) => createSettingsRepo(db).set('autoDetect.carOnly', on),
    readAutoDetectEnabled: async () => (mockAutoStatus() as { enabled?: boolean } | null)?.enabled ?? true,
    onCarLink: (fn: (s: CarLinkState) => void) => {
      const sub = mockDetect.addListener('carLink', fn);
      return () => sub.remove();
    },
  };
});
jest.mock('@/features/carLink/bluetoothAsk', () => ({ askBluetoothOnPair: async () => {}, askBluetoothBeforePair: async () => {} }));

const ALL_ON = { location: 'always', precise: true, motion: 'granted', backgroundRefresh: 'available', liveActivities: true, canAskAlways: false };
const ON = { enabled: true, armed: true, status: 'on', missing: [], permissions: ALL_ON };
const OFF = { enabled: false, armed: false, status: 'off', missing: [], permissions: ALL_ON };
const CAR_ONLY_KEY = 'autoDetect.carOnly';
const civic: CarOutput = { uid: '00:11:22:33:44:55-tacl', name: 'Civic', type: 'bluetoothA2DP' };

beforeEach(() => {
  mockRpc.mockReset();
  answerRpc(mockRpc, {});
  mockRouter.push.mockClear();
  mockAutoStatus.mockReturnValue(null);
  mockSetAutoEnabled.mockClear();
  mockDetect = createFakeDriveDetect();
  mockCarLinkMissing = false;
  resetAutoDrivesForTests();
});
afterEach(() => clearQueryClients());

const pairCivic = async () => {
  mockDetect.setCarRoute([civic]);
  await mockDetect.pairCar(civic.uid);
};

describe('Automatic drives (iPhone)', () => {
  const autoSwitch = () => screen.getByRole('switch', { name: /^Automatic drives/ });

  it('is a switch: on says RoadWise notices your drives, with nothing to fix', async () => {
    mockAutoStatus.mockReturnValue(ON);
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    const sw = await screen.findByTestId('auto-drives-switch');
    expect(sw).toBe(autoSwitch());
    expect(sw.props.value).toBe(true);
    expect(sw).toHaveProp('accessibilityLabel', 'Automatic drives, On. Your drives record automatically.');
    expect(screen.queryByTestId('auto-drives-fix')).toBeNull();
    // nothing to fix: no trip to Permissions from here
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('switching it off stores the choice, says Off with the Start drive swipe, and switching on again arms', async () => {
    mockAutoStatus.mockReturnValue(ON);
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-switch');
    await act(async () => fireEvent(autoSwitch(), 'valueChange', false));
    expect(mockSetAutoEnabled).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(autoSwitch().props.value).toBe(false));
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, Off. Start your drives from Home.');
    await act(async () => fireEvent(autoSwitch(), 'valueChange', true));
    expect(mockSetAutoEnabled).toHaveBeenLastCalledWith(true);
    await waitFor(() => expect(autoSwitch().props.value).toBe(true));
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, On. Your drives record automatically.');
  });

  it('switched off reads as off whatever is missing, with nothing to fix', async () => {
    mockAutoStatus.mockReturnValue({ ...OFF, permissions: { ...ALL_ON, location: 'whenInUse' } });
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(autoSwitch().props.value).toBe(false));
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, Off. Start your drives from Home.');
    expect(screen.queryByTestId('auto-drives-fix')).toBeNull();
  });

  it('on but not ready: the switch stays on, names the first thing it needs, and the row under it opens Settings › Permissions', async () => {
    mockAutoStatus.mockReturnValue({
      enabled: true,
      armed: true,
      status: 'needs',
      missing: ['motion', 'backgroundRefresh'],
      permissions: { ...ALL_ON, motion: 'denied', backgroundRefresh: 'denied' },
    });
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-switch');
    expect(autoSwitch().props.value).toBe(true);
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, On, but it needs Motion & Fitness.');
    expect(screen.getByText(copy.root.autoDrives.fix)).toBeOnTheScreen();
    await tap('auto-drives-fix');
    expect(mockRouter.push).toHaveBeenLastCalledWith(SETTINGS_HREFS.permissions);
  });

  it('the switch shows the flip at once, and stays shown when switched on before arming catches up', async () => {
    mockAutoStatus.mockReturnValue(OFF);
    let finish: () => void = () => {};
    mockSetAutoEnabled.mockImplementationOnce(
      (_on: boolean) =>
        new Promise((r) => {
          finish = () => r('off');
        })
    );
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(autoSwitch().props.value).toBe(false));
    await act(async () => fireEvent(autoSwitch(), 'valueChange', true));
    expect(autoSwitch().props.value).toBe(true);
    // switched on, nothing missing, not armed yet: the reading is unknown, and the switch stays
    mockAutoStatus.mockReturnValue({ ...OFF, enabled: true });
    await act(async () => finish());
    expect(autoSwitch().props.value).toBe(true);
  });

  it('not read yet, or nothing known: no switch', async () => {
    mockAutoStatus.mockReturnValue({ ...OFF, enabled: true });
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-screen');
    await act(async () => {});
    expect(screen.queryByTestId('auto-drives-switch')).toBeNull();
    expect(screen.queryByTestId('auto-drives-fix')).toBeNull();
  });
});

describe('Automatic drives (Android, with the drive detector)', () => {
  runAs('android');
  // The switch itself (React Native's Android Switch has no accessibility role under Jest).
  const autoSwitch = () => screen.getByTestId('auto-drives-switch');
  /** Android's native switch takes `on` where iOS's takes `value`. */
  const isOn = () => (autoSwitch().props as { on?: boolean; value?: boolean }).on ?? autoSwitch().props.value;

  it("is the same switch as on an iPhone, its needs in Android's names, and Fix it opens Settings › Permissions", async () => {
    mockAutoStatus.mockReturnValue({
      enabled: true,
      armed: true,
      status: 'needs',
      missing: ['locationAlways'],
      permissions: { ...ALL_ON, location: 'whenInUse' },
    });
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-switch');
    expect(isOn()).toBe(true);
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, On, but it needs Location set to Allow all the time.');
    await tap('auto-drives-fix');
    expect(mockRouter.push).toHaveBeenLastCalledWith(SETTINGS_HREFS.permissions);
  });

  it('on, and switched off, read as on an iPhone', async () => {
    mockAutoStatus.mockReturnValue(ON);
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-switch');
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, On. Your drives record automatically.');
    await act(async () => fireEvent(autoSwitch(), 'valueChange', false));
    await waitFor(() => expect(isOn()).toBe(false));
    expect(autoSwitch()).toHaveProp('accessibilityLabel', 'Automatic drives, Off. Start your drives from Home.');
  });

  it('Only with my car works the same: grayed out until a car is paired, then it flips the stored choice', async () => {
    mockAutoStatus.mockReturnValue(ON);
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(screen.getByTestId('auto-drives-car-only')).toBeDisabled());
    expect(screen.getByTestId('auto-drives-car-only')).toHaveProp('accessibilityLabel', `${carCopy.screen.carOnly.title}, ${carCopy.screen.carOnly.noCar}`);
    await act(async () => {
      await pairCivic();
    });
    await waitFor(() => expect(screen.getByTestId('auto-drives-car-only')).not.toBeDisabled());
    await act(async () => fireEvent(screen.getByTestId('auto-drives-car-only'), 'valueChange', true));
    await waitFor(async () => expect(await w.settings.get(CAR_ONLY_KEY)).toBe(true));
  });
});

describe('Only with my car', () => {
  const carOnly = () => screen.getByTestId('auto-drives-car-only');
  const flip = async (on: boolean) => {
    await act(async () => {
      fireEvent(carOnly(), 'valueChange', on);
    });
  };

  it('is grayed out and off with no car paired, says to pair one, and flipping it stores nothing', async () => {
    mockAutoStatus.mockReturnValue(ON);
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-switch');
    const sw = await screen.findByTestId('auto-drives-car-only');
    await waitFor(() => expect(carOnly()).toHaveProp('accessibilityLabel', `${carCopy.screen.carOnly.title}, ${carCopy.screen.carOnly.noCar}`));
    expect(carOnly()).toBeDisabled();
    expect(sw.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(carOnly().props.value).toBe(false);
    expect(screen.getByText(carCopy.screen.carOnly.noCar, { includeHiddenElements: true })).toBeOnTheScreen();
    await flip(true);
    expect(await w.settings.get(CAR_ONLY_KEY)).toBeNull();
    expect(carOnly().props.value).toBe(false);
  });

  it('is grayed out with a car paired while automatic drives are off, and says to turn them on first', async () => {
    mockAutoStatus.mockReturnValue(OFF);
    await pairCivic();
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(screen.getByRole('switch', { name: /^Automatic drives/ }).props.value).toBe(false));
    await waitFor(() => expect(carOnly()).toHaveProp('accessibilityLabel', `${carCopy.screen.carOnly.title}, ${copy.root.autoDrives.carOnlyOff}`));
    expect(carOnly()).toBeDisabled();
    expect(carOnly().props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(screen.getByText('Turn on automatic drives first', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(carOnly().props.value).toBe(false);
  });

  it('with a car paired and automatic drives on: enabled, and each flip changes the stored choice', async () => {
    mockAutoStatus.mockReturnValue(ON);
    await pairCivic();
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(carOnly()).not.toBeDisabled());
    expect(carOnly()).toHaveProp('accessibilityLabel', `${carCopy.screen.carOnly.title}, ${carCopy.screen.carOnly.hint}`);
    expect(carOnly().props.value).toBe(false);
    await flip(true);
    expect(carOnly().props.value).toBe(true);
    await waitFor(async () => expect(await w.settings.get(CAR_ONLY_KEY)).toBe(true));
    await flip(false);
    expect(carOnly().props.value).toBe(false);
    await waitFor(async () => expect(await w.settings.get(CAR_ONLY_KEY)).toBe(false));
    // automatic drives were on already: the switch left them alone
    expect(mockSetAutoEnabled).not.toHaveBeenCalled();
  });

  it('shows the choice stored from Settings › Your car (the same setting)', async () => {
    mockAutoStatus.mockReturnValue(ON);
    await pairCivic();
    const w = await appWorld();
    expect(await setCarOnlyChoice(w.db, true)).toBe(true);
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(carOnly().props.value).toBe(true));
    expect(carOnly()).not.toBeDisabled();
  });

  it('reads the stored setting itself: on in the phone’s settings shows on', async () => {
    mockAutoStatus.mockReturnValue(ON);
    await pairCivic();
    const w = await appWorld({ settings: { [CAR_ONLY_KEY]: true } });
    await w.render(<AutoDrivesScreen />);
    await waitFor(() => expect(carOnly().props.value).toBe(true));
  });

  it('is not shown where the phone has no car link', async () => {
    mockAutoStatus.mockReturnValue(ON);
    mockCarLinkMissing = true;
    const w = await appWorld();
    await w.render(<AutoDrivesScreen />);
    await screen.findByTestId('auto-drives-switch');
    await act(async () => {});
    expect(screen.queryByTestId('auto-drives-car-only')).toBeNull();
  });
});
