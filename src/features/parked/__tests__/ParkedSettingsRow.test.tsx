/**
 * Settings › Your car's "Where did I park?" row (both phones): there once a drive has ended, at Home
 * or not, and a tap opens the map to that drive's end. (No row before any drive: carLink.test.tsx.)
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import { createTripsRepo, migrate, type Db } from '@/data/db';
import { DataProvider } from '@/data/queries/context';
import { formatWhen } from '@/features/drives/format';
import { ThemeProvider } from '@/ui';

import { parkedCopy } from '../copy';
import { PARKED_MAP_ANY_HREF, ParkedSettingsRow } from '../ParkedCard';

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
let db: Db;
beforeEach(async () => {
  db = await createSqlJsDb();
  await migrate(db);
});

test('a drive with the car connected that ended at Home still gets the row; a tap opens the map', async () => {
  await createTripsRepo(db).insert(
    {
      client_trip_id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      started_at: NOW - 4_000_000,
      ended_at: NOW - 3_600_000,
      tz: 'UTC',
      status: 'scored',
      end_lat: 47.6101,
      end_lng: -122.3301,
      to_place: 'home',
      to_label: 'Home',
      car_uid: 'civic',
    },
    NOW
  );
  await render(
    <ThemeProvider>
      <DataProvider db={db} now={() => NOW}>
        <ParkedSettingsRow />
      </DataProvider>
    </ThemeProvider>
  );
  await waitFor(() => expect(screen.getByTestId('car-parked-open')).toBeTruthy());
  expect(screen.getByText(parkedCopy.title)).toBeTruthy();
  expect(screen.getByText(`Home · ${formatWhen(NOW - 3_600_000)}`)).toBeTruthy();
  fireEvent.press(screen.getByTestId('car-parked-open'));
  expect(mockPush).toHaveBeenCalledWith(PARKED_MAP_ANY_HREF);
});
