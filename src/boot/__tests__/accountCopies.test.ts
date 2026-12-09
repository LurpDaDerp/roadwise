/** @jest-environment node */
// Each account's phone-kept settings and car pairings survive another account using the phone:
// A signs out, B signs in and out, A signs back in and gets its own back; B never sees A's.
import { createFakeDriveDetect, type CarOutput } from '@drive-sense';

import {
  ACCOUNT_COPIES_KEY,
  ACCOUNT_COPIES_MAX,
  COPY_VALUE_MAX_CHARS,
  DELETED_ACCOUNTS_MAX,
  forgetAccountCopy,
  isCopied,
  readAccountCopies,
  readDeletedAccounts,
  restoreAccountCopy,
  saveAccountCopy,
} from '@/boot/accountCopies';
import { setAutoDetectRuntime } from '@/boot/autoDetect';
import { ensureDeviceOwner, LAST_USER_KEY, readDeviceOwner, wipeForSignOut } from '@/boot/device';
import { watchDeviceOwner, type AuthWatchable } from '@/boot/ownerWatch';
import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import { createSettingsRepo, migrate, type Db } from '@/data/db';
import { wipeThisPhone } from '@/features/settings/deviceWipe';

jest.mock('@/features/drive/summaryNotifier', () => ({ cancelDriveSummaries: jest.fn(async () => {}) }));
jest.mock('@/features/weather/cancelHeadsUps', () => ({ cancelCommuteHeadsUpsLazily: jest.fn(async () => {}) }));

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';

const civic: CarOutput = { uid: '00:11:22:33:44:55', name: "Sam's Civic", type: 'bluetoothA2DP' };
const volvo: CarOutput = { uid: '66:77:88:99:AA:BB', name: 'Volvo XC60', type: 'bluetoothHFP' };

let db: Db;
let detect: ReturnType<typeof createFakeDriveDetect>;
const settings = () => createSettingsRepo(db);

beforeEach(async () => {
  db = await createSqlJsDb();
  await migrate(db);
  detect = createFakeDriveDetect();
  setAutoDetectRuntime({ db, detect, uid: async () => null });
  await settings().set('device.installId', 'install-1234');
});
afterEach(() => setAutoDetectRuntime(null));

/** A's phone-kept settings, as a driver who set things up has them (realistic sizes). */
const aSettings: Record<string, unknown> = {
  'places.saved': [
    { id: 'home', kind: 'home', name: 'Home', address: '1234 Lakeview Ave NE', area: 'Seattle, WA 98105', lat: 47.66123, lng: -122.30456 },
    { id: 'work', kind: 'work', name: 'Work', address: '400 Broad St', area: 'Seattle, WA 98109', lat: 47.62051, lng: -122.34929 },
    { id: 'school', kind: 'school', name: 'School', address: '4000 15th Ave NE', area: 'Seattle, WA 98105', lat: 47.65538, lng: -122.30347 },
    { id: 'place-gym', kind: 'custom', name: 'Gym', address: '2200 Westlake Ave', area: 'Seattle, WA 98121', lat: 47.61822, lng: -122.33818 },
  ],
  'places.names': Array.from({ length: 8 }, (_, i) => ({ lat: 47.6 + i / 100, lng: -122.3 - i / 100, label: `${100 + i} Pine St`, area: 'Seattle, WA' })),
  'places.promptDeclined': [{ lat: 47.61, lng: -122.33 }],
  'emergency.contacts': [
    { id: 'contact-1', name: 'Mom', phone: '+12065550100' },
    { id: 'contact-2', name: 'Coach Lee', phone: '2065550111' },
  ],
  'privacy.zones': [{ id: 'z1', name: 'Home', lat: 47.66, lng: -122.3, radiusM: 300 }],
  'permit.enabled': true,
  'permit.startDay': '2026-09-01',
  'permit.state': { code: 'WA', auto: true },
  'permit.supervisor': 'Dad',
  'permit.driverName': 'Sam Rivera',
  'permit.startingHours': { totalH: 10, nightH: 2 },
  'permit.driveSupervisors': Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`0f8fad5b-d9cb-469f-a165-7086772895${String(i).padStart(2, '0')}`, i % 2 ? 'Dad' : 'Mom'])),
  'notify.driveStarted': false,
  'notify.driveRecaps': true,
  'notify.areYouDriving': false,
  'notifications.quietHours': { start: '22:00', end: '07:00' },
  'weather.commuteHeadsUp': true,
  'alerts.style': 'vibration',
  'alerts.voice': false,
  units: 'km',
  'navigation.app': 'waze',
  'autoDetect.enabled': true,
  // The parallel "Only with my car" switch: copied with no change to the copy's rules.
  'autoDetect.carOnly': true,
  'home.setupGoalsHidden': ['permit', 'contacts'],
  'home.carCardDismissed': true,
  'home.wrappedCardDismissed': '2026-11',
  'parked.spot': { lat: 47.6612, lng: -122.3046, at: 1_765_000_000_000 },
};

