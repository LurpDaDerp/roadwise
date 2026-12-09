/**
 * Each account's own phone-kept settings, kept on the phone while that account is away from it, so
 * signing back in on the same phone brings them back (`device.ts` owns when).
 *
 * The local settings table is one per phone, with no user column. A sign-out with nothing left to
 * upload clears the driver's phone-kept settings (saved places, emergency contacts, the switches
 * Home's cards were closed with...), and another account signing in clears every setting. Before
 * either, the leaving account's settings are copied here, under its uid; when that account signs in
 * on this phone again (and only that account), the copy is written back and dropped.
 *
 * What a copy holds: every row of the settings table except the ones `isCopied` refuses (the
 * phone's own facts, sign-in state and tokens, the bookkeeping of the drives on the phone and of a
 * live drive, caches of server data, the DashPal pairing, which the phone keeps whoever signs in).
 * A setting added later is copied without a change here. A value longer than `COPY_VALUE_MAX_CHARS`
 * is left out. The car link's paired cars and "Not my car" answers live natively; they are read
 * before native's wipe and handed back with `restoreCarLink`. Drives, routes, events and sensor
 * rows are never copied: the server restores the drives.
 *
 * The copies sit under one setting (`ACCOUNT_COPIES_KEY`) that no screen reads, the device wipes
 * keep, and nothing uploads or exports. At most `ACCOUNT_COPIES_MAX` accounts are kept (the most
 * recently saved); deleting an account drops its copy.
 */
import type { CarLinkState, DriveDetectApi, PairedCar } from '@drive-sense';

import { createSettingsRepo, type Db } from '@/data/db';
import { asText } from '@/data/db/row';
import { emitDataChanged } from '@/data/events';
import { nativeDriveDetect } from '@/drive/source';

/** The one setting that holds every account's copy. */
export const ACCOUNT_COPIES_KEY = 'accounts.copies';
/** The most accounts whose copy a phone keeps; saving one more drops the oldest. */
export const ACCOUNT_COPIES_MAX = 3;
/** The most deleted accounts remembered, so a late sign-out step can never save a copy of one again. */
export const DELETED_ACCOUNTS_MAX = 10;
/** A setting whose stored JSON is longer than this is not copied (no setting is near it today). */
export const COPY_VALUE_MAX_CHARS = 32_768;

/**
 * Setting prefixes never copied:
 * - `accounts.`: the copies themselves;
 * - `device.`, `session.`, `auth.`, `profile.`: the install id, the phone's owner, the push token,
 *   the Bluetooth prompt's answer, sign-in state, a pending Terms tick and the server profile's cache;
 * - `restore.`, `spots.`, `drive.`: the bookkeeping of the drives on the phone and of a live drive;
 * - `dashcam.`, `dashpal.`: the DashPal pairing, which belongs to the phone and stays whoever signs in;
 * - `config.`, `reminder.`, `diag.`, `onboarding.`, `roadwise.`, `notifications.pendingHref`,
 *   `notifications.tzSent`: the public config, install chores, dev diagnostics, an onboarding or
 *   notification tap in flight, and what was last sent to the server.
 */
export const NOT_COPIED_PREFIXES: readonly string[] = [
  'accounts.',
  'device.',
  'session.',
  'auth.',
  'profile.',
  'restore.',
  'spots.',
  'drive.',
  'dashcam.',
  'dashpal.',
  'config.',
  'reminder.',
  'diag.',
  'onboarding.',
  'roadwise.',
  'notifications.pendingHref',
  'notifications.tzSent',
];

/** A key that reads like a secret or a token is never copied, whatever its prefix. */
const SECRET_LIKE = /token|secret|password|credential|auth|session|jwt/i;

