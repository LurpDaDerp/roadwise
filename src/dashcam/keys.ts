// The DashPal settings keys (SQLite `settings`; every one starts with `dashcam.`, which the handover
// wipe keeps: the pairing belongs to the phone) and the SecureStore flag the transport reads at
// module load, before SQLite is open (the other SecureStore entries: `secure.ts`).
import { isDashcamId } from './protocol';

export const PAIRED_KEY = 'dashcam.paired';
/** The driver asked for DashPal at least once: the auto-detect prompt may scan (never prompts for permission). */
export const BT_OPT_IN_KEY = 'dashcam.btOptIn';
/** `{ [dashcamId]: snoozedUntilMs }`: "Not now" on the auto prompt, 7 days per dashcam. */
export const SNOOZES_KEY = 'dashcam.snoozes';
/**
 * The new-phone notice (`newPhone.ts`): `{ dashcamId, count, ownUntil, notice }`, the last phone
 * count a verified STATUS or PAIRED reported, the end of this phone's own Add another phone, and
 * the notice waiting to be dismissed. A `dashcam.` key: it survives the account handover with the
 * pairing.
 */
export const LAST_PHONES_KEY = 'dashcam.lastPhones';
/**
 * The paired DashPal says its camera needs re-aiming (STATUS bit 7: its aim watch, kept by the
 * dashcam across power cycles): `{ dashcamId, missed, level }` (`level` from STATUS `aim_level`), kept here so Home can remind with the
 * DashPal off; `missed` counts the drives in a row that ended without that DashPal connected (from
 * `REAIM_AWAY_DRIVES` the reminder rests until it connects again). Removed when a STATUS without the
 * bit arrives, on forget, and when another DashPal is paired.
 */
export const REAIM_KEY = 'dashcam.reaim';

/** Drives in a row without the paired DashPal connected after which the re-aim reminder rests. */
export const REAIM_AWAY_DRIVES = 3;

/** How much of the driver's face the camera clips while it needs re-aiming: 1 slightly, 2 partly, 3 mostly or fully. */
export type ReaimLevel = 1 | 2 | 3;

export interface ReaimRecord {
  dashcamId: string;
  /** drives in a row that ended without this DashPal connected */
  missed: number;
  level: ReaimLevel;
}

/** A stored re-aim record, or null (a record without `missed` counts none missed; without a level, 2). */
export function asReaimRecord(value: unknown): ReaimRecord | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!isDashcamId(v.dashcamId)) return null;
  const missed = typeof v.missed === 'number' && Number.isInteger(v.missed) && v.missed >= 0 ? v.missed : 0;
  const level: ReaimLevel = v.level === 1 || v.level === 2 || v.level === 3 ? v.level : 2;
  return { dashcamId: v.dashcamId, missed, level };
}

/** SecureStore: start the BLE manager at launch (written at opt-in and pairing; survives wipes). */
export const ENABLED_SECURE_KEY = 'dashpal.enabled';

export interface PairedDashcam {
  /** lowercase hex identity MAC (12 chars) */
  dashcamId: string;
  /** the OS peripheral id: the CBPeripheral UUID on iOS, the MAC on Android */
  peripheralId: string;
  /** `DashPal-XXXX` */
  name: string;
  /** epoch ms */
  pairedAt: number;
  /** a link v2 pairing (its key is `dashpal.auth` in SecureStore) */
  secure: true;
}

/**
 * A stored value as a paired record, or null when it is not one. A record without `secure: true`
 * is a link v1 pairing (Bluetooth bonding), which no DashPal speaks any more: not a pairing.
 */
export function asPaired(value: unknown): PairedDashcam | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!isDashcamId(v.dashcamId) || typeof v.peripheralId !== 'string' || v.peripheralId.length === 0 || v.secure !== true) return null;
  return {
    dashcamId: v.dashcamId,
    peripheralId: v.peripheralId,
    name: typeof v.name === 'string' ? v.name : 'DashPal',
    pairedAt: typeof v.pairedAt === 'number' ? v.pairedAt : 0,
    secure: true,
  };
}