/** What is never copied, whoever's it is. */
const notCopied: Record<string, unknown> = {
  [LAST_USER_KEY]: A,
  'device.pushToken': 'ExponentPushToken[abc]',
  'device.lastRegister': { at: 1 },
  'session.uid': A,
  'auth.pendingTerms': { uid: A, version: 3 },
  'profile.cache': { id: A, username: 'sam' },
  'restore.cursor': { page: 2 },
  'drive.journalLink': { id: 'x' },
  'spots.meta': { at: 1 },
  'config.app': { min: '2.0.0' },
  'onboarding.step': 3,
  'roadwise.deviceSecret': 'secret',
  'dashcam.paired': { id: 'dashpal-1' },
  'some.accessToken': 'tok',
  'feature.apiSecret': 'shh',
};

async function setAll(values: Record<string, unknown>): Promise<void> {
  for (const [key, value] of Object.entries(values)) await settings().set(key, value);
}

async function pair(...outputs: CarOutput[]): Promise<void> {
  detect.setCarRoute(outputs);
  for (const o of outputs) await detect.pairCar(o.uid);
  detect.setCarRoute([]);
}

/** A sign-out with nothing left to upload (the root layout's after-sign-out task). */
const signOut = () => wipeForSignOut(db, { detect });
/** A sign-in at launch (or a handover's rebuild): the identity stage. */
const signIn = (uid: string) => ensureDeviceOwner(db, uid, { detect });

test('A, then B, then A again: A gets back its own settings and car pairings; B never sees them', async () => {
  expect(await signIn(A)).toBe('first');
  await setAll(aSettings);
  await pair(civic);
  await detect.notMyCar('AA:AA:AA:AA:AA:AA');

  await signOut();
  // The sign-out took its usual share (places, contacts, the car link...)...
  expect(await settings().get('places.saved')).toBeNull();
  expect((await detect.carLinkState()).cars).toEqual([]);

  // ...and B signs in on the same phone: none of A's settings or cars.
  expect(await signIn(B)).toBe('wiped');
  for (const key of Object.keys(aSettings)) expect({ key, value: await settings().get(key) }).toEqual({ key, value: null });
  expect((await detect.carLinkState()).cars).toEqual([]);
  expect((await detect.carLinkState()).notMine).toEqual([]);
  // B's own, then B leaves.
  await settings().set('places.saved', [{ id: 'home', kind: 'home', name: 'Home', address: '9 Elm St', area: 'Tacoma, WA', lat: 47.25, lng: -122.44 }]);
  await settings().set('alerts.style', 'sound');
  await pair(volvo);
  await signOut();

  // A again: all of A's back, nothing of B's.
  expect(await signIn(A)).toBe('wiped');
  for (const [key, value] of Object.entries(aSettings)) expect({ key, value: await settings().get(key) }).toEqual({ key, value });
  const car = await detect.carLinkState();
  expect(car.cars.map((c) => c.uid)).toEqual([civic.uid]);
  expect(car.notMine).toEqual(['AA:AA:AA:AA:AA:AA']);
  expect(await readDeviceOwner(db)).toBe(A);
  // A's copy is used up; B's waits for B.
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([B]);

  // And B again gets B's.
  await signOut();
  expect(await signIn(B)).toBe('wiped');
  expect(await settings().get('alerts.style')).toBe('sound');
  expect(((await settings().get<{ address: string }[]>('places.saved')) ?? [])[0]?.address).toBe('9 Elm St');
  expect((await detect.carLinkState()).cars.map((c) => c.uid)).toEqual([volvo.uid]);
  expect(await settings().get('emergency.contacts')).toBeNull();
});

