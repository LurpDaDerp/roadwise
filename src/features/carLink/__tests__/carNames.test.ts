/** "Name your car": the stored names, read defensively, used wherever RoadWise names a car, and gone at a reset. */
import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import { createSettingsRepo, migrate, type Db } from '@/data/db';

import { CAR_NAME_MAX, CAR_NAMES_KEY, carNameFor, loadCarNames, parseCarNames, resetCarNames, setCarName } from '../carNames';
import { outputName } from '../model';

let db: Db;
beforeEach(async () => {
  db = await createSqlJsDb();
  await migrate(db);
  resetCarNames();
});

test('parsed defensively: trimmed, cut to the limit, empty and odd entries dropped', () => {
  expect(parseCarNames({ a: ' Blue Civic ', b: '', c: 3, '': 'x', d: 'x'.repeat(40) })).toEqual({ a: 'Blue Civic', d: 'x'.repeat(CAR_NAME_MAX) });
  expect(parseCarNames(null)).toEqual({});
  expect(parseCarNames(['a'])).toEqual({});
});

test("a name given is stored and used over the phone's; an empty one goes back to the phone's", async () => {
  const car = { uid: 'AA:BB:CC:DD:EE:FF', name: 'HONDA HFL', type: 'bluetoothHFP' as const };
  expect(outputName(car)).toBe('HONDA HFL');
  await setCarName(db, car.uid, '  Mom’s car ');
  expect(outputName(car)).toBe('Mom’s car');
  // Android's hidden form of the same address is the same car.
  expect(carNameFor('XX:XX:XX:XX:EE:FF')).toBe('Mom’s car');
  expect(await createSettingsRepo(db).get(CAR_NAMES_KEY)).toEqual({ [car.uid]: 'Mom’s car' });
  resetCarNames();
  expect(outputName(car)).toBe('HONDA HFL');
  await loadCarNames(db);
  expect(outputName(car)).toBe('Mom’s car');
  await setCarName(db, car.uid, ' ');
  expect(outputName(car)).toBe('HONDA HFL');
  expect(await createSettingsRepo(db).get(CAR_NAMES_KEY)).toEqual({});
});
