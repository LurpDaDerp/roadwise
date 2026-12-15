/**
 * "Where did I park?" on Home: the latest kept drive's end, when it is away from the saved Home
 * (label and time, a tap opens the map, the ✕ top right closes it for that drive), never during a
 * drive (web has none); the pure rules under it.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import { createSettingsRepo, createTripsRepo, migrate, type Db, type NewTrip } from '@/data/db';
import { DataProvider } from '@/data/queries/context';
import { formatWhen } from '@/features/drives/format';
import { PLACES_KEY } from '@/features/places/model';
import { ThemeProvider } from '@/ui';

import { parkedCopy } from '../copy';
import {
  arrived,
  CAR_LEFT_FIX_MS,
  clearCarLeft,
  nearerFix,
  parseCarLeft,
  PARKED_CAR_LEFT_KEY,
  PARKED_DONE_KEY,
  readParkedSpot,
  saveCarLeft,
  spotFrom,
  walkDistance,
  walkRefit,
  walkRegion,
  WALK_MIN_DELTA,
} from '../model';
import { HomeParkedCard, PARKED_MAP_HREF } from '../ParkedCard';

let mockFinalized: unknown = null;
jest.mock('@/drive/useDrive', () => ({ useDrive: (sel: (s: { lastFinalized: unknown }) => unknown) => sel({ lastFinalized: mockFinalized }) }));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (fn: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the real React inside a mock factory
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => fn(), [fn]);
  },
}));

const NOW = 1_800_000_000_000;
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const HOME = { id: 'home', kind: 'home', name: 'Home', address: '1 Main St', area: '', lat: 47.66, lng: -122.3 };

let db: Db;
beforeEach(async () => {
  db = await createSqlJsDb();
  await migrate(db);
  mockFinalized = null;
  mockPush.mockClear();
});

const drive = (over: Partial<NewTrip> = {}): NewTrip => ({
  client_trip_id: ID,
  started_at: NOW - 4_000_000,
  ended_at: NOW - 3_600_000,
  tz: 'UTC',
  status: 'scored',
  end_lat: 47.6101,
  end_lng: -122.3301,
  end_lat_full: 47.61012,
  end_lng_full: -122.33011,
  to_label: 'Capitol Hill',
  car_uid: 'civic',
  ...over,
});

const ui = (hidden = false) => (
  <ThemeProvider>
    <DataProvider db={db} now={() => NOW}>
      <HomeParkedCard hidden={hidden} />
    </DataProvider>
  </ThemeProvider>
);
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await act(async () => Promise.resolve());
};

describe("Home's card", () => {
  test('the last drive away from Home: its label and time, a tap opens the map, the ✕ closes it for that drive', async () => {
    await createTripsRepo(db).insert(drive(), NOW);
    await render(ui());
    await waitFor(() => expect(screen.getByTestId('home-parked')).toBeTruthy());
    expect(screen.getByText(parkedCopy.title)).toBeTruthy();
    expect(screen.getByTestId('home-parked-line')).toHaveTextContent(`Capitol Hill · ${formatWhen(NOW - 3_600_000)}`);
    fireEvent.press(screen.getByTestId('home-parked'));
    expect(mockPush).toHaveBeenCalledWith(PARKED_MAP_HREF);
    await act(async () => {
      fireEvent.press(screen.getByTestId('home-parked-dismiss'));
    });
    await settle();
    expect(screen.queryByTestId('home-parked')).toBeNull();
    expect(await createSettingsRepo(db).get(PARKED_DONE_KEY)).toBe(ID);
  });

  test('never when the last drive ended at Home, by its saved place or within 40 m of it', async () => {
    await createTripsRepo(db).insert(drive({ to_place: 'home' }), NOW);
    expect(await readParkedSpot(db)).toBeNull();
    await createTripsRepo(db).update(ID, { to_place: null });
    expect(await readParkedSpot(db)).not.toBeNull();
    await createSettingsRepo(db).set(PLACES_KEY, [{ ...HOME, lat: 47.6103, lng: -122.3301 }]);
    expect(await readParkedSpot(db)).toBeNull();
    await createSettingsRepo(db).set(PLACES_KEY, [HOME]);
    await render(ui());
    await waitFor(() => expect(screen.getByTestId('home-parked')).toBeTruthy());
  });

  test('the latest kept drive decides: a passenger ride or a drive still recording never does', async () => {
    const trips = createTripsRepo(db);
    await trips.insert(drive(), NOW);
    await trips.insert(drive({ client_trip_id: 'ride', status: 'not_driving', ended_at: NOW - 60_000, to_place: 'home' }), NOW);
    await trips.insert(drive({ client_trip_id: 'rec', status: 'recording', ended_at: null }), NOW);
    expect((await readParkedSpot(db))?.driveId).toBe(ID);
    await trips.insert(drive({ client_trip_id: 'next', ended_at: NOW - 30_000, to_place: 'home' }), NOW);
    expect(await readParkedSpot(db)).toBeNull();
  });

  test('never during a drive', async () => {
    await createTripsRepo(db).insert(drive(), NOW);
    await render(ui(true));
    await settle();
    expect(screen.queryByTestId('home-parked')).toBeNull();
  });

  // Android runs the same card (its one platform check is iPhone or Android, not web).
  test('never on web', async () => {
    await createTripsRepo(db).insert(drive(), NOW);
    const was = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    try {
      await render(ui());
      await settle();
      expect(screen.queryByTestId('home-parked')).toBeNull();
    } finally {
      Object.defineProperty(Platform, 'OS', { value: was, configurable: true });
    }
  });
});

describe('from Settings', () => {
  test('the latest drive’s end, at Home or done too', async () => {
    await createTripsRepo(db).insert(drive({ to_place: 'home' }), NOW);
    await createSettingsRepo(db).set(PARKED_DONE_KEY, ID);
    expect(await readParkedSpot(db)).toBeNull();
    expect(await readParkedSpot(db, true)).toMatchObject({ lat: 47.61012, lng: -122.33011, driveId: ID });
  });
});

describe('only drives with the car connected', () => {
  test('a drive without the car (no paired car most of it, no disconnect in it) never makes a spot', async () => {
    await createTripsRepo(db).insert(drive({ car_uid: null }), NOW);
    expect(await readParkedSpot(db)).toBeNull();
    expect(await readParkedSpot(db, true)).toBeNull();
  });

  test('a later drive without the car (a bus, a friend’s car) leaves the car where the last drive with it left it', async () => {
    const trips = createTripsRepo(db);
    await trips.insert(drive(), NOW);
    await trips.insert(drive({ client_trip_id: 'bus', car_uid: null, ended_at: NOW - 60_000, end_lat_full: 47.7, end_lng_full: -122.4 }), NOW);
    expect(await readParkedSpot(db)).toMatchObject({ driveId: ID, lat: 47.61012 });
  });

  test('the car disconnecting in a drive counts though it was connected for less than half of it', async () => {
    await createTripsRepo(db).insert(drive({ car_uid: null }), NOW);
    await saveCarLeft(db, { driveId: ID, at: NOW - 3_600_000, lat: 47.6105, lng: -122.3305, fixAt: NOW - 3_600_000 });
    expect(await readParkedSpot(db)).toMatchObject({ driveId: ID, lat: 47.6105 });
  });
});

describe('where the car disconnected', () => {
  const left = { driveId: ID, at: NOW - 3_590_000, lat: 47.6105, lng: -122.3305, fixAt: NOW - 3_590_500 };

  test('saved in the latest kept drive: the car is there, not at the drive’s end (Home’s card and Settings)', async () => {
    await createTripsRepo(db).insert(drive(), NOW);
    await saveCarLeft(db, left);
    expect(await readParkedSpot(db)).toMatchObject({ driveId: ID, lat: 47.6105, lng: -122.3305, label: 'Capitol Hill' });
    expect(await readParkedSpot(db, true)).toMatchObject({ lat: 47.6105, lng: -122.3305 });
  });

  test('a later kept drive without one: that drive’s end; a later drive cancelled as "Not driving" leaves the spot', async () => {
    const trips = createTripsRepo(db);
    await trips.insert(drive(), NOW);
    await saveCarLeft(db, left);
    await trips.insert(drive({ client_trip_id: 'cancelled', status: 'not_driving', ended_at: NOW - 60_000, end_lat_full: 47.7, end_lng_full: -122.4 }), NOW);
    expect(await readParkedSpot(db, true)).toMatchObject({ driveId: ID, lat: 47.6105 });
    await trips.insert(drive({ client_trip_id: 'next', ended_at: NOW - 30_000 }), NOW);
    expect(await readParkedSpot(db, true)).toMatchObject({ driveId: 'next', lat: 47.61012, lng: -122.33011 });
  });

  test('a disconnect at Home counts as Home', async () => {
    await createSettingsRepo(db).set(PLACES_KEY, [{ ...HOME, lat: 47.6105, lng: -122.3305 }]);
    await createTripsRepo(db).insert(drive(), NOW);
    await saveCarLeft(db, left);
    expect(await readParkedSpot(db)).toBeNull();
  });

  test('cleared only for its own drive; a stored value that is not one is ignored', async () => {
    await saveCarLeft(db, left);
    await clearCarLeft(db, 'other');
    expect(await createSettingsRepo(db).get(PARKED_CAR_LEFT_KEY)).toEqual(left);
    await clearCarLeft(db, ID);
    expect(await createSettingsRepo(db).get(PARKED_CAR_LEFT_KEY)).toBeNull();
    expect(parseCarLeft(left)).toEqual(left);
    expect(parseCarLeft({ ...left, lat: 91 })).toBeNull();
    expect(parseCarLeft({ ...left, driveId: '' })).toBeNull();
    expect(parseCarLeft('x')).toBeNull();
  });

  test('the fix kept is the one nearest the moment, within 15 s of it', () => {
    const at = 100_000;
    const a = { ts: at - 3_000 };
    const b = { ts: at + 1_000 };
    expect(nearerFix(null, a, at)).toBe(a);
    expect(nearerFix(a, b, at)).toBe(b);
    expect(nearerFix(b, a, at)).toBe(b);
    expect(nearerFix(null, { ts: at + CAR_LEFT_FIX_MS + 1 }, at)).toBeNull();
  });
});

describe('the rules', () => {
  const row = { client_trip_id: ID, ended_at: 5, end_lat_full: 47.61012, end_lng_full: -122.33011, end_lat: 47.6101, end_lng: -122.3301, to_place: null, to_label: ' Pike St ' };

  test('the spot: the full end point first, the label trimmed; none without a point or once done', () => {
    expect(spotFrom(row, null, null)).toEqual({ lat: 47.61012, lng: -122.33011, parkedAt: 5, label: 'Pike St', driveId: ID });
    expect(spotFrom({ ...row, end_lat_full: null, end_lng_full: null }, null, null)).toMatchObject({ lat: 47.6101, lng: -122.3301 });
    expect(spotFrom({ ...row, end_lat_full: null, end_lat: null }, null, null)).toBeNull();
    expect(spotFrom(row, null, ID)).toBeNull();
    expect(spotFrom(null, null, null)).toBeNull();
  });

  test('at the car: within 20 ft, or within 12 m when the fix is no sharper', () => {
    expect(arrived(6, 30)).toBe(true);
    expect(arrived(9, 5)).toBe(false);
    expect(arrived(9, 10)).toBe(true);
    expect(arrived(13, 30)).toBe(false);
  });

  test('the distance in feet then miles, metres then kilometres', () => {
    expect(walkDistance(10, 'mi')).toEqual({ value: '33', unit: 'ft', unitWord: 'feet' });
    expect(walkDistance(100, 'mi')).toMatchObject({ value: '330', unit: 'ft' });
    expect(walkDistance(400, 'mi')).toMatchObject({ value: '0.2', unit: 'mi' });
    expect(walkDistance(25_000, 'mi')).toMatchObject({ value: '16', unit: 'mi' });
    expect(walkDistance(42.4, 'km')).toEqual({ value: '42', unit: 'm', unitWord: 'meters' });
    expect(walkDistance(456, 'km')).toMatchObject({ value: '460', unit: 'm' });
    expect(walkDistance(1500, 'km')).toMatchObject({ value: '1.5', unit: 'km' });
  });

  test('the map keeps you and the car in view, never closer than its floor, and moves only on a real change', () => {
    const car = { lat: 47.61, lng: -122.33 };
    const near = walkRegion({ lat: 47.61001, lng: -122.33 }, car);
    expect(near.latitudeDelta).toBe(WALK_MIN_DELTA);
    const far = walkRegion({ lat: 47.62, lng: -122.33 }, car);
    expect(far.latitudeDelta).toBeCloseTo(0.026, 5);
    expect(far.latitude).toBeCloseTo(47.615, 6);
    expect(walkRefit(null, far)).toBe(true);
    expect(walkRefit(far, walkRegion({ lat: 47.6199, lng: -122.33 }, car))).toBe(false);
    expect(walkRefit(far, walkRegion({ lat: 47.615, lng: -122.33 }, car))).toBe(true);
  });
});
