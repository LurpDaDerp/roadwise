/**
 * The car link's screens on Android, over the fake detector's car link: the same screens as on
 * iPhone (carLink.test.tsx), with Android's words (this phone, Android Auto) and Nearby devices asked
 * before Use this car (ruling 14), never after.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeDriveDetect, type CarLinkState, type CarOutput } from '@drive-sense';
import { appWorld, clearQueryClients, tap } from '@/features/permissions/__fixtures__/harness';
import { runAs } from '@/lib/__fixtures__/platform';

import { carCopy } from '../copy';
import { CarScreen } from '../CarScreen';
import { CarSettingRow } from '../CarSettingRow';
import { HomeCarCard } from '../PairCarCard';

let mockDetect = createFakeDriveDetect();
/** "Only with my car" as stored, each choice handed over, and the Automatic drives switch. */
let mockCarOnly = { stored: false, handed: [] as boolean[], autoEnabled: true };
const mockSetAutoDrives = jest.fn(async (_on: boolean) => ({ state: 'on' }));
jest.mock('../port', () => ({
  readCarLink: () => mockDetect.carLinkState().catch(() => null),
  pairCar: (uid: string) => mockDetect.pairCar(uid),
  forgetCar: (uid: string) => mockDetect.forgetCar(uid),
  notMyCar: (uid: string) => mockDetect.notMyCar(uid),
  readCarOnly: async () => mockCarOnly.stored,
  setCarOnlyStart: async (_db: unknown, on: boolean) => {
    mockCarOnly.stored = on;
    mockCarOnly.handed.push(on);
  },
  readAutoDetectEnabled: async () => mockCarOnly.autoEnabled,
  onCarLink: (fn: (s: CarLinkState) => void) => {
    const sub = mockDetect.addListener('carLink', fn);
    return () => sub.remove();
  },
}));
const mockAskBluetooth = jest.fn(async () => {});
const mockAskNearby = jest.fn(async () => {});
jest.mock('../bluetoothAsk', () => ({ askBluetoothOnPair: () => mockAskBluetooth(), askBluetoothBeforePair: () => mockAskNearby() }));
let mockAuto: { state: string } = { state: 'on' };
jest.mock('@/features/autoDrives/useAutoDrives', () => ({
  useAutoDrives: () => mockAuto,
  autoDrivesOn: (a: { state: string }) => a.state === 'on',
  setAutoDrivesEnabled: (on: boolean) => mockSetAutoDrives(on),
}));
const mockPush = jest.fn();
jest.mock('@/data/supabase/client', () => ({ supabase: {} }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: mockPush, canGoBack: () => true }),
  useFocusEffect: (fn: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the real React inside a mock factory
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => fn(), [fn]);
  },
}));


beforeEach(() => {
  mockDetect = createFakeDriveDetect();
  mockCarOnly = { stored: false, handed: [], autoEnabled: true };
  mockSetAutoDrives.mockClear();
  mockAuto = { state: 'on' };
  mockPush.mockClear();
  mockAskBluetooth.mockReset();
  mockAskBluetooth.mockImplementation(async () => {});
  mockAskNearby.mockReset();
  mockAskNearby.mockImplementation(async () => {});
});
afterEach(() => clearQueryClients());

