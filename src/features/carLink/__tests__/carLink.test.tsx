/**
 * The car link's screens (iPhone): the rules (what is offered first, headphones, the suggestion),
 * Settings › Your car, the pairing screen and Home's card, over the fake detector's car link
 * (Android's words and its Nearby devices ask: carLinkAndroid.test.tsx).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeDriveDetect, type CarLinkState, type CarOutput } from '@drive-sense';
import { appWorld, clearQueryClients, tap } from '@/features/permissions/__fixtures__/harness';
import { asPlatform } from '@/lib/__fixtures__/platform';

import { carCopy } from '../copy';
import { CarScreen } from '../CarScreen';
import { CarSettingRow } from '../CarSettingRow';
import { CAR_CARD_DISMISSED_KEY, carRowLine, carSuggestion, looksLikeHeadphones, outputKind, preselect, suggestionTitle } from '../model';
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
jest.mock('../bluetoothAsk', () => ({ askBluetoothOnPair: () => mockAskBluetooth() }));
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

const civic: CarOutput = { uid: '00:11:22:33:44:55-tacl', name: 'Civic', type: 'bluetoothA2DP' };
const carplay: CarOutput = { uid: 'carplay-1', name: '', type: 'carAudio' };
const pods: CarOutput = { uid: 'AA:BB:CC:DD:EE:FF-tacl', name: "Sam's AirPods Pro", type: 'bluetoothA2DP' };
const base: CarLinkState = { current: [], cars: [], linked: false, goneSince: null, drives: [], notMine: [] };
const drive = (outputs: CarOutput[], i: number) => ({ driveId: `0f8fad5b-d9cb-469f-a165-7086772895${String(i).padStart(2, '0')}`, endedAt: i, outputs });

beforeEach(() => {
  mockDetect = createFakeDriveDetect();
  mockCarOnly = { stored: false, handed: [], autoEnabled: true };
  mockSetAutoDrives.mockClear();
  mockAuto = { state: 'on' };
  mockPush.mockClear();
  mockAskBluetooth.mockReset();
  mockAskBluetooth.mockImplementation(async () => {});
});
afterEach(() => clearQueryClients());

describe('the rules', () => {
  it('reads headphones and earbuds as headphones, a car as a car', () => {
    for (const n of [
      "Sam's AirPods Pro",
      'Beats Studio',
      'Galaxy Buds2 Pro',
      'Pixel Buds',
      'WH-1000XM5',
      'Sony WF-C700N',
      'Bose QC Earbuds',
      'Bose NC 700',
      'JBL Tune 510BT',
      'Jabra Elite 4',
      'Sennheiser Momentum 4',
      'Nothing Ear (2)',
      'Phonak Audeo',
      'Oticon More',
      'ReSound OMNIA',
      'Signia Pure',
      'Starkey Genesis',
      'My hearing aids',
      // Android: a watch can hold the phone's hands-free link.
      'Galaxy Watch6 (A1B2)',
      'Pixel Watch 2',
    ])
      expect({ n, h: looksLikeHeadphones(n) }).toEqual({ n, h: true });
    for (const n of ['Civic', 'Toyota RAV4', 'CarPlay', 'MY VW', 'Uconnect']) expect({ n, h: looksLikeHeadphones(n) }).toEqual({ n, h: false });
  });

  it('offers CarPlay or an unpaired output first, and keeps a choice while it stays connected', () => {
    const s = { ...base, current: [civic, carplay], cars: [] };
    expect(preselect(s, null)?.uid).toBe(carplay.uid);
    expect(preselect(s, civic.uid)?.uid).toBe(civic.uid);
    expect(preselect({ ...s, current: [civic, pods], cars: [{ ...civic, pairedAt: 1 }] }, null)?.uid).toBe(pods.uid);
    expect(preselect(base, 'gone')).toBeNull();
  });

  it('suggests an output from most of 2 of the last 3 drives (CarPlay after 1), never paired, Not my car, headphones, or past 3 cars', () => {
    expect(carSuggestion({ ...base, drives: [drive([civic], 1)] })).toBeNull();
    expect(carSuggestion({ ...base, drives: [drive([civic], 1), drive([], 2), drive([civic], 3)] })?.uid).toBe(civic.uid);
    expect(carSuggestion({ ...base, drives: [drive([civic], 1), drive([civic], 2), drive([], 3), drive([], 4)] })).toBeNull();
    expect(carSuggestion({ ...base, drives: [drive([carplay], 1)] })?.uid).toBe(carplay.uid);
    expect(carSuggestion({ ...base, drives: [drive([civic], 1), drive([civic], 2)], notMine: [civic.uid] })).toBeNull();
    expect(carSuggestion({ ...base, drives: [drive([pods], 1), drive([pods], 2)] })).toBeNull();
    // CarPlay is a car whatever its name
    expect(carSuggestion({ ...base, drives: [drive([{ ...carplay, name: 'Bose CarPlay' }], 1)] })?.uid).toBe(carplay.uid);
    const three = [1, 2, 3].map((i) => ({ uid: `u${i}`, name: `Car ${i}`, type: 'bluetoothA2DP' as const, pairedAt: i }));
    expect(carSuggestion({ ...base, cars: three, drives: [drive([civic], 1), drive([civic], 2)] })).toBeNull();
    expect(carRowLine({ ...base, cars: three.slice(0, 2) })).toBe('Car 1, Car 2');
    expect(carRowLine(base)).toBe(carCopy.row.none);
  });

  it('names the kind and asks about a car as before on iPhone (CarPlay with no name of its own included)', () => {
    expect(outputKind(carplay)).toBe('CarPlay');
    expect(outputKind(civic)).toBe('Bluetooth');
    expect(suggestionTitle(civic)).toBe('Is Civic your car?');
    expect(suggestionTitle({ ...carplay, name: '' })).toBe('Is CarPlay your car?');
  });
});

describe('Settings › Your car', () => {
  it('names the paired car and opens the pairing screen', async () => {
    mockDetect.setCarRoute([civic]);
    await mockDetect.pairCar(civic.uid);
    const w = await appWorld();
    await w.render(<CarSettingRow />);
    await waitFor(() => expect(screen.getByTestId('settings-car')).toHaveTextContent(/Civic/));
    await tap('settings-car');
    expect(mockPush).toHaveBeenCalledWith('/settings/car');
  });

  it('hides on a native build without the car link', async () => {
    mockDetect = createFakeDriveDetect({ available: false });
    const w = await appWorld();
    await w.render(<CarSettingRow />);
    await waitFor(() => expect(screen.queryByTestId('settings-car')).toBeNull());
  });
});

describe('Where did I park? on Your car', () => {
  it('no row before any drive has ended (the row itself: ParkedCard.test.tsx)', async () => {
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByText(carCopy.screen.intro)).toBeTruthy());
    expect(screen.queryByTestId('car-parked-open')).toBeNull();
  });
});

describe('the pairing screen', () => {
  it('shows the connected output preselected, pairs it on the tap, and forgets it', async () => {
    mockDetect.setCarRoute([civic]);
    const w = await appWorld();
    await w.render(<CarScreen />);
    expect(screen.getByText(carCopy.screen.intro)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('car-ask')).toHaveTextContent('Connected to Civic. Use this car?'));
    expect(mockDetect.carLink.cars).toEqual([]);
    await tap('car-use');
    await waitFor(() => expect(screen.getByTestId('car-paired-0')).toHaveTextContent(/Civic/));
    expect(screen.getByTestId('car-ask')).toHaveTextContent('Civic is paired.');
    expect(screen.queryByTestId('car-use')).toBeNull();
    await tap('car-forget-0');
    await waitFor(() => expect(screen.queryByTestId('car-paired')).toBeNull());
    expect(mockDetect.carLink.cars).toEqual([]);
  });

  it('asks for Bluetooth once a car is paired; a denial or a failure leaves the car paired', async () => {
    mockAskBluetooth.mockImplementation(async () => {
      throw new Error('denied');
    });
    mockDetect.setCarRoute([civic]);
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-use')).toBeTruthy());
    expect(mockAskBluetooth).not.toHaveBeenCalled();
    await tap('car-use');
    await waitFor(() => expect(screen.getByTestId('car-paired-0')).toHaveTextContent(/Civic/));
    expect(mockAskBluetooth).toHaveBeenCalledTimes(1);
    expect(mockDetect.carLink.cars.map((c) => c.uid)).toEqual([civic.uid]);
    expect(screen.queryByTestId('car-failed')).toBeNull();
    // Forgetting asks nothing.
    await tap('car-forget-0');
    await waitFor(() => expect(screen.queryByTestId('car-paired')).toBeNull());
    expect(mockAskBluetooth).toHaveBeenCalledTimes(1);
  });

  it('a car paired before pairing asked (an earlier build): Your car asks for Bluetooth once as it shows', async () => {
    mockDetect.setCarRoute([civic]);
    await mockDetect.pairCar(civic.uid);
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-paired-0')).toHaveTextContent(/Civic/));
    await waitFor(() => expect(mockAskBluetooth).toHaveBeenCalledTimes(1));
    // Read again (back in front, a live event): no second ask from this screen.
    await act(async () => mockDetect.setCarRoute([]));
    await act(async () => {});
    expect(mockAskBluetooth).toHaveBeenCalledTimes(1);
  });

  it("the Settings row asks too; Home's car card does not, and nothing asks with no paired car", async () => {
    mockDetect.setCarRoute([civic]);
    const w = await appWorld();
    await w.render(<CarSettingRow />);
    await waitFor(() => expect(screen.getByTestId('settings-car')).toBeTruthy());
    await act(async () => {});
    expect(mockAskBluetooth).not.toHaveBeenCalled();
    await act(async () => {
      await mockDetect.pairCar(civic.uid);
    });
    await waitFor(() => expect(mockAskBluetooth).toHaveBeenCalledTimes(1));
    await w.render(<HomeCarCard hidden={false} />);
    await act(async () => {});
    expect(mockAskBluetooth).toHaveBeenCalledTimes(1);
  });

  it('refuses headphones or a hearing aid (Use this car greyed out); with several outputs each can be chosen', async () => {
    mockDetect.setCarRoute([pods, civic]);
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-ask')).toHaveTextContent(/AirPods/));
    expect(screen.getByTestId('car-headphones')).toBeTruthy();
    expect(screen.getByText(carCopy.screen.headphones)).toBeTruthy();
    await tap('car-output-1');
    await waitFor(() => expect(screen.getByTestId('car-ask')).toHaveTextContent('Connected to Civic. Use this car?'));
    expect(screen.queryByTestId('car-headphones')).toBeNull();
    await tap('car-use');
    await waitFor(() => expect(mockDetect.carLink.cars.map((c) => c.uid)).toEqual([civic.uid]));
    await tap('car-output-0');
    await waitFor(() => expect(screen.getByTestId('car-use')).toBeDisabled());
    expect(mockDetect.carLink.cars.map((c) => c.uid)).toEqual([civic.uid]);
  });

  it('follows the route live, says when nothing is connected, and stops at 3 cars', async () => {
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-nothing')).toBeTruthy());
    expect(screen.queryByTestId('car-use')).toBeNull();
    for (const uid of ['a', 'b', 'c']) {
      await act(async () => mockDetect.setCarRoute([{ uid, name: uid.toUpperCase(), type: 'bluetoothA2DP' }]));
      await tap('car-use');
      await waitFor(() => expect(mockDetect.carLink.cars.some((c) => c.uid === uid)).toBe(true));
    }
    await act(async () => mockDetect.setCarRoute([civic]));
    await waitFor(() => expect(screen.getByText(carCopy.screen.full)).toBeTruthy());
    expect(screen.getByTestId('car-use')).toBeDisabled();
    expect(screen.getByTestId('car-note')).toHaveTextContent(carCopy.screen.note);
  });
});

describe('Only with my car', () => {
  const flip = async (on: boolean) => {
    const sw = await screen.findByTestId('car-only-switch');
    await act(async () => {
      fireEvent(sw, 'valueChange', on);
    });
  };

  it('is grayed out, off and read as disabled with no car paired; flipping it does nothing', async () => {
    mockCarOnly.stored = true;
    const w = await appWorld();
    await w.render(<CarScreen />);
    const sw = await screen.findByTestId('car-only-switch');
    expect(sw).toBeDisabled();
    expect(sw.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(sw.props.value).toBe(false);
    expect(screen.getByText(carCopy.screen.carOnly.noCar, { includeHiddenElements: true })).toBeTruthy();
    expect(sw.props.accessibilityLabel).toBe(`${carCopy.screen.carOnly.title}, ${carCopy.screen.carOnly.noCar}`);
    const before = mockCarOnly.handed.length;
    await flip(true);
    expect(mockCarOnly.handed.slice(before)).not.toContain(true);
    expect(mockSetAutoDrives).not.toHaveBeenCalled();
  });

  it('with a car paired: turning it on stores it and turns automatic drives on; turning it off leaves them on', async () => {
    mockDetect.setCarRoute([civic]);
    await mockDetect.pairCar(civic.uid);
    mockCarOnly.autoEnabled = false;
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-only-switch')).not.toBeDisabled());
    expect(screen.getByText(carCopy.screen.carOnly.hint, { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('car-only-switch').props.value).toBe(false);
    await flip(true);
    await waitFor(() => expect(mockSetAutoDrives).toHaveBeenCalledWith(true));
    expect(mockCarOnly.handed).toEqual([true]);
    expect(screen.getByTestId('car-only-switch').props.value).toBe(true);
    mockCarOnly.autoEnabled = true;
    await flip(false);
    await waitFor(() => expect(mockCarOnly.handed).toEqual([true, false]));
    expect(mockSetAutoDrives).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('car-only-switch').props.value).toBe(false);
  });

  it('turning it on with automatic drives already on leaves them alone', async () => {
    mockDetect.setCarRoute([civic]);
    await mockDetect.pairCar(civic.uid);
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-only-switch')).not.toBeDisabled());
    await flip(true);
    await waitFor(() => expect(mockCarOnly.handed).toEqual([true]));
    expect(mockSetAutoDrives).not.toHaveBeenCalled();
  });

  it('forgetting the last car turns it off (pairing a car later does not bring it back)', async () => {
    mockDetect.setCarRoute([civic]);
    await mockDetect.pairCar(civic.uid);
    mockCarOnly.stored = true;
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-only-switch').props.value).toBe(true));
    await tap('car-forget-0');
    await waitFor(() => expect(screen.getByTestId('car-only-switch')).toBeDisabled());
    expect(screen.getByTestId('car-only-switch').props.value).toBe(false);
    await waitFor(() => expect(mockCarOnly.handed).toEqual([false]));
    expect(mockCarOnly.stored).toBe(false);
    await tap('car-use');
    await waitFor(() => expect(screen.getByTestId('car-only-switch')).not.toBeDisabled());
    expect(screen.getByTestId('car-only-switch').props.value).toBe(false);
  });

  it('is not shown where automatic drives can’t run', async () => {
    mockAuto = { state: 'unsupported' };
    const w = await appWorld();
    await w.render(<CarScreen />);
    await waitFor(() => expect(screen.getByTestId('car-nothing')).toBeTruthy());
    expect(screen.queryByTestId('car-only-switch')).toBeNull();
  });
});

describe("Home's car card", () => {
  it('shows nothing until a car was seen on recent drives (pairing one is a Get set up tile)', async () => {
    const w = await appWorld();
    await w.render(<HomeCarCard hidden={false} />);
    await act(async () => {});
    expect(screen.queryByTestId('home-car-ask')).toBeNull();
  });

  it('asks "Is <name> your car?" from the drives; Not my car never asks again', async () => {
    mockDetect.seeCarDrive([civic]);
    mockDetect.seeCarDrive([civic]);
    const w = await appWorld();
    const r = await w.render(<HomeCarCard hidden={false} />);
    await waitFor(() => expect(screen.getByTestId('home-car-ask')).toHaveTextContent(/Is Civic your car\?/));
    await tap('home-car-not-mine');
    await waitFor(() => expect(screen.queryByTestId('home-car-ask')).toBeNull());
    expect(mockDetect.carLink.notMine).toEqual([civic.uid]);
    r.unmount();
  });

  it('its ✕, top right, closes it for good', async () => {
    mockDetect.seeCarDrive([civic]);
    mockDetect.seeCarDrive([civic]);
    const w = await appWorld();
    await w.render(<HomeCarCard hidden={false} />);
    await waitFor(() => expect(screen.getByTestId('home-car-ask')).toBeTruthy());
    expect(screen.getByTestId('home-car-dismiss')).toHaveStyle({ alignSelf: 'flex-start' });
    await tap('home-car-dismiss');
    expect(screen.queryByTestId('home-car-ask')).toBeNull();
    await waitFor(async () => expect(await w.settings.get(CAR_CARD_DISMISSED_KEY)).toBe(true));
  });

  it('suggests CarPlay after one drive; Use it pairs it and the card goes', async () => {
    mockDetect.seeCarDrive([carplay]);
    const w = await appWorld();
    await w.render(<HomeCarCard hidden={false} />);
    await waitFor(() => expect(screen.getByTestId('home-car-ask')).toHaveTextContent(/Is CarPlay your car\?/));
    await tap('home-car-use');
    await waitFor(() => expect(mockDetect.carLink.cars.map((c) => c.uid)).toEqual([carplay.uid]));
    await waitFor(() => expect(screen.queryByTestId('home-car-ask')).toBeNull());
  });

  it('never shows during a drive, with automatic drives off, once a car is paired or once closed; on Android as on iPhone', async () => {
    mockDetect.seeCarDrive([civic]);
    mockDetect.seeCarDrive([civic]);
    const w = await appWorld({ settings: { [CAR_CARD_DISMISSED_KEY]: true } });
    const closed = await w.render(<HomeCarCard hidden={false} />);
    await act(async () => {});
    expect(screen.queryByTestId('home-car-ask')).toBeNull();
    closed.unmount();
    const w2 = await appWorld();
    const during = await w2.render(<HomeCarCard hidden />);
    await act(async () => {});
    expect(screen.queryByTestId('home-car-ask')).toBeNull();
    during.unmount();
    mockAuto = { state: 'disabled' };
    const off = await w2.render(<HomeCarCard hidden={false} />);
    await act(async () => {});
    expect(screen.queryByTestId('home-car-ask')).toBeNull();
    off.unmount();
    mockAuto = { state: 'on' };
    mockDetect.setCarRoute([civic]);
    await mockDetect.pairCar(civic.uid);
    const paired = await w2.render(<HomeCarCard hidden={false} />);
    await act(async () => {});
    expect(screen.queryByTestId('home-car-ask')).toBeNull();
    paired.unmount();
    const restore = asPlatform('android');
    try {
      await mockDetect.forgetCar(civic.uid);
      const android = await w2.render(<HomeCarCard hidden={false} />);
      await waitFor(() => expect(screen.getByTestId('home-car-ask')).toHaveTextContent(/Is Civic your car\?/));
      android.unmount();
    } finally {
      restore();
    }
  });
});