/** Whether the setting `key` goes into an account's copy. */
export function isCopied(key: string): boolean {
  if (SECRET_LIKE.test(key)) return false;
  return !NOT_COPIED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** The car link's part of a copy: the paired cars and the "Not my car" uids. */
export interface CarCopy {
  cars: PairedCar[];
  notMine: string[];
}

export interface AccountCopy {
  uid: string;
  /** When the copy was last saved (epoch ms): the oldest goes past `ACCOUNT_COPIES_MAX`. */
  savedAt: number;
  /** Each copied setting's stored JSON, by key. */
  settings: Record<string, string>;
  car: CarCopy | null;
}

interface CopiesRecord {
  v: 1;
  accounts: AccountCopy[];
  /** Deleted accounts' uids, newest first: no copy of them is ever saved again. */
  deleted?: string[];
}

export interface AccountCopyDeps {
  /** The car link's detector; default the native module (null: none). */
  detect?: DriveDetectApi | null;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseCar(v: unknown): CarCopy | null {
  if (!isRecord(v) || !Array.isArray(v.cars) || !Array.isArray(v.notMine)) return null;
  const cars = (v.cars as unknown[]).filter(
    (c): c is PairedCar => isRecord(c) && typeof c.uid === 'string' && c.uid !== '' && typeof c.name === 'string' && typeof c.type === 'string' && typeof c.pairedAt === 'number'
  );
  const notMine = (v.notMine as unknown[]).filter((u): u is string => typeof u === 'string' && u !== '');
  return cars.length > 0 || notMine.length > 0 ? { cars, notMine } : null;
}

function parseCopy(v: unknown): AccountCopy | null {
  if (!isRecord(v) || typeof v.uid !== 'string' || v.uid === '' || typeof v.savedAt !== 'number' || !isRecord(v.settings)) return null;
  const settings: Record<string, string> = {};
  for (const [key, json] of Object.entries(v.settings)) if (typeof json === 'string' && isCopied(key)) settings[key] = json;
  return { uid: v.uid, savedAt: v.savedAt, settings, car: parseCar(v.car) };
}

/** Every account's copy, newest first; anything this build can't read is left out. */
export async function readAccountCopies(db: Db): Promise<AccountCopy[]> {
  const raw = await createSettingsRepo(db).get<unknown>(ACCOUNT_COPIES_KEY);
  if (!isRecord(raw) || !Array.isArray(raw.accounts)) return [];
  const out: AccountCopy[] = [];
  for (const entry of raw.accounts as unknown[]) {
    const copy = parseCopy(entry);
    if (copy && !out.some((c) => c.uid === copy.uid)) out.push(copy);
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/** The deleted accounts' uids the record holds, newest first. */
export async function readDeletedAccounts(db: Db): Promise<string[]> {
  const raw = await createSettingsRepo(db).get<unknown>(ACCOUNT_COPIES_KEY);
  if (!isRecord(raw) || !Array.isArray(raw.deleted)) return [];
  return (raw.deleted as unknown[]).filter((u): u is string => typeof u === 'string' && u !== '').slice(0, DELETED_ACCOUNTS_MAX);
}

function recordOf(accounts: readonly AccountCopy[], deleted: readonly string[]): CopiesRecord | null {
  if (accounts.length === 0 && deleted.length === 0) return null;
  return { v: 1, accounts: [...accounts], ...(deleted.length > 0 ? { deleted: [...deleted] } : {}) };
}

async function writeAccountCopies(db: Db, accounts: readonly AccountCopy[], deleted: readonly string[]): Promise<void> {
  const settings = createSettingsRepo(db);
  const record = recordOf(accounts, deleted);
  if (record === null) {
    await settings.remove(ACCOUNT_COPIES_KEY);
    return;
  }
  await settings.set(ACCOUNT_COPIES_KEY, record);
}

/** The detector with a car link, or null (none, or a native build without it). */
function carDetector(detect: DriveDetectApi | null | undefined): DriveDetectApi | null {
  const d = detect !== undefined ? detect : nativeDriveDetect();
  return d !== null && d.available && d.carLinkAvailable !== false ? d : null;
}

const carCopyOf = (state: CarLinkState): CarCopy | null =>
  state.cars.length > 0 || state.notMine.length > 0
    ? { cars: state.cars.map(({ uid, name, type, pairedAt }) => ({ uid, name, type, pairedAt })), notMine: [...state.notMine] }
    : null;

/**
 * Copies `uid`'s settings (and the car link's pairings) before a wipe removes them. Over a copy
 * already saved for `uid` (a sign-out removed some settings, and another account's sign-in now
 * removes the rest), what is on the phone now wins and the copy fills in what is not: the account
 * could change nothing while signed out. Never rejects: a copy that fails is reported, and the wipe
 * goes on (the settings then leave the phone as they always did).
 */
export async function saveAccountCopy(db: Db, uid: string, deps: AccountCopyDeps = {}): Promise<void> {
  const now = deps.now ?? Date.now;
  try {
    // A deleted account never gets a copy again, whatever order a sign-out's steps run in.
    const deleted = await readDeletedAccounts(db);
    if (deleted.includes(uid)) return;
    const { rows } = await db.execute('SELECT key, value_json FROM settings ORDER BY key ASC');
    const current: Record<string, string> = {};
    for (const row of rows) {
      const key = asText(row, 'key');
      const json = asText(row, 'value_json');
      if (isCopied(key) && json.length <= COPY_VALUE_MAX_CHARS) current[key] = json;
    }
    let car: CarCopy | null = null;
    const detect = carDetector(deps.detect);
    if (detect) {
      try {
        car = carCopyOf(await detect.carLinkState());
      } catch (error) {
        deps.onError?.(error, 'account copy: car link');
      }
    }
    const all = await readAccountCopies(db);
    const before = all.find((c) => c.uid === uid);
    const copy: AccountCopy = {
      uid,
      savedAt: now(),
      settings: { ...before?.settings, ...current },
      car: car ?? before?.car ?? null,
    };
    if (Object.keys(copy.settings).length === 0 && copy.car === null && !before) return;
    await writeAccountCopies(db, [copy, ...all.filter((c) => c.uid !== uid)].slice(0, ACCOUNT_COPIES_MAX), deleted);
  } catch (error) {
    deps.onError?.(error, 'account copy: save');
  }
}

/**
 * `uid` signed in on this phone: its copy (if any) is written back and dropped, in one transaction.
 * A setting already on the phone stays as it is (it is this account's, newer than the copy). Then
 * the car link's pairings go back to native (a native build without `restoreCarLink` keeps none).
 * Answers whether anything was restored; never rejects.
 */
export async function restoreAccountCopy(db: Db, uid: string, deps: AccountCopyDeps = {}): Promise<boolean> {
  let copy: AccountCopy | undefined;
  try {
    const all = await readAccountCopies(db);
    copy = all.find((c) => c.uid === uid);
    if (!copy) return false;
    const rest = all.filter((c) => c.uid !== uid);
    const record = recordOf(rest, await readDeletedAccounts(db));
    const restored = copy;
    await db.transaction(async (tx) => {
      for (const [key, json] of Object.entries(restored.settings)) {
        await tx.execute('INSERT OR IGNORE INTO settings (key, value_json) VALUES (?, ?)', [key, json]);
      }
      if (record === null) await tx.execute('DELETE FROM settings WHERE key = ?', [ACCOUNT_COPIES_KEY]);
      else await tx.execute('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)', [ACCOUNT_COPIES_KEY, JSON.stringify(record)]);
    });
  } catch (error) {
    deps.onError?.(error, 'account copy: restore');
    return false;
  }
  if (copy.car) {
    const detect = carDetector(deps.detect);
    if (detect && typeof detect.restoreCarLink === 'function') {
      try {
        await detect.restoreCarLink(copy.car.cars, copy.car.notMine);
      } catch (error) {
        deps.onError?.(error, 'account copy: car link');
      }
    }
  }
  // Screens already mounted read the settings again (places, contacts, Permit mode, the rest).
  emitDataChanged({ source: 'settings' });
  return true;
}

/**
 * `uid`'s copy leaves the phone (the account was deleted), and `uid` is remembered as deleted so a
 * sign-out step that runs later can't save its copy again. Never rejects.
 */
export async function forgetAccountCopy(db: Db, uid: string, deps: Pick<AccountCopyDeps, 'onError'> = {}): Promise<void> {
  try {
    const all = await readAccountCopies(db);
    const deleted = [uid, ...(await readDeletedAccounts(db)).filter((u) => u !== uid)].slice(0, DELETED_ACCOUNTS_MAX);
    await writeAccountCopies(db, all.filter((c) => c.uid !== uid), deleted);
  } catch (error) {
    deps.onError?.(error, 'account copy: forget');
  }
}
