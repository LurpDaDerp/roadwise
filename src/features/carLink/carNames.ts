// The names the driver gave their paired cars (Settings › Your car › Name your car), both phones.
// Kept in this phone's settings by car uid, and read into one process-wide map so every place that
// names a car (`outputName`: the Your car screen, Home's card, the drive rows, the drive's own car
// tag) uses the driver's name over the phone's Bluetooth name. An empty name goes back to the
// phone's. Cleared at sign-out.
import { useSyncExternalStore } from 'react';

import { createSettingsRepo, type Db } from '@/data/db';
import { sameCarUid } from '@/lib/carUid';

/** Settings: `{ [uid]: name }`. */
export const CAR_NAMES_KEY = 'car.names';
/** A car's name: at most this many characters. */
export const CAR_NAME_MAX = 30;

let names: Readonly<Record<string, string>> = Object.freeze({});
const listeners = new Set<() => void>();

/** A stored map, read defensively: only non-empty trimmed strings, cut to the limit. Pure. */
export function parseCarNames(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [uid, v] of Object.entries(raw as Record<string, unknown>)) {
    if (uid === '' || typeof v !== 'string') continue;
    const name = v.trim().slice(0, CAR_NAME_MAX);
    if (name !== '') out[uid] = name;
  }
  return out;
}

function take(next: Record<string, string>): void {
  names = Object.freeze(next);
  for (const l of [...listeners]) l();
}

/** The driver's name for the car with this uid, or null. Sync: the map as last read. */
export function carNameFor(uid: string | null | undefined): string | null {
  if (typeof uid !== 'string' || uid === '') return null;
  const exact = names[uid];
  if (exact !== undefined) return exact;
  for (const [k, v] of Object.entries(names)) if (sameCarUid(k, uid)) return v;
  return null;
}

/** Read the stored names into the map. A read that fails keeps what is known. */
export async function loadCarNames(db: Db): Promise<void> {
  try {
    take(parseCarNames(await createSettingsRepo(db).get<unknown>(CAR_NAMES_KEY)));
  } catch {
    // Keep the names as they are.
  }
}

/** Name a car (an empty name goes back to the phone's), stored and in the map at once. */
export async function setCarName(db: Db, uid: string, name: string): Promise<void> {
  const next = { ...names };
  const trimmed = name.trim().slice(0, CAR_NAME_MAX);
  if (trimmed === '') delete next[uid];
  else next[uid] = trimmed;
  take(next);
  await createSettingsRepo(db).set(CAR_NAMES_KEY, next);
}

/** Hear every change to the names (a rename, a load, a reset). */
export function onCarNamesChanged(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
const snapshot = () => names;

/** The names map; a screen using it re-renders when a name changes. */
export function useCarNames(): Readonly<Record<string, string>> {
  return useSyncExternalStore(onCarNamesChanged, snapshot, snapshot);
}

/** Tests and sign-out: forget the names held in memory. */
export function resetCarNames(): void {
  take({});
}