describe('on Android (the same screens; Android Auto in CarPlay’s place, Nearby devices before Use this car)', () => {
  runAs('android');
  const auto: CarOutput = { uid: 'android-auto', name: 'Android Auto', type: 'carAudio' };
  const civicAndroid: CarOutput = { uid: '00:11:22:33:44:55', name: 'Civic', type: 'bluetoothA2DP' };

  it('Only with my car works as on iPhone: grayed out until a car is paired, then on turns automatic drives on, and forgetting the car turns it off', async () => {
    mockDetect.setCarRoute([civicAndroid]);
    mockCarOnly.autoEnabled = false;
    const w = await appWorld();
    await w.render(<CarScreen />);
    expect(await screen.findByTestId('car-only-switch')).toBeDisabled();
    await tap('car-use');
    await waitFor(() => expect(screen.getByTestId('car-only-switch')).not.toBeDisabled());
    await act(async () => {
      fireEvent(screen.getByTestId('car-only-switch'), 'valueChange', true);
    });
    await waitFor(() => expect(mockSetAutoDrives).toHaveBeenCalledWith(true));
    expect(mockCarOnly.handed).toEqual([true]);
    await tap('car-forget-0');
    await waitFor(() => expect(screen.getByTestId('car-only-switch')).toBeDisabled());
    // Android's switch carries its state as `on`.
    expect(screen.getByTestId('car-only-switch').props.on).toBe(false);
    await waitFor(() => expect(mockCarOnly.handed).toEqual([true, false]));
  });

  it('says this phone and Android Auto; Use this car asks Nearby devices first, then pairs, and asks nothing after', async () => {
    mockDetect.setCarRoute([civicAndroid]);
    let pairedWhenAsked: number | null = null;
    mockAskNearby.mockImplementation(async () => {
      pairedWhenAsked = mockDetect.carLink.cars.length;
    });
    const w = await appWorld();
    await w.render(<CarScreen />);
    expect(await screen.findByText('Turn on your car and connect this phone to its Bluetooth or Android Auto, and then select Use this car.')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('car-ask')).toHaveTextContent('Connected to Civic. Use this car?'));
    expect(mockAskNearby).not.toHaveBeenCalled();
    await tap('car-use');
    await waitFor(() => expect(screen.getByTestId('car-paired-0')).toHaveTextContent(/Civic/));
    expect(mockAskNearby).toHaveBeenCalledTimes(1);
    expect(pairedWhenAsked).toBe(0);
    expect(mockAskBluetooth).not.toHaveBeenCalled();
    // A denial (or a failure) pairs all the same.
    await tap('car-forget-0');
    await waitFor(() => expect(screen.queryByTestId('car-paired')).toBeNull());
    mockAskNearby.mockImplementation(async () => {
      throw new Error('denied');
    });
    await tap('car-use');
    await waitFor(() => expect(mockDetect.carLink.cars.map((c) => c.uid)).toEqual([civicAndroid.uid]));
  });

  it('names Android Auto with no Bluetooth name, and nothing connected in Android words', async () => {
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-nothing')).toHaveTextContent(/Your car’s Bluetooth or Android Auto isn’t connected right now\./));
    await act(async () => mockDetect.setCarRoute([{ ...auto, name: '' }]));
    await waitFor(() => expect(screen.getByTestId('car-output-0')).toHaveTextContent(/Android Auto/));
    expect(carCopy.kind('carAudio')).toBe('Android Auto');
    expect(carCopy.kind('bluetoothHFP')).toBe('Bluetooth');
  });

  it('Android Auto on the car’s own Bluetooth reads as CarPlay does: the car’s name, then Android Auto', async () => {
    const civicAuto: CarOutput = { ...civicAndroid, type: 'carAudio' };
    mockDetect.setCarRoute([civicAuto]);
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-output-0')).toHaveTextContent(/Civic\s*Android Auto/));
    expect(screen.getByTestId('car-output-0').props.accessibilityLabel).toBe('Civic, Android Auto');
  });

  it('Android Auto listed alone never reads "Android Auto, Android Auto": its line says it is any car with Android Auto', async () => {
    mockDetect.setCarRoute([auto]);
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-output-0')).toHaveTextContent(/Android Auto\s*Any car with Android Auto/));
    expect(screen.getByTestId('car-output-0').props.accessibilityLabel).toBe('Android Auto, Any car with Android Auto');
    await tap('car-use');
    await waitFor(() => expect(screen.getByTestId('car-output-0').props.accessibilityLabel).toBe('Android Auto, Any car with Android Auto · Paired'));
    await act(async () => mockDetect.setCarRoute([]));
    await waitFor(() => expect(screen.getByTestId('car-paired-0')).toHaveTextContent(/Android Auto\s*Any car with Android Auto/));
  });

  it("Settings › Your car's row shows and never asks by itself; Home suggests Android Auto after one drive", async () => {
    mockDetect.setCarRoute([civicAndroid]);
    await mockDetect.pairCar(civicAndroid.uid);
    const w = await appWorld();
    await w.render(<CarSettingRow />);
    await waitFor(() => expect(screen.getByTestId('settings-car')).toHaveTextContent(/Civic/));
    await act(async () => {});
    expect(mockAskBluetooth).not.toHaveBeenCalled();
    expect(mockAskNearby).not.toHaveBeenCalled();
    await mockDetect.forgetCar(civicAndroid.uid);
    mockDetect.seeCarDrive([auto]);
    await w.render(<HomeCarCard hidden={false} />);
    await waitFor(() => expect(screen.getByTestId('home-car-ask')).toHaveTextContent(/Do you drive with Android Auto\?/));
    expect(screen.getByTestId('home-car-ask')).not.toHaveTextContent(/Is Android Auto your car/);
    await tap('home-car-use');
    await waitFor(() => expect(mockDetect.carLink.cars.map((c) => c.uid)).toEqual([auto.uid]));
    expect(mockAskNearby).toHaveBeenCalledTimes(1);
  });
});