test('A signs out and back in on a running app: its settings are back before the sign-in is announced', async () => {
  expect(await signIn(A)).toBe('first');
  await setAll(aSettings);
  await signOut();
  expect(await settings().get('emergency.contacts')).toBeNull();

  let listener: ((event: string, session: { user: { id: string } } | null) => void) | null = null;
  const supabase: AuthWatchable = {
    auth: {
      onAuthStateChange(fn) {
        listener = fn;
        return { data: { subscription: { unsubscribe: () => (listener = null) } } };
      },
    },
  };
  let seen: unknown = 'not yet';
  const onOwnerSignIn = jest.fn(async () => {
    seen = await settings().get('emergency.contacts');
  });
  const stop = watchDeviceOwner(db, { supabase, onHandover: jest.fn(), onOwnerSignIn });
  listener!('SIGNED_IN', { user: { id: A } });
  for (let i = 0; i < 30; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  expect(onOwnerSignIn).toHaveBeenCalledWith(A);
  expect(seen).toEqual(aSettings['emergency.contacts']);
  stop();
});

test('a launch as the owner restores a copy a cut-short sign-in left; with none it changes nothing', async () => {
  expect(await signIn(A)).toBe('first');
  await setAll(aSettings);
  await signOut();
  expect(await signIn(A)).toBe('same');
  expect(await settings().get('places.saved')).toEqual(aSettings['places.saved']);
  expect(await readAccountCopies(db)).toEqual([]);
  // A setting changed since stays as it is: what is on the phone is newer than any copy.
  await settings().set('units', 'mi');
  expect(await restoreAccountCopy(db, A, { detect })).toBe(false);
  expect(await settings().get('units')).toBe('mi');
});

test('secrets, tokens and the phone’s own facts are never copied, and a copy restores only for its account', async () => {
  await setAll({ ...aSettings, ...notCopied });
  await saveAccountCopy(db, A, { detect });
  const [copy] = await readAccountCopies(db);
  expect(copy?.uid).toBe(A);
  for (const key of Object.keys(notCopied)) {
    expect({ key, copied: isCopied(key) }).toEqual({ key, copied: false });
    expect({ key, inCopy: key in (copy?.settings ?? {}) }).toEqual({ key, inCopy: false });
  }
  for (const key of Object.keys(aSettings)) expect({ key, inCopy: key in (copy?.settings ?? {}) }).toEqual({ key, inCopy: true });
  // Nobody else's sign-in reads it.
  expect(await restoreAccountCopy(db, B, { detect })).toBe(false);
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([A]);
});

test('keeps the last 3 accounts, dropping the oldest', async () => {
  let t = 1_000;
  for (const uid of [A, B, C, D]) {
    await settings().set('units', uid === A ? 'km' : 'mi');
    await saveAccountCopy(db, uid, { detect, now: () => (t += 1_000) });
  }
  expect(ACCOUNT_COPIES_MAX).toBe(3);
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([D, C, B]);
  expect(await restoreAccountCopy(db, A, { detect })).toBe(false);
  // Saving one again makes it the newest.
  await saveAccountCopy(db, B, { detect, now: () => (t += 1_000) });
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([B, D, C]);
});

test('deleting the account drops its copy; other accounts keep theirs', async () => {
  expect(await signIn(B)).toBe('first');
  await setAll({ 'emergency.contacts': [{ id: 'contact-9', name: 'Ana', phone: '5550199' }] });
  await signOut();
  expect(await signIn(A)).toBe('wiped');
  await setAll(aSettings);
  await pair(civic);
  // The deletion signs out (the sign-out's own wipe copies A), then wipes the phone.
  await signOut();
  await wipeThisPhone(db, A);
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([B]);
  expect(await readDeviceOwner(db)).toBeNull();
  // A signing up again on this phone starts empty.
  expect(await signIn(A)).toBe('first');
  expect(await settings().get('places.saved')).toBeNull();
  expect((await detect.carLinkState()).cars).toEqual([]);
});

test('a deleted account never gets a copy again, even from a sign-out step that runs after the deletion', async () => {
  await settings().set('places.saved', [{ id: 'b-home' }]);
  await saveAccountCopy(db, B, { detect });
  await wipeThisPhone(db, A);
  expect(await readDeletedAccounts(db)).toEqual([A]);
  // A slow sign-out's copy step lands after the deletion: nothing of A is saved.
  await settings().set('places.saved', [{ id: 'a-home' }]);
  await pair(civic);
  await saveAccountCopy(db, A, { detect });
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([B]);
  // Other accounts keep saving and restoring, and the deleted list survives both.
  await saveAccountCopy(db, C, { detect });
  expect(await restoreAccountCopy(db, B, { detect })).toBe(true);
  expect((await readAccountCopies(db)).map((c) => c.uid)).toEqual([C]);
  expect(await readDeletedAccounts(db)).toEqual([A]);
  // At most DELETED_ACCOUNTS_MAX deleted accounts are remembered, newest first.
  for (let i = 0; i < DELETED_ACCOUNTS_MAX + 2; i++) await forgetAccountCopy(db, `deleted-${i}`);
  const remembered = await readDeletedAccounts(db);
  expect(remembered).toHaveLength(DELETED_ACCOUNTS_MAX);
  expect(remembered[0]).toBe(`deleted-${DELETED_ACCOUNTS_MAX + 1}`);
});

test('a typical copy stays small, and an oversized value is left out', async () => {
  await setAll(aSettings);
  await pair(civic, volvo);
  await saveAccountCopy(db, A, { detect });
  const stored = (await db.execute('SELECT value_json FROM settings WHERE key = ?', [ACCOUNT_COPIES_KEY])).rows[0] as { value_json: string };
  // Every setting above, permit log of 30 drives and two paired cars included: under 6 KB.
  expect(stored.value_json.length).toBeLessThan(6_000);

  await settings().set('places.names', 'x'.repeat(COPY_VALUE_MAX_CHARS + 1));
  await saveAccountCopy(db, B, { detect });
  const copyB = (await readAccountCopies(db)).find((c) => c.uid === B);
  expect(copyB && 'places.names' in copyB.settings).toBe(false);
  expect(copyB && 'places.saved' in copyB.settings).toBe(true);
});

test('a native build without restoreCarLink restores the settings and leaves the car link as it is', async () => {
  // An older native build: the car link, but no `restoreCarLink`.
  const withoutRestore = { ...detect, restoreCarLink: undefined } as unknown as typeof detect;
  await settings().set(LAST_USER_KEY, A);
  await setAll({ 'emergency.contacts': aSettings['emergency.contacts'] });
  await pair(civic);
  await wipeForSignOut(db, { detect: withoutRestore });
  expect(await restoreAccountCopy(db, A, { detect: withoutRestore })).toBe(true);
  expect(await settings().get('emergency.contacts')).toEqual(aSettings['emergency.contacts']);
  expect((await detect.carLinkState()).cars).toEqual([]);
});
